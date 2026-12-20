/**
 * Who a browser is to the Video Studio API without pairing (#493, replacing
 * WS1 #122's browser pairing for the private local installation), through
 * the real route modules: a request from this app's own page on this computer
 * is the person, with no credential, while requests that another site, a
 * page on another local port, a rebinding host or a headerless script could
 * make are refused, and a run token or the human key decides by itself, so an
 * agent never becomes the person.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { registerFixtureMedia } from "./helpers/media-fixtures";
import { footageProduction } from "./helpers/production-fixtures";
import { restartApi } from "./helpers/api-contexts";

const ORIGIN = "http://127.0.0.1:3000";

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Module = Record<string, Handler | undefined>;
let workdir: string;
let originalCwd: string;
let dataDir: string;
let collection: Module;
let production: Module;
let changes: Module;
let undo: Module;
let autopilot: Module;
let mediaFile: Module;
let humanKey: string;

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-browser-authority-")));
  dataDir = path.join(workdir, "data");
  process.chdir(workdir);
  collection = (await import("@/app/api/video/productions/route")) as unknown as Module;
  production = (await import("@/app/api/video/productions/[id]/route")) as unknown as Module;
  changes = (await import("@/app/api/video/productions/[id]/changes/route")) as unknown as Module;
  undo = (await import("@/app/api/video/productions/[id]/undo/route")) as unknown as Module;
  autopilot = (await import("@/app/api/video/autopilot/route")) as unknown as Module;
  mediaFile = (await import("@/app/api/video/media/[id]/files/[name]/route")) as unknown as Module;
  const { apiContext } = await import("@/lib/video/production/api/handlers");
  humanKey = await apiContext().authority.humanKey();
});

afterAll(async () => {
  await restartApi();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});

beforeEach(async () => {
  await restartApi();
  await rm(path.join(dataDir, "video"), { recursive: true, force: true });
  await registerFixtureMedia(dataDir);
});

interface Req {
  method?: string;
  body?: unknown;
  /** The Origin header; by default this app's on a write and none on a read, as a browser sends. */
  origin?: string | null;
  /** The Studio header; sent unless false. */
  studioHeader?: boolean;
  /** Sec-Fetch-Site; `same-origin` unless given, and absent when null. */
  fetchSite?: string | null;
  fetchDest?: string;
  host?: string;
  headers?: Record<string, string>;
}

/** A request as this app's own page sends it, with the given differences. */
function request(url: string, r: Req = {}): Request {
  const method = r.method ?? (r.body !== undefined ? "POST" : "GET");
  const headers: Record<string, string> = { host: r.host ?? "127.0.0.1:3000", ...r.headers };
  if (r.studioHeader !== false) headers["x-creatorbrio-request"] = "studio";
  const origin = r.origin === undefined ? (method === "GET" ? null : ORIGIN) : r.origin;
  if (origin) headers.origin = origin;
  const fetchSite = r.fetchSite === undefined ? "same-origin" : r.fetchSite;
  if (fetchSite) headers["sec-fetch-site"] = fetchSite;
  if (r.fetchDest) headers["sec-fetch-dest"] = r.fetchDest;
  let body: string | undefined;
  if (r.body !== undefined) {
    body = JSON.stringify(r.body);
    headers["content-type"] = "application/json";
  }
  return new Request(`${ORIGIN}${url}`, { method, headers, body });
}

