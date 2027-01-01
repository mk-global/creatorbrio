/**
 * Learning from the thumbnails a video shows and from what is said about them
 * (#613): each once and whole, from its clearest moment, with the presenter's
 * words as theirs; one look per video whatever is asked of it later; and
 * nothing invented, nothing taken from the web but words.
 */
import { copyFile, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WatchFailure, type Watch } from "@/lib/video/motion/gemini";
import { runTool } from "@/lib/video/media/tools";
import { wantedOf } from "@/lib/video/thumbnails/address";
import { apart, nearest, same } from "@/lib/video/thumbnails/alike";
import type { ThumbnailCall } from "@/lib/video/thumbnails/claude";
import { onItsEdges } from "@/lib/video/thumbnails/inside/edges";
import { gridOf, gridSize, ScreenChanges } from "@/lib/video/thumbnails/inside/changes";
import { overlap, withoutCover } from "@/lib/video/thumbnails/inside/pictures";
import { runOf } from "@/lib/video/thumbnails/inside/read";
import { boxFrom, together, watched } from "@/lib/video/thumbnails/inside/understand";
import { begun, edited, forgetUnused, inViewing, keepInViewing, momentName, viewing, viewingId, webKey, type Example, type Taught } from "@/lib/video/thumbnails/inside/viewings";
import { Learner, type LearnRequest } from "@/lib/video/thumbnails/learn";
import { lessonsFor } from "@/lib/video/thumbnails/lessons";
import { lookOf } from "@/lib/video/thumbnails/look";
import { isEvidence, membersOf } from "@/lib/video/thumbnails/search";
import { all, change, keptPicture } from "@/lib/video/thumbnails/store";
import type { Lesson, Source } from "@/lib/video/thumbnails/types";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { claudeStandIn, drawn, videoId, wordsOf, youtubeStandIn, type ClaudeStandIn, type YouTubeStandIn } from "./helpers/thumbnail-stand-ins";

let workdir: string;
let before: string;
let youtube: YouTubeStandIn;
let claude: ClaudeStandIn;
let learner: Learner;
let watches: Watch[];
let watcher: (w: Watch) => Promise<unknown>;

