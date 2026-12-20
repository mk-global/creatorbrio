/**
 * Who is calling the Production API, decided by the server from a credential,
 * never from the request body (WS1 #120).
 *
 * - **Human**: the request carries the local human key in the
 *   `X-CreatorBrio-Human-Key` header. The key is 32 random bytes kept in
 *   `data/video-studio.key`, created with owner-only permissions on first use.
 *   It is never served over HTTP, so a web page, another site, or a process
 *   that can only reach the loopback port cannot obtain it.
 * - **Agent**: the request carries `Authorization: Bearer <run token>`. A run
 *   token is minted when a person begins an agent run, is bound to that one
 *   production and run, and is held only as a hash in this process's memory.
 *   It ends with the run and with the server process, so a restarted server
 *   never honours a token from before the restart.
 * - **Human, in this app's own page**: a request with no credential that the
 *   browser marks as coming from this app's own page on this computer (#493,
 *   which replaced WS1 #122's browser pairing for the private local
 *   installation). It must carry the `X-CreatorBrio-Request: studio` header
 *   (which a cross-origin page cannot send without a preflight this server
 *   never approves), must be marked `Sec-Fetch-Site: same-origin` by the
 *   browser (present, not merely "not foreign": a page on another localhost
 *   port is same-site, and only `same-origin` tells the two apart), and, when
 *   it changes state, must carry this app's exact `Origin`. `src/proxy.ts`
 *   has already refused a non-loopback `Host` and another site's `Origin`.
 *   One narrow exception, for media elements, which cannot add a header: a
 *   GET or HEAD of media bytes (proxy, poster, peaks; the routes opt in with
 *   `mediaRead`) may omit `X-CreatorBrio-Request` when the browser marks it
 *   `Sec-Fetch-Site: same-origin` and `Sec-Fetch-Dest` video, audio or image.
 *   Such a request can only read preview bytes; it changes nothing.
 *   A request carrying the human key or an `Authorization` header is decided
 *   by that credential alone, so a run token never becomes the person. A
 *   cookie, such as a session cookie left from pairing, is not read.
 * - **Anonymous**: no credential. Refused everywhere.
 *
 * Any `by`, `actor`, `role`, `userId`, `runId` or approval field in a body is
 * refused, not interpreted: the actor and the run come from the credential.
 *
 * Limits: browser fetch metadata cannot be forged by a web page, but a local
 * process can send the same headers, so any process on this computer that
 * reaches the loopback port can act as the person. The founder accepted this
 * for the private single-user installation (#493); before it, such a process
 * needed to read the owner-only key file. Agents keep their boundary: video
 * agents have MCP tools only, with no shell (spec 06 §9), run tokens are
 * decided as agents whatever else a request carries, and the contained Design
 * Agent's sandbox network allowlist names only its own listener's port, so it
 * cannot reach this one at all (the listener also refuses any request with
 * fetch metadata and serves no Video Studio route).
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile } from "node:fs/promises";
import path from "node:path";

import { resolveAppOrigin } from "@/lib/request-origin";

export const HUMAN_KEY_HEADER = "x-creatorbrio-human-key";
/** The header the Studio page sends on every API request; a cross-origin page cannot send it without a preflight. */
export const STUDIO_REQUEST_HEADER = "x-creatorbrio-request";
const KEY_PATTERN = /^[0-9a-f]{64}$/;

export type Authority =
  | { kind: "anonymous" }
  | { kind: "human" }
  | { kind: "agent"; productionId: string; runId: string };

export type AuthorityResult =
  | { ok: true; authority: Authority }
  | { ok: false; code: "invalid_credential" | "ambiguous_credential"; message: string }
  /** A Studio-page request that could have been made by another site: 403, not 401. */
  | { ok: false; code: "browser_request_refused"; message: string };

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MEDIA_DESTINATIONS = new Set(["video", "audio", "image"]);

export interface ResolveOptions {
  /** The route serves media bytes and accepts the media-element exception described above. */
  mediaRead?: boolean;
}

interface Grant {
  productionId: string;
  runId: string;
}

const hash = (token: string) => createHash("sha256").update(token, "utf-8").digest();

