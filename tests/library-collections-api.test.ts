/**
 * `/api/video/library/collections` through its real route modules (#420): a
 * person creates a collection with its rights basis and puts imported media
 * in it; agents and callers without a credential are refused; every refusal
 * has its stable code; the server owns who decided and when; and no response
 * or log holds a path, or a title, credit or note.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { restartApi } from "./helpers/api-contexts";
import { registerMedia } from "./helpers/media-fixtures";

const run = promisify(execFile);
const ORIGIN = "http://127.0.0.1:3000";
const SCRIPT = path.resolve(__dirname, "../scripts/studio-pair.mjs");
const FILM = "a".repeat(64);
const SEQUEL = "b".repeat(64);
const SOUND = "c".repeat(64);
const GENERATED = "d".repeat(64);
const MISSING = "e".repeat(64);

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Module = Record<string, Handler>;
let workdir: string;
let dataDir: string;
let originalCwd: string;
let humanKey: string;
let collections: Module, one: Module, media: Module, session: Module;

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-collections-api-")));
  dataDir = path.join(workdir, "data");
  process.chdir(workdir);
  collections = (await import("@/app/api/video/library/collections/route")) as unknown as Module;
  one = (await import("@/app/api/video/library/collections/[id]/route")) as unknown as Module;
  media = (await import("@/app/api/video/library/collections/[id]/media/route")) as unknown as Module;
  session = (await import("@/app/api/video/session/route")) as unknown as Module;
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
  for (const dir of ["video", "video-media", "video-auth"]) await rm(path.join(dataDir, dir), { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

interface Req {
  body?: unknown;
  human?: boolean;
  token?: string;
  cookie?: string;
  studioHeader?: boolean;
  fetchSite?: string;
  contentType?: string;
}

function request(url: string, r: Req = {}): Request {
  const method = r.body !== undefined ? "POST" : "GET";
  const headers: Record<string, string> = { host: "127.0.0.1:3000" };
  if (r.human) headers["x-creatorbrio-human-key"] = humanKey;
  if (r.token) headers.authorization = `Bearer ${r.token}`;
  if (r.cookie) headers.cookie = r.cookie;
  if (r.studioHeader) headers["x-creatorbrio-request"] = "studio";
  if (r.fetchSite) headers["sec-fetch-site"] = r.fetchSite;
  if (method === "POST") headers.origin = ORIGIN;
  let body: string | undefined;
  if (r.body !== undefined) {
    body = JSON.stringify(r.body);
    headers["content-type"] = r.contentType ?? "application/json";
  }
  return new Request(`${ORIGIN}${url}`, { method, headers, body });
}

async function call(handler: Handler, url: string, r: Req, id?: string) {
  const res = await handler(request(url, r), id === undefined ? undefined : { params: Promise.resolve({ id }) });
  const text = await res.text();
  return { status: res.status, text, body: text ? JSON.parse(text) : null };
}

const list = (r: Req = { human: true }) => call(collections.GET, "/api/video/library/collections", r);
const create = (body: unknown, r: Req = { human: true }) => call(collections.POST, "/api/video/library/collections", { ...r, body });
const get = (id: string, r: Req = { human: true }) => call(one.GET, `/api/video/library/collections/${id}`, r, id);
const add = (id: string, body: unknown, r: Req = { human: true }) => call(media.POST, `/api/video/library/collections/${id}/media`, { ...r, body }, id);

async function pairedCookie(): Promise<string> {
  const { stdout } = await run(process.execPath, [SCRIPT, "--data-dir", dataDir, "--no-tty-check"]);
  const code = /\b([0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5})\b/.exec(stdout)![1];
  const res = await session.POST(request("/api/video/session", { body: { code }, studioHeader: true, fetchSite: "same-origin" }));
  expect(res.status).toBe(201);
  return res.headers.get("set-cookie")!.split(";")[0];
}

const RIGHTS = { basis: "open-licence", licence: "CC BY 4.0", credits: ["Synthetic film by A. Writer"], use: "publishable", note: null };
const ALPHA = { id: "alpha", title: "Alpha", rights: RIGHTS };
const BETA = { id: "beta", title: "Beta", rights: { basis: "third-party-exception", credits: ["Synthetic series by B. Maker"], use: "internal-only", note: "Terms forbid publishing" } };

/** Imported media as a published import leaves them: three videos and a sound, and one a generator made. */
async function library(): Promise<void> {
  await registerMedia(dataDir, [
    { mediaId: FILM, kind: "video" },
    { mediaId: SEQUEL, kind: "video" },
    { mediaId: SOUND, kind: "audio" },
  ]);
  const dir = path.join(dataDir, "video-media", "objects", GENERATED);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "record.json"),
    JSON.stringify({
      version: 2,
      mediaId: GENERATED,
      kind: "image",
      originalName: "background.png",
      extension: ".png",
      sizeBytes: 1,
      importedAt: "2026-12-01T00:00:00.000Z",
      facts: { kind: "image", container: "fixture" },
      provenance: {
        origin: { kind: "generated", generator: "creatorbrio.brand-background", generatorVersion: "1", model: null, inputSha256: "f".repeat(64) },
        rights: { status: "usable", basis: "brand-material", licence: null, attribution: null, decidedBy: "generator-declaration" },
      },
    })
  );
}

