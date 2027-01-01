/**
 * The Thumbnail Library through its real routes (#609): a person's only, what
 * they put right and prefer, asking, templates, and what a brand wants of its
 * thumbnails.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PUT as PUT_BRAND } from "@/app/api/brands/[id]/route";
import { createBrand, getBrandById } from "@/lib/brand";
import { pickBrandThumbnails, withPattern } from "@/lib/brand-thumbnails";
import { wantedOf } from "@/lib/video/thumbnails/address";
import { answerWith } from "@/lib/video/thumbnails/api";
import { ask, type Answer } from "@/lib/video/thumbnails/ask";
import { begun, edited, keepInViewing, momentName, viewing, viewingId } from "@/lib/video/thumbnails/inside/viewings";
import { Learner } from "@/lib/video/thumbnails/learn";
import { checkPicture } from "@/lib/video/thumbnails/local";
import { combinedWith, matching, NO_FILTER, ranked, waysOf } from "@/lib/video/thumbnails/search";
import { all, change } from "@/lib/video/thumbnails/store";
import type { Pattern, Source, ThumbnailLibraryView } from "@/lib/video/thumbnails/types";
import { effortOf, outcomeOf, pictureOf } from "@/lib/video/studio/thumbnails";
import { address, claudeStandIn, drawn, wordsOf, youtubeStandIn, type ClaudeStandIn, type YouTubeStandIn } from "./helpers/thumbnail-stand-ins";
import { STUDIO_ORIGIN } from "./helpers/studio-routes";

type Handler = (request: Request, context?: { params: Promise<{ id: string }> }) => Promise<Response>;
const load = {
  library: () => import("@/app/api/video/thumbnails/route"),
  sources: () => import("@/app/api/video/thumbnails/sources/route"),
  source: () => import("@/app/api/video/thumbnails/sources/[id]/route"),
  pictures: () => import("@/app/api/video/thumbnails/pictures/route"),
  picture: () => import("@/app/api/video/thumbnails/pictures/[id]/route"),
  reference: () => import("@/app/api/video/thumbnails/references/[id]/route"),
  pattern: () => import("@/app/api/video/thumbnails/patterns/[id]/route"),
  lesson: () => import("@/app/api/video/thumbnails/lessons/[id]/route"),
  moment: () => import("@/app/api/video/thumbnails/moments/[id]/route"),
  ask: () => import("@/app/api/video/thumbnails/ask/route"),
} as const;

let workdir: string;
let before: string;
let youtube: YouTubeStandIn;
let claude: ClaudeStandIn;
let learner: Learner;

async function call<T = Record<string, unknown>>(route: keyof typeof load, method: string, { id = "", body, raw, query = "", headers = {} }: { id?: string; body?: unknown; raw?: Buffer; query?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; body: T; response: Response }> {
  const handler = ((await load[route]()) as unknown as Record<string, Handler>)[method];
  const sent = { host: "127.0.0.1:3000", "sec-fetch-site": "same-origin", "x-creatorbrio-request": "studio", ...(method === "GET" ? {} : { origin: STUDIO_ORIGIN }), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers };
  const response = await handler(new Request(`${STUDIO_ORIGIN}/api/video/thumbnails/x${query}`, { method, headers: sent, body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: response.status, body: (response.headers.get("content-type")?.includes("json") ? await response.clone().json() : null) as T, response };
}
const library = async () => (await call<ThumbnailLibraryView>("library", "GET")).body;
const learn = async (body: unknown) => {
  const { status, body: said } = await call<{ source: Source }>("sources", "POST", { body });
  expect(status).toBe(202);
  await learner.idle();
  return (await library()).sources.find((s) => s.id === said.source.id)!;
};

beforeAll(async () => {
  before = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-thumbnails-api-")));
  process.chdir(workdir);
  vi.stubEnv("YOUTUBE_API_KEY", "");
  vi.spyOn(console, "info").mockImplementation(() => {});
  youtube = await youtubeStandIn((name, value) => vi.stubEnv(name, value));
});
beforeEach(async () => {
  await rm(path.join(workdir, "data"), { recursive: true, force: true });
  claude = claudeStandIn();
  learner = (globalThis as { __creatorbrioThumbnails?: Learner }).__creatorbrioThumbnails = new Learner({ caller: claude.call });
  answerWith(claude.call);
});
// Nothing is left learning when the next test takes the data away.
afterEach(async () => {
  await learner.idle();
});
afterAll(async () => {
  answerWith(null);
  delete (globalThis as { __creatorbrioThumbnails?: Learner }).__creatorbrioThumbnails;
  await youtube.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.chdir(before);
  await rm(workdir, { recursive: true, force: true });
});

describe("who may use it", () => {
  it("is the person on this app's own page, for every route", async () => {
    const routes: [keyof typeof load, string][] = [["library", "GET"], ["sources", "GET"], ["sources", "POST"], ["source", "POST"], ["source", "DELETE"], ["pictures", "POST"], ["picture", "GET"], ["reference", "PUT"], ["reference", "POST"], ["reference", "DELETE"], ["pattern", "PUT"], ["pattern", "POST"], ["pattern", "DELETE"], ["lesson", "PUT"], ["lesson", "DELETE"], ["moment", "GET"], ["ask", "POST"]];
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const agent = { authorization: `Bearer ${apiContext().authority.mintRunToken("prod-any", "run-any")}` };
    for (const [route, method] of routes) {
      expect((await call(route, method, { id: "ref-00000000-0000-0000-0000-000000000000", body: method === "GET" ? undefined : {}, headers: agent })).status, `${method} ${route} by an agent`).toBe(403);
      for (const headers of [{ "sec-fetch-site": "cross-site" }, { "x-creatorbrio-request": "" }, { authorization: "Bearer not-a-run" }, { host: "evil.example" }] as Record<string, string>[]) {
        const { status } = await call(route, method, { id: "ref-00000000-0000-0000-0000-000000000000", body: method === "GET" ? undefined : {}, headers });
        if ((route === "picture" || route === "moment") && "x-creatorbrio-request" in headers) continue;
        expect([401, 403], `${method} ${route} ${JSON.stringify(headers)}`).toContain(status);
      }
    }
  });
});

describe("what to learn from", () => {
  it("is understood before anything is sent", () => {
    expect(wantedOf(" ")).toBeNull();
    expect(wantedOf(`${address(1)}\n${address(2)}, https://youtu.be/video000003?t=4`)).toMatchObject({ kind: "videos", addresses: { length: 3 } });
    expect(wantedOf("https://www.youtube.com/@some.channel/videos")).toEqual({ kind: "channels", addresses: ["https://www.youtube.com/@some.channel/videos"] });
    expect(wantedOf("Business documentaries like https://www.youtube.com/@some")).toEqual({ kind: "research" });
    expect(wantedOf("https://example.com/picture.jpg")).toEqual({ kind: "unknown", address: "https://example.com/picture.jpg" });
    expect(wantedOf(`${address(1)} https://www.youtube.com/@some`)).toMatchObject({ kind: "unknown" });
  });

  it.each([
    [{ kind: "videos", addresses: ["https://example.com/watch?v=video000001"] }, 422, "not_an_address"],
    [{ kind: "videos", addresses: [] }, 400, "invalid_field"],
    [{ kind: "channel", request: "https://www.youtube.com/watch?v=video000001" }, 422, "no_channel"],
    [{ kind: "folder", request: "/nowhere/at/all" }, 422, "not_found"],
    [{ kind: "folder", request: "relative/folder" }, 422, "not_found"],
    [{ kind: "research", request: " " }, 400, "invalid_field"],
    [{ kind: "research", request: "x", limit: 10_000 }, 400, "invalid_field"],
    [{ kind: "pictures", references: ["ref-unknown"] }, 400, "invalid_field"],
    [{ kind: "everything" }, 400, "invalid_field"],
    [{ kind: "research", request: "x", status: "done" }, 400, "unknown_field"],
  ])("refuses %j with a reason", async (body, status, code) => {
    const answer = await call<{ error: { code: string; message: string } }>("sources", "POST", { body });
    expect([answer.status, answer.body.error.code]).toEqual([status, code]);
    expect((await library()).sources).toEqual([]);
  });

  it("never sends back a place on this computer, and refuses the app's own data", async () => {
    const folder = path.join(workdir, "private place");
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "one.jpg"), await drawn(1));
    const source = await learn({ kind: "folder", request: folder });
    expect(source).toMatchObject({ name: "private place", request: "", found: 1 });
    expect(JSON.stringify(await library())).not.toContain(workdir);
    const own = await call<{ error: { code: string } }>("sources", "POST", { body: { kind: "folder", request: path.join(workdir, "data") } });
    expect(own.body.error.code).toBe("inside_data_directory");
  });

  it("takes pictures from the page, keeps each once without what a camera wrote into it, and shows it", async () => {
    const withPlace = await sharp(await drawn(3)).withExif({ IFD0: { ImageDescription: "at home" } }).jpeg().toBuffer();
    const add = () => call<{ referenceId: string }>("pictures", "POST", { raw: withPlace, query: "?name=mine.jpg", headers: { "content-type": "image/jpeg" } });
    const { referenceId } = (await add()).body;
    expect((await add()).body.referenceId).toBe(referenceId);
    expect(await learn({ kind: "pictures", references: [referenceId] })).toMatchObject({ name: "mine.jpg", found: 1, studied: 1 });
    const shown = await call("picture", "GET", { id: referenceId, headers: { "x-creatorbrio-request": "", "sec-fetch-dest": "image" } });
    expect([shown.status, shown.response.headers.get("content-type")]).toEqual([200, "image/jpeg"]);
    expect((await sharp(Buffer.from(await shown.response.arrayBuffer())).metadata()).exif).toBeUndefined();
    expect((await call("picture", "GET", { id: "../../brands" })).status).toBe(404);
    expect((await call<{ error: { code: string } }>("pictures", "POST", { raw: Buffer.from("no"), headers: { "content-type": "image/jpeg" } })).body.error.code).toBe("not_a_picture");
  });

  it("opens only the kinds of picture the page offers, whatever one calls itself, and TIFF only from a folder", async () => {
    const markup = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#c33"/></svg>');
    const tiff = await sharp(await drawn(4)).tiff().toBuffer();
    const add = async (raw: Buffer) => (await call<{ error?: { code: string } }>("pictures", "POST", { raw, headers: { "content-type": "image/jpeg" } })).body.error?.code ?? "taken";
    expect([await add(markup), await add(tiff)]).toEqual(["not_a_picture", "not_a_picture"]);
    for (const [n, kind] of (["png", "webp", "gif", "avif"] as const).entries()) expect(await add(await sharp(await drawn(5 + n)).toFormat(kind).toBuffer())).toBe("taken");
    await expect(checkPicture(markup)).rejects.toThrow("not a JPEG");
    await expect(checkPicture(tiff)).resolves.toBe(tiff);
  });

  it("forgets a collection and keeps what was learned from it", async () => {
    const { id } = await learn({ kind: "videos", addresses: [address(1), address(2)] });
    expect((await call("source", "DELETE", { id })).status).toBe(200);
    const now = await library();
    expect([now.sources.length, now.references.length, now.patterns.length]).toEqual([0, 2, 2]);
    // One of them can still be studied again, though what it came with is gone.
    expect((await call("reference", "POST", { id: now.references[0].id, body: {} })).status).toBe(202);
    await learner.idle();
  });
});

describe("what the person makes of it", () => {
  const four = async () => {
    await learn({ kind: "videos", addresses: [1, 2, 3, 4].map(address) });
    return library();
  };

  it("puts an interpretation right, for every reference that shares it", async () => {
    youtube.looksLike.set(2, 1);
    const { references, patterns } = await four();
    youtube.looksLike.clear();
    const twin = references.find((r) => r.sameAs)!;
    expect(twin.study).not.toBeNull();
    expect((await call("reference", "PUT", { id: twin.id, body: { verdict: "kept", note: "Bold", study: { idea: "A better reading" }, patterns: [patterns[0].id] } })).status).toBe(200);
    const now = (await library()).references;
    const [first, second] = [now.find((r) => r.id === twin.sameAs)!, now.find((r) => r.id === twin.id)!];
    expect([first.study!.idea, second.study!.idea]).toEqual(["A better reading", "A better reading"]);
    expect(first).toMatchObject({ verdict: null, note: "", corrected: ["idea", "patterns"], patterns: [patterns[0].id] });
    expect(second).toMatchObject({ verdict: "kept", note: "Bold" });
    expect((await call("reference", "PUT", { id: twin.id, body: { patterns: ["pat-unknown"] } })).status).toBe(400);
    expect((await call("reference", "PUT", { id: twin.id, body: { look: {} } })).status).toBe(400);
  });

  it("joins two patterns, with their examples and what brands think of them", async () => {
    const { patterns: [a, b] } = await four();
    const brand = await createBrand({ name: "A Channel" });
    await call("pattern", "PUT", { id: a.id, body: { brand: { brandId: brand.id, as: "prefer" } } });
    expect((await getBrandById(brand.id))!.thumbnails).toEqual({ prefer: [{ id: a.id, name: a.name }] });
    expect((await call("pattern", "POST", { id: a.id, body: { action: "merge", into: b.id } })).status).toBe(200);
    const now = await library();
    expect(now.patterns.map((p) => p.id)).toEqual([b.id]);
    expect(now.references.every((r) => r.patterns.join() === b.id)).toBe(true);
    expect((await getBrandById(brand.id))!.thumbnails).toEqual({ prefer: [{ id: b.id, name: b.name }] });
    await call("pattern", "PUT", { id: b.id, body: { brand: { brandId: brand.id, as: null } } });
    expect((await getBrandById(brand.id))!.thumbnails).toBeUndefined();
  });

  it("changes what a brand prefers and leaves the rest of its thumbnail settings", async () => {
    const { patterns: [a, b] } = await four();
    const rest = { direction: "Calm and plain.", kept: ["No arrows."], automatic: true as const };
    const { id } = await createBrand({ name: "A Channel", thumbnails: rest });
    const its = async () => (await getBrandById(id))!.thumbnails;
    const set = (pattern: Pattern, as: string | null) => call("pattern", "PUT", { id: pattern.id, body: { brand: { brandId: id, as } } });
    const named = (p: Pattern) => [{ id: p.id, name: p.name }];
    await set(a, "prefer");
    expect(await its()).toEqual({ ...rest, prefer: named(a) });
    await set(a, "avoid");
    expect(await its()).toEqual({ ...rest, avoid: named(a) });
    expect((await call("pattern", "POST", { id: a.id, body: { action: "merge", into: b.id } })).status).toBe(200);
    expect(await its()).toEqual({ ...rest, avoid: named(b) });
    await set(b, null);
    expect(await its()).toEqual(rest);
  });

  it("refuses one pattern too many for a brand, which could not be saved any more", async () => {
    const { patterns: [a, b] } = await four();
    const full = Array.from({ length: 60 }, (_, i) => ({ id: `pat-${i}`, name: `Pattern ${i}` }));
    const { id } = await createBrand({ name: "A Channel", thumbnails: { prefer: full } });
    const prefer = (pattern: Pattern, as: string | null) => call<{ error: { message: string } }>("pattern", "PUT", { id: pattern.id, body: { name: "Changed", brand: { brandId: id, as } } });
    const refused = await prefer(a, "prefer");
    expect([refused.status, refused.body.error.message]).toEqual([409, "A brand can prefer at most 60 patterns. Take one away first."]);
    expect((await library()).patterns[0].name).toBe(a.name);
    expect((await prefer(b, "avoid")).status).toBe(200);
    const { thumbnails } = (await getBrandById(id))!;
    expect(pickBrandThumbnails({ thumbnails })).toEqual({ ok: true, thumbnails: { prefer: full, avoid: [{ id: b.id, name: "Changed" }] } });
  });

  it("keeps the person's own words when a pattern is written up", async () => {
    await learn({ kind: "videos", addresses: [address(1)] });
    const [idea] = (await library()).patterns;
    expect(idea.make).toBe("");
    await call("pattern", "PUT", { id: idea.id, body: { why: "Because I say so.", preference: "preferred" } });
    expect((await call("pattern", "POST", { id: idea.id, body: { action: "write" } })).status).toBe(200);
    expect((await library()).patterns[0]).toMatchObject({ why: "Because I say so.", make: "Choose one thing.", preference: "preferred" });
  });

  it("answers a question only with what the library holds, and tells Claude whom it is for", async () => {
    const { patterns, references } = await four();
    const brand = await createBrand({ name: "A Channel" });
    await call("pattern", "PUT", { id: patterns[1].id, body: { brand: { brandId: brand.id, as: "avoid" } } });
    const { body } = await call<{ answer: Answer }>("ask", "POST", { body: { request: "very little text", brandId: brand.id } });
    expect(body.answer).toEqual({ patterns: [{ id: patterns[0].id, why: "It fits." }], references: [{ id: references[0].id, why: "It shows it." }], lessons: [], note: "" });
    const told = wordsOf(claude.calls.at(-1)!.call);
    expect(told).toContain("THE CHANNEL IT IS FOR: A Channel");
    expect(told).toContain(`Avoids: ${patterns[1].name}`);
    expect(claude.calls.at(-1)!.call.content.every((c) => c.type === "text")).toBe(true);
    await call("pattern", "PUT", { id: patterns[0].id, body: { preference: "avoided" } });
    expect((await call<{ answer: Answer }>("ask", "POST", { body: { request: "very little text" } })).body.answer.patterns).toEqual([]);
  });

  it("asks nothing of Claude about an empty library", async () => {
    expect((await call<{ answer: Answer }>("ask", "POST", { body: { request: "anything" } })).body.answer.note).toContain("Nothing has been studied");
    expect(claude.calls).toEqual([]);
  });
});

describe("a large library", () => {
  it("is asked about in one call of bounded size that still holds some of every pattern", async () => {
    await learn({ kind: "videos", addresses: [address(1), address(2)] });
    const [one] = await all("references");
    const pattern = (await all("patterns"))[0];
    const patterns: Pattern[] = Array.from({ length: 100 }, (_, i) => ({ ...pattern, id: `p${i}` }));
    const many = Array.from({ length: 3_000 }, (_, i) => ({ ...one, id: `r${i}`, patterns: [`p${i % 100}`] }));
    await ask("something", many, patterns, null, claude.call, new AbortController().signal, () => undefined);
    const lines = wordsOf(claude.calls.at(-1)!.call).split("\n").filter((l) => /^R\d+\. /.test(l));
    expect(lines.length).toBeGreaterThan(200);
    expect(lines.length).toBeLessThanOrEqual(400);
    for (let i = 1; i <= 100; i++) expect(lines.some((l) => l.endsWith(`(P${i})`))).toBe(true);
  });

  it("is filtered and searched in the page at once", async () => {
    await learn({ kind: "videos", addresses: [address(1), address(2)] });
    const [one] = await all("references");
    const many = Array.from({ length: 5_000 }, (_, i) => ({ ...one, id: `r${i}`, title: i === 4_321 ? "The collapse of an airline" : `Title ${i}`, study: { ...one.study!, people: i % 3, text: { words: i % 5, role: "label" as const } } }));
    const began = performance.now();
    expect(matching(many, new Map(), { ...NO_FILTER, query: "airline collaps" }).map((r) => r.id)).toEqual(["r4321"]);
    expect(matching(many, new Map(), { ...NO_FILTER, people: "none", text: "none" })).toHaveLength(334);
    expect(performance.now() - began).toBeLessThan(2_000);
    expect(ranked(["a red door", "a blue door"], (x) => x, "blue door")[0]).toBe("a blue door");
  });
});

it("says how a pattern is staged and what it is combined with, more than once", async () => {
  await learn({ kind: "videos", addresses: [address(1), address(2)] });
  const [one] = await all("references");
  const shown = [["a", "split"], ["a", "split"], ["b", "several"]].map(([other, composition]) => ({ ...one, patterns: ["p", other], study: { ...one.study!, composition: composition as "split" } }));
  expect(waysOf(shown)).toEqual([{ composition: "split", count: 2 }, { composition: "several", count: 1 }]);
  expect(combinedWith("p", shown)).toEqual([{ patternId: "a", count: 2 }]);
});

describe("what a brand wants of its thumbnails", () => {
  const put = (id: string, body: unknown) => PUT_BRAND(new Request(`${STUDIO_ORIGIN}/api/brands/${id}`, { method: "PUT", headers: { host: "127.0.0.1:3000", "content-type": "application/json", origin: STUDIO_ORIGIN }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

  it("is stored with the brand, left alone by a save that does not name it, and removed when emptied", async () => {
    const { id } = await createBrand({ name: "A Channel" });
    expect((await put(id, { thumbnails: { direction: " One face. ", prefer: [{ id: "pat-1", name: "Two rivals" }], avoid: [] } })).status).toBe(200);
    const wanted = { direction: "One face.", prefer: [{ id: "pat-1", name: "Two rivals" }] };
    expect((await getBrandById(id))!.thumbnails).toEqual(wanted);
    await put(id, { name: "Renamed" });
    expect((await getBrandById(id))!.thumbnails).toEqual(wanted);
    await put(id, { thumbnails: { direction: "", prefer: [], avoid: [] } });
    expect((await getBrandById(id))!.thumbnails).toBeUndefined();
  });

  it("refuses what it cannot mean, and changes nothing", async () => {
    const pattern = { id: "pat-1", name: "Two rivals" };
    for (const thumbnails of ["dark", { style: "dark" }, { direction: 4 }, { direction: "x".repeat(1_001) }, { prefer: [{ id: "pat-1" }] }, { prefer: [{ ...pattern, id: "a b" }] }, { prefer: [pattern], avoid: [pattern] }]) expect(pickBrandThumbnails({ thumbnails })).toMatchObject({ ok: false });
    expect(withPattern({ prefer: [pattern] }, pattern, "avoid")).toEqual({ direction: "", prefer: [], avoid: [pattern] });
  });
});

it("says of a collection what it gave, and nothing it did not", async () => {
  await learn({ kind: "videos", addresses: [address(1), address(2), address(3)] });
  const [source] = (await library()).sources;
  expect(outcomeOf(source)).toBe("3 references · 2 new ideas and patterns");
  await change("sources", (items) => void Object.assign(items[0], { newPatterns: 0, known: 2, leftOut: [{ what: "a", why: "b" }] }));
  expect(outcomeOf((await library()).sources[0])).toBe("3 references · 2 known already · 1 left out");
  expect(effortOf(source)).toMatch(/Nothing was billed\.$/);
  const odd = { ...source, unstudied: 2, usage: { ...source.usage, outside: 1 } };
  expect(outcomeOf(odd)).toBe("3 references · 2 new ideas and patterns · 2 could not be studied");
  expect(effortOf(odd)).toMatch(/One was stopped because it did not run on your plan alone, which may have cost a little\.$/);
});

describe("what a video taught (#613)", () => {
  const VIEWED = viewingId("a file");
  const seed = async (known: string | null = null) => {
    const moment = await sharp({ create: { width: 360, height: 640, channels: 3, background: "#203040" } }).composite([{ input: await drawn(8, { width: 320, height: 180 }), left: 20, top: 100 }]).jpeg().toBuffer();
    await begun(VIEWED, { name: "lesson.mp4", videoId: null, durationUs: 9e6 });
    await keepInViewing(VIEWED, "1", await drawn(8, { width: 200, height: 112 }));
    await keepInViewing(VIEWED, momentName(2e6), moment);
    await edited(VIEWED, (v) => Object.assign(v, {
      heard: "speech", said: [], complete: true,
      examples: [{ n: 1, what: "Coloured blocks", as: "example", set: null, atUs: 2e6, fromUs: 2e6, untilUs: 3e6, box: [10, 10, 60, 20], covered: "", sure: false, title: null, channel: null, says: "", known }],
      lessons: [{ n: 1, text: "Show one thing.", basis: "claimed", performance: false, applies: "", atUs: 2e6, examples: [1], patterns: [], technique: "" }],
    }));
    const { id } = await learner.start({ kind: "video_file", name: "lesson.mp4", request: "", viewing: VIEWED, limit: 9 });
    await learner.idle();
    return id;
  };

  it("is put right, removed, and asked about again without coming back", async () => {
    const id = await seed();
    const { references, lessons } = await library();
    expect(lessons).toMatchObject([{ text: "Show one thing.", examples: [{ referenceId: references[0].id }] }]);
    expect(lessons[0]).not.toHaveProperty("unplaced");
    expect((await call("lesson", "PUT", { id: lessons[0].id, body: { text: "Show one thing only.", applies: "Shorts" } })).status).toBe(200);
    expect((await call("lesson", "PUT", { id: lessons[0].id, body: { text: "" } })).status).toBe(400);
    expect((await call("lesson", "PUT", { id: lessons[0].id, body: { basis: "seen" } })).status).toBe(400);
    expect((await call("lesson", "PUT", { id: lessons[0].id, body: { patterns: ["pat-none"] } })).status).toBe(400);
    expect((await library()).lessons[0]).toMatchObject({ text: "Show one thing only.", applies: "Shorts", corrected: ["text", "applies"] });
    // Asked again, the person's words stay.
    expect((await call("source", "POST", { id, body: { action: "ask", wish: "Everything" } })).status).toBe(200);
    await learner.idle();
    expect((await library()).lessons).toMatchObject([{ text: "Show one thing only." }]);
    expect((await call("lesson", "DELETE", { id: lessons[0].id })).status).toBe(200);
    await call("source", "POST", { id, body: { action: "ask", wish: "Everything" } });
    await learner.idle();
    expect((await library()).lessons).toEqual([]);
    expect((await call("lesson", "DELETE", { id: lessons[0].id })).status).toBe(404);
  });

  it.each([["reference", "lesson"], ["lesson", "reference"]] as const)("forgets what is kept of a video whose collection went first, with the last thing learned from it: the %s, then the %s", async (first, last) => {
    const id = await seed();
    const { references, lessons } = await library();
    const ids = { reference: references[0].id, lesson: lessons[0].id };
    expect((await call("source", "DELETE", { id })).status).toBe(200);
    expect((await call(first, "DELETE", { id: ids[first] })).status).toBe(200);
    expect(await viewing(VIEWED)).not.toBeNull();
    expect((await call(last, "DELETE", { id: ids[last] })).status).toBe(200);
    expect(await viewing(VIEWED)).toBeNull();
  });

  it.each([["reference", "lesson"], ["lesson", "reference"]] as const)("forgets it too when one of the two was a thumbnail the library had and recognised in it: the %s, then the %s", async (first, last) => {
    const had = await learn({ kind: "videos", addresses: [address(8)] });
    const [published] = (await library()).references;
    const id = await seed(published.id);
    const { references, lessons } = await library();
    expect(references).toMatchObject([{ id: published.id, kind: "published", shown: [{ viewing: VIEWED, n: 1 }] }]);
    const ids = { reference: published.id, lesson: lessons[0].id };
    for (const source of [had.id, id]) expect((await call("source", "DELETE", { id: source })).status).toBe(200);
    expect((await call(first, "DELETE", { id: ids[first] })).status).toBe(200);
    expect(await viewing(VIEWED)).not.toBeNull();
    // Removed here, it does not come back as another one with a further question about the video.
    if (first === "reference") expect((await viewing(VIEWED))!.examples[0].dropped).toBe(true);
    expect((await call(last, "DELETE", { id: ids[last] })).status).toBe(200);
    expect(await viewing(VIEWED)).toBeNull();
    expect((await call("moment", "GET", { id: VIEWED, query: "?at=2000" })).status).toBe(404);
  });

  it("shows the moment, and cuts a thumbnail anew where the person says it ends", async () => {
    await seed();
    const [before] = (await library()).references;
    expect(before.shown![0].sure).toBe(false);
    const moment = await call("moment", "GET", { id: VIEWED, query: "?at=2000" });
    expect(moment.response.headers.get("content-type")).toBe("image/jpeg");
    for (const [id, query] of [[VIEWED, "?at=2001"], [VIEWED, ""], ["../../brands", "?at=2000"], ["viw-0", "?at=2000"]]) expect((await call("moment", "GET", { id, query })).status, id + query).toBe(404);
    const put = (showing: object) => call("reference", "PUT", { id: before.id, body: { showing: { viewing: VIEWED, n: 1, ...showing } } });
    for (const wrong of [{ box: [1, 2, 3] }, { as: "best" }, { sure: false }]) expect((await put(wrong)).status).toBe(400);
    expect((await put({ n: 5, sure: true })).status).toBe(404);
    const box = [(20 / 360) * 100, (100 / 640) * 100, (320 / 360) * 100, (180 / 640) * 100];
    expect((await put({ box, as: "after" })).status).toBe(200);
    const [after] = (await library()).references;
    expect(after.shown![0]).toMatchObject({ sure: true, as: "after", box });
    const picture = sharp(Buffer.from(await (await call("picture", "GET", { id: after.id })).response.arrayBuffer()));
    const { width, height } = await picture.metadata();
    expect(width! / height!).toBeCloseTo(16 / 9, 1);
    expect(after.look).not.toEqual(before.look);
    // The browser holds a picture for a day: the new cut has an address of its own, and one only a mark apart does not.
    expect(pictureOf(after)).not.toBe(pictureOf(before));
    expect(pictureOf({ ...after, verdict: "kept" } as typeof after)).toBe(pictureOf(after));
    // Removed by the person, another question does not bring it back.
    expect((await call("reference", "DELETE", { id: after.id })).status).toBe(200);
    expect((await library()).lessons[0].examples[0].referenceId).toBeNull();
    expect((await viewing(VIEWED))!.examples[0].dropped).toBe(true);
  });

  it("answers a question with lessons too, and refuses one about a video that was not looked inside", async () => {
    const id = await seed();
    claude.instead = (kind) => (kind === "ask" ? { techniques: [], references: [], lessons: [{ n: "L1", why: "It says so." }, { n: "L9", why: "None." }], note: "" } : undefined);
    const { body } = await call<{ answer: Answer }>("ask", "POST", { body: { request: "advice on simplicity" } });
    expect(body.answer.lessons).toEqual([{ id: (await library()).lessons[0].id, why: "It says so." }]);
    expect(wordsOf(claude.calls.at(-1)!.call)).toContain("L1. Show one thing. [a presenter's opinion]");
    const other = await learn({ kind: "videos", addresses: [address(1)] });
    expect((await call("source", "POST", { id: other.id, body: { action: "ask", wish: "More" } })).status).toBe(400);
    expect((await call("source", "POST", { id, body: { action: "ask", wish: "" } })).status).toBe(400);
  });
});