beforeEach(async () => {
  before = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-lessons-test-")));
  process.chdir(workdir);
  for (const name of ["YOUTUBE_API_KEY", "GEMINI_API_KEY", "CREATORBRIO_WHISPER_MODEL"]) vi.stubEnv(name, "");
  youtube = await youtubeStandIn((name, value) => vi.stubEnv(name, value));
  claude = claudeStandIn();
  watches = [];
  watcher = async () => ({ about: "", length: 60, examples: [], lessons: [] });
  learner = new Learner({ caller: claude.call, watcher: async (w) => (watches.push(w), w.sent?.(), watcher(w)) });
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(async () => {
  claude.instead = () => undefined;
  await learner.idle();
  await youtube.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.chdir(before);
  await rm(workdir, { recursive: true, force: true });
});

const done = async (request: LearnRequest | Promise<Source>): Promise<Source> => {
  const { id } = await ("kind" in request ? learner.start(request) : request);
  await learner.idle();
  return (await learner.sources()).find((s) => s.id === id)!;
};
const THUMB = { width: 480, height: 270 };
const example = (n: number, over: Partial<Example> = {}): Example => ({ n, what: `Thumbnail ${n}`, as: "example", set: null, atUs: n * 1e6, fromUs: n * 1e6, untilUs: n * 1e6 + 5e5, box: [10, 10, 60, 40], covered: "", sure: true, title: null, channel: null, says: `Said of ${n}`, known: null, ...over });
const taught = (n: number, over: Partial<Taught> = {}): Taught => ({ n, text: `Lesson ${n}`, basis: "claimed", performance: false, applies: "", atUs: n * 1e6, examples: [], patterns: [], technique: "", ...over });
const VIEWED = viewingId("a file of the person's");
/** A video that was looked through before, as its record is kept. */
async function looked(examples: Example[], lessons: Taught[], more: { heard?: "speech"; said?: { atUs: number; text: string }[] } = {}): Promise<string> {
  await begun(VIEWED, { name: "lesson.mp4", videoId: null, durationUs: 60e6 });
  for (const e of examples) {
    await keepInViewing(VIEWED, String(e.n), await drawn(e.n, THUMB));
    await keepInViewing(VIEWED, momentName(e.atUs), await drawn(100 + e.n, { width: 360, height: 640 }));
  }
  await edited(VIEWED, (v) => Object.assign(v, { about: "A lesson", examples, lessons, heard: "speech", said: [], complete: true }, more));
  return VIEWED;
}
const question = (wish: string): LearnRequest => ({ kind: "video_file", name: "lesson.mp4", request: "", wish, viewing: VIEWED, limit: 500 });

describe("what changes on the screen", () => {
  const size = gridSize({ width: 360, height: 640 });
  const grid = async (n: number) => gridOf(await sharp(await drawn(n, { width: 360, height: 640 })).resize({ ...size, fit: "fill" }).removeAlpha().raw().toBuffer(), size);
  it("keeps every picture once, however short it is and however often it comes back", async () => {
    const kept: number[] = [];
    const screen = new ScreenChanges<string>((_, number, at) => void kept.push(at));
    const [a, b, c] = [await grid(1), await grid(2), await grid(3)];
    const scenes = [a, a, a, a, b, c, c, c, a, a, a, a];
    scenes.forEach((g, i) => screen.add(i / 4, g, ""));
    const stretches = screen.end(scenes.length / 4);
    // The one that was there for a quarter of a second too, and the one that came back not again.
    expect(kept).toHaveLength(3);
    expect(new Set(stretches.map((s) => s.picture)).size).toBe(3);
    expect(stretches.filter((s) => s.picture === stretches[0].picture)).toHaveLength(2);
  });
  it("dates a smaller change from when it began, so no moment of the next one is taken for this one", async () => {
    const stage = async (n: number) => gridOf(await sharp({ create: { width: 360, height: 640, channels: 3, background: "#26313a" } }).composite([{ input: await drawn(n, { width: 320, height: 130 }), left: 20, top: 90 }]).png().toBuffer().then((b) => sharp(b).resize({ ...size, fit: "fill" }).removeAlpha().raw().toBuffer()), size);
    const screen = new ScreenChanges<string>(() => undefined);
    const [a, b] = [await stage(1), await stage(2)];
    [...Array<Uint8Array>(8).fill(a), ...Array<Uint8Array>(8).fill(b)].forEach((g, i) => screen.add(i / 4, g, ""));
    expect(screen.end(4)).toMatchObject([{ picture: 0, from: 0, until: 2 }, { picture: 1, from: 2, until: 4 }]);
  });
  it("tells when the one that is meant was there, not when it came back later", () => {
    const shots = [{ number: 1, atUs: 1e6, times: [[0, 4e6], [40e6, 44e6]] as [number, number][] }, { number: 2, atUs: 5e6, times: [[4.1e6, 6e6]] as [number, number][] }];
    expect(runOf(shots[0], shots)).toEqual({ fromUs: 0, untilUs: 6e6 });
    expect(runOf(shots[0], [shots[0]])).toEqual({ fromUs: 0, untilUs: 4e6 });
  });
});

describe("the edges of a thumbnail", () => {
  it("are put on the lines that are really there", async () => {
    const size = { width: 720, height: 1280 };
    const picture = await sharp({ create: { ...size, channels: 3, background: "#2a3038" } }).composite([{ input: await drawn(4, THUMB), left: 120, top: 300 }]).jpeg({ quality: 92 }).toBuffer();
    const real = [(120 / 720) * 100, (300 / 1280) * 100, (480 / 720) * 100, (270 / 1280) * 100] as const;
    const { box, sides } = await onItsEdges(picture, size, [real[0] - 1.6, real[1] + 0.5, real[2] + 2.4, real[3] - 0.7]);
    expect(sides).toBe(4);
    box.forEach((v, i) => expect(Math.abs(v - real[i])).toBeLessThan(0.4));
  });
  it("stay at the picture's own edge, where there is no line to find", async () => {
    const size = { width: 720, height: 405 };
    // A thumbnail that fills the picture, with a border of its own, and one that lies against the left edge.
    const full = await sharp({ create: { ...size, channels: 3, background: "#ffffff" } }).composite([{ input: await drawn(4, { width: 640, height: 325 }), left: 40, top: 40 }]).png().toBuffer();
    expect(await onItsEdges(full, size, [0, 0, 100, 100])).toEqual({ box: [0, 0, 100, 100], sides: 4 });
    const left = await sharp({ create: { ...size, channels: 3, background: "#2a3038" } }).composite([{ input: await drawn(4, { width: 480, height: 270 }), left: 0, top: 60 }]).png().toBuffer();
    const real = [0, (60 / 405) * 100, (480 / 720) * 100, (270 / 405) * 100] as const;
    const { box, sides } = await onItsEdges(left, size, [0, real[1] + 0.9, real[2] - 1.2, real[3] - 1.4]);
    expect([box[0], sides]).toEqual([0, 4]);
    box.forEach((v, i) => expect(Math.abs(v - real[i])).toBeLessThan(0.4));
  });
  it("stay where they were told to be when nothing marks them", async () => {
    const size = { width: 400, height: 400 };
    const plain = await sharp({ create: { ...size, channels: 3, background: "#888888" } }).jpeg().toBuffer();
    expect(await onItsEdges(plain, size, [20, 20, 40, 40])).toEqual({ box: [20, 20, 40, 40], sides: 0 });
  });
  it("are refused when they make no sense", () => {
    expect(boxFrom([90, 90, 30, 30])).toEqual([90, 90, 10, 10]);
    for (const wrong of [null, [1, 2, 3], [10, 10, 1, 1], ["a", 1, 50, 50], [120, 10, 50, 50]]) expect(boxFrom(wrong)).toBeNull();
    expect(overlap([0, 0, 50, 50], [0, 0, 50, 50])).toBe(1);
    expect(overlap([0, 0, 10, 10], [50, 50, 10, 10])).toBe(0);
  });
  it("hide from whoever studies it what only stood in front of it", async () => {
    const { data, info } = await sharp(await withoutCover(await drawn(3, THUMB), [10, 10, 40, 40], [30, 10, 40, 40])).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    at(400, 135).forEach((v) => expect(Math.abs(v - 0x8a)).toBeLessThan(4));
    expect(at(60, 135)).not.toEqual(at(400, 135));
  });
});

describe("a question about a video that was looked through", () => {
  it("takes what answers it from the record, in one call that sees no picture", async () => {
    await looked([example(1), example(2, { as: "before", set: "a" }), example(3, { as: "after", set: "a" })], [taught(1), taught(2, { examples: [2, 3] })]);
    claude.instead = (kind) => (kind === "choose" ? { examples: [2, 3], lessons: [2], more: [], known: {}, note: "The one pair." } : undefined);
    const source = await done(question("The before and after"));
    expect(source).toMatchObject({ status: "done", found: 2, studied: 2, lessons: 1, note: "The one pair." });
    expect(claude.made("look") + claude.made("check")).toBe(0);
    expect(claude.calls[0].kind).toBe("choose");
    expect(claude.calls[0].call.content.every((c) => c.type === "text")).toBe(true);
    const references = (await all("references")).sort((a, b) => a.name!.localeCompare(b.name!));
    expect(references.map((r) => [r.kind, r.name, r.shown![0].as, r.shown![0].set])).toEqual([["shown", "Thumbnail 2", "before", "a"], ["shown", "Thumbnail 3", "after", "a"]]);
    // What the presenter says goes to the study as their claim.
    expect(wordsOf(claude.calls.find((c) => c.kind === "study")!.call)).toContain('A presenter who shows it claims: "Said of 2"');
    const [lesson] = await all("lessons");
    expect(lesson).toMatchObject({ text: "Lesson 2", basis: "claimed", from: { video: "lesson.mp4", videoId: null, atUs: 2e6 }, examples: [{ as: "before", referenceId: references[0].id }, { as: "after", referenceId: references[1].id }] });

    // Asked for all, what is there is neither studied nor told a second time.
    claude.instead = () => undefined;
    expect(await done(question("Everything"))).toMatchObject({ found: 3, known: 2, studied: 1, lessons: 2 });
    expect(await all("references")).toHaveLength(3);
    expect(await all("lessons")).toHaveLength(2);
  });

  it("keeps a lesson it finds in the words only, with its claim about clicks marked", async () => {
    await looked([], [taught(1)], { said: [{ atUs: 9e6, text: "Yellow text gets thirty percent more clicks." }] });
    claude.instead = (kind) => (kind === "choose" ? { examples: [], lessons: [], more: [{ text: "Yellow gets 30% more clicks.", performance: true, applies: "", at: 9, examples: [77] }, { text: "" }], known: {}, note: "" } : undefined);
    expect(await done(question("What about colour?"))).toMatchObject({ found: 0, lessons: 1 });
    expect(await all("lessons")).toEqual([expect.objectContaining({ text: "Yellow gets 30% more clicks.", performance: true, basis: "claimed", examples: [], from: expect.objectContaining({ atUs: 9e6 }) })]);
    // It is in the record now, so asked again it is not told twice.
    await done(question("What about colour?"));
    expect(await all("lessons")).toHaveLength(1);
  });

  it("never sends the name of a file of the person's, also when nothing says what its video is about", async () => {
    await looked([example(1)], [taught(1)]);
    await edited(VIEWED, (v) => void (v.about = ""));
    await done(question("Everything"));
    const told = wordsOf(claude.calls[0].call);
    expect(told).toContain("THE VIDEO: a video");
    for (const { call } of claude.calls) expect(wordsOf(call)).not.toContain("lesson.mp4");
  });

  it("does not bring back what the person removed", async () => {
    const id = await looked([example(1), example(2, { dropped: true })], [taught(1), taught(2, { dropped: true })]);
    expect(await done(question("Everything"))).toMatchObject({ found: 1, lessons: 1 });
    // Not among the lessons to choose from, and told as removed, so that it is not given again in other words.
    const told = wordsOf(claude.calls[0].call);
    expect(told).not.toContain("L2. at");
    expect(told).toContain("never to be given again, in these words or any others:\n- Lesson 2");
    // The record goes when nothing rests on it, and not before.
    await forgetUnused(id);
    expect(await viewing(id)).not.toBeNull();
    for (const name of ["references", "lessons", "sources"] as const) await change(name, (items) => void items.splice(0));
    await forgetUnused(id);
    expect(await viewing(id)).toBeNull();
    await expect(inViewing(id, "1")).rejects.toThrow();
  });

  it("keeps an original and its improved version apart, however alike they look, and knows the library's own", async () => {
    await looked([example(1), example(2), example(3)], []);
    // The improved one differs by a small patch: a measure of likeness would call them the same.
    const original = await drawn(1, THUMB);
    const improved = await sharp(original).composite([{ input: { create: { width: 30, height: 20, channels: 3, background: "#ffffff" } }, left: 10, top: 10 }]).jpeg().toBuffer();
    expect(same(await lookOf(original), await lookOf(improved))).toBe(true);
    await keepInViewing(VIEWED, "2", improved);
    const known = await done({ kind: "videos", name: "One", request: "", limit: 1, todo: [{ videoId: videoId(3) }] });
    const [there] = await all("references");
    expect(known.studied).toBe(1);
    await edited(VIEWED, (v) => void (v.examples[2].known = there.id));
    expect(await done(question("Everything"))).toMatchObject({ found: 3, known: 1, studied: 2 });
    const references = await all("references");
    expect(references).toHaveLength(3);
    expect(references.every((r) => !r.sameAs)).toBe(true);
    // A new explanation of one that was known is kept with it.
    expect(references.find((r) => r.id === there.id)).toMatchObject({ kind: "published", shown: [{ says: "Said of 3", viewing: VIEWED }] });
  });

  it("lets nothing doubtful be evidence of a pattern, and tells the study what hid a part", async () => {
    await looked([example(1, { sure: false }), example(2, { covered: "a head on the right", over: [40, 10, 30, 40] })], []);
    await done(question("Everything"));
    const [doubtful, covered] = (await all("references")).sort((a, b) => a.name!.localeCompare(b.name!));
    expect(isEvidence(doubtful)).toBe(false);
    expect([...membersOf([doubtful, covered]).values()].flat().map((r) => r.id)).not.toContain(doubtful.id);
    expect(wordsOf(claude.calls.find((c) => c.kind === "study")!.call)).toContain("(a head on the right), greyed out here");
    // What is kept is the picture as the video shows it.
    expect(apart(await lookOf(await keptPicture(covered.id)), await lookOf(await drawn(2, THUMB)))).toBeLessThan(4);
  });

  it("holds a technique that was only explained against the new ones, and makes none of it", async () => {
    await looked([example(1), example(2)], [taught(1, { technique: "One object with nothing around it" }), taught(2, { technique: "Never sleep" })]);
    claude.instead = (kind, call) => {
      if (kind !== "group") return undefined;
      expect(wordsOf(call)).toContain("L1. One object with nothing around it (Lesson 1)");
      return { new: [{ key: "N1", name: "One lone object", family: "Calm", what: "Alone." }, { key: "N2", name: "Two rivals", family: "Contrast", what: "Two." }], drafts: { D1: ["N1"], D2: ["N2"] }, lessons: { L1: ["N1"], L2: [] } };
    };
    await done(question("Everything"));
    const patterns = await all("patterns");
    expect(patterns).toHaveLength(2);
    const lessons = await all("lessons");
    expect(lessons.map((l) => l.patterns)).toEqual([[patterns.find((p) => p.name === "One lone object")!.id], []]);
    expect(lessons.every((l) => l.unplaced === undefined)).toBe(true);
  });
});

describe("a video on YouTube", () => {
  const inside = (wish: string, count = 1): LearnRequest => ({ kind: "videos", name: wish, request: Array.from({ length: count }, (_, i) => videoId(i + 1)).join(" "), wish, limit: 50 });
  const ANSWER = { about: "A lesson", length: 90, examples: [{ n: 1, what: "A lone egg", as: "example", set: "", says: "This works", sure: true, from: 10, until: 14, best: 12 }, { n: 2, what: "Beyond the end", as: "example", set: "", says: "", sure: true, from: 900, until: 901, best: 900 }], lessons: [{ text: "Show one thing.", basis: "claimed", performance: false, applies: "", examples: [1, 2], at: 11 }] };

  it("gives its own thumbnail when that is what was meant", async () => {
    claude.instead = (kind) => (kind === "meant" ? { meant: "own" } : undefined);
    expect(await done(inside("Study the thumbnail of this"))).toMatchObject({ found: 1, studied: 1 });
    expect((await all("references"))[0]).toMatchObject({ kind: "published", videoId: videoId(1) });
    expect(watches).toEqual([]);
  });

  it("is watched and heard once, and gives lessons and moments, never pictures", async () => {
    vi.stubEnv("GEMINI_API_KEY", "a-key-for-tests-only");
    watcher = async () => ANSWER;
    const source = await done(inside("Learn what the presenter says about eggs"));
    expect(source).toMatchObject({ status: "done", found: 0, lessons: 1, usage: { watched: 1 }, note: expect.stringContaining("never pictures") });
    expect(watches).toHaveLength(1);
    expect(watches[0]).toMatchObject({ videoId: videoId(1), hears: true });
    // Neither the person's words nor the library go to Google.
    expect(watches[0].system + watches[0].input).not.toMatch(/eggs|TECHNIQUES THE LIBRARY/);
    expect(await all("references")).toEqual([]);
    expect(await all("lessons")).toEqual([expect.objectContaining({ examples: [{ what: "A lone egg", as: "example", atUs: 12e6, referenceId: null }], from: expect.objectContaining({ videoId: videoId(1), atUs: 11e6 }) })]);
    expect(youtube.asked.every((a) => a.startsWith("/oembed"))).toBe(true);
    await done(inside("Something else about it"));
    expect(watches).toHaveLength(1);
    expect(await viewing(viewingId(webKey(videoId(1))))).toMatchObject({ complete: true, videoId: videoId(1) });
  });

  it("says what is missing when Gemini is not set up, and still takes the thumbnail when both were meant", async () => {
    watcher = async () => Promise.reject(new WatchFailure("watch_not_set_up"));
    expect(await done(inside("The examples in it"))).toMatchObject({ status: "failed", error: { code: "watch_not_set_up" } });
    claude.instead = (kind) => (kind === "meant" ? { meant: "both" } : undefined);
    expect(await done(inside("Its thumbnail and the examples in it"))).toMatchObject({ status: "done", found: 1, note: expect.stringContaining("Gemini key") });
  });

  it("leaves out one of several that cannot be watched, and says why", async () => {
    vi.stubEnv("GEMINI_API_KEY", "a-key-for-tests-only");
    youtube.hidden.add(1);
    watcher = async () => ANSWER;
    expect(await done(inside("The lessons in these", 2))).toMatchObject({ status: "done", lessons: 1, leftOut: [{ what: `youtube.com/watch?v=${videoId(1)}` }] });
  });

  it("is read without trusting its times", () => {
    const { examples, lessons } = watched(ANSWER);
    expect(examples.map((e) => e.what)).toEqual(["A lone egg"]);
    expect(lessons[0].examples).toEqual([1]);
    expect(() => watched({ examples: [] })).toThrow();
  });
});

describe("what was written", () => {
  const video = "https://www.youtube.com/watch?v=video000001";
  it("may be a video and what is wanted from it", () => {
    expect(wantedOf(`Learn everything useful from ${video}.`)).toEqual({ kind: "videos", addresses: [video], wish: "Learn everything useful from this video" });
    expect(wantedOf(`${video} the before and after`)).toEqual({ kind: "videos", addresses: [video], wish: "the before and after" });
    expect(wantedOf(video)).toEqual({ kind: "videos", addresses: [video] });
    // A channel in a sentence is still something to search for.
    expect(wantedOf("Channels like https://www.youtube.com/@some")).toEqual({ kind: "research" });
  });
  it("may be on a platform nothing is taken from", () => {
    expect(wantedOf("Find every thumbnail in https://www.instagram.com/reel/abc/?igsh=1")).toEqual({ kind: "elsewhere", platform: "Instagram", wish: "Find every thumbnail in this video" });
    expect(wantedOf("instagram.com/reel/abc")).toMatchObject({ kind: "elsewhere", platform: "Instagram" });
    expect(wantedOf("https://vm.tiktok.com/x")).toMatchObject({ platform: "TikTok" });
    // Words about a platform are words.
    expect(wantedOf("thumbnails like those on instagram")).toEqual({ kind: "research" });
    expect(wantedOf("https://notinstagram.com/reel/abc")).toMatchObject({ kind: "unknown" });
  });
});

describe("lessons for whoever makes a thumbnail", () => {
  const lesson = (id: string, over: Partial<Lesson>): Lesson => ({ id, text: "", basis: "claimed", applies: "", patterns: [], examples: [], from: { viewing: VIEWED, n: 1, video: "a.mp4", videoId: null, atUs: 0 }, sources: [], addedAt: "", ...over });
  it("are those of its patterns first, then those that fit the brief, and never what says how something performed", () => {
    const lessons = [lesson("a", { text: "Use empty space around an owl" }), lesson("b", { text: "Ask a question", patterns: ["p"] }), lesson("c", { text: "Owls get more clicks", performance: true, patterns: ["p"] }), lesson("d", { text: "Something about cars" })];
    expect(lessonsFor(lessons, ["p"], "an owl in the night").map((l) => l.id)).toEqual(["b", "a"]);
    expect(lessonsFor(lessons, ["p"]).map((l) => l.id)).toEqual(["b"]);
    expect(lessonsFor(lessons, [], "")).toEqual([]);
  });
});

it("puts the looks through a long video together without mixing up their numbers", () => {
  const part = { about: "", examples: [example(1, { set: "a" })], lessons: [taught(1, { examples: [1] })] };
  const whole = together([part, part]);
  expect(whole.examples.map((e) => [e.n, e.set])).toEqual([[1, "1a"], [2, "2a"]]);
  expect(whole.lessons.map((l) => [l.n, l.examples])).toEqual([[1, [1]], [2, [2]]]);
});

describe.skipIf(FFMPEG_MISSING !== null)("a video on this computer", () => {
  const FRAME = { width: 540, height: 960 };
  const BOX = [(30 / 540) * 100, (130 / 960) * 100, (480 / 540) * 100, (270 / 960) * 100] as const;
  /** A vertical video whose scenes last a second and a half each: null for one without a thumbnail, a number for one at the usual place, or one shown another way. */
  async function film(name: string, scenes: (number | null | { n: number; width: number; left: number; top: number })[]): Promise<string> {
    const inputs: string[] = [];
    for (const [i, n] of scenes.entries()) {
      const file = path.join(workdir, `${name}-${i}.png`);
      const ground = sharp({ create: { ...FRAME, channels: 3, background: i % 2 ? "#26313a" : "#2c2630" } });
      const at = n === null ? null : typeof n === "number" ? { n, width: THUMB.width, left: 30, top: 130 } : n;
      await writeFile(file, await ground.composite(at === null ? [{ input: await drawn(500 + i, { width: 540, height: 960 }) }] : [{ input: await drawn(at.n, { width: at.width, height: (at.width * 9) / 16 }), left: at.left, top: at.top }]).png().toBuffer());
      inputs.push("-loop", "1", "-t", "1.5", "-i", file);
    }
    const out = path.join(workdir, `${name}.mp4`);
    await runTool("ffmpeg", ["-v", "error", "-y", ...inputs, "-filter_complex", `${scenes.map((_, i) => `[${i}]`).join("")}concat=n=${scenes.length},fps=25,format=yuv420p`, "-c:v", "libx264", "-crf", "16", out], { timeoutMs: 60_000 });
    return out;
  }
  const file = (request: string, more: object = {}): LearnRequest => ({ kind: "video_file", name: path.basename(request), request, limit: 500, ...more });
  const seen = (n: number, picture: number, over: object = {}) => ({ n, what: `Thumbnail ${n}`, as: "example", set: "", title: "", channel: "", says: "", sure: true, pictures: [picture], best: picture, box: [BOX[0] + 1.2, BOX[1] - 0.6, BOX[2] - 1.8, BOX[3] + 0.8], covered: "", ...over });

  it("gives each thumbnail it shows once, cut out exactly, and is never looked through again", { timeout: 60_000 }, async () => {
    const video = await film("lesson", [null, 1, 2, null]);
    const calls: ThumbnailCall[] = [];
    claude.instead = (kind, call) => {
      if (kind !== "look") return undefined;
      calls.push(call);
      return { about: "A lesson", examples: [seen(1, 2), seen(2, 3, { as: "after" }), seen(3, 77)], lessons: [{ text: "Show one thing.", basis: "claimed", examples: [2], at: 3 }] };
    };
    const source = await done(file(video));
    expect(source).toMatchObject({ status: "done", found: 2, studied: 2, lessons: 1 });
    expect(calls).toHaveLength(1);
    const references = await all("references");
    for (const r of references) {
      const i = Number(r.name!.split(" ")[1]) - 1;
      // From its own scene, its own edges, and nothing of what is around it.
      expect(r.shown![0].atUs / 1.5e6).toBeGreaterThan(i + 1);
      expect(r.shown![0].atUs / 1.5e6).toBeLessThan(i + 2);
      r.shown![0].box.forEach((v, k) => expect(Math.abs(v - BOX[k])).toBeLessThan(0.7));
      expect(apart(await lookOf(await keptPicture(r.id)), await lookOf(await drawn(i + 1, THUMB)))).toBeLessThan(8);
    }
    // The same file under another name: known by what is in it.
    const moved = path.join(workdir, "moved.mp4");
    await copyFile(video, moved);
    const made = claude.calls.length;
    expect(await done(file(moved))).toMatchObject({ found: 2, known: 2, studied: 0 });
    expect(claude.calls).toHaveLength(made);
    // Neither its place nor its name went to Claude.
    expect(claude.calls.map((c) => wordsOf(c.call)).join()).not.toContain("lesson.mp4");
  });

  it("leaves out what the check finds to be none, and joins two that are one", { timeout: 60_000 }, async () => {
    const video = await film("mixed", [1, 2, 1, null]);
    claude.instead = (kind) => {
      if (kind === "look") return { about: "", examples: [seen(1, 1, { says: "First." }), seen(2, 2), seen(3, 1, { says: "Again." })], lessons: [{ text: "Both.", basis: "seen", examples: [1, 3], at: 1 }] };
      const answer = (n: number, over: object) => ({ n, take: "a", thumbnail: true, box: null, covered: "", over: null, sure: true, same: null, library: false, ...over });
      return kind === "check" ? { seen: [answer(1, {}), answer(2, { thumbnail: false, why: "a chart" }), answer(3, { same: 1 })] } : undefined;
    };
    const source = await done(file(video));
    expect(source).toMatchObject({ found: 1, lessons: 1, leftOut: [{ what: "Thumbnail 2", why: "Not a thumbnail: a chart" }] });
    expect((await all("references"))[0].shown![0].says).toBe("First. Again.");
    expect((await all("lessons"))[0].examples).toHaveLength(1);
  });

  it("knows one for the same as one an earlier call kept, when there are more than one call holds", { timeout: 90_000 }, async () => {
    // Twenty thumbnails, and then the first of them once more, smaller and lower, as in a recap.
    const video = await film("many", [...Array.from({ length: 20 }, (_, i) => i + 1), null, { n: 1, width: 384, left: 78, top: 420 }]);
    const many = [...Array.from({ length: 20 }, (_, i) => seen(i + 1, i + 1)), seen(21, 22, { box: [(78 / 540) * 100, (420 / 960) * 100, (384 / 540) * 100, (216 / 960) * 100] })];
    const checks: ThumbnailCall[] = [];
    claude.instead = (kind, call) => {
      if (kind === "look") return { about: "A lesson", examples: many, lessons: [] };
      if (kind !== "check") return undefined;
      checks.push(call);
      return checks.length === 2 ? { seen: [{ n: 21, take: "a", thumbnail: true, box: null, covered: "", over: null, sure: true, same: 1, library: false }] } : undefined;
    };
    expect(await done(file(video))).toMatchObject({ status: "done", found: 20 });
    expect(await all("references")).toHaveLength(20);
    expect(checks).toHaveLength(2);
    // What one call holds is asked as before; the next is also shown the kept ones, small and under their numbers, without judging them again.
    const judged = "Judged already, each under its number";
    expect(wordsOf(checks[0])).not.toContain(judged);
    expect(checks[0].content.filter((c) => c.type === "image")).toHaveLength(20);
    expect(wordsOf(checks[1])).toContain(judged);
    expect(checks[1].content.filter((c) => c.type === "image")).toHaveLength(2);
    expect(wordsOf(checks[1]).split("\n").filter((line) => /^\d+\. /.test(line))).toEqual(["21. Thumbnail 21"]);
  });

  it("recognises one the library has, when the check agrees", { timeout: 60_000 }, async () => {
    await done({ kind: "videos", name: "One", request: "", limit: 1, todo: [{ videoId: videoId(7) }] });
    const [there] = await all("references");
    expect(nearest(await lookOf(await drawn(7, THUMB)), [there])?.id).toBe(there.id);
    const video = await film("known", [null, 7]);
    claude.instead = (kind) => (kind === "look" ? { about: "", examples: [seen(1, 2, { says: "I love this one." })], lessons: [] } : kind === "check" ? { seen: [{ n: 1, take: "a", thumbnail: true, box: null, covered: "", sure: true, same: null, library: true }] } : undefined);
    expect(await done(file(video))).toMatchObject({ found: 1, known: 1, studied: 0 });
    expect(await all("references")).toEqual([expect.objectContaining({ id: there.id, kind: "published", shown: [expect.objectContaining({ says: "I love this one." })] })]);
  });

  it("says that it shows none, and studies a few frames as frames", { timeout: 60_000 }, async () => {
    const source = await done(file(await film("plain", [null, null])));
    expect(source).toMatchObject({ status: "done", note: expect.stringMatching(/^No thumbnails are shown in this video[^]*frame/) });
    expect((await all("references")).every((r) => r.kind === "frame")).toBe(true);
    expect(claude.made("check")).toBe(0);
  });

  it("goes on after a stop without looking again at what was looked at", { timeout: 60_000 }, async () => {
    const video = await film("stopped", [null, 1]);
    let id = "";
    claude.instead = (kind) => {
      if (kind === "look") return { about: "", examples: [seen(1, 2)], lessons: [] };
      if (kind === "check" && claude.made("check") === 1) void learner.stop(id);
      return undefined;
    };
    ({ id } = await learner.start(file(video)));
    await learner.idle();
    expect((await learner.sources())[0]).toMatchObject({ status: "stopped" });
    expect(await done(learner.resume(id))).toMatchObject({ status: "done", found: 1, studied: 1 });
    expect(claude.made("look")).toBe(1);
    // No half-written picture is left behind.
    const [folder] = (await readdir(path.join(workdir, "data", "thumbnail-library", "viewings"))).filter((f) => !f.endsWith(".json"));
    expect((await readdir(path.join(workdir, "data", "thumbnail-library", "viewings", folder))).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});