describe("creating a collection", () => {
  it("records its rights once, with the decision's maker and times set by the server", async () => {
    const res = await create(ALPHA);
    expect(res.status).toBe(201);
    const { collection } = res.body;
    expect(collection).toMatchObject({ id: "alpha", title: "Alpha", mediaIds: [], rights: { ...RIGHTS, decidedBy: "person" } });
    expect(collection.rights.decidedAt).toBe(collection.createdAt);
    expect(Date.parse(collection.createdAt)).toBeGreaterThan(Date.now() - 60_000);
    const stored = JSON.parse(await readFile(path.join(dataDir, "video-media", "collections", "alpha.json"), "utf-8"));
    expect(stored).toEqual({ id: "alpha", title: "Alpha", rights: collection.rights, createdAt: collection.createdAt });
    expect(res.text).not.toContain(workdir);
  });

  it("takes a licence and a note as optional, and keeps credits exactly as stated", async () => {
    const credits = ["Фото: Мария", "撮影: 山田太郎", "🎬 Studio", "  padded  "];
    const res = await create({ id: "exception", title: "Exception", rights: { basis: "third-party-exception", credits, use: "publishable" } });
    expect(res.status).toBe(201);
    expect(res.body.collection.rights).toMatchObject({ licence: null, note: null, credits });
    expect((await get("exception")).body.collection.rights.credits).toEqual(credits);
  });

  it("refuses an id that exists, and leaves it as it was", async () => {
    await create(ALPHA);
    const file = path.join(dataDir, "video-media", "collections", "alpha.json");
    const bytes = await readFile(file, "utf-8");
    const res = await create({ ...ALPHA, title: "Changed", rights: { ...RIGHTS, credits: ["Someone else"] } });
    expect([res.status, res.body.error.code]).toEqual([409, "collection_exists"]);
    expect(await readFile(file, "utf-8")).toBe(bytes);
  });

  it("refuses each invalid field with its own code", async () => {
    const cases: [string, unknown][] = [
      ["invalid_id", { ...ALPHA, id: "Alpha" }],
      ["invalid_id", { ...ALPHA, id: "a--b" }],
      ["invalid_id", { ...ALPHA, id: "../x" }],
      ["invalid_id", { ...ALPHA, id: "a".repeat(65) }],
      ["invalid_id", { ...ALPHA, id: 5 }],
      ["invalid_title", { ...ALPHA, title: "" }],
      ["invalid_title", { ...ALPHA, title: "t".repeat(201) }],
      ["invalid_title", { ...ALPHA, title: "two\nlines" }],
      ["invalid_rights", { ...ALPHA, rights: null }],
      ["invalid_rights", { ...ALPHA, rights: [] }],
      ["invalid_rights", { ...ALPHA, rights: "open-licence" }],
      ["invalid_basis", { ...ALPHA, rights: { ...RIGHTS, basis: "public-domain" } }],
      ["invalid_basis", { ...ALPHA, rights: { ...RIGHTS, basis: "person-supplied" } }],
      ["invalid_licence", { ...ALPHA, rights: { ...RIGHTS, licence: "" } }],
      ["invalid_licence", { ...ALPHA, rights: { ...RIGHTS, licence: null } }],
      ["invalid_licence", { ...ALPHA, rights: { ...RIGHTS, licence: "L".repeat(201) } }],
      ["invalid_credits", { ...ALPHA, rights: { ...RIGHTS, credits: [] } }],
      ["invalid_credits", { ...ALPHA, rights: { ...RIGHTS, credits: "Film" } }],
      ["invalid_credits", { ...ALPHA, rights: { ...RIGHTS, credits: [""] } }],
      ["invalid_credits", { ...ALPHA, rights: { ...RIGHTS, credits: ["c".repeat(501)] } }],
      ["invalid_credits", { ...ALPHA, rights: { ...RIGHTS, credits: Array.from({ length: 51 }, () => "c") } }],
      ["invalid_credits", { ...ALPHA, rights: { ...RIGHTS, credits: [`a${String.fromCodePoint(0x202e)}b`] } }],
      ["invalid_credits", { ...ALPHA, rights: { ...RIGHTS, credits: [`a${String.fromCodePoint(0x200b)}b`] } }],
      ["invalid_credits", { ...ALPHA, rights: { ...RIGHTS, credits: [`a${String.fromCodePoint(0x2028)}b`] } }],
      ["invalid_credits", { ...ALPHA, rights: { ...RIGHTS, credits: [`a${String.fromCodePoint(0xd800)}b`] } }],
      ["invalid_credits", { ...ALPHA, rights: { ...RIGHTS, credits: ["a\nb"] } }],
      ["invalid_use", { ...ALPHA, rights: { ...RIGHTS, use: "private" } }],
      ["invalid_note", { ...ALPHA, rights: { ...RIGHTS, note: "" } }],
      ["invalid_note", { ...ALPHA, rights: { ...RIGHTS, note: "n".repeat(2001) } }],
      ["invalid_note", { ...ALPHA, rights: { ...RIGHTS, note: 5 } }],
      ["invalid_note", { ...ALPHA, rights: { ...RIGHTS, note: `a${String.fromCodePoint(0x2029)}b` } }],
    ];
    for (const [code, body] of cases) {
      const res = await create(body);
      expect([res.status, res.body.error.code], JSON.stringify(body).slice(0, 80)).toEqual([400, code]);
    }
    expect((await list()).body).toEqual({ collections: [] });
  });

  it("lets a note hold newlines", async () => {
    const note = "First line\nSecond line";
    expect((await create({ ...ALPHA, rights: { ...RIGHTS, note } })).body.collection.rights.note).toBe(note);
  });

  it("refuses fields the server owns and fields that are not part of the request", async () => {
    const top = [{ createdAt: "2020-01-01T00:00:00.000Z" }, { mediaIds: [FILM] }, { by: "agent" }, { at: "2020-01-01T00:00:00.000Z" }, { actor: "agent" }, { approved: true }];
    for (const extra of top) {
      const res = await create({ ...ALPHA, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(["unknown_field", "server_owned_field"]).toContain(res.body.error.code);
    }
    for (const extra of [{ decidedBy: "agent" }, { decidedAt: "2020-01-01T00:00:00.000Z" }, { id: "x" }, { by: "agent" }]) {
      const res = await create({ ...ALPHA, rights: { ...RIGHTS, ...extra } });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(["unknown_field", "server_owned_field"]).toContain(res.body.error.code);
    }
    for (const missing of ["id", "title", "rights"] as const) {
      const { [missing]: omitted, ...rest } = ALPHA;
      void omitted;
      expect([(await create(rest)).status, (await create(rest)).body.error.code], missing).toEqual([400, "missing_field"]);
    }
    for (const missing of ["basis", "credits", "use"] as const) {
      const { [missing]: omitted, ...rest } = RIGHTS;
      void omitted;
      expect((await create({ ...ALPHA, rights: rest })).body.error.code, missing).toBe("missing_field");
    }
    expect((await create(ALPHA, { human: true, contentType: "text/plain" })).status).toBe(415);
    expect((await list()).body.collections).toEqual([]);
  });
});

describe("reading collections", () => {
  it("lists them with their media, and reads one", async () => {
    await library();
    await create(ALPHA);
    await create(BETA);
    await add("alpha", { mediaId: SEQUEL });
    await add("alpha", { mediaId: FILM });
    const all = await list();
    expect(all.status).toBe(200);
    expect(all.body.collections.map((c: { id: string; mediaIds: string[] }) => [c.id, c.mediaIds])).toEqual([["alpha", [SEQUEL, FILM]], ["beta", []]]);
    const alpha = await get("alpha");
    expect(alpha.status).toBe(200);
    expect(alpha.body.collection.mediaIds).toEqual([SEQUEL, FILM]);
    expect(alpha.body.collection.rights).toMatchObject({ basis: "open-licence", licence: "CC BY 4.0", use: "publishable" });
    expect((await get("beta")).body.collection.rights).toMatchObject({ basis: "third-party-exception", licence: null, use: "internal-only", note: "Terms forbid publishing" });
    for (const res of [all, alpha]) expect(res.text).not.toContain(workdir);
  });

  it("answers an empty list before any collection exists", async () => {
    expect((await list()).body).toEqual({ collections: [] });
  });

  it("refuses an unknown collection and an id that could never exist", async () => {
    const unknown = await get("nowhere");
    expect([unknown.status, unknown.body.error.code]).toEqual([404, "collection_not_found"]);
    for (const bad of ["Alpha", "a--b", "..", "a".repeat(65)]) {
      const res = await get(bad);
      expect([res.status, res.body.error.code], bad).toEqual([400, "invalid_id"]);
    }
  });
});

describe("putting media in a collection", () => {
  it("records the collection on the media, whose rights become the collection's", async () => {
    await library();
    await create(ALPHA);
    const res = await add("alpha", { mediaId: FILM });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "added", mediaId: FILM, collection: { id: "alpha" } });
    expect(Date.parse(res.body.collection.at)).toBeGreaterThan(Date.now() - 60_000);
    expect(res.text).not.toContain(workdir);
    const record = JSON.parse(await readFile(path.join(dataDir, "video-media", "objects", FILM, "record.json"), "utf-8"));
    expect(record).toMatchObject({
      version: 2,
      collection: res.body.collection,
      provenance: { origin: { kind: "local-file" }, rights: { status: "usable", basis: "open-licence", licence: "CC BY 4.0", attribution: null, decidedBy: "person" } },
    });
    // Sound alone is an imported file too.
    expect((await add("alpha", { mediaId: SOUND })).status).toBe(200);
  });

  it("is repeatable for the same collection, and the media API shows the collection's basis", async () => {
    await library();
    await create(ALPHA);
    const first = await add("alpha", { mediaId: FILM });
    const again = await add("alpha", { mediaId: FILM });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ status: "existing", mediaId: FILM, collection: first.body.collection });
    const mediaRoute = (await import("@/app/api/video/media/[id]/route")) as unknown as Module;
    const shown = await call(mediaRoute.GET, `/api/video/media/${FILM}`, { human: true }, FILM);
    expect(shown.body.provenance.rights).toMatchObject({ basis: "open-licence", decidedBy: "person" });
  });

  it("refuses a media another collection holds, naming that collection", async () => {
    await library();
    await create(ALPHA);
    await create(BETA);
    await add("alpha", { mediaId: FILM });
    const res = await add("beta", { mediaId: FILM });
    expect([res.status, res.body.error.code, res.body.error.collectionId]).toEqual([409, "media_in_other_collection", "alpha"]);
    expect((await get("beta")).body.collection.mediaIds).toEqual([]);
  });

  it("tells a media an unfinished assignment reserved apart from one another collection holds", async () => {
    await library();
    await create(ALPHA);
    await create(BETA);
    // A crash after the claim and before the record's rewrite leaves only the claim.
    await writeFile(path.join(dataDir, "video-media", "objects", FILM, "collection-claim.json"), JSON.stringify({ collection: "alpha", at: "2026-12-17T10:00:00.000Z" }));
    const res = await add("beta", { mediaId: FILM });
    expect([res.status, res.body.error.code, res.body.error.collectionId]).toEqual([409, "media_reserved", "alpha"]);
    const repeated = await add("alpha", { mediaId: FILM });
    expect([repeated.status, repeated.body.status]).toEqual([200, "added"]);
  });

  it("refuses generated media, an unknown media and an unknown collection", async () => {
    await library();
    await create(ALPHA);
    const generated = await add("alpha", { mediaId: GENERATED });
    expect([generated.status, generated.body.error.code]).toEqual([422, "not_importable_media"]);
    const missing = await add("alpha", { mediaId: MISSING });
    expect([missing.status, missing.body.error.code]).toEqual([404, "media_not_found"]);
    const nowhere = await add("nowhere", { mediaId: FILM });
    expect([nowhere.status, nowhere.body.error.code]).toEqual([404, "collection_not_found"]);
    expect((await get("alpha")).body.collection.mediaIds).toEqual([]);
  });

  it("refuses a malformed request", async () => {
    await library();
    await create(ALPHA);
    for (const body of [{ mediaId: "../objects" }, { mediaId: FILM.toUpperCase() }, { mediaId: 5 }, { mediaId: null }]) {
      const res = await add("alpha", body);
      expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual([400, "invalid_media_id"]);
    }
    expect((await add("alpha", {})).body.error.code).toBe("missing_field");
    expect((await add("alpha", { mediaId: FILM, collection: "beta" })).body.error.code).toBe("unknown_field");
    expect((await add("alpha", { mediaId: FILM, by: "agent" })).body.error.code).toBe("server_owned_field");
    expect((await add("alpha", { mediaId: FILM }, { human: true, contentType: "text/plain" })).status).toBe(415);
    expect((await add("Alpha", { mediaId: FILM })).body.error.code).toBe("invalid_id");
  });

  it("lets exactly one of two collections win a media asked for at the same time", async () => {
    await library();
    await create(ALPHA);
    await create(BETA);
    const [a, b] = await Promise.all([add("alpha", { mediaId: SEQUEL }), add("beta", { mediaId: SEQUEL })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? "alpha" : "beta";
    expect((await get(winner)).body.collection.mediaIds).toEqual([SEQUEL]);
    expect((await get(winner === "alpha" ? "beta" : "alpha")).body.collection.mediaIds).toEqual([]);
  });
});

