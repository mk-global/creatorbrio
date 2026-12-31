/**
 * The Thumbnail Library's learning (#609), with stand-ins for YouTube and
 * Claude: that nothing known is studied twice, nothing asked for goes missing
 * without a word, what was done outlives a stop, and no picture or figure of
 * YouTube's is kept longer than it may be.
 */
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runTool } from "@/lib/video/media/tools";
import { similarTo } from "@/lib/video/thumbnails/alike";
import { ThumbnailFailure } from "@/lib/video/thumbnails/claude";
import { evenly, Learner, mixed, type LearnRequest } from "@/lib/video/thumbnails/learn";
import { membersOf } from "@/lib/video/thumbnails/search";
import { all, change, removeReference } from "@/lib/video/thumbnails/store";
import type { Source, ThumbnailReference } from "@/lib/video/thumbnails/types";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { picturesIn } from "@/lib/video/thumbnails/local";
import { claudeStandIn, drawn, studied, videoId, wordsOf, youtubeStandIn, type ClaudeStandIn, type YouTubeStandIn } from "./helpers/thumbnail-stand-ins";

let workdir: string;
let before: string;
let youtube: YouTubeStandIn;
let claude: ClaudeStandIn;
let learner: Learner;

beforeEach(async () => {
  before = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-thumbnails-test-")));
  process.chdir(workdir);
  vi.stubEnv("YOUTUBE_API_KEY", "");
  youtube = await youtubeStandIn((name, value) => vi.stubEnv(name, value));
  claude = claudeStandIn();
  learner = new Learner({ caller: claude.call });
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

const videos = (from: number, count: number): LearnRequest => ({ kind: "videos", name: "Some videos", request: "", limit: count, todo: Array.from({ length: count }, (_, i) => ({ videoId: videoId(from + i) })) });
const done = async (request: LearnRequest | Promise<Source>): Promise<Source> => {
  const { id } = await ("kind" in request ? learner.start(request) : request);
  await learner.idle();
  return (await learner.sources()).find((s) => s.id === id)!;
};
const references = () => all("references");
const patterns = () => all("patterns");

describe("learning from videos", () => {
  it("studies many together, places what several share in one pattern, and writes it up once", async () => {
    const source = await done(videos(1, 40));
    expect(source).toMatchObject({ status: "done", stage: null, found: 40, studied: 40, known: 0, newPatterns: 2, metPatterns: 0, leftOut: [], error: null });
    // 40 references are two studies, one placing and one writing: never a call for each.
    expect(claude.calls.map((c) => c.kind)).toEqual(["study", "study", "group", "write"]);
    expect(source.usage).toEqual({ calls: 4, estimatedUsd: 0.04 });
    const kept = await patterns();
    expect(kept.map((p) => p.name).sort()).toEqual(["One lone object", "Two rivals"]);
    expect(kept[0]).toMatchObject({ make: "Choose one thing.", fits: ["explainer"], preference: null });
    // Words are kept clear of where YouTube prints the length.
    expect(kept[0].layout[0].y + kept[0].layout[0].h).toBeLessThanOrEqual(84);
    expect([...membersOf(await references()).values()].map((m) => m.length)).toEqual([20, 20]);
    expect((await references()).every((r) => r.drafts === undefined && r.title?.startsWith("Title "))).toBe(true);
  });

  it("asks nothing again for videos it knows, not even their pictures", async () => {
    await done(videos(1, 6));
    const calls = claude.calls.length;
    youtube.asked.length = 0;
    const again = await done(videos(1, 6));
    expect(again).toMatchObject({ status: "done", found: 6, known: 6, studied: 0, usage: { calls: 0, estimatedUsd: 0 } });
    expect(claude.calls).toHaveLength(calls);
    expect(youtube.asked).toEqual([]);
    expect(await references()).toHaveLength(6);
  });

  it("reads later ones against what the library has, and adds examples instead of patterns", async () => {
    await done(videos(1, 6));
    const later = await done(videos(50, 6));
    expect(later).toMatchObject({ studied: 6, newPatterns: 0, metPatterns: 2 });
    expect(await patterns()).toHaveLength(2);
    // One study, with nothing left to place or to write.
    expect(claude.calls.slice(-1)[0].kind).toBe("study");
    expect(claude.made("group")).toBe(1);
    expect(claude.made("write")).toBe(1);
    expect(wordsOf(claude.calls.slice(-1)[0].call)).toContain("P1. One lone object");
  });

  it("studies the same picture of two videos once, and gives both what was understood", async () => {
    youtube.looksLike.set(2, 1);
    const source = await done(videos(1, 3));
    expect(source).toMatchObject({ found: 3, studied: 2, known: 1 });
    expect(studied(claude.calls[0].call)).toBe(2);
    const all = await references();
    expect(all.find((r) => r.videoId === videoId(2))!.sameAs).toBe(all.find((r) => r.videoId === videoId(1))!.id);
  });

  it("says which ones it left out and why", async () => {
    youtube.hidden.add(2);
    const source = await done(videos(1, 3));
    expect(source).toMatchObject({ status: "done", found: 2, studied: 2 });
    expect(source.leftOut).toEqual([{ what: `youtube.com/watch?v=${videoId(2)}`, why: expect.stringContaining("private") }]);
  });

  it("keeps the ones YouTube did not answer about, says so, and takes them in when it goes on", async () => {
    youtube.away.add(2);
    youtube.pictureless.add(3);
    const source = await done(videos(1, 4));
    expect(source).toMatchObject({ status: "failed", error: { code: "unreachable", message: expect.stringContaining("2 videos") }, found: 2, studied: 2, leftOut: [] });
    youtube.away.clear();
    youtube.pictureless.clear();
    expect(await done(learner.resume(source.id))).toMatchObject({ status: "done", error: null, found: 4, studied: 4, leftOut: [] });
    // Nobody waits for each of many when none can be reached.
    youtube.away = new Set(Array.from({ length: 100 }, (_, i) => 100 + i));
    const asked = youtube.asked.length;
    expect(await done(videos(100, 100))).toMatchObject({ status: "failed", found: 0, error: { message: expect.stringContaining("100 videos") } });
    expect(youtube.asked.length - asked).toBe(24);
  });

  it("counts the ones it could not study, and tries only those once more when asked", async () => {
    claude.instead = (kind, call) => (kind === "study" ? { seen: studied(call) > 1 ? [{ n: 1, idea: "Only one", comp: "split", uses: [] }] : [], drafts: [] } : undefined);
    const source = await done(videos(1, 6));
    const without = (await references()).filter((r) => !r.study).length;
    expect(without).toBeGreaterThan(0);
    expect(source).toMatchObject({ status: "done", found: 6, unstudied: without });
    claude.instead = () => undefined;
    const calls = claude.calls.length;
    expect(await done(learner.resume(source.id))).toMatchObject({ status: "done", unstudied: 0, studied: 6 });
    expect(studied(claude.calls[calls].call)).toBe(without);
  });

  it("asks once more for the ones an answer passed over, and says so when that fails too", async () => {
    claude.instead = (kind, call) => (kind === "study" && studied(call) === 4 ? { seen: [{ n: 1, idea: "Only one", comp: "split", uses: [] }], drafts: [] } : kind === "study" && studied(call) === 1 ? { seen: [], drafts: [] } : undefined);
    const source = await done(videos(1, 4));
    expect(source.status).toBe("done");
    const all = await references();
    // 1 of 4, then 2 of the 3 left out (in halves of 2 and 1), and the last one is told.
    expect(all.filter((r) => r.study)).toHaveLength(3);
    expect(all.find((r) => !r.study)!.problem).toContain("no usable description");
  });

  it("keeps what was done when the plan is used up, and goes on from there without repeating it", async () => {
    let studies = 0;
    claude.instead = (kind) => (kind === "study" && ++studies > 1 ? new ThumbnailFailure("plan", "Your plan is at its limit.") : undefined);
    // Two waves: the first has four studies, of which only one succeeds.
    const stopped = await done(videos(1, 40));
    expect(stopped).toMatchObject({ status: "failed", error: { code: "plan" }, found: 40, studied: 20 });
    expect((await references()).filter((r) => r.drafts)).toHaveLength(20);
    claude.instead = () => undefined;
    const calls = claude.calls.length;
    const finished = await done(learner.resume(stopped.id));
    expect(finished).toMatchObject({ status: "done", studied: 40, newPatterns: 2, error: null });
    expect(claude.calls.slice(calls).map((c) => c.kind)).toEqual(["study", "group", "write"]);
    expect(studied(claude.calls[calls].call)).toBe(20);
    expect((await references()).some((r) => r.drafts)).toBe(false);
  });

  it("stops when asked, and gives up after failures in a row rather than trying for ever", async () => {
    claude.instead = async (kind, _call, signal) => {
      if (kind === "study") await new Promise((resolve) => signal.addEventListener("abort", resolve));
    };
    const { id } = await learner.start(videos(1, 3));
    await vi.waitFor(() => expect(claude.made("study")).toBe(1));
    await learner.stop(id);
    await learner.idle();
    expect((await learner.sources())[0]).toMatchObject({ status: "stopped", error: null, found: 3, studied: 0 });

    claude.instead = () => new ThumbnailFailure("unusable", "No.");
    const calls = claude.calls.length;
    expect(await done(learner.resume(id))).toMatchObject({ status: "failed", error: { code: "unusable" } });
    expect(claude.calls.length - calls).toBeLessThanOrEqual(4);
  });

  it("looks for several at once and studies them one after the other, and stops one that waits at once", async () => {
    let searching = 0;
    let most = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    claude.instead = async (kind, call) => {
      if (kind !== "find") return undefined;
      most = Math.max(most, ++searching);
      await held;
      searching--;
      return { searched: true, channels: [], videos: [{ url: `https://youtu.be/${videoId(Number(wordsOf(call).match(/\d+/)![0]))}`, channel: "x" }] };
    };
    const research = (n: number): LearnRequest => ({ kind: "research", name: `wish ${n}`, request: `wish ${n}`, limit: 1 });
    const started = [];
    for (const n of [1, 2, 3, 4, 5]) started.push(await learner.start(research(n)));
    await vi.waitFor(() => expect(claude.made("find")).toBe(3));
    await learner.stop(started[4].id);
    await vi.waitFor(async () => expect((await learner.sources())[0]).toMatchObject({ name: "wish 5", status: "stopped", error: null }));
    release();
    await learner.idle();
    expect(most).toBe(3);
    expect((await learner.sources()).map((s) => s.status)).toEqual(["stopped", "done", "done", "done", "done"]);
    expect(await patterns()).toHaveLength(1);
  });

  it("counts a pattern as new for the collection that found it, also when the next one was already waiting", async () => {
    const both = await Promise.all([[1, 2], [3, 4]].map((n) => learner.start({ kind: "videos", name: "v", request: "", limit: 2, todo: n.map((i) => ({ videoId: videoId(i) })) })));
    await learner.idle();
    const sources = await learner.sources();
    const counts = both.map(({ id }) => sources.find((s) => s.id === id)!).map((s) => [s.newPatterns, s.metPatterns]).sort();
    expect(counts).toEqual([[0, 2], [2, 0]]);
    expect(sources[0]).not.toHaveProperty("began");
  });

  it("tells a source its server left behind as stopped", async () => {
    await done(videos(1, 2));
    await change("sources", (items) => void Object.assign(items[0], { status: "running", pid: 2 ** 22 + 1 }));
    expect((await learner.sources())[0]).toMatchObject({ status: "stopped", error: { code: "interrupted" } });
  });

  it("keeps a discarded one out, also when it is met again", async () => {
    await done(videos(1, 2));
    const [first] = await references();
    await change("references", (items) => void (items[0].verdict = "discarded"));
    const calls = claude.calls.length;
    youtube.looksLike.set(9, 1);
    await done(videos(1, 1));
    await done(videos(9, 1));
    expect(claude.calls).toHaveLength(calls);
    expect((await references()).filter((r) => r.verdict === "discarded")).toHaveLength(2);
    expect([...membersOf(await references()).values()].flat().map((r) => r.id)).not.toContain(first.id);
  });

  it("studies one anew without losing what was there or what the person put right", async () => {
    await done(videos(1, 2));
    const [{ id }] = await references();
    await change("references", (items) => void Object.assign(items[0], { corrected: ["idea"], study: { ...items[0].study!, idea: "What I see" } }));
    claude.instead = (kind) => (kind === "study" ? new ThumbnailFailure("plan", "No.") : undefined);
    await done(learner.again(id));
    expect((await references())[0].study!.idea).toBe("What I see");
    claude.instead = (kind) => (kind === "study" ? { seen: [{ n: 1, idea: "Another", promise: "A new promise", comp: "split", uses: ["P2"] }], drafts: [] } : undefined);
    await done(learner.again(id));
    expect((await references())[0]).toMatchObject({ study: { idea: "What I see", promise: "A new promise" } });
    expect((await references())[0].patterns).toHaveLength(1);
    expect((await references())[0].again).toBeUndefined();
  });

  it("studies only the one that is asked for, and leaves its stopped collection as it was", async () => {
    let studies = 0;
    claude.instead = async (kind, _call, signal) => {
      if (kind === "study" && ++studies > 1) await new Promise((resolve) => signal.addEventListener("abort", resolve));
    };
    const { id } = await learner.start(videos(1, 60));
    await vi.waitFor(async () => expect((await references()).some((r) => r.study)).toBe(true), 10_000);
    await learner.stop(id);
    await learner.idle();
    const before = (await references()).filter((r) => r.study);
    claude.instead = () => undefined;
    const calls = claude.calls.length;
    const after = await done(learner.again(before[0].id));
    expect(after).toMatchObject({ id, status: "stopped", error: null });
    expect(claude.calls.slice(calls).filter((c) => c.kind === "study").map((c) => studied(c.call))).toEqual([1]);
    expect((await references()).filter((r) => r.study)).toHaveLength(before.length);
    // Going on still does the rest.
    expect(await done(learner.resume(id))).toMatchObject({ status: "done", studied: 60 });
  });

  it("follows a pattern that is joined or removed while something is being studied", async () => {
    await done(videos(1, 6));
    const [a, b] = await patterns();
    for (const [from, into] of [[a.id, b.id], [b.id, null]] as const) {
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      claude.instead = async (kind) => void (kind === "study" && (await held));
      const made = claude.made("study");
      await learner.start(videos(into ? 50 : 70, 6));
      await vi.waitFor(() => expect(claude.made("study")).toBe(made + 1), 10_000);
      await learner.removePattern(from, into);
      release();
      await learner.idle();
      const known = new Set((await patterns()).map((p) => p.id));
      expect((await references()).flatMap((r) => r.patterns).filter((p) => !known.has(p))).toEqual([]);
      if (into) expect((await references()).every((r) => r.patterns.includes(into))).toBe(true);
    }
  });

  it("joins two patterns into each other only once", async () => {
    await done(videos(1, 4));
    const [a, b] = await patterns();
    const joined = await Promise.allSettled([learner.removePattern(a.id, b.id), learner.removePattern(b.id, a.id)]);
    expect(joined.map((j) => j.status)).toEqual(["fulfilled", "rejected"]);
    expect((await patterns()).map((p) => p.id)).toEqual([b.id]);
    expect((await references()).every((r) => r.patterns.join() === b.id)).toBe(true);
  });

  it("adds nothing to the patterns a person chose, also when placing them had failed before", async () => {
    claude.instead = (kind) => (kind === "group" ? new ThumbnailFailure("plan", "No.") : undefined);
    const { id } = await done(videos(1, 2));
    await change("references", (items) => void Object.assign(items[0], { patterns: ["pat-mine"], corrected: ["patterns"] }));
    claude.instead = () => undefined;
    await done(learner.resume(id));
    const [chosen, other] = await references();
    expect(chosen.patterns).toEqual(["pat-mine"]);
    expect(chosen.drafts).toBeUndefined();
    expect(other.patterns).toHaveLength(1);
  });

  it("hands a study on when the reference it was made for is removed", async () => {
    youtube.looksLike.set(2, 1);
    await done(videos(1, 2));
    const [first, second] = await references();
    await removeReference(first.id);
    expect(await references()).toEqual([expect.objectContaining({ id: second.id, study: first.study, patterns: first.patterns })]);
    expect((await references())[0].sameAs).toBeUndefined();
  });
});

describe("what YouTube says", () => {
  it("with a key a channel's own list is read, Shorts are passed over and counted, and views are kept with their date", async () => {
    vi.stubEnv("YOUTUBE_API_KEY", "stand-in-key");
    youtube.uploads = [2, 4, 6].map((n) => ({ n, seconds: n === 4 ? 40 : 700 }));
    const source = await done({ kind: "channel", name: "@even", request: "https://www.youtube.com/@even", limit: 50 });
    expect(source).toMatchObject({ status: "done", name: "Even Channel", found: 2, note: expect.stringMatching(/2 of its newest videos[^]*1 of 3 minutes or less/) });
    expect(claude.made("find")).toBe(0);
    expect((await references())[0].facts).toMatchObject({ views: 1200, publishedAt: "2026-01-02T00:00:00.000Z", readAt: expect.any(String) });
    // Its newest are looked for again, and only what is new is studied.
    youtube.uploads.unshift({ n: 8, seconds: 700 });
    const calls = claude.calls.length;
    expect(await done(learner.resume(source.id, true))).toMatchObject({ found: 3, studied: 3 });
    expect(studied(claude.calls[calls].call)).toBe(1);
  });

  it.each([
    ["a channel", { kind: "channel", name: "@even", request: "https://www.youtube.com/@even", limit: 50 }],
    ["a request in words that leads to a channel", { kind: "research", name: "even", request: "even ones", limit: 50 }],
  ] as [string, LearnRequest][])("is never written down with what is still to be taken in, and the key is in no address: %s", async (_what, request) => {
    vi.stubEnv("YOUTUBE_API_KEY", "stand-in-key");
    youtube.uploads = [2, 4].map((n) => ({ n, seconds: 700 }));
    claude.instead = async (kind, _call, signal) => {
      if (kind === "find") return { searched: true, channels: [{ url: "https://www.youtube.com/@even", name: "Even Channel", why: "" }], videos: [] };
      if (kind === "study") await new Promise((resolve) => signal.addEventListener("abort", resolve));
    };
    const first = await learner.start(videos(1, 1));
    await vi.waitFor(() => expect(claude.made("study")).toBe(1));
    const { id } = await learner.start(request);
    await vi.waitFor(async () => expect((await all("sources")).find((s) => s.id === id)!.todo).toHaveLength(2), 10_000);
    await learner.stop(id);
    expect(await readFile(path.join(workdir, "data/thumbnail-library/sources.json"), "utf8")).not.toMatch(/"views"|"publishedAt"|"seconds"/);
    expect(youtube.asked.filter((a) => a.startsWith("/videos"))).toHaveLength(1);
    expect(youtube.asked.join()).not.toContain("stand-in-key");
    await learner.stop(first.id);
  });

  it("is forgotten after 30 days, key or no key", async () => {
    await done(videos(1, 2));
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    await change("references", (items) => items.forEach((r, i) => (r.facts = { views: 5, publishedAt: null, seconds: 60, readAt: daysAgo(i ? 29 : 31) })));
    expect((await references()).map((r) => r.facts?.views)).toEqual([undefined, 5]);
    expect(await readFile(path.join(workdir, "data/thumbnail-library/references.json"), "utf8")).not.toContain(daysAgo(31).slice(0, 10));
  });

  it("keeps none of its pictures", async () => {
    await done(videos(1, 3));
    expect(await readdir(path.join(workdir, "data/thumbnail-library"))).toEqual(expect.not.arrayContaining(["pictures"]));
  });

  it("without a key a channel is searched for on the web, and other channels' videos are not taken for its own", async () => {
    claude.instead = (kind) => (kind === "find" ? { searched: true, channels: [{ url: "https://www.youtube.com/@even", name: "Even Channel", why: "" }], videos: [1, 2, 3, 4].map((n) => ({ url: `https://youtu.be/${videoId(n)}`, channel: "Even Channel" })) } : undefined);
    const source = await done({ kind: "channel", name: "@even", request: "https://www.youtube.com/@even", limit: 50 });
    expect(source).toMatchObject({ status: "done", found: 2, note: expect.stringContaining("not all of the channel") });
    expect((await references()).map((r) => r.channel)).toEqual(["Even Channel", "Even Channel"]);
  });

  it("does not search the web again when YouTube did not answer whose the found videos are", async () => {
    claude.instead = (kind) => (kind === "find" ? { searched: true, channels: [{ url: "https://www.youtube.com/@even", name: "Even Channel", why: "" }], videos: [1, 2, 3, 4].map((n) => ({ url: `https://youtu.be/${videoId(n)}`, channel: "Even Channel" })) } : undefined);
    youtube.away = new Set([1, 2, 3, 4]);
    const source = await done({ kind: "channel", name: "@even", request: "https://www.youtube.com/@even", limit: 50 });
    expect(source).toMatchObject({ status: "failed", error: { code: "unreachable" }, found: 0 });
    youtube.away.clear();
    expect(await done(learner.resume(source.id))).toMatchObject({ status: "done", found: 2, leftOut: [] });
    expect((await references()).map((r) => r.channel)).toEqual(["Even Channel", "Even Channel"]);
    expect(claude.made("find")).toBe(1);
  });

  it("a search that could not be made is told, and is no empty result", async () => {
    claude.instead = (kind) => (kind === "find" ? { searched: false, channels: [], videos: [] } : undefined);
    expect(await done({ kind: "research", name: "x", request: "business", limit: 25 })).toMatchObject({ status: "failed", error: { code: "no_web_search" }, found: 0 });
  });
});

describe("what is on this computer", () => {
  it("studies every picture of a folder and the folders in it, once each, and says which could not be read", async () => {
    const folder = path.join(workdir, "mine");
    await mkdir(path.join(folder, "more"), { recursive: true });
    await writeFile(path.join(folder, "a.jpg"), await drawn(1));
    await writeFile(path.join(folder, "copy of a.jpg"), await drawn(1));
    await writeFile(path.join(folder, "a smaller.jpg"), await drawn(1, { width: 320, height: 240 }));
    await writeFile(path.join(folder, "more", "b.png"), await drawn(2));
    await writeFile(path.join(folder, "broken.jpg"), "not a picture");
    await writeFile(path.join(folder, "notes.txt"), "hello");
    const source = await done({ kind: "folder", name: "mine", request: folder, limit: 100 });
    expect(source).toMatchObject({ status: "done", found: 3, studied: 2, known: 1, leftOut: [{ what: "broken.jpg", why: expect.any(String) }] });
    // What Claude is told holds neither a file's name nor its place.
    expect(claude.calls.every((c) => !/smaller|mine|\.jpg|\.png/.test(wordsOf(c.call)))).toBe(true);
    expect(await readdir(path.join(workdir, "data/thumbnail-library/pictures"))).toHaveLength(3);
  });

  it("says when folders lie too deep to be read", async () => {
    const folder = path.join(workdir, "mine");
    const deep = path.join(folder, "2/3/4/5/6");
    await mkdir(deep, { recursive: true });
    await writeFile(path.join(deep, "deep.jpg"), await drawn(1));
    await expect(picturesIn(folder, 10)).rejects.toThrow("first 5 levels");
    await writeFile(path.join(folder, "2/3/4/5", "in reach.jpg"), await drawn(2));
    expect(await done({ kind: "folder", name: "mine", request: folder, limit: 10 })).toMatchObject({ found: 1, leftOut: [{ what: "One folder far inside", why: expect.stringContaining("five levels") }] });
  });

  it("says how many it did not take when there are more than were asked for", async () => {
    const folder = path.join(workdir, "mine");
    await mkdir(folder);
    for (const n of [1, 2, 3]) await writeFile(path.join(folder, `${n}.jpg`), await drawn(n));
    expect((await done({ kind: "folder", name: "mine", request: folder, limit: 2 })).leftOut).toEqual([{ what: "1 more pictures", why: "You asked for at most 2." }]);
  });

  it.skipIf(FFMPEG_MISSING)("tells a video's own cover from its frames, and calls neither a published thumbnail", async () => {
    const film = path.join(workdir, "film.mp4");
    await runTool("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:d=8:r=10", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-y", film], { timeoutMs: 60_000 });
    const frames = await done({ kind: "video_file", name: "film.mp4", request: film, limit: 1 });
    expect(frames.note).toContain("A frame is not a thumbnail");
    // Nobody made it as a thumbnail, so it is no evidence of a technique.
    expect(await patterns()).toEqual([]);
    expect(new Set((await references()).map((r) => r.kind))).toEqual(new Set(["frame"]));
    // It was looked inside first, and showed none.
    expect(claude.calls[0].kind).toBe("look");
    expect(wordsOf(claude.calls.find((c) => c.kind === "study")!.call)).toContain("nobody made as a thumbnail");

    const covered = path.join(workdir, "covered.mp4");
    const cover = path.join(workdir, "its-cover-art.jpg");
    await writeFile(cover, await drawn(5));
    await runTool("ffmpeg", ["-v", "error", "-i", film, "-i", cover, "-map", "0", "-map", "1", "-c", "copy", "-disposition:v:1", "attached_pic", "-y", covered], { timeoutMs: 60_000 });
    const source = await done({ kind: "video_file", name: "covered.mp4", request: covered, limit: 1 });
    expect(source).toMatchObject({ status: "done", found: 1, note: expect.stringContaining("not known") });
    expect((await references()).at(-1)).toMatchObject({ kind: "cover", name: "covered.mp4", videoId: null, title: null });
  });
});

describe("taking them in", () => {
  it("takes one of each channel in turn, and none twice", () => {
    const of = (...ids: string[]) => ids.map((id) => ({ videoId: id }));
    expect(mixed([of("a", "b", "c"), of("d"), of("a", "e")], 5)).toEqual(of("a", "d", "b", "e", "c"));
    expect(mixed([of("a", "b", "c")], 2)).toEqual(of("a", "b"));
  });
  it("divides evenly, so no study holds one or two left over", () => {
    expect(evenly(Array.from({ length: 62 }, (_, i) => i), 30).map((g) => g.length)).toEqual([21, 20, 21]);
    expect(evenly([], 30)).toEqual([]);
  });
  it("finds the most similar composition first", async () => {
    await done(videos(1, 6));
    const [first, ...others] = await references();
    const near: ThumbnailReference = { ...others[0], id: "near", look: { ...first.look, bytes: "x" } };
    expect(similarTo(first, [first, ...others, near], 3)[0].id).toBe("near");
  });
});
