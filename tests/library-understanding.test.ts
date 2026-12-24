/**
 * Understanding every collected video by itself (#534): what a part shows,
 * how answers become moments that tile the video, names carried from video to
 * video, and a run that keeps what it paid for, never pays twice, pauses, and
 * stops asking when it gets nothing. The model and the frames are stubs.
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { analyserKey, SHOTS, SHOTS_FILE, SUBTITLES } from "@/lib/video/library/analysers";
import { MAX_CALLS, type CallOutcome } from "@/lib/video/library/scene-run";
import { SceneRunLock } from "@/lib/video/library/scene-run-lock";
import { SceneSpendLedger } from "@/lib/video/library/scene-spend";
import { sentencesOf } from "@/lib/video/library/scenes";
import { readAnalysis } from "@/lib/video/library/snapshot";
import { clean, jsonObject } from "@/lib/video/library/understanding/answer";
import { claudeUnderstandingCaller, lastResult, understandingArgs, type UnderstandingOutcome, type UnderstandingRequest } from "@/lib/video/library/understanding/caller";
import { Understandings, understandingEnabled, type UnderstandingOptions } from "@/lib/video/library/understanding/run";
import { knownPeople, storyFromAnswer } from "@/lib/video/library/understanding/story";
import { momentsFit, readUnderstanding, stillPath, understandingIdentity } from "@/lib/video/library/understanding/store";
import { frameTimes, PART_FRAMES, partEnd, partFromAnswer, partInput } from "@/lib/video/library/understanding/watch";
import { CollectionStore } from "@/lib/video/media/collections";
import { MediaRegistry } from "@/lib/video/media/registry";
import type { Shot } from "@/types/source-library";
import { analysedFilm, DIALOGUE, filmCollection, objectDir, S, sceneMediaId, SHOTS_A, shotsOf, transcript } from "./helpers/scene-fixtures";

const moment = (firstShot: number, lastShot: number, more: Record<string, unknown> = {}) => ({ firstShot, lastShot, newScene: false, place: "a lab", seen: `Shots ${firstShot} to ${lastShot}.`, people: [], kinds: ["action"], reading: "", feeling: "calm", still: { shot: firstShot, shows: "a bench" }, picture: "wide", worth: 1, ...more });
const numbered = (n: number) => shotsOf(...Array.from({ length: n }, () => 4));

describe("a part of a video", () => {
  it("shows whole shots, a frame for about every four seconds, inside the shot", () => {
    const [short, long] = shotsOf(1, 16);
    expect(frameTimes(short)).toEqual([500_000]);
    expect(frameTimes(long)).toEqual([3 * S, 7 * S, 11 * S, 15 * S]);
    const shots = numbered(500);
    expect(partEnd(shots, 0)).toBe(PART_FRAMES);
    // What is left would be a scrap, so the part takes it.
    expect(partEnd(numbered(PART_FRAMES + 10), 0)).toBe(PART_FRAMES + 10);
    // One shot longer than a part is shown whole rather than never.
    expect(partEnd(shotsOf(PART_FRAMES * 8, 4), 0)).toBeGreaterThan(0);
  });

  it("gives each shot its words and pictures, and who and what came before", () => {
    const items = partInput(SHOTS_A, 1, 4, sentencesOf(transcript("m", DIALOGUE)), [{ who: "Thom", look: "a red scarf", known: "called Thom" }], ["They land."]);
    const text = items.flatMap((i) => ("text" in i ? [i.text] : [])).join("\n");
    expect(text).toContain("- Thom: a red scarf (called Thom)");
    expect(text).toContain("- They land.");
    expect(text).toContain("shots 2 to 4");
    expect(text).toContain("[Shot 2, 0:04.0-0:08.0]\nSaid at 0:05.0: Look Celia, we have to go.");
    expect(text).not.toContain("jerk");
    expect(items.filter((i) => "frameUs" in i)).toHaveLength(3);
    // A shot shown by one picture needs no number for it.
    expect(text).not.toContain("picture 1");
  });

  it("keeps the very picture that is named, of a long shot shown by several", () => {
    const shots = shotsOf(16, 4);
    expect(partInput(shots, 0, 2, [], [], []).flatMap((i) => ("text" in i ? [i.text] : ["*"])).slice(0, 4)).toEqual([expect.stringContaining("Shot 1, picture 1 of 4, at 0:02.0:"), "*", "Shot 1, picture 2 of 4, at 0:06.0:", "*"]);
    const stillOf = (still: unknown) => partFromAnswer({ moments: [moment(1, 2, { still })] }, shots, 0, 2).moments[0].still.atUs;
    expect(stillOf({ shot: 1, picture: 4, shows: "a door" })).toBe(14 * S);
    expect(stillOf({ shot: 1, picture: 1, shows: "a door" })).toBe(2 * S);
    // Without a picture it holds, the middle one.
    for (const picture of [undefined, 0, 9, "x"]) expect(stillOf({ shot: 1, picture })).toBe(10 * S);
    // A picture number says nothing about another shot.
    expect(stillOf({ shot: 7, picture: 1 })).toBe(10 * S);
  });

  it("keeps the times of the shots with credits printed over them, its own only", () => {
    const printedOf = (printed: unknown) => partFromAnswer({ moments: [moment(1, 3, { printed }), moment(4, 5)] }, numbered(5), 0, 5).moments.map((m) => m.printed);
    expect(printedOf([2, 3, 4])).toEqual([[{ startUs: 4 * S, endUs: 8 * S }, { startUs: 8 * S, endUs: 12 * S }], []]);
    for (const none of [undefined, [], "2", [0, 9, "x", null]]) expect(printedOf(none)).toEqual([[], []]);
  });

  it("lays an answer's moments end to end over its shots, whatever gaps and overlaps it holds", () => {
    const shots = numbered(10);
    const { moments, next } = partFromAnswer({ moments: [moment(2, 3), moment(3, 5), moment(8, 9)], people: [] }, shots, 0, 10);
    expect(moments.map((m) => [m.firstShot, m.lastShot])).toEqual([[0, 2], [3, 6], [7, 9]]);
    expect(next).toBe(10);
  });

  it("leaves the last moment of a part to the next one, which may see it whole", () => {
    const shots = numbered(40);
    const part = partFromAnswer({ moments: [moment(1, 5), moment(6, 9), moment(10, 12)], people: [] }, shots, 0, 12);
    expect([part.moments.length, part.next]).toEqual([2, 9]);
    // A part that is one moment is kept, so the video always goes forward.
    expect(partFromAnswer({ moments: [moment(1, 12)], people: [] }, shots, 0, 12).next).toBe(12);
    // And all of it when watching the last one again would gain less than half of the part.
    expect(partFromAnswer({ moments: [moment(1, 1), moment(2, 12)], people: [] }, shots, 0, 12)).toMatchObject({ next: 12, moments: [{ lastShot: 0 }, { lastShot: 11 }] });
  });

  it("shows no more than a part's worth of pictures of one shot, however long", () => {
    const shots = shotsOf(PART_FRAMES * 8, 4);
    expect(frameTimes(shots[0])).toHaveLength(PART_FRAMES);
    expect(partInput(shots, 0, partEnd(shots, 0), [], [], []).filter((i) => "frameUs" in i)).toHaveLength(PART_FRAMES);
  });

  it("refuses an answer that does not cover it or does not say what is seen, and keeps only known values", () => {
    const shots = numbered(20);
    expect(() => partFromAnswer({ moments: [] }, shots, 0, 20)).toThrow("no moments");
    expect(() => partFromAnswer({ moments: [moment(1, 4)] }, shots, 0, 20)).toThrow("before half");
    expect(() => partFromAnswer({ moments: [moment(1, 20, { seen: " " })] }, shots, 0, 20)).toThrow("what is seen");
    const [m] = partFromAnswer({ moments: [moment(1, 20, { kinds: ["reveal", "nonsense"], worth: 9, people: [{ who: "Thom", basis: "sure" }], still: { shot: 99 } })] }, shots, 0, 20).moments;
    expect([m.kinds, m.worth, m.people, m.printed]).toEqual([["reveal"], 0, [{ who: "Thom", basis: "unknown" }], []]);
    expect(m.still.atUs).toBeLessThan(80 * S);
  });

  it("takes a video that is one shot, or two", () => {
    for (const n of [1, 2]) expect(partFromAnswer({ moments: [moment(1, 1)], people: [] }, numbered(n), 0, n)).toMatchObject({ next: n, moments: [{ firstShot: 0, lastShot: n - 1 }] });
  });

  it("reads the JSON object out of an answer and cleans its text", () => {
    expect(jsonObject('Here:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => jsonObject("no")).toThrow("no JSON object");
    expect(() => jsonObject("{a}")).toThrow("not valid JSON");
    expect(clean("a\u202Eb\n  c", 50)).toBe("a b c");
    expect(clean("one two three four", 12)).toBe("one two...");
  });
});

describe("the whole video", () => {
  const watched = partFromAnswer({ moments: [moment(1, 2, { people: [{ who: "a man in a red scarf", basis: "unknown" }, { who: "a pilot", basis: "unknown" }] }), moment(3, 4)], people: [] }, SHOTS_A, 0, 4).moments;
  const answer = {
    synopsis: "Two people part.",
    people: [
      { name: "Thom", named: true, notes: ["P1", 2], evidence: "0:01 Thom", look: "red scarf", role: "pilot", arc: "leaves" },
      { name: "Celia", named: true, notes: [2], evidence: "0:05 Celia", look: "", role: "", arc: "" },
      { name: "a guard", named: false, notes: [9], evidence: "", look: "", role: "", arc: "" },
    ],
    threads: [{ title: "Parting", story: "They part.", moments: [2, 1, 9] }],
    links: [{ kind: "payoff", moments: ["M1", 2], why: "It pays off." }, { kind: "other", moments: [1], why: "x" }],
    relationships: [{ between: ["Thom", "Celia"], what: "They argue.", moments: [1] }],
    themes: [{ theme: "leaving", moments: [2], note: "" }],
    corrections: [{ moment: 2, field: "seen", wrong: "x", right: "The laser is readied." }],
  };

  it("names someone by a description only one person has, corrects its notes, and keeps only real moments", () => {
    const { moments, story, corrected } = storyFromAnswer(answer, SHOTS_A, watched);
    expect(moments[0].people).toEqual([{ who: "Thom", basis: "context" }, { who: "a pilot", basis: "unknown" }]);
    expect([moments[1].seen, corrected]).toEqual(["The laser is readied.", 1]);
    expect(story.threads[0].moments).toEqual(["m0001", "m0002"]);
    expect(story.links).toEqual([{ kind: "payoff", moments: ["m0001", "m0002"], why: "It pays off." }]);
    expect(momentsFit(moments, SHOTS_A)).toBe(true);
    expect(momentsFit(moments, shotsOf(4, 4, 4, 5))).toBe(false);
    expect(() => storyFromAnswer({ people: [] }, SHOTS_A, watched)).toThrow("no synopsis");
  });

  it("gives later videos the named people, those in most videos first", () => {
    const { story } = storyFromAnswer(answer, SHOTS_A, watched);
    const other = { ...story, people: story.people.filter((p) => p.name === "Celia") };
    expect(knownPeople([story, other]).map((p) => p.who)).toEqual(["Celia", "Thom"]);
  });
});

it("asks the CLI with no tools, settings, memory or session, and reads its last result", () => {
  const args = understandingArgs("prompt", 3);
  for (const [flag, value] of [["--tools", ""], ["--setting-sources", ""], ["--max-budget-usd", "3"], ["--model", "claude-opus-5-6"]]) expect(args[args.indexOf(flag) + 1]).toBe(value);
  expect(args).toEqual(expect.arrayContaining(["--no-session-persistence", "--strict-mcp-config"]));
  expect(lastResult('{"type":"assistant"}\n{"type":"result","total_cost_usd":0.4,"result":"{}"}\n')).toMatchObject({ total_cost_usd: 0.4, result: "{}" });
  expect(lastResult("")).toBeNull();
  expect([understandingEnabled({ NODE_ENV: "test" }), understandingEnabled({ NODE_ENV: "test", CREATORBRIO_UNDERSTANDING: "off" })]).toEqual([true, false]);
});

it("marks a request Claude would not take and did not charge for as refused, and nothing else", async () => {
  const cli = path.join(work, "claude");
  await writeFile(cli, `#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' "$STUB_RESULT"\nexit 1\n`, { mode: 0o755 });
  vi.stubEnv("CLAUDE_CLI_PATH", cli);
  const refused: boolean[] = [];
  for (const [status, costUsd] of [[400, 0], [413, 0], [422, 0], [401, 0], [429, 0], [529, 0], [undefined, 0], [400, 0.2]] as const) {
    vi.stubEnv("STUB_RESULT", JSON.stringify({ type: "result", is_error: true, total_cost_usd: costUsd, api_error_status: status }));
    const outcome = await claudeUnderstandingCaller()({ system: "prompt", content: [], capUsd: 3 }, new AbortController().signal);
    expect([outcome.status, outcome.costUsd]).toEqual(["failed", costUsd]);
    refused.push(outcome.refused === true);
  }
  // An account out of credit or at its limit is answered as an invalid request, and is no fault of the video.
  for (const result of ["Credit balance is too low", "You have reached your specified API usage limits.", "This organization has been disabled."]) {
    vi.stubEnv("STUB_RESULT", JSON.stringify({ type: "result", is_error: true, total_cost_usd: 0, api_error_status: 400, result }));
    refused.push((await claudeUnderstandingCaller()({ system: "prompt", content: [], capUsd: 3 }, new AbortController().signal)).refused === true);
  }
  // Too long for the CLI itself, which sends nothing and gives no status.
  vi.stubEnv("STUB_RESULT", JSON.stringify({ type: "result", is_error: true, total_cost_usd: 0, terminal_reason: "blocking_limit", result: "Prompt is too long" }));
  refused.push((await claudeUnderstandingCaller()({ system: "prompt", content: [], capUsd: 3 }, new AbortController().signal)).refused === true);
  vi.unstubAllEnvs();
  expect(refused).toEqual([true, true, true, false, false, false, false, false, false, false, false, true]);
});

// ---------------------------------------------------------------------------

let work: string;
let dataDir: string;
const open: Understandings[] = [];
beforeEach(async () => {
  work = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-understanding-test-")));
  dataDir = path.join(work, "data");
});
afterEach(async () => {
  for (const u of open.splice(0)) {
    u.stop();
    await u.idle();
  }
  await rm(work, { recursive: true, force: true });
});

const registry = () => new MediaRegistry({ dataDir });
const ledger = () => new SceneSpendLedger(registry(), "understanding");
const ok = (value: unknown, costUsd = 0.4): CallOutcome => ({ status: "succeeded", output: JSON.stringify(value), costUsd });
const FREE: CallOutcome = { status: "failed", costUsd: 0, message: "signed out" };
const HUNG: CallOutcome = { status: "uncertain", costUsd: null, message: "the model call timed out" };
const REFUSED: UnderstandingOutcome = { status: "failed", costUsd: 0, message: "refused", refused: true };
const STORY = { synopsis: "It happens.", people: [{ name: "Thom", named: true, notes: [], evidence: "Thom", look: "red scarf", role: "pilot", arc: "" }], threads: [], links: [], relationships: [], themes: [], corrections: [] };

/** A model that watches each part as two moments and tells the whole, unless `outcome` says otherwise. */
function model(outcome: (call: number, request: UnderstandingRequest) => UnderstandingOutcome | null | Promise<UnderstandingOutcome | null> = () => null) {
  const calls: string[] = [];
  const caller = async (request: UnderstandingRequest): Promise<UnderstandingOutcome> => {
    const text = request.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
    calls.push(text);
    const said = await outcome(calls.length, request);
    if (said) return said;
    const part = /shots (\d+) to (\d+)\./.exec(text);
    if (!part) return ok(STORY, 0.5);
    const [from, to] = [Number(part[1]), Number(part[2])];
    const middle = Math.floor((from + to) / 2);
    return ok({ moments: [moment(from, middle), moment(middle + 1, to)], people: [{ who: "a pilot", look: "red scarf", known: "not named" }] });
  };
  return { caller, calls };
}