async function send(handler: Handler | undefined, url: string, r: Req = {}, params: Record<string, string> = {}) {
  const res = await handler!(request(url, r), { params: Promise.resolve(params) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text, headers: res.headers };
}

const ID = { id: "prod-footage" };
const PRODUCTION_URL = "/api/video/productions/prod-footage";
const CHANGES_URL = `${PRODUCTION_URL}/changes`;
const rename = (name: string, baseRevision = 7) => ({ baseRevision, summary: "rename", ops: [{ op: "renameProduction", name }] });
const create = () => send(collection.POST, "/api/video/productions", { body: { production: footageProduction() } });
const mintRunToken = async (productionId: string) => (await import("@/lib/video/production/api/handlers")).apiContext().authority.mintRunToken(productionId, "run-x");

// ---------------------------------------------------------------------------

describe("this app's own page is the person, with no pairing and no key", () => {
  it("lists, creates, edits and reads productions through the store", async () => {
    expect((await send(collection.GET, "/api/video/productions")).body).toEqual({ productions: [] });
    const created = await create();
    expect(created.status, created.text).toBe(201);
    const edit = await send(changes.POST, CHANGES_URL, { body: rename("From the browser") }, ID);
    expect(edit.body).toMatchObject({ status: "applied", revision: 8, generation: 2 });
    expect((await send(production.GET, PRODUCTION_URL, {}, ID)).body.production.name).toBe("From the browser");
    const listed = await send(collection.GET, "/api/video/productions");
    expect(listed.body.productions).toEqual([expect.objectContaining({ productionId: "prod-footage", status: "ok" })]);
    // Body forgery is still refused for the person.
    const forged = await send(changes.POST, CHANGES_URL, { body: { ...rename("x", 8), by: "system" } }, ID);
    expect(forged.body.error.code).toBe("server_owned_field");
  });

  it("reaches starting automatic production: the request is judged on its fields, not refused for authority", async () => {
    // An unknown format is refused before anything is created or started, so no run begins.
    const res = await send(autopilot.POST, "/api/video/autopilot", { body: { instruction: "Explain three habits", format: "not-a-format" } });
    expect(res.status, res.text).toBe(400);
    expect(res.body.error.code).not.toMatch(/authority|credential|refused/);
    expect((await send(collection.GET, "/api/video/productions")).body).toEqual({ productions: [] });
  });

  it("lets this app's own media element read media bytes without the Studio header", async () => {
    const element = (r: Req) => send(mediaFile.GET, "/api/video/media/x/files/proxy.mp4", { studioHeader: false, ...r }, { id: "f".repeat(64), name: "proxy.mp4" });
    // Past authority, the route answers for the media itself: the fixture's preview is not made yet.
    for (const fetchDest of ["video", "audio", "image"]) {
      const res = await element({ fetchDest });
      expect([res.status, res.body.error.code], fetchDest).toEqual([409, "not_ready"]);
    }
    expect((await element({ fetchDest: "video", fetchSite: "same-site" })).status).toBe(401);
    expect((await element({ fetchDest: "document" })).status).toBe(401);
  });

  it("ignores a cookie, so a session left from pairing never refuses a request and grants nothing alone", async () => {
    const stale = { headers: { cookie: `cb_studio_session=${"a".repeat(43)}` } };
    expect((await send(collection.GET, "/api/video/productions", stale)).status).toBe(200);
    expect((await create()).status).toBe(201);
    expect((await send(changes.POST, CHANGES_URL, { ...stale, body: rename("With a stale cookie") }, ID)).body.status).toBe("applied");
    const alone = await send(collection.GET, "/api/video/productions", { ...stale, studioHeader: false, fetchSite: null });
    expect([alone.status, alone.body.error.code]).toEqual([401, "authority_required"]);
  });

  it("grants no cross-origin access: no route defines OPTIONS and no answer carries CORS headers", async () => {
    for (const m of [collection, production, changes, undo, autopilot, mediaFile]) expect(m.OPTIONS).toBeUndefined();
    const res = await send(collection.GET, "/api/video/productions");
    expect([...res.headers.keys()].filter((h) => h.startsWith("access-control-"))).toEqual([]);
  });
});

describe("requests another site, another local port or a script could make are refused", () => {
  it("refuses a request without the Studio header as having no authority", async () => {
    const res = await send(collection.GET, "/api/video/productions", { studioHeader: false });
    expect([res.status, res.body.error.code]).toEqual([401, "authority_required"]);
  });

  it("refuses fetch metadata that is missing, same-site or cross-site", async () => {
    await create();
    for (const [label, fetchSite] of [
      ["missing", null],
      ["same-site page on another port", "same-site"],
      ["cross-site", "cross-site"],
      ["a navigation typed by the person", "none"],
    ] as [string, string | null][]) {
      for (const [what, res] of [
        ["read", await send(production.GET, PRODUCTION_URL, { fetchSite }, ID)],
        ["write", await send(changes.POST, CHANGES_URL, { fetchSite, body: rename("Hijacked") }, ID)],
      ] as const) {
        expect([res.status, res.body.error.code], `${label} ${what}`).toEqual([403, "browser_request_refused"]);
      }
    }
    expect((await send(production.GET, PRODUCTION_URL, {}, ID)).body.production.name).not.toBe("Hijacked");
  });

  it("refuses a write without this app's exact Origin", async () => {
    await create();
    for (const [label, origin] of [
      ["no Origin", null],
      ["foreign Origin", "https://evil.example"],
      ["another local port", "http://127.0.0.1:5173"],
    ] as [string, string | null][]) {
      const res = await send(changes.POST, CHANGES_URL, { origin, body: rename("Hijacked") }, ID);
      expect(res.status, label).toBe(403);
    }
    expect((await send(production.GET, PRODUCTION_URL, {}, ID)).body.production.name).not.toBe("Hijacked");
  });

  it("refuses a rebinding Host before anything else", async () => {
    const read = await send(collection.GET, "/api/video/productions", { host: "rebound.evil.example:3000" });
    expect([read.status, read.body.error.code]).toEqual([403, "request_refused"]);
    const write = await send(collection.POST, "/api/video/productions", { host: "rebound.evil.example:3000", origin: "http://rebound.evil.example:3000", body: { production: footageProduction() } });
    expect([write.status, write.body.error.code]).toEqual([403, "request_refused"]);
  });
});

describe("a credential decides by itself, so an agent never becomes the person", () => {
  it("refuses an invalid run token even from this app's own page", async () => {
    await create();
    const res = await send(production.GET, PRODUCTION_URL, { headers: { authorization: `Bearer cbrun_${"a".repeat(64)}` } }, ID);
    expect([res.status, res.body.error.code]).toEqual([401, "invalid_credential"]);
    const malformed = await send(collection.GET, "/api/video/productions", { headers: { authorization: "Basic abc" } });
    expect([malformed.status, malformed.body.error.code]).toEqual([401, "invalid_credential"]);
  });

  it("keeps a valid run token the agent of its own production, whatever the Studio headers say", async () => {
    await create();
    const agent = { headers: { authorization: `Bearer ${await mintRunToken("prod-footage")}` } };
    const read = await send(production.GET, PRODUCTION_URL, agent, ID);
    expect(read.status, read.text).toBe(200);
    // Undo is a person's command, and listing productions is for people only.
    const tryUndo = await send(undo.POST, `${PRODUCTION_URL}/undo`, { ...agent, body: { expectedGeneration: read.body.generation } }, ID);
    expect([tryUndo.status, tryUndo.body.error.code]).toEqual([403, "forbidden"]);
    expect((await send(collection.GET, "/api/video/productions", agent)).status).toBe(403);
    // Bound to its production.
    const other = await send(production.GET, "/api/video/productions/prod-other", agent, { id: "prod-other" });
    expect([other.status, other.body.error.code]).toEqual([403, "forbidden"]);
  });

  it("refuses the human key and a run token together", async () => {
    const res = await send(collection.GET, "/api/video/productions", { headers: { "x-creatorbrio-human-key": humanKey, authorization: `Bearer cbrun_${"a".repeat(64)}` } });
    expect([res.status, res.body.error.code]).toEqual([401, "ambiguous_credential"]);
  });

  it("still accepts the human key for API clients without a browser, and refuses a wrong one", async () => {
    const bare = (key: string) => collection.GET!(new Request(`${ORIGIN}/api/video/productions`, { headers: { host: "127.0.0.1:3000", "x-creatorbrio-human-key": key } }));
    expect((await bare(humanKey)).status).toBe(200);
    expect((await bare("0".repeat(64))).status).toBe(401);
  });
});