describe("authority", () => {
  it("serves a paired browser the same as the human key", async () => {
    await library();
    const cookie = await pairedCookie();
    const as = { cookie, studioHeader: true, fetchSite: "same-origin" };
    expect((await create(ALPHA, as)).status).toBe(201);
    expect((await add("alpha", { mediaId: FILM }, as)).status).toBe(200);
    expect((await list(as)).body.collections[0].mediaIds).toEqual([FILM]);
    expect((await get("alpha", as)).status).toBe(200);
  });

  it("refuses callers without a credential", async () => {
    await library();
    await create(ALPHA);
    expect((await list({})).status).toBe(401);
    expect((await create(BETA, {})).status).toBe(401);
    expect((await get("alpha", {})).status).toBe(401);
    expect((await add("alpha", { mediaId: FILM }, {})).status).toBe(401);
    expect((await list()).body.collections.map((c: { id: string }) => c.id)).toEqual(["alpha"]);
  });

  it("refuses agents, whatever production their token is for", async () => {
    await library();
    await create(ALPHA);
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const token = apiContext().authority.mintRunToken("prod-footage", "run-x");
    expect((await list({ token })).status).toBe(403);
    expect((await create(BETA, { token })).status).toBe(403);
    expect((await get("alpha", { token })).status).toBe(403);
    expect((await add("alpha", { mediaId: FILM }, { token })).status).toBe(403);
    expect((await get("alpha")).body.collection.mediaIds).toEqual([]);
    expect((await list()).body.collections.map((c: { id: string }) => c.id)).toEqual(["alpha"]);
  });
});

describe("logs", () => {
  it("name collections and media by id, never by title, credit or note", async () => {
    await library();
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await create({ id: "gamma", title: "Secret title", rights: { ...RIGHTS, credits: ["Secret credit"], note: "Secret note" } });
    await add("gamma", { mediaId: FILM });
    await add("gamma", { mediaId: FILM });
    const lines = info.mock.calls.filter(([event]) => String(event).startsWith("[video library]"));
    expect(lines).toEqual([
      ["[video library] collection_created", { collectionId: "gamma" }],
      ["[video library] media_collected", { collectionId: "gamma", mediaId: FILM }],
    ]);
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/Secret|CC BY/);
  });
});