const frames: UnderstandingOptions["frames"] = async (_file, times, _width, dir) => {
  await mkdir(dir, { recursive: true });
  return Promise.all(times.map(async (t, i) => {
    const file = path.join(dir, `f${i}.jpg`);
    await writeFile(file, `frame at ${t}`);
    return file;
  }));
};

function server(caller: UnderstandingOptions["caller"], options: UnderstandingOptions = {}): Understandings {
  const u = new Understandings(registry(), { caller, frames, log: () => undefined, enabled: true, backoff: () => 0, ...options });
  open.push(u);
  return u;
}
async function look(u: Understandings, times = 1) {
  for (let i = 0; i < times; i++) {
    u.wake();
    await u.idle();
  }
}
/** An analysed video with its preview copy, which the stand-in for FFmpeg never opens. */
async function film(mediaId: string, shots: Shot[]): Promise<void> {
  await analysedFilm(dataDir, mediaId, shots);
  await writeFile(path.join(objectDir(dataDir, mediaId), "proxy.mp4"), "a preview copy");
}
async function films(shots: Shot[], n: number): Promise<string[]> {
  const ids = Array.from({ length: n }, (_, i) => sceneMediaId(i + 1));
  for (const id of ids) await film(id, shots);
  await filmCollection(dataDir, ids);
  return ids;
}
/** A video of each of these shots in a collection of its own, so that none waits for another, listed in this order. */
async function apart(...shots: Shot[][]): Promise<string[]> {
  const ids = shots.map((_, i) => sceneMediaId(i + 1));
  for (const [i, id] of ids.entries()) {
    await film(id, shots[i]);
    await filmCollection(dataDir, [id], `film-${i + 1}`);
  }
  return ids;
}
const textOf = (request: UnderstandingRequest) => request.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
/** The person lets it go on: each time ends a wait and starts one more round. */
async function goOn(u: Understandings, times: number) {
  for (let i = 0; i < times; i++) {
    await u.resume();
    await u.idle();
  }
}
const waits = { backoff: () => 60_000 };
/** Permissions do not hold back the superuser, so what needs a folder that takes no file is not tried as one. */
const asRoot = process.getuid?.() === 0;
const books = () => path.join(dataDir, "video-media", "understanding");
const finishedFile = (mediaId: string) => path.join(objectDir(dataDir, mediaId), "analysis", encodeURIComponent(analyserKey(understandingIdentity({ transcript: SUBTITLES, shots: SHOTS }))), "understanding.json");
const partsOf = (mediaId: string) => path.join(objectDir(dataDir, mediaId), "analysis", `.understanding-${understandingIdentity({ transcript: SUBTITLES, shots: SHOTS }).version}`);
const understood = async (mediaId: string) => {
  const media = registry();
  return readUnderstanding(media, (await media.get(mediaId))!, (await readAnalysis(media, mediaId))!);
};
const analysisDirs = (mediaId: string) => readdir(path.join(objectDir(dataDir, mediaId), "analysis"));

