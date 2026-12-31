/**
 * Public videos and researching a subject, through the real routes (#530): what
 * is made and where it says it was seen, what a stop, a restart, an overload and
 * a refusal leave, and what is never sent. Stand-ins answer for Claude, YouTube
 * and Gemini.
 */
import { mkdtemp, readdir, readFile, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MotionFailure, type MotionCall } from "@/lib/video/motion/assistant";
import { WatchFailure, type Watch } from "@/lib/video/motion/gemini";
import type { GraphicSummary, GraphicView, MotionJob, MonthUsage } from "@/lib/video/motion/library-types";
import type { ReferenceView } from "@/lib/video/motion/reference-types";
import type { ResearchView } from "@/lib/video/motion/research-types";
import { STARTERS } from "@/lib/video/motion/starters";
import { WebVideoFailure } from "@/lib/video/motion/youtube";
import { restartApi } from "./helpers/api-contexts";
import { STUDIO_ORIGIN } from "./helpers/studio-routes";
import { WEB_TECHNIQUE } from "./helpers/watch-stand-in";

type Handler = (request: Request, context?: { params: Promise<{ id: string }> }) => Promise<Response>;
const load = {
  references: () => import("@/app/api/video/motion/references/route"),
  reference: () => import("@/app/api/video/motion/references/[id]/route"),
  video: () => import("@/app/api/video/motion/references/[id]/video/route"),
  jobs: () => import("@/app/api/video/motion/jobs/route"),
  job: () => import("@/app/api/video/motion/jobs/[id]/route"),
  graphics: () => import("@/app/api/video/motion/graphics/route"),
  graphic: () => import("@/app/api/video/motion/graphics/[id]/route"),
  researches: () => import("@/app/api/video/motion/research/route"),
  research: () => import("@/app/api/video/motion/research/[id]/route"),
} as const;
type Failed = { error: { code: string; message: string } };
async function call<T>(route: keyof typeof load, method: string, { id = "", body, headers }: { id?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<{ status: number; body: T & Failed }> {
  const handler = ((await load[route]()) as unknown as Record<string, Handler>)[method];
  const sent = { host: "127.0.0.1:3000", "sec-fetch-site": "same-origin", "x-creatorbrio-request": "studio", ...(method === "GET" ? {} : { origin: STUDIO_ORIGIN }), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers };
  const response = await handler(new Request(`${STUDIO_ORIGIN}/api/video/motion/x`, { method, headers: sent, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: response.status, body: (await response.json()) as T & Failed };
}

const video = (n: number) => `video-id-${String(n).padStart(2, "0")}`;
const address = (n: number) => `https://www.youtube.com/watch?v=${video(n)}`;
const CHANNELS = ["North Essays", "North Essays", "North Essays", "South Films", "East Maps", "West Type", "Third Row", "Last Reel"];
const FOUND = CHANNELS.map((channel, i) => ({ url: address(i + 1), title: `As the search said ${i + 1}`, channel, channelWhy: "It is widely watched.", why: "It likely has maps." }));

const calls: MotionCall[] = [];
const watched: Watch[] = [];
const kindOf = (c: MotionCall) => (c.web ? "find" : c.input.startsWith("NOTES ON THE VIDEO") ? "sort" : c.input.includes("WHAT WAS SEEN") ? "choose" : /^(YOUR|ITS) DESIGN:/m.test(c.input) ? "look" : "design");
const made = (kind: string) => calls.filter((c) => kindOf(c) === kind);
const looks = () => watched.filter((w) => !w.stretch);
const studies = () => watched.filter((w) => w.stretch);
const DESIGN = structuredClone(STARTERS.find((s) => s.id === "starter-lower-third")!.design);
for (const input of DESIGN.inputs) if ("default" in input && typeof input.default === "string") input.default = "Sample words";

let answers: Record<"find" | "sort" | "choose" | "look" | "design", (c: MotionCall) => unknown>;
let watcher: (w: Watch) => unknown;
let known: (videoId: string) => { title: string; channel: string };
let designs = 0;

const jobsOf = async () => (await call<{ jobs: MotionJob[] }>("jobs", "GET")).body.jobs;
const queue = () => (globalThis as { __creatorbrioMotionJobs?: { idle(): Promise<void> } }).__creatorbrioMotionJobs!;
const settled = async () => {
  await queue().idle();
  return jobsOf();
};
const ask = (body: Record<string, unknown>) => call<{ job: MotionJob }>("jobs", "POST", { body: { instruction: "", ...body } });
const begin = async (body: Record<string, unknown> = {}) => (await ask({ kind: "research", instruction: "Film essays", count: 3, ...body })).body.job.researchId!;
const goOn = (researchId: string) => ask({ kind: "research", researchId, resume: true });
const read = async (id: string) => (await call<{ research: ResearchView }>("research", "GET", { id })).body.research;
const library = async () => (await call<{ graphics: GraphicSummary[]; usage: MonthUsage }>("graphics", "GET")).body;
const own = async () => (await library()).graphics.filter((g) => g.origin === "created");
const add = (to: string) => call<{ reference: ReferenceView; atUs: number | null }>("references", "POST", { body: { address: to } });

let workdir: string;
let originalCwd: string;
const fresh = async () => {
  const { MotionJobs } = await import("@/lib/video/motion/jobs");
  (globalThis as { __creatorbrioMotionJobs?: unknown }).__creatorbrioMotionJobs = new MotionJobs({
    caller: async (c) => {
      calls.push(c);
      // What is learned from a video is designed, and looked at, several in one call.
      const several = [...c.input.matchAll(/^===== GRAPHIC (\d+): /gm)].map((m) => Number(m[1]));
      if (several.length === 0) return answers[kindOf(c)](c);
      return { graphics: several.map((n) => (c.input.includes("ITS DESIGN:") ? { n, problems: [], edits: [] } : { n, ...(answers.design(c) as object) })) };
    },
    watcher: async (w) => {
      watched.push(w);
      w.sent?.();
      return watcher(w);
    },
    publicVideo: async (videoId) => ({ videoId, ...known(videoId), width: 200, height: 113, durationUs: null }),
    sheet: async () => Buffer.from("png"),
  });
};
beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-research-")));
  process.chdir(workdir);
  await symlink(path.join(originalCwd, "node_modules"), path.join(workdir, "node_modules"));
  vi.stubEnv("GEMINI_API_KEY", "stand-in-key-000000");
  // The route asks YouTube itself: here a stand-in for it.
  vi.stubGlobal("fetch", async (url: string) => {
    const id = /v%3D([\w-]{11})/.exec(String(url))?.[1] ?? "";
    if (id === video(90)) return new Response("Unauthorized", { status: 401 });
    if (id === video(91)) return new Response("Not Found", { status: 404 });
    return new Response(JSON.stringify({ title: known(id).title, author_name: known(id).channel, width: 200, height: 113 }));
  });
});
afterAll(async () => {
  await restartApi();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});
beforeEach(async () => {
  await rm(path.join(workdir, "data"), { recursive: true, force: true });
  calls.length = 0;
  watched.length = 0;
  designs = 0;
  known = (videoId) => ({ title: `Real title ${videoId.slice(-2)}`, channel: CHANNELS[Number(videoId.slice(-2)) - 1] ?? "A Channel" });
  watcher = (w) => (w.stretch ? { verdict: "graphic", why: "Rings.", technique: WEB_TECHNIQUE } : { found: [{ first: 20, last: 24, kind: "ring of labels", why: `labels round a ring in ${w.videoId}`, worth: 4 }, { first: 90, last: 93, kind: "map", why: "a route is drawn", worth: 5 }], length: 600 });
  answers = {
    find: () => ({ searched: true, videos: FOUND }),
    choose: () => ({ chosen: [{ id: "v1.1", same: ["v2.1", "v3.2"], kind: "route map", why: "Shows where a story goes." }, { id: "v1.2", same: ["v1.1"], kind: "ring", why: "Shows a cast." }, { id: "v2.1", same: [], kind: "the first again", why: "Shows a place." }] }),
    sort: (c) => ({ techniques: [...c.input.split("\n\n")[0].matchAll(/^(\d+)\. \[(\w+)[^\]]*\] ([^.\n]+)/gm)].map(([, n, area, name]) => ({ name, area, notes: [Number(n)], best: Number(n), for: "Shows a place.", worth: 3, have: "" })) }),
    look: () => ({ good: true }),
    design: () => ({ name: `Graphic ${++designs}`, description: "It appears low on the left.", category: "character", tags: ["label"], editorial: { purpose: "p", useWhen: "u", avoidWhen: "a", mood: ["calm"], energy: "calm" }, note: "Made.", design: structuredClone(DESIGN) }),
  };
  await fresh();
});

describe("a public video", () => {
  it("is named by its address, once, with the moment the address names", async () => {
    const first = await add(`${address(4)}&t=62s`);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ atUs: 62e6, reference: { name: "Real title 04", web: { videoId: video(4), channel: "South Films" }, durationUs: null } });
    const again = await add(`https://youtu.be/${video(4)}`);
    expect(again).toMatchObject({ status: 200, body: { atUs: null, reference: { id: first.body.reference.id } } });
    expect(watched).toHaveLength(0);
  });

  it("that is private, gone or no address is told as that, and nothing is kept or asked", async () => {
    expect(await add(address(90))).toMatchObject({ status: 422, body: { error: { code: "video_not_public" } } });
    expect(await add(address(91))).toMatchObject({ status: 422, body: { error: { code: "video_not_found" } } });
    expect(await add("https://example.com/watch?v=abcdefghijk")).toMatchObject({ status: 400, body: { error: { code: "not_an_address" } } });
    expect((await call<{ references: unknown[] }>("references", "GET")).body.references).toEqual([]);
    expect(watched).toHaveLength(0);
  });

  it("yields its best graphics, for every brand, each naming the address and the time", async () => {
    const { id } = (await add(address(4))).body.reference;
    expect((await ask({ kind: "search", referenceId: id, count: 2 })).status).toBe(202);
    const [job] = await settled();
    expect(job).toMatchObject({ status: "done", web: true, note: "2 techniques: 2 are ready to use." });
    const graphics = await own();
    expect(graphics).toHaveLength(2);
    for (const g of graphics) {
      expect(g.brandId).toBeNull();
      const { graphic } = (await call<{ graphic: GraphicView }>("graphic", "GET", { id: g.id })).body;
      expect(graphic.learnedFrom).toMatchObject({ referenceId: id, name: "Real title 04", web: { videoId: video(4), channel: "South Films" } });
    }
    expect((await call<{ reference: ReferenceView }>("reference", "GET", { id })).body.reference.durationUs).toBe(600e6);
    // One look at all of it and one at each graphic, counted for the month.
    expect([looks().length, studies().length]).toEqual([1, 2]);
    expect((await library()).usage.watched).toBe(3);
    // Claude was shown no picture of it, and the designer was not told whose it is.
    for (const c of made("design")) for (const theirs of ["Real title", "South Films", video(4), "Maya Lindqvist", "quiet ones"]) expect(c.input).not.toContain(theirs);
  });

  it("has a moment of it studied, and is not played from here", async () => {
    const { id } = (await add(address(4))).body.reference;
    await ask({ kind: "study", referenceId: id, startUs: 60e6, endUs: 65e6, instruction: "the ring" });
    expect((await settled())[0]).toMatchObject({ status: "done" });
    expect(studies()[0]).toMatchObject({ videoId: video(4), stretch: { startUs: 60e6, endUs: 65e6 } });
    expect(await call("video", "GET", { id })).toMatchObject({ status: 409, body: { error: { code: "not_on_this_computer" } } });
  });

  it("has a moment studied that is past the length Gemini gave it", async () => {
    const { id } = (await add(address(4))).body.reference;
    await ask({ kind: "search", referenceId: id, count: 1 });
    await settled();
    expect((await ask({ kind: "study", referenceId: id, startUs: 700e6, endUs: 708e6 })).status).toBe(202);
    expect((await settled())[0].status).toBe("done");
    expect(studies().at(-1)!.stretch).toMatchObject({ startUs: 700e6, endUs: 708e6 });
  });

  it("that Gemini may not open is told as that, once", async () => {
    watcher = () => Promise.reject(new WatchFailure("video_refused"));
    const { id } = (await add(address(4))).body.reference;
    await ask({ kind: "search", referenceId: id });
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "video_refused" } });
    expect(watched).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });

  it("keeps what is done when Gemini is overloaded, and goes on from there", async () => {
    const usual = watcher;
    watcher = (w) => (studies().length > 1 ? Promise.reject(new WatchFailure("watch_busy")) : usual(w));
    const { id } = (await add(address(4))).body.reference;
    await ask({ kind: "search", referenceId: id, count: 2 });
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "watch_busy" } });
    expect(await own()).toHaveLength(1);
    watcher = usual;
    watched.length = 0;
    await ask({ kind: "search", referenceId: id, resume: true });
    expect((await settled())[0]).toMatchObject({ status: "done" });
    expect(await own()).toHaveLength(2);
    expect([looks().length, studies().length]).toEqual([0, 1]);
  });

  it("is not studied without a key, and a graphic in words does not wait for one that is", async () => {
    const { id } = (await add(address(4))).body.reference;
    vi.stubEnv("GEMINI_API_KEY", "");
    expect(await ask({ kind: "search", referenceId: id })).toMatchObject({ status: 409, body: { error: { code: "watch_not_set_up" } } });
    expect(await ask({ kind: "research", instruction: "Film essays" })).toMatchObject({ status: 409, body: { error: { code: "watch_not_set_up" } } });
    vi.stubEnv("GEMINI_API_KEY", "stand-in-key-000000");
    let free = () => {};
    const usual = watcher;
    watcher = async (w) => (await new Promise<void>((go) => (free = go)), usual(w));
    await ask({ kind: "search", referenceId: id, count: 1 });
    const other = (await add(address(5))).body.reference;
    await ask({ kind: "search", referenceId: other.id, count: 1 });
    const words = (await ask({ kind: "create", instruction: "A name" })).body.job;
    await vi.waitFor(async () => expect((await jobsOf()).find((j) => j.id === words.id)?.status).toBe("done"), 20_000);
    // The second video waits for the first.
    expect(looks()).toHaveLength(1);
    const freeing = setInterval(() => free(), 5);
    await settled();
    clearInterval(freeing);
    expect(await own()).toHaveLength(3);
  });
});