function sameSecret(given: string, expected: string): boolean {
  const a = hash(given);
  const b = hash(expected);
  return timingSafeEqual(a, b);
}

export class AuthorityRegistry {
  private readonly keyFile: string;
  private key: string | null = null;
  /** Run tokens by the hex of their SHA-256; the tokens themselves are not kept. */
  private readonly grants = new Map<string, Grant>();

  constructor(keyFile: string) {
    this.keyFile = keyFile;
  }

  /** Reads the human key, creating it with owner-only permissions if it does not exist. */
  async humanKey(): Promise<string> {
    if (this.key) return this.key;
    await mkdir(path.dirname(this.keyFile), { recursive: true });
    try {
      const handle = await open(this.keyFile, "wx", 0o600);
      try {
        await handle.writeFile(randomBytes(32).toString("hex"), "utf-8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const key = (await readFile(this.keyFile, "utf-8")).trim();
    if (!KEY_PATTERN.test(key)) throw new Error("the human key file is not a valid key; delete it to create a new one");
    this.key = key;
    return key;
  }

  /** Mints a token for one agent run on one production. It is returned once and stored only as a hash. */
  mintRunToken(productionId: string, runId: string): string {
    const token = `cbrun_${randomBytes(32).toString("hex")}`;
    this.grants.set(hash(token).toString("hex"), { productionId, runId });
    return token;
  }

  /** Revokes every token for a run, when the run ends or is taken over. */
  revokeRun(productionId: string, runId: string): void {
    for (const [digest, grant] of this.grants) {
      if (grant.productionId === productionId && grant.runId === runId) this.grants.delete(digest);
    }
  }

  async resolve(request: Request, options: ResolveOptions = {}): Promise<AuthorityResult> {
    const humanHeader = request.headers.get(HUMAN_KEY_HEADER);
    const authorization = request.headers.get("authorization");
    if (humanHeader !== null && authorization !== null) {
      return { ok: false, code: "ambiguous_credential", message: "send one credential: the human key or a run token" };
    }
    if (humanHeader !== null) {
      const key = await this.humanKey();
      return sameSecret(humanHeader.trim(), key) ? { ok: true, authority: { kind: "human" } } : invalid();
    }
    if (authorization !== null) {
      const match = /^Bearer (cbrun_[0-9a-f]{64})$/.exec(authorization.trim());
      const grant = match && this.grants.get(hash(match[1]).toString("hex"));
      return grant ? { ok: true, authority: { kind: "agent", productionId: grant.productionId, runId: grant.runId } } : invalid();
    }
    return fromStudioPage(request, options);
  }
}

/** A credential-free request: the person when it comes from this app's own page, otherwise anonymous (#493). */
function fromStudioPage(request: Request, options: ResolveOptions): AuthorityResult {
  const refused = (message: string): AuthorityResult => ({ ok: false, code: "browser_request_refused", message });
  const studioHeader = request.headers.get(STUDIO_REQUEST_HEADER);
  if (studioHeader !== "studio") {
    return isMediaElementRead(request, options) ? { ok: true, authority: { kind: "human" } } : { ok: true, authority: { kind: "anonymous" } };
  }
  if (request.headers.get("sec-fetch-site") !== "same-origin") return refused("Studio requests must come from this app's own pages");
  if (STATE_CHANGING.has(request.method.toUpperCase()) && request.headers.get("origin") !== resolveAppOrigin(request)) {
    return refused("Studio requests that change state must carry this app's Origin");
  }
  return { ok: true, authority: { kind: "human" } };
}

/** A media element on this app's own page reading media bytes. */
function isMediaElementRead(request: Request, options: ResolveOptions): boolean {
  const method = request.method.toUpperCase();
  return (
    options.mediaRead === true &&
    (method === "GET" || method === "HEAD") &&
    request.headers.get("sec-fetch-site") === "same-origin" &&
    MEDIA_DESTINATIONS.has(request.headers.get("sec-fetch-dest") ?? "")
  );
}

function invalid(): AuthorityResult {
  return { ok: false, code: "invalid_credential", message: "the credential is not valid" };
}