describe("understanding every collected video", () => {
  it("watches each once, keeps a still of every moment, and never asks again", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    const { caller, calls } = model();
    const u = server(caller);
    await look(u);
    expect([u.of(a), u.of(b), calls.length]).toEqual([{ state: "understood", moments: 2 }, { state: "understood", moments: 2 }, 4]);
    const got = (await understood(a))!;
    expect(got.moments.map((m) => [m.id, m.startUs, m.endUs])).toEqual([["m0001", 0, 8 * S], ["m0002", 8 * S, 16 * S]]);
    const media = registry();
    expect(await readFile(stillPath(media, (await media.get(a))!, got.by, "m0002"), "utf-8")).toBe(`frame at ${got.moments[1].still.atUs}`);
    expect((await analysisDirs(a)).filter((n) => n.startsWith("."))).toEqual([]);
    expect(await ledger().spentUsd()).toBeCloseTo(1.8);
    const later = model();
    await look(server(later.caller), 2);
    expect(later.calls).toHaveLength(0);
  });

  it("tells a video who the ones before it established", async () => {
    const [first] = await films(SHOTS_A, 2);
    const { caller, calls } = model();
    await look(server(caller));
    const told = calls.filter((c) => c.includes("- Thom: red scarf (pilot)"));
    expect(told).toHaveLength(2);
    expect((await understood(first))!.story.people[0].name).toBe("Thom");
  });

  it("goes on after a stop from the last part it finished", async () => {
    const [a] = await films(numbered(450), 1);
    const first = model((call) => (call === 3 ? { status: "cancelled", costUsd: null, message: "stopped" } : null));
    const u = server(first.caller);
    u.wake();
    while (first.calls.length < 3) await new Promise((r) => setTimeout(r, 5));
    u.stop();
    await u.idle();
    expect(await understood(a)).toBeNull();
    const kept = (await analysisDirs(a)).find((n) => n.startsWith(".understanding-"))!;
    const parts = (await readdir(path.join(objectDir(dataDir, a), "analysis", kept))).filter((n) => n.startsWith("part-"));
    expect(parts).toHaveLength(2);
    const second = model();
    const leads: number[] = [];
    await look(server(second.caller, { frames: async (file, times, width, dir, signal, sinceUs) => (width === 504 && leads.push(times[0] - sinceUs), frames!(file, times, width, dir, signal, sinceUs)) }));
    expect(second.calls.some((c) => c.includes("shots 1 to"))).toBe(false);
    // Read from where each part's first shot starts: its first picture is the middle of that shot.
    expect(leads).toEqual([2 * S, 2 * S]);
    expect(momentsFit((await understood(a))!.moments, numbered(450))).toBe(true);
  });

  it("does not ask for the whole again when only its stills could not be made", async () => {
    const [a] = await films(SHOTS_A, 1);
    const { caller, calls } = model();
    let broken = true;
    const u = server(caller, { backoff: () => 60_000, frames: async (...args) => (args[2] === 640 && broken ? Promise.reject(new Error("full")) : frames!(...args)) });
    await look(u);
    expect([u.of(a).state, calls.length]).toEqual(["pending", 2]);
    broken = false;
    await u.resume();
    await u.idle();
    expect([u.of(a).state, calls.length]).toEqual(["understood", 2]);
  });

  it.each([
    ["cost nothing", FREE],
    ["gave no cost, as a hung one does not", HUNG],
  ])("holds a call that %s against no video, and waits at once before asking anything again", async (_, outcome) => {
    const ids = await films(SHOTS_A, 3);
    const { caller, calls } = model(() => outcome);
    const u = server(caller, { backoff: () => 60_000 });
    await look(u, 3);
    expect(calls).toHaveLength(1);
    // A call of unknown cost still counts at what it may have cost.
    expect(await ledger().spentUsd()).toBe(outcome.costUsd ?? 3);
    expect(u.trouble()?.message).toContain("signed in");
    expect(ids.map((id) => u.of(id).state)).toEqual(["pending", "pending", "pending"]);
  });

  it("asks a bounded number of times about one part, goes on with the others, and starts over when the person asks", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    let bad = true;
    const { caller, calls } = model((_, request) => (bad && request.content.length > 1 && !JSON.stringify(request.content).includes("- Thom") ? ok({ moments: [] }, 0.2) : null));
    // The first film has nobody known to it, so only it is answered badly once the second is done.
    const u = server(caller, { lanes: 1 });
    await look(u, 8);
    const states = [u.of(a).state, u.of(b).state];
    expect(states).toContain("attention");
    const asked = calls.length;
    await look(u, 3);
    expect(calls).toHaveLength(asked);
    expect((await ledger().entries()).filter((e) => e.mediaId === a && e.outcome === "failed").length).toBeLessThanOrEqual(MAX_CALLS);
    bad = false;
    u.retry([a, b]);
    await u.idle();
    expect([u.of(a).state, u.of(b).state]).toEqual(["understood", "understood"]);
  });

  it("stays paused across restarts, keeping the part in hand, until the person resumes it", async () => {
    const [a] = await films(numbered(450), 1);
    let u: Understandings | null = null;
    const { caller, calls } = model(async (call) => {
      if (call === 1) await u!.pause();
      return null;
    });
    u = server(caller);
    await look(u, 2);
    expect([calls.length, u.of(a).state]).toEqual([1, "pending"]);
    const next = server(caller);
    await look(next, 2);
    expect(calls).toHaveLength(1);
    await next.resume();
    await next.idle();
    expect(next.of(a).state).toBe("understood");
    expect(calls.filter((c) => c.includes("shots 1 to"))).toHaveLength(1);
  });

  it("makes no call for a folder the person paused, for a server where it is off, or without a transcript", async () => {
    const [a] = await films(SHOTS_A, 1);
    const { caller, calls } = model();
    await look(server(caller, { held: async () => new Set([a]) }));
    await look(server(caller, { enabled: false }));
    await rename(path.join(objectDir(dataDir, a), "analysis", encodeURIComponent(analyserKey(SUBTITLES))), path.join(work, "away"));
    const u = server(caller);
    await look(u);
    expect([calls.length, u.of(a).state]).toEqual([0, "waiting"]);
  });

  it("keeps an understanding made from an earlier transcript, and makes a new one only for other shots", async () => {
    const [a] = await films(SHOTS_A, 1);
    await look(server(model().caller));
    const analysis = path.join(objectDir(dataDir, a), "analysis");
    await rename(path.join(analysis, encodeURIComponent(analyserKey(SUBTITLES))), path.join(analysis, encodeURIComponent(`${SUBTITLES.id}@9`)));
    const same = model();
    await look(server(same.caller));
    expect([same.calls.length, (await understood(a))?.by]).toEqual([0, understandingIdentity({ transcript: SUBTITLES, shots: SHOTS })]);
    await writeFile(path.join(analysis, encodeURIComponent(analyserKey(SHOTS)), SHOTS_FILE), JSON.stringify({ threshold: 0.3, shots: shotsOf(8, 8) }));
    expect(await understood(a)).toBeNull();
  });
});