describe("researching a subject", () => {
  it("adds distinct graphics for every brand, filed together, each naming where it was seen", async () => {
    const id = await begin();
    const [job] = await settled();
    expect(job).toMatchObject({ kind: "research", status: "done", note: "2 graphics are ready for you to keep or discard." });
    const research = await read(id);
    // Two of one channel at most, six in all, with the title YouTube gives and not the one the search did.
    expect(research.videos!.map((v) => v.videoId)).toEqual([1, 2, 4, 5, 6, 7].map(video));
    expect(research.videos![0]).toMatchObject({ title: "Real title 01", channel: "North Essays", channelWhy: "It is widely watched.", seen: 2 });
    // What was named the same technique is one pick, and one named twice is made once.
    expect(research.picks).toHaveLength(2);
    expect(research.picks![0]).toMatchObject({ kind: "route map", startUs: 89e6, verdict: null });
    expect(research.picks![0].alsoIn).toEqual([{ referenceId: research.videos![1].referenceId, atUs: 90e6 }, { referenceId: research.videos![2].referenceId, atUs: 20e6 }]);
    const graphics = await own();
    expect(graphics.map((g) => [g.brandId, g.collection])).toEqual([[null, "Film essays"], [null, "Film essays"]]);
    const { graphic } = (await call<{ graphic: GraphicView }>("graphic", "GET", { id: research.picks![0].graphicId! })).body;
    expect(graphic.learnedFrom).toMatchObject({ web: { videoId: video(1) }, startUs: 89e6 });
    expect([looks().length, studies().length, made("find").length, made("choose").length]).toEqual([6, 2, 1, 1]);
  });

  it("tells Gemini nothing but addresses and its own words, and Claude nothing of keys", async () => {
    answers.choose = () => ({ chosen: [{ id: "v1.1", same: [], kind: "PRIVATE LIBRARY WORDS", why: "PRIVATE LIBRARY WORDS" }] });
    await ask({ kind: "create", instruction: "One of my own" });
    await settled();
    await begin({ instruction: "My unpublished subject" });
    await settled();
    expect(watched.length).toBeGreaterThan(6);
    for (const w of watched) {
      const told = w.system + w.input;
      for (const secret of ["My unpublished subject", "PRIVATE LIBRARY WORDS", "Graphic 1", "Real title", "North Essays"]) expect(told).not.toContain(secret);
    }
    // The library is named to Claude, so it is not made twice.
    expect(made("choose")[0].input).toContain("Graphic 1: It appears low on the left.");
    expect(JSON.stringify(calls.map((c) => [c.input, c.system]))).not.toContain("stand-in-key");
  });

  it("drops what is not what the search said: another channel's, not public, the same again, or no video", async () => {
    known = (videoId) => {
      if (videoId === video(2)) throw new WebVideoFailure("video_not_public", "private");
      return { title: "t", channel: videoId === video(4) ? "Somebody Else" : CHANNELS[Number(videoId.slice(-2)) - 1] };
    };
    answers.find = () => ({ searched: true, videos: [FOUND[0], FOUND[0], FOUND[1], FOUND[3], { ...FOUND[4], url: "https://example.com/x" }, FOUND[5]] });
    const id = await begin();
    await settled();
    expect((await read(id)).videos!.map((v) => v.videoId)).toEqual([video(1), video(6)]);
  });

  it("goes on past a video that cannot be opened, and says which", async () => {
    const usual = watcher;
    watcher = (w) => (w.videoId === video(2) ? Promise.reject(new WatchFailure("video_refused")) : usual(w));
    const id = await begin();
    expect((await settled())[0].status).toBe("done");
    const { videos } = await read(id);
    expect(videos![1]).toMatchObject({ seen: null, problem: expect.stringContaining("may not open") });
    expect(videos!.filter((v) => v.seen === 2)).toHaveLength(5);
  });

  it("finishes nothing when not one video gave an answer, and goes on without searching again", async () => {
    const usual = watcher;
    watcher = (w) => Promise.reject(new WatchFailure(w.videoId === video(2) ? "video_refused" : "watch_failed"));
    const id = await begin();
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "watch_failed" } });
    expect((await read(id)).videos!.map((v) => v.problem !== null)).toEqual([false, true, false, false, false, false]);
    watcher = usual;
    expect((await goOn(id)).status).toBe(202);
    expect((await settled())[0]).toMatchObject({ status: "done", note: "2 graphics are ready for you to keep or discard." });
    // The one that was refused is not asked for again.
    expect([made("find").length, looks().length]).toEqual([1, 11]);
  });

  it("uses the others when one gave no answer, and leaves that one to be tried by itself", async () => {
    const usual = watcher;
    watcher = (w) => (w.videoId === video(4) ? Promise.reject(new WatchFailure("watch_failed")) : usual(w));
    const id = await begin();
    expect((await settled())[0].status).toBe("done");
    expect((await read(id)).videos![2]).toMatchObject({ seen: null, again: true });
  });

  it("says that every video was refused, not that there was nothing in them", async () => {
    watcher = () => Promise.reject(new WatchFailure("video_refused"));
    await begin();
    expect((await settled())[0]).toMatchObject({ status: "done", note: "None of the videos I found could be opened. Each says why." });
  });

  it("stopped while a new graphic is looked at once more, leaves it to be decided about, and makes it once", async () => {
    let reached = () => {};
    const there = new Promise<void>((go) => (reached = go));
    answers.look = (c) => new Promise((_, no) => (reached(), c.signal!.addEventListener("abort", () => no(new MotionFailure("cancelled", "Stopped.")))));
    const id = await begin();
    await there;
    await call("job", "POST", { id: (await jobsOf())[0].id, body: { action: "cancel" } });
    await settled();
    const [first, second] = (await read(id)).picks!;
    expect([first.graphicId, second.graphicId]).toEqual([(await own())[0].id, null]);
    answers.look = () => ({ good: true });
    await goOn(id);
    await settled();
    expect(await own()).toHaveLength(2);
    expect((await read(id)).picks![0].graphicId).toBe(first.graphicId);
  });

  it("says what it is working on, and the same work is not taken beside it", async () => {
    let reached = () => {};
    let free = () => {};
    const there = new Promise<void>((go) => (reached = go));
    const usual = answers.design;
    answers.design = async (c) => (made("design").length === 1 && (reached(), await new Promise<void>((go) => (free = go))), usual(c));
    const id = await begin();
    await there;
    const [{ referenceId, animationId }] = (await read(id)).picks!;
    expect((await jobsOf())[0].reference).toEqual({ id: referenceId, animationId });
    for (const kind of ["study", "create"]) expect(await ask({ kind, referenceId, animationId, instruction: "the same" })).toMatchObject({ status: 409, body: { error: { code: "being_researched" } } });
    free();
    expect((await settled())[0].reference).toBeUndefined();
    expect(await own()).toHaveLength(2);
    expect((await ask({ kind: "create", referenceId, animationId, instruction: "another" })).status).toBe(202);
    await settled();
    // Another of the same technique changes nothing about what the research made.
    expect((await read(id)).picks![0].graphicId).not.toBe((await own())[0].id);
  });

  it.each<[string, () => void]>([
    ["the third video", () => (watcher = failing((w) => looks().length === 3 && !w.stretch))],
    ["the second graphic", () => (watcher = failing((w) => studies().length === 2 && !!w.stretch))],
    ["the choice", () => (answers.choose = () => Promise.reject(new MotionFailure("plan_limit", "used up")))],
  ])("stopped at %s, it goes on after a restart and repeats nothing that was kept", async (_, breaking) => {
    const usual = { watcher, choose: answers.choose };
    breaking();
    const id = await begin();
    expect((await settled())[0].status).toBe("failed");
    Object.assign(answers, { choose: usual.choose });
    watcher = usual.watcher;
    const before = { looks: looks().length, studies: studies().length, chosen: made("choose").length, designed: made("design").length };
    // Another process: only what is on the disk is known.
    await fresh();
    expect((await goOn(id)).status).toBe(202);
    expect((await settled())[0]).toMatchObject({ status: "done", note: "2 graphics are ready for you to keep or discard." });
    expect(made("find")).toHaveLength(1);
    expect(made("design")).toHaveLength(2);
    expect(looks().length).toBeLessThanOrEqual(7);
    expect(looks()).toHaveLength(before.looks === 6 ? 6 : 7);
    expect(studies()).toHaveLength(before.studies === 2 ? 3 : 2);
    expect(await own()).toHaveLength(2);
    expect(await goOn(id)).toMatchObject({ status: 400 });
  });

  it("can be stopped by the person, is worked on once, and is not forgotten under way", async () => {
    let reached = () => {};
    const there = new Promise<void>((go) => (reached = go));
    const usual = watcher;
    watcher = (w) => new Promise((_, no) => (reached(), w.signal.addEventListener("abort", () => no(new WatchFailure("cancelled")))));
    const id = await begin();
    await there;
    expect(await goOn(id)).toMatchObject({ status: 409 });
    expect(await call("research", "DELETE", { id })).toMatchObject({ status: 409, body: { error: { code: "being_researched" } } });
    const used = (await read(id)).videos![0].referenceId;
    expect((await call("reference", "DELETE", { id: used })).status).toBe(409);
    const [job] = await jobsOf();
    await call("job", "POST", { id: job.id, body: { action: "cancel" } });
    expect((await settled())[0].status).toBe("cancelled");
    watcher = usual;
    await goOn(id);
    expect((await settled())[0].status).toBe("done");
  });

  it("one that cannot be made says why and holds back none of the others", async () => {
    const usual = watcher;
    watcher = (w) => (w.stretch && studies().length === 1 ? { verdict: "footage", why: "Only film.", technique: {} } : usual(w));
    const id = await begin();
    expect((await settled())[0]).toMatchObject({ status: "done", note: "One graphic is ready for you to keep or discard, and one could not be made." });
    const { picks } = await read(id);
    expect(picks!.map((p) => [p.graphicId !== null, p.problem !== null])).toEqual([[false, true], [true, false]]);
  });

  it("says so when there is nothing new, nothing found or no search", async () => {
    answers.choose = () => ({ chosen: [{ id: "v9.9", same: [], kind: "k", why: "w" }] });
    await begin();
    expect((await settled())[0].note).toBe("Nothing in these videos was worth adding to what your library has.");
    answers.find = () => ({ searched: true, videos: [] });
    await begin();
    expect((await settled())[0].note).toContain("no public videos");
    answers.find = () => ({ searched: false, videos: FOUND });
    await begin();
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "assistant_failed" } });
  });

  it("asks once more for a sooner drawn graphic when an ambitious one took too long", async () => {
    const design = answers.design;
    answers.design = (c) => (made("design").length === 1 ? Promise.reject(new MotionFailure("timed_out", "This took too long.")) : design(c));
    await ask({ kind: "create", instruction: "Everything at once" });
    expect((await settled())[0].status).toBe("done");
    expect(made("design").map((c) => c.effort)).toEqual(["medium", "low"]);
    // A second time it is over: a request is never asked for without end.
    calls.length = 0;
    answers.design = () => Promise.reject(new MotionFailure("timed_out", "This took too long."));
    await ask({ kind: "create", instruction: "Everything at once" });
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "timed_out" } });
    expect(calls).toHaveLength(2);
  });

  it("is for one brand only when the person says so", async () => {
    const brands = await import("@/app/api/brands/route");
    const answer = await (brands.POST as unknown as Handler)(new Request(`${STUDIO_ORIGIN}/api/brands`, { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:3000" }, body: JSON.stringify({ name: "Synthetic" }) }));
    const { id: brandId } = (await answer.json()) as { id: string };
    await begin({ brandId });
    await settled();
    const graphics = await own();
    expect(graphics).toHaveLength(2);
    expect(graphics.every((g) => g.brandId === brandId)).toBe(true);
  });

  it("lets the person keep or discard each graphic, and be forgotten without them", async () => {
    const id = await begin();
    await settled();
    const [first, second] = (await read(id)).picks!;
    const decide = (animationId: string, verdict: string) => call<{ research: ResearchView }>("research", "POST", { id, body: { animationId, verdict } });
    expect((await decide(first.animationId, "kept")).body.research.picks![0].verdict).toBe("kept");
    expect(await decide(first.animationId, "discarded")).toMatchObject({ status: 409, body: { error: { code: "already_kept" } } });
    expect((await decide(second.animationId, "discarded")).body.research.picks![1].verdict).toBe("discarded");
    expect((await own()).map((g) => g.id)).toEqual([first.graphicId]);
    expect(await decide(second.animationId, "kept")).toMatchObject({ status: 409, body: { error: { code: "already_discarded" } } });
    expect((await decide(first.animationId, "perhaps")).status).toBe(400);
    expect((await decide("another", "kept")).status).toBe(400);
    expect((await call("research", "DELETE", { id })).status).toBe(200);
    expect((await call("research", "GET", { id })).status).toBe(404);
    expect(await own()).toHaveLength(1);
  });

  it("is a person's only, and refuses what is out of bounds", async () => {
    const id = await begin();
    await settled();
    const kept = await read(id);
    calls.length = 0;
    const outside = { "sec-fetch-site": "cross-site", origin: "https://example.com" };
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const agent = { authorization: `Bearer ${apiContext().authority.mintRunToken("prod-any", "run-any")}` };
    // One that exists, so an answer other than a refusal would show it, decide about it or forget it.
    const body = { animationId: kept.picks![0].animationId, verdict: "discarded" };
    for (const headers of [outside, agent] as Record<string, string>[])
      for (const [route, method] of [["researches", "GET"], ["research", "GET"], ["research", "POST"], ["research", "DELETE"]] as const)
        expect((await call(route, method, { id, headers, ...(method === "POST" ? { body } : {}) })).status, `${method} ${route}`).toBe(403);
    expect(await read(id)).toEqual(kept);
    for (const body of [{ instruction: "" }, { instruction: "x".repeat(201) }, { count: 0 }, { count: 11 }, { count: 1.5 }, { resume: true }]) expect((await ask({ kind: "research", instruction: "ok", ...body })).status, JSON.stringify(body)).toBe(400);
    expect((await goOn("research-../../brands")).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it("keeps no picture, no key and no page of a video", async () => {
    const id = await begin();
    await settled();
    expect(await readdir(path.join(workdir, "data", "motion-research"))).toEqual([`${id}.json`]);
    for (const file of await readdir(path.join(workdir, "data"), { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      expect(file.name).toMatch(/\.json$/);
      expect(await readFile(path.join(file.parentPath, file.name), "utf8")).not.toContain("stand-in-key");
    }
  });
});

/** The usual watcher, overloaded where `when` says so. */
function failing(when: (w: Watch) => boolean): (w: Watch) => unknown {
  const usual = watcher;
  return (w) => (when(w) ? Promise.reject(new WatchFailure("watch_busy")) : usual(w));
}