describe("what goes wrong around a paid call", () => {
  it("leaves a video in hand alone when it is woken, so that no other lane buys it again", async () => {
    const ids = await apart(SHOTS_A, shotsOf(4, 4), shotsOf(4, 4, 4));
    let u: Understandings | null = null;
    let started!: () => void;
    let release!: () => void;
    const underWay = new Promise<void>((r) => (started = r));
    const released = new Promise<void>((r) => (release = r));
    let first = true;
    const { caller, calls } = model(async (_, request) => {
      if (textOf(request).includes("shots 1 to 4.")) {
        // A second ask for the first video's part is another lane on it.
        if (!first) release();
        else {
          first = false;
          u!.wake(ids[0]);
          started();
          await released;
        }
      } else if (textOf(request).includes("shots 1 to 2.")) await underWay;
      // The lane the second video left went to the third.
      else if (textOf(request).includes("shots 1 to 3.")) release();
      return null;
    });
    u = server(caller);
    await look(u);
    expect(calls.filter((c) => c.includes("shots 1 to 4."))).toHaveLength(1);
    expect(ids.map((id) => u.of(id).state)).toEqual(["understood", "understood", "understood"]);
    expect(await understood(ids[0])).not.toBeNull();
  });

  it.skipIf(asRoot)("pays for nothing while a video's folder takes no file, and for one part at most MAX_CALLS times when answers cannot be kept", async () => {
    const [a] = await films(SHOTS_A, 1);
    const parts = partsOf(a);
    await mkdir(parts, { recursive: true });
    await chmod(parts, 0o500);
    const { caller, calls } = model(async () => (await chmod(parts, 0o500), null));
    const u = server(caller, waits);
    await goOn(u, 4);
    expect([calls.length, u.of(a), await ledger().entries()]).toEqual([0, { state: "attention", message: expect.stringContaining("index folder"), retrying: true }, []]);
    expect(u.trouble()).toBeNull();
    u.stop();
    // Now the folder takes a file until the call is made, and none once the answer is there.
    const next = server(caller, { ...waits, held: async () => (await chmod(parts, 0o700), new Set()) });
    await goOn(next, 8);
    await chmod(parts, 0o700);
    expect([calls.length, next.of(a)]).toEqual([MAX_CALLS, { state: "attention", message: expect.stringContaining("used or kept") }]);
  });

  it.skipIf(asRoot)("does not lose an answer whose call could not be settled", async () => {
    const [a] = await films(SHOTS_A, 1);
    await mkdir(books(), { recursive: true });
    const { caller, calls } = model(async () => (await chmod(books(), 0o500), null));
    const u = server(caller, waits);
    for (let i = 0; i < 3; i++) {
      await chmod(books(), 0o700);
      await goOn(u, 1);
    }
    // One call for the part and one for the whole, each counted at what it may have cost.
    expect([calls.length, u.of(a).state]).toEqual([2, "understood"]);
    expect((await ledger().entries()).map((e) => e.outcome)).toEqual(["uncertain", "uncertain"]);
    expect(await understood(a)).not.toBeNull();
  });

  it("makes no call when it is paused while the pictures are read", async () => {
    const [a] = await films(SHOTS_A, 1);
    const { caller, calls } = model();
    let u: Understandings | null = null;
    u = server(caller, { frames: async (...args) => (await u!.pause(), frames!(...args)) });
    await look(u);
    expect([calls.length, u.of(a).state, await ledger().entries()]).toEqual([0, "pending", []]);
  });

  it("takes a pause mark it cannot read for a pause", async () => {
    const [a] = await films(SHOTS_A, 1);
    await mkdir(path.join(books(), "paused"), { recursive: true });
    const { caller, calls } = model();
    const u = server(caller);
    await look(u);
    expect([await u.paused(), calls.length, u.of(a).state]).toEqual([true, 0, "pending"]);
  });

  it("stops after the call in hand when the video's folder is held, keeping the part", async () => {
    const [a] = await films(numbered(450), 1);
    let held = false;
    const { caller, calls } = model(() => ((held = true), null));
    const u = server(caller, { held: async () => new Set(held ? [a] : []) });
    await look(u);
    expect([calls.length, u.of(a).state]).toEqual([1, "pending"]);
    expect((await readdir(partsOf(a))).sort()).toEqual(["part-0.json"]);
  });

  it("stops after the call in hand when the other lane met a wait", async () => {
    const [a, b] = await apart(numbered(450), shotsOf(4, 4));
    let u: Understandings | null = null;
    let started!: () => void;
    const underWay = new Promise<void>((r) => (started = r));
    const { caller, calls } = model(async (_, request) => {
      if (textOf(request).includes("shots 1 to 2.")) {
        await underWay;
        return FREE;
      }
      started();
      while (!u!.trouble()) await new Promise((r) => setTimeout(r, 5));
      return null;
    });
    u = server(caller, waits);
    await look(u);
    expect([calls.length, u.of(a).state, u.of(b).state]).toEqual([2, "pending", "pending"]);
  });

  it("holds its lock until the calls under way have ended, whatever ends the round", async () => {
    const [a] = await films(SHOTS_A, 1);
    const locked: boolean[] = [];
    const { caller } = model(() => (locked.push(existsSync(path.join(books(), "run.lock"))), null));
    let asked = 0;
    // The second question is the loop's own, asked with the video's lane already under way.
    const held = async () => {
      if (++asked === 2) throw new Error("too many open files");
      return new Set<string>();
    };
    const u = server(caller, { held });
    await look(u);
    expect([locked, u.of(a).state]).toEqual([[true, true], "understood"]);
  });

  it("buys nothing for a finished understanding that is damaged, until the person asks again", async () => {
    const [a] = await films(SHOTS_A, 1);
    await look(server(model().caller));
    await writeFile(finishedFile(a), "");
    const { caller, calls } = model();
    const u = server(caller);
    await look(u, 2);
    expect([calls.length, u.of(a)]).toEqual([0, { state: "attention", message: expect.stringContaining("damaged") }]);
    u.retry([a]);
    await u.idle();
    expect([calls.length, u.of(a).state]).toEqual([2, "understood"]);
    expect(await understood(a)).not.toBeNull();
  });

  it("waits, buying nothing, for what was paid for and cannot be read: a finished understanding or a kept part", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    await mkdir(finishedFile(a), { recursive: true });
    await mkdir(path.join(partsOf(b), "part-0.json"), { recursive: true });
    const { caller, calls } = model();
    const u = server(caller, waits);
    await goOn(u, 4);
    const shown = { state: "attention", message: expect.stringContaining("index folder"), retrying: true };
    expect([calls.length, u.of(a), u.of(b), u.trouble()]).toEqual([0, shown, shown, null]);
  });

  it("leaves for the person a video without its preview copy, holding nothing up", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    const proxy = path.join(objectDir(dataDir, a), "proxy.mp4");
    const preview = await readFile(proxy);
    await rm(proxy);
    const u = server(model().caller);
    await look(u);
    expect([u.of(a), u.of(b).state, u.trouble()]).toEqual([{ state: "attention", message: "its preview copy is missing" }, "understood", null]);
    // Made after all, by a later try: it is watched without being asked for.
    await writeFile(proxy, preview);
    u.wake(a);
    await u.idle();
    expect(u.of(a).state).toBe("understood");
  });

  it.each([
    ["pictures", "its pictures could not be made"],
    ["folder", "its index folder cannot be read or written"],
    ["refusal", "Claude refused its pictures or words"],
  ])("keeps one video's own trouble to itself, shows it, and goes on trying it until it heals: %s", async (kind, why) => {
    const [bad, second, third, elsewhere] = [1, 2, 3, 4].map(sceneMediaId);
    await film(bad, shotsOf(4, 4));
    for (const id of [second, third, elsewhere]) await film(id, SHOTS_A);
    await filmCollection(dataDir, [bad, second, third]);
    await filmCollection(dataDir, [elsewhere], "film-2");
    let broken = true;
    // Something stands where its parts folder goes.
    if (kind === "folder") await writeFile(partsOf(bad), "in the way");
    const { caller } = model((_, request) => (broken && kind === "refusal" && textOf(request).includes("shots 1 to 2.") ? REFUSED : null));
    const events: string[] = [];
    const counts: number[] = [];
    const u = server(caller, {
      log: (event) => events.push(event),
      backoff: (n) => (counts.push(n), 50),
      frames: async (file, ...rest) => (broken && kind === "pictures" && file.includes(bad) ? Promise.reject(new Error("no FFmpeg")) : frames!(file, ...rest)),
    });
    await look(u);
    expect([second, third, elsewhere].map((id) => u.of(id).state)).toEqual(["understood", "understood", "understood"]);
    const soon = { timeout: 4_000, interval: 5 };
    await vi.waitFor(() => expect(counts.length).toBeGreaterThanOrEqual(5), soon);
    await vi.waitFor(() => expect(u.of(bad)).toEqual({ state: "attention", message: expect.stringContaining(why), retrying: true }), soon);
    // Tried again and again, its wait grew by its own count, and nothing else was ever made to wait, however often it failed.
    expect([counts.slice(0, 5), u.trouble(), events.includes("understanding_waiting")]).toEqual([[1, 2, 3, 4, 5], null, false]);
    broken = false;
    if (kind === "folder") await rm(partsOf(bad));
    // Nobody presses anything.
    await vi.waitFor(() => expect(u.of(bad).state).toBe("understood"), soon);
  });

  it.each([
    ["refused", REFUSED],
    ["answered at no cost every time", FREE],
  ])("lets no first video that is %s starve the others after a usage limit", async (_, always) => {
    const [, b, c] = await apart(shotsOf(4, 4), SHOTS_A, SHOTS_A);
    let limit = true;
    const { caller } = model((_, request) => (textOf(request).includes("shots 1 to 2.") ? always : limit ? FREE : null));
    const u = server(caller, { ...waits, lanes: 1 });
    await goOn(u, 3);
    limit = false;
    await goOn(u, 3);
    expect([u.of(b).state, u.of(c).state]).toEqual(["understood", "understood"]);
  });

  it("makes everything wait when Claude refuses one video after another, rather than trying every one", async () => {
    await films(SHOTS_A, 5);
    const { caller, calls } = model(() => REFUSED);
    const u = server(caller, waits);
    await look(u);
    expect([calls.length, u.trouble()?.message]).toEqual([3, expect.stringContaining("Claude refused the last requests")]);
  });

  it("lets videos Claude keeps refusing make everything wait once, not again at every try", async () => {
    const [a, b, c, healthy] = await apart(shotsOf(4, 4), shotsOf(4, 4), shotsOf(4, 4), SHOTS_A);
    const tries: number[] = [];
    let waitings = 0;
    const { caller } = model((_, request) => (textOf(request).includes("shots 1 to 2.") ? (tries.push(1), REFUSED) : null));
    const u = server(caller, { lanes: 1, backoff: () => 20, log: (event) => void (event === "understanding_waiting" && waitings++) });
    u.wake();
    await vi.waitFor(() => expect(tries.length).toBeGreaterThanOrEqual(15), { timeout: 20_000, interval: 5 });
    expect([waitings, u.of(healthy).state]).toEqual([1, "understood"]);
    expect([a, b, c].map((id) => u.of(id).state)).not.toContain("understood");
  });

  it("goes on after a wait that ends while the lane is being put away", async () => {
    const [a] = await films(SHOTS_A, 1);
    const { caller } = model((call) => (call <= 25 ? FREE : null));
    const u = server(caller, { backoff: () => 2 });
    u.wake();
    await vi.waitFor(() => expect(u.of(a).state).toBe("understood"), { timeout: 20_000, interval: 5 });
  });

  it("says why a video waits only while it waits", async () => {
    const [a] = await films(SHOTS_A, 1);
    const u = server(model().caller, { ...waits, frames: async () => Promise.reject(new Error("no FFmpeg")) });
    await goOn(u, 3);
    expect(u.of(a).state).toBe("attention");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    try {
      expect(u.of(a)).toEqual({ state: "pending" });
    } finally {
      clock.mockRestore();
    }
  });

  it("takes two lanes that meet the same outage for one", async () => {
    await apart(SHOTS_A, SHOTS_A);
    const counts: number[] = [];
    let both!: () => void;
    const underWay = new Promise<void>((r) => (both = r));
    const { caller } = model(async (call) => {
      if (call === 2) both();
      await underWay;
      return FREE;
    });
    await look(server(caller, { backoff: (n) => (counts.push(n), 60_000) }));
    expect(counts).toEqual([1, 1]);
  });

  it("gives a lane its next video when a wait is over, without waiting for the other lane to end", async () => {
    const [long, , c] = await apart(numbered(7), shotsOf(4, 4), SHOTS_A);
    let over!: () => void;
    const end = new Promise<void>((r) => (over = r));
    let failed = false;
    const { caller } = model(async (_, request) => {
      const text = textOf(request);
      if (text.includes("shots 1 to 7.")) await end;
      return text.includes("shots 1 to 2.") && !failed ? ((failed = true), FREE) : null;
    });
    const u = server(caller, { backoff: () => 30, recheckMs: 20 });
    u.wake();
    await vi.waitFor(() => expect(u.of(c).state).toBe("understood"), { timeout: 4_000, interval: 5 });
    expect(u.of(long).state).toBe("running");
    over();
    await u.idle();
  });

  it.skipIf(asRoot)("makes no pictures for a folder that takes no file", async () => {
    const [a] = await films(SHOTS_A, 1);
    await mkdir(partsOf(a), { recursive: true });
    await chmod(partsOf(a), 0o500);
    let made = 0;
    const u = server(model().caller, { ...waits, frames: async (...args) => (made++, frames!(...args)) });
    await look(u);
    await chmod(partsOf(a), 0o700);
    expect([made, u.of(a).state]).toEqual([0, "pending"]);
  });

  it("asks Try now to start a shown video's count and wait over", async () => {
    const [a] = await films(SHOTS_A, 1);
    let broken = true;
    let tries = 0;
    const u = server(model().caller, { ...waits, frames: async (...args) => (tries++, broken ? Promise.reject(new Error("no FFmpeg")) : frames!(...args)) });
    await goOn(u, 3);
    expect([tries, u.of(a).state]).toEqual([3, "attention"]);
    u.retry([a]);
    await u.idle();
    // Tried at once, and failed once since: waiting again, and no longer shown.
    expect([tries, u.of(a)]).toEqual([4, { state: "pending" }]);
    broken = false;
    await goOn(u, 1);
    expect(u.of(a).state).toBe("understood");
  });

  it("never sets a video aside for calls that failed, however many outages it meets with others answered between", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    let answers = 0;
    const { caller } = model(() => (answers-- > 0 ? null : FREE));
    const u = server(caller, { ...waits, lanes: 1 });
    await goOn(u, 8);
    // Claude is back long enough for a video added since, then gone again.
    const c = sceneMediaId(3);
    await film(c, SHOTS_A);
    await filmCollection(dataDir, [c], "film-2");
    answers = 2;
    await goOn(u, 1);
    expect(u.of(c).state).toBe("understood");
    await goOn(u, 8);
    expect([u.of(a).state, u.of(b).state]).toEqual(["pending", "pending"]);
    answers = Infinity;
    await goOn(u, 1);
    expect([u.of(a).state, u.of(b).state]).toEqual(["understood", "understood"]);
  });

  it("never sets a video aside for good for a drive that goes away while its pictures are read", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    const preview = path.join(objectDir(dataDir, a), "proxy.mp4");
    let away = true;
    const u = server(model().caller, {
      ...waits,
      lanes: 1,
      // It goes once the preview copy was found: no picture is made and the copy cannot be read.
      frames: async (file, ...rest) => (away && file.includes(a) ? (await rm(preview), Promise.reject(new Error("gone"))) : frames!(file, ...rest)),
    });
    for (let i = 0; i < 6; i++) {
      await goOn(u, 1);
      await writeFile(preview, "a preview copy");
    }
    expect([u.of(a), u.of(b).state, u.trouble()]).toEqual([{ state: "attention", message: expect.stringContaining("index folder"), retrying: true }, "understood", null]);
    away = false;
    await goOn(u, 1);
    expect(u.of(a).state).toBe("understood");
  });

  it("asks about a short opening followed by long takes in parts the CLI takes", async () => {
    const shots = shotsOf(...Array.from({ length: 30 }, () => 4), ...Array.from({ length: 5 }, () => 600));
    const [a] = await films(shots, 1);
    const pictures: number[] = [];
    const { caller } = model((_, request) => (pictures.push(request.content.filter((c) => c.type === "image").length), null));
    const u = server(caller);
    await look(u);
    expect(Math.max(...pictures)).toBeLessThanOrEqual(PART_FRAMES * 1.5);
    expect(u.of(a).state).toBe("understood");
    expect(momentsFit((await understood(a))!.moments, shots)).toBe(true);
  });

  it.each([
    ["for everything", FREE],
    ["of one video", REFUSED],
  ])("does not look again and again when a wait %s runs out while it is paused", async (_, outcome) => {
    await films(SHOTS_A, 1);
    let u: Understandings | null = null;
    const { caller } = model(async () => (await u!.pause(), outcome));
    u = server(caller, { backoff: () => 50 });
    await look(u);
    const reads = vi.spyOn(CollectionStore.prototype, "list");
    await new Promise((r) => setTimeout(r, 300));
    const looks = reads.mock.calls.length;
    reads.mockRestore();
    // At most the one look as the wait ends, and a wait that ran out is not reported.
    expect(looks).toBeLessThanOrEqual(1);
    expect(u!.trouble()).toBeNull();
  });

  it("makes no call while another server holds the library's lock", async () => {
    const [a] = await films(SHOTS_A, 1);
    const other = new SceneRunLock(books());
    expect(await other.acquire()).toBe("acquired");
    const { caller, calls } = model();
    const u = server(caller);
    await look(u);
    expect([calls.length, u.of(a).state, u.trouble()?.message]).toEqual([0, "pending", expect.stringContaining("another CreatorBrio")]);
    await other.release();
    await goOn(u, 1);
    expect(u.of(a).state).toBe("understood");
  });

  it("counts a call that a stopped server left unsettled at what it may have cost", async () => {
    const [a] = await films(SHOTS_A, 1);
    const version = understandingIdentity({ transcript: SUBTITLES, shots: SHOTS }).version;
    await ledger().reserve({ at: "2026-12-24T00:00:00.000Z", collectionId: "film", mediaId: a, analyser: `${version}#part-0`, capUsd: 3 });
    await look(server(model().caller));
    expect((await ledger().entries()).map((e) => e.outcome)).toEqual(["uncertain", "summarised", "summarised"]);
    expect(await ledger().spentUsd()).toBeCloseTo(3.9);
  });

  it.skipIf(asRoot)("says so when the folder of its record takes no file at all", async () => {
    await films(SHOTS_A, 1);
    await mkdir(books(), { recursive: true });
    await chmod(books(), 0o500);
    const { caller, calls } = model();
    const u = server(caller, waits);
    await look(u);
    await chmod(books(), 0o700);
    expect([calls.length, u.trouble()?.message]).toEqual([0, expect.stringContaining("record of what this costs")]);
  });

  it.skipIf(asRoot)("makes no call when what it may cost cannot be written down", async () => {
    const [a] = await films(SHOTS_A, 1);
    const { caller, calls } = model();
    const u = server(caller, { ...waits, frames: async (...args) => (await chmod(books(), 0o500), frames!(...args)) });
    await look(u);
    await chmod(books(), 0o700);
    expect([calls.length, u.of(a).state, u.trouble()?.message]).toEqual([0, "pending", expect.stringContaining("record of what this costs")]);
  });
});
