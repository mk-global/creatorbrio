/**
 * Scene summaries written by themselves (#419): every collected video gets
 * them once, what goes wrong bounds what is spent, every call is in the
 * ledger, and the library reads the result. The model is a stub: no call
 * leaves the test.
 */
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { analyserKey, SHOTS, SUBTITLES } from "@/lib/video/library/analysers";
import { FAILURES_IN_A_ROW, MAX_CALLS, SceneSummaries, type CallOutcome, type ScenesCaller, type SceneSummariesOptions } from "@/lib/video/library/scene-run";
import { SceneRunLock } from "@/lib/video/library/scene-run-lock";
import { SceneSpendLedger, type SpendEntry } from "@/lib/video/library/scene-spend";
import { callCapUsd, NO_DIALOGUE, SCENES_EFFORT, scenesIdentity } from "@/lib/video/library/scenes";
import { readStoredLibrarySnapshot } from "@/lib/video/library/snapshot";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { readCollectionLibrary } from "@/lib/video/autopilot/controller";
import { CollectionStore } from "@/lib/video/media/collections";
import { MediaRegistry } from "@/lib/video/media/registry";
import { currentProcess } from "@/lib/video/process-owner";
import type { Shot } from "@/types/source-library";
import { analysedFilm as film, filmCollection, objectDir as objectIn, S, sceneMediaId, SHOTS_A } from "./helpers/scene-fixtures";

let work: string;
let dataDir: string;
beforeEach(async () => {
  work = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-scenes-")));
  dataDir = path.join(work, "data");
});
afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

const registry = () => new MediaRegistry({ dataDir });
const id = sceneMediaId;
const analysedFilm = (mediaId: string, shots: Shot[], sentences?: Parameters<typeof film>[3]) => film(dataDir, mediaId, shots, sentences);
const collection = (media: string[]) => filmCollection(dataDir, media);
const library = async () => createSourceLibrary(await readStoredLibrarySnapshot(registry()));
const objectDir = (mediaId: string) => objectIn(dataDir, mediaId);

const GOOD: CallOutcome = { status: "succeeded", output: { scenes: [{ firstShot: 1, summary: "Thom and Celia argue.", characters: ["Thom", "Celia"] }, { firstShot: 4, summary: "The laser is readied.", characters: [] }] }, costUsd: 0.12 };
/** An answer that was paid for and cannot be used. */
const REFUSED: CallOutcome = { status: "succeeded", output: { scenes: [] }, costUsd: 0.2 };
/** What the CLI answers when it is signed out, out of usage or offline. */
const FREE: CallOutcome = { status: "failed", costUsd: 0, message: "the model call did not return a usable answer" };
const UNKNOWN: CallOutcome = { status: "uncertain", costUsd: null, message: "the model call timed out" };

/** A stub model that answers each call as `outcome` says, and counts its calls; `during` runs while a call is under way. */
function stub(outcome: (call: number) => CallOutcome = () => GOOD, during?: () => Promise<void> | void) {
  const calls: { input: string; capUsd: number }[] = [];
  const caller: ScenesCaller = async (input, capUsd) => {
    calls.push({ input, capUsd });
    await during?.();
    return outcome(calls.length);
  };
  return { caller, calls };
}

const AT = "2026-12-23T00:00:00.000Z";
const open: SceneSummaries[] = [];
/** The summaries of a server just started; its pauses are over at once unless a test says otherwise. */
function server(caller: ScenesCaller, options: Partial<SceneSummariesOptions> = {}): SceneSummaries {
  const scenes = new SceneSummaries(registry(), { caller, now: () => AT, log: () => undefined, enabled: true, backoff: () => 0, ...options });
  open.push(scenes);
  return scenes;
}
afterEach(async () => {
  for (const scenes of open.splice(0)) {
    scenes.stop();
    await scenes.idle();
  }
});
/** Has the server look `times` times, as finished videos and its own timer do. */
async function look(scenes: SceneSummaries, times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    scenes.wake();
    await scenes.idle();
  }
}
const ledger = () => new SceneSpendLedger(registry());
const stateDir = () => path.dirname(ledger().file);
const lockFile = () => new SceneRunLock(stateDir()).file;
async function seedLedger(entries: SpendEntry[]) {
  await mkdir(stateDir(), { recursive: true });
  await writeFile(ledger().file, JSON.stringify({ version: 1, entries }));
}
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;
const outcomes = async () => (await ledger().entries()).map((e) => [e.mediaId, e.outcome, e.counted, e.costUsd]);
/** Films with the same shots, in one collection, in the order the collection lists them. */
async function films(n: number): Promise<string[]> {
  const ids = Array.from({ length: n }, (_, i) => id(i + 1)).sort();
  for (const mediaId of ids) await analysedFilm(mediaId, SHOTS_A);
  await collection(ids);
  return ids;
}

describe("scene summaries written by themselves", () => {
  it("summarise every collected video that has none, whatever its collection, and never one that is done", async () => {
    const [a, b] = [id(1), id(2)];
    await analysedFilm(a, SHOTS_A);
    await analysedFilm(b, SHOTS_A);
    await collection([a]);
    await filmCollection(dataDir, [b], "other");
    const first = stub();
    const scenes = server(first.caller);
    expect(scenes.ready).toBe(false);
    await look(scenes);
    expect(scenes.ready).toBe(true);
    expect([scenes.of(a), scenes.of(b)]).toEqual([{ state: "summarised", scenes: 2 }, { state: "summarised", scenes: 2 }]);
    expect(await outcomes()).toEqual([[a, "summarised", "reported", 0.12], [b, "summarised", "reported", 0.12]]);

    // What the library reads, from a file that names what wrote it.
    const read = (await library()).analysis(a)!;
    expect(read.analysers.scenes).toEqual(scenesIdentity(SUBTITLES, SHOTS));
    expect(read.scenes.map((s) => [s.id, s.shotIds.length, s.characters])).toEqual([["c0001", 3, ["Thom", "Celia"]], ["c0002", 1, []]]);
    const file = path.join(objectDir(a), "analysis", encodeURIComponent(analyserKey(scenesIdentity(SUBTITLES, SHOTS))), "scenes.json");
    expect(JSON.parse(await readFile(file, "utf-8"))).toMatchObject({ effort: SCENES_EFFORT, costUsd: 0.12, writtenAt: AT });
    expect((await readdir(path.join(objectDir(a), "analysis"))).filter((n) => n.startsWith("."))).toEqual([]);

    // Neither this server nor the next one pays for them again.
    await look(scenes, 3);
    const later = stub();
    await look(server(later.caller), 2);
    expect([first.calls.length, later.calls.length]).toEqual([2, 0]);
  });

  it("take up a video once its analyses are done, and again when its transcript changes", async () => {
    const [a, b] = await films(2);
    const shots = path.join(objectDir(b), "analysis", encodeURIComponent(analyserKey(SHOTS)));
    await rename(shots, `${work}/shots`);
    const { caller, calls } = stub();
    const scenes = server(caller);
    await look(scenes);
    expect([scenes.of(a).state, scenes.of(b).state, calls.length]).toEqual(["summarised", "waiting", 1]);
    await rename(`${work}/shots`, shots);
    scenes.wake(b);
    await scenes.idle();
    expect([scenes.of(b).state, calls.length]).toEqual(["summarised", 2]);

    const subtitles = path.join(objectDir(a), "analysis", encodeURIComponent(analyserKey(SUBTITLES)));
    await rename(subtitles, path.join(objectDir(a), "analysis", encodeURIComponent(`${SUBTITLES.id}@2`)));
    scenes.wake(a);
    await scenes.idle();
    expect([scenes.of(a).state, calls.length]).toEqual(["summarised", 3]);
  });

  it("remember a changed transcript when the look that would have read it did not complete", async () => {
    const [a] = await films(1);
    const { caller, calls } = stub();
    const scenes = server(caller);
    await look(scenes);
    await rename(path.join(objectDir(a), "analysis", encodeURIComponent(analyserKey(SUBTITLES))), path.join(objectDir(a), "analysis", encodeURIComponent(`${SUBTITLES.id}@2`)));
    const list = vi.spyOn(CollectionStore.prototype, "list").mockRejectedValueOnce(new Error("not now"));
    try {
      scenes.wake(a);
      await scenes.idle();
      expect(calls).toHaveLength(1);
      await look(scenes);
      expect([scenes.of(a).state, calls.length]).toEqual(["summarised", 2]);
    } finally {
      list.mockRestore();
    }
  });

  it("have no total they stop at, and let a longer video cost more", async () => {
    const [a] = await films(1);
    await seedLedger([{ at: AT, collectionId: "film", mediaId: id(9), costUsd: 500, counted: "reported", outcome: "summarised" }]);
    const { caller, calls } = stub();
    const scenes = server(caller);
    await look(scenes);
    expect(scenes.of(a).state).toBe("summarised");
    expect(await scenes.spentUsd()).toBe(500.12);
    expect(calls[0].capUsd).toBe(1);
    expect([60, 3600, 3601, 10_800].map((seconds) => callCapUsd(seconds * S))).toEqual([1, 1, 2, 3]);
  });

  it("give a video with no words one silent scene without a call", async () => {
    await analysedFilm(id(1), SHOTS_A, []);
    await collection([id(1)]);
    const { caller, calls } = stub();
    await look(server(caller));
    expect(calls).toHaveLength(0);
    expect((await library()).analysis(id(1))!.scenes).toEqual([{ id: "c0001", startUs: 0, endUs: 16 * S, shotIds: SHOTS_A.map((s) => s.id), characters: [], summary: NO_DIALOGUE }]);
  });

  it("wait while the person paused the video's folder, and are only read where they are turned off", async () => {
    const [a, b] = await films(2);
    const paused = new Set([a]);
    const { caller, calls } = stub();
    const scenes = server(caller, { paused: async () => paused });
    await look(scenes, 2);
    expect([scenes.of(a).state, scenes.of(b).state, calls.length]).toEqual(["pending", "summarised", 1]);
    paused.clear();
    await look(scenes);
    expect(scenes.of(a).state).toBe("summarised");

    await analysedFilm(id(3), SHOTS_A);
    await filmCollection(dataDir, [id(3)], "off");
    const off = stub();
    const quiet = server(off.caller, { enabled: false });
    await look(quiet, 2);
    expect([quiet.of(a).state, quiet.of(id(3)).state, off.calls.length]).toEqual(["summarised", "pending", 0]);
  });

  it("drop a name with a hidden character or one the dialogue does not hold, and keep the paid answer", async () => {
    await films(1);
    await look(server(stub(() => ({ status: "succeeded", output: { scenes: [{ firstShot: 1, summary: "Thom and Celia argue.", characters: ["Thom\u200E", "Celia", "Barley"] }] }, costUsd: 0.12 })).caller));
    expect((await library()).analysis(id(1))!.scenes.map((s) => s.characters)).toEqual([["Celia"]]);
  });

  it("keep names in scripts written without spaces", async () => {
    await analysedFilm(id(1), SHOTS_A, [{ at: S, words: ["トトロ、待って。"] }, { at: 5 * S, words: ["小明，你好。"] }]);
    await collection([id(1)]);
    await look(server(stub(() => ({ status: "succeeded", output: { scenes: [{ firstShot: 1, summary: "Two people are asked for.", characters: ["トトロ", "小明", "ネコ"] }] }, costUsd: 0.12 })).caller));
    expect((await library()).analysis(id(1))!.scenes.map((s) => s.characters)).toEqual([["トトロ", "小明"]]);
  });
});

describe("what goes wrong", () => {
  it("leaves one video that keeps failing for the person after three paid calls, and finishes the others", async () => {
    const [bad, ...rest] = await films(5);
    const { caller, calls } = stub();
    const failing: ScenesCaller = async (input, capUsd, signal) => {
      const good = await caller(input, capUsd, signal);
      return (await ledger().entries()).find((e) => e.outcome === "reserved")!.mediaId === bad ? REFUSED : good;
    };
    const scenes = server(failing);
    await look(scenes, 8);
    expect(rest.map((m) => scenes.of(m).state)).toEqual(rest.map(() => "summarised"));
    expect(scenes.of(bad)).toMatchObject({ state: "attention", code: "tries_used" });
    expect(calls).toHaveLength(rest.length + MAX_CALLS);

    // The ledger remembers it: a restart does not buy it again, and the person's retry allows as many calls again.
    const after = stub(() => REFUSED);
    let now = AT;
    const next = server(after.caller, { now: () => now });
    await look(next, 3);
    expect([next.of(bad).state, after.calls.length]).toEqual(["attention", 0]);
    now = "2026-12-23T01:00:00.000Z";
    next.retry([bad]);
    await next.idle();
    await look(next, 6);
    expect([next.of(bad).state, after.calls.length]).toEqual(["attention", MAX_CALLS]);
  });

  it("leaves a video whose stored analysis cannot be read for the person, without a call or a pause, however many there are", async () => {
    const [one, two, silent, good] = [id(1), id(2), id(3), id(4)];
    await analysedFilm(one, SHOTS_A);
    await analysedFilm(two, SHOTS_A);
    await analysedFilm(silent, SHOTS_A, []);
    await analysedFilm(good, SHOTS_A);
    await collection([one, two, silent, good]);
    const shots = (mediaId: string) => path.join(objectDir(mediaId), "analysis", encodeURIComponent(analyserKey(SHOTS)), "shots.json");
    const sound = await readFile(shots(one), "utf-8");
    await writeFile(shots(one), JSON.stringify({ shots: [null] }));
    await writeFile(shots(two), JSON.stringify({ shots: [null] }));
    // A video with no words makes no call, and what is wrong with its shots is told the same way.
    await writeFile(shots(silent), JSON.stringify({ shots: [] }));
    const { caller, calls } = stub();
    const scenes = server(caller, { backoff: () => 3_600_000 });
    await look(scenes, 3);
    const unreadable = { state: "attention", code: "unreadable", message: "its stored transcript or shots cannot be read" };
    expect([one, two, silent].map((m) => scenes.of(m))).toEqual([unreadable, unreadable, unreadable]);
    expect([scenes.of(good).state, scenes.trouble(), calls.length]).toEqual(["summarised", null, 1]);

    // It is looked at again when the person asks, and when its analysis changes.
    scenes.retry([one]);
    await scenes.idle();
    expect(scenes.of(one)).toEqual(unreadable);
    await writeFile(shots(one), sound);
    scenes.wake(one);
    await scenes.idle();
    expect([scenes.of(one).state, calls.length]).toEqual(["summarised", 2]);
  });

  it("makes only the video that keeps failing wait, and calls one that becomes ready at once", async () => {
    const [bad, late] = await films(2);
    const shots = path.join(objectDir(late), "analysis", encodeURIComponent(analyserKey(SHOTS)));
    await rename(shots, `${work}/shots`);
    const called: string[] = [];
    const caller: ScenesCaller = async () => {
      called.push((await ledger().entries()).find((e) => e.outcome === "reserved")!.mediaId);
      return called.at(-1) === bad ? FREE : GOOD;
    };
    let wait = 0;
    const scenes = server(caller, { backoff: () => wait });
    await look(scenes, 2);
    wait = 3_600_000;
    await look(scenes, 3);
    expect([called, scenes.of(bad).state]).toEqual([[bad, bad, bad], "pending"]);
    expect(scenes.trouble()!.message).toMatch(/signed in and has usage left/);

    await rename(`${work}/shots`, shots);
    scenes.wake(late);
    await scenes.idle();
    // The new one is called inside the other's wait; its success ends that wait, so the other is tried once more.
    expect([scenes.of(late).state, called]).toEqual(["summarised", [bad, bad, bad, late, bad]]);
    expect(scenes.trouble()).not.toBeNull();
  });

  it("calls a lone failing video once for each wait, whatever else is paused with its folder", async () => {
    const [bad, held] = await films(2);
    const waits: number[] = [];
    const { caller, calls } = stub(() => FREE);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const scenes = server(caller, { paused: async () => new Set([held]), backoff: (pauses) => (waits.push(pauses), 60_000) });
    try {
      await look(scenes, 10);
      expect([calls.length, scenes.of(bad).state]).toEqual([1, "pending"]);
      await vi.advanceTimersByTimeAsync(59_000);
      await scenes.idle();
      expect(calls).toHaveLength(1);
      // The server's own timer ends the wait.
      await vi.advanceTimersByTimeAsync(1_000);
      await scenes.idle();
      await look(scenes, 10);
      expect([calls.length, waits]).toEqual([2, [1, 2]]);
    } finally {
      scenes.stop();
      vi.useRealTimers();
    }
  });

  it("stops calling after three failures in a row, then makes one call at a time until one succeeds", async () => {
    const ids = await films(6);
    const waits: number[] = [];
    let wait = 60_000;
    const { caller, calls } = stub((n) => (n <= FAILURES_IN_A_ROW + 1 ? REFUSED : GOOD));
    const scenes = server(caller, { backoff: (pauses) => (waits.push(pauses), wait) });
    await look(scenes, 5);
    expect(calls).toHaveLength(FAILURES_IN_A_ROW);
    expect(scenes.trouble()).toMatchObject({ message: expect.stringMatching(/could not be used/) });
    // The person's retry ends the wait and starts the count of failed videos over.
    wait = 0;
    scenes.retry([]);
    await scenes.idle();
    await look(scenes, 6);
    expect(waits[0]).toBe(1);
    expect(ids.map((m) => scenes.of(m).state)).toEqual(ids.map(() => "summarised"));
    expect(scenes.trouble()).toBeNull();
    // Every video was called for once, and the four that failed once more.
    expect(calls).toHaveLength(ids.length + FAILURES_IN_A_ROW + 1);
  });

  it("makes one call for each pause while the trouble lasts", async () => {
    await films(6);
    const waits: number[] = [];
    const { caller, calls } = stub(() => FREE);
    const scenes = server(caller, { backoff: (pauses) => (waits.push(pauses), 0) });
    await look(scenes);
    const before = calls.length;
    expect(waits[0]).toBe(1);
    // With pauses that are over at once, each further call lengthens the wait it asks for.
    expect(waits).toEqual(waits.map((_, i) => i + 1));
    expect(before - waits.length).toBe(FAILURES_IN_A_ROW - 1);
  });

  it("never holds a call that cost nothing against a video: it is summarised once Claude answers again", async () => {
    const [a] = await films(1);
    let away = true;
    const { caller } = stub(() => (away ? FREE : GOOD));
    const scenes = server(caller);
    await look(scenes, 10);
    expect(scenes.of(a).state).toBe("pending");
    expect(scenes.trouble()!.message).toMatch(/signed in and has usage left/);
    away = false;
    await look(scenes);
    expect([scenes.of(a).state, scenes.trouble()]).toEqual(["summarised", null]);
    expect(await scenes.spentUsd()).toBe(0.12);
  });

  it("does not buy a video without end when its inputs keep changing", async () => {
    const [a] = await films(1);
    const { caller, calls } = stub();
    const scenes = server(caller);
    await look(scenes);
    for (let version = 2; version < 8; version++) {
      const at = (v: number) => path.join(objectDir(a), "analysis", encodeURIComponent(`${SUBTITLES.id}@${v}`));
      await rename(at(version - 1), at(version));
      scenes.wake(a);
      await scenes.idle();
    }
    expect([scenes.of(a).state, calls.length]).toEqual(["attention", MAX_CALLS]);
  });

  it("takes up, a day later, a video held only by calls made for its earlier inputs", async () => {
    const [a] = await films(1);
    let now = AT;
    const { caller, calls } = stub();
    const scenes = server(caller, { now: () => now });
    await look(scenes);
    const at = (v: number) => path.join(objectDir(a), "analysis", encodeURIComponent(`${SUBTITLES.id}@${v}`));
    for (let version = 2; version <= MAX_CALLS + 1; version++) {
      await rename(at(version - 1), at(version));
      scenes.wake(a);
      await scenes.idle();
    }
    expect([scenes.of(a).state, calls.length]).toEqual(["attention", MAX_CALLS]);
    now = "2026-12-24T00:00:01.000Z";
    await look(scenes);
    expect([scenes.of(a).state, calls.length]).toEqual(["summarised", MAX_CALLS + 1]);
  });

  it.each([false, true])("buys a video whose calls never report a cost three times in all, over many days (a new server each day: %s)", async (restarts) => {
    const [a] = await films(1);
    let now = AT;
    const day = (n: number) => new Date(Date.parse(AT) + n * 86_400_000).toISOString();
    const { caller, calls } = stub(() => UNKNOWN);
    let scenes = server(caller, { now: () => now });
    for (let n = 0; n < 30; n++) {
      now = day(n);
      if (restarts) {
        scenes.stop();
        scenes = server(caller, { now: () => now });
      }
      await look(scenes, 5);
    }
    expect([scenes.of(a).state, calls.length, await scenes.spentUsd()]).toEqual(["attention", MAX_CALLS, MAX_CALLS]);

    // The person's retry allows as many again, and no more.
    now = day(30);
    scenes.retry([a]);
    await scenes.idle();
    for (let n = 31; n < 40; n++) {
      await look(scenes, 5);
      now = day(n);
    }
    expect([scenes.of(a).state, calls.length]).toEqual(["attention", 2 * MAX_CALLS]);
  });

  it("goes on by itself after a server stopped in mid-call, that call still counted at its cap", async () => {
    const [a] = await films(1);
    await seedLedger([{ id: "res-left-behind", at: AT, collectionId: "film", mediaId: a, costUsd: 1, counted: "cap", outcome: "reserved" }]);
    await writeFile(lockFile(), JSON.stringify({ pid: deadPid(), host: hostname(), instance: "a-server-that-stopped" }));
    await mkdir(path.join(objectDir(a), "analysis", ".scenes-left"));
    const { caller, calls } = stub();
    const scenes = server(caller);
    await look(scenes);
    expect([scenes.of(a).state, calls.length]).toEqual(["summarised", 1]);
    expect(await outcomes()).toEqual([[a, "uncertain", "cap", 1], [a, "summarised", "reported", 0.12]]);
    expect((await readdir(path.join(objectDir(a), "analysis"))).filter((n) => n.startsWith("."))).toEqual([]);
    await expect(readFile(lockFile())).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("settles the call under way when the server stops, and makes no other", async () => {
    const [a] = await films(2);
    const scenes: SceneSummaries = server(async (_input, _cap, signal) => {
      scenes.stop();
      expect(signal.aborted).toBe(true);
      return { status: "cancelled", costUsd: null, message: "stopped" };
    });
    await look(scenes);
    expect(await outcomes()).toEqual([[a, "stopped", "cap", 1]]);
  });

  it("makes no call while the lock is another's or cannot be read, says so, and takes it at once when it is free", async () => {
    await films(1);
    await mkdir(stateDir(), { recursive: true });
    const { caller, calls } = stub();
    const waits: number[] = [];
    const scenes = server(caller, { backoff: (pauses) => (waits.push(pauses), 3_600_000) });
    for (const held of [JSON.stringify({ ...currentProcess(), instance: "another-server" }), JSON.stringify({ pid: deadPid(), host: `${hostname()}-elsewhere`, instance: "x" }), "not a lock"]) {
      await writeFile(lockFile(), held);
      const before = Date.now();
      await look(scenes, 3);
      expect(await readFile(lockFile(), "utf-8")).toBe(held);
      expect(scenes.trouble()!.message).toBe("another CreatorBrio is writing summaries for this library, or stopped and left its lock behind");
      const next = Date.parse(scenes.trouble()!.nextAttemptAt);
      expect(next).toBeGreaterThanOrEqual(before + 10 * 60_000);
      expect(next).toBeLessThanOrEqual(Date.now() + 10 * 60_000);
    }
    // A lock held by another is no failure: nothing is counted, and no wait is added to.
    expect([calls.length, waits]).toEqual([0, []]);
    await rm(lockFile());
    await look(scenes);
    expect([calls.length, scenes.trouble()]).toEqual([1, null]);
  });

  it("looks again by itself when its first look did not complete", async () => {
    const [a] = await films(1);
    const { caller, calls } = stub();
    const list = vi.spyOn(CollectionStore.prototype, "list").mockRejectedValueOnce(new Error("the collections could not be listed"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const scenes = server(caller);
    try {
      await look(scenes);
      expect([scenes.ready, calls.length]).toEqual([false, 0]);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await scenes.idle();
      expect([scenes.ready, scenes.of(a).state, calls.length]).toEqual([true, "summarised", 1]);
    } finally {
      scenes.stop();
      vi.useRealTimers();
      list.mockRestore();
    }
  });

  it("makes no call while the ledger cannot be read, says so, and goes on once it can", async () => {
    const [a] = await films(1);
    await mkdir(stateDir(), { recursive: true });
    await writeFile(ledger().file, "{ not json");
    const { caller, calls } = stub();
    const scenes = server(caller);
    await look(scenes, 3);
    expect([calls.length, scenes.of(a).state]).toEqual([0, "pending"]);
    expect(scenes.trouble()!.message).toMatch(/cannot be read or written/);
    await rm(ledger().file);
    await look(scenes);
    expect([scenes.of(a).state, scenes.trouble()]).toEqual(["summarised", null]);
  });

  it.skipIf(process.getuid?.() === 0)("makes no further call when an outcome cannot be recorded, and keeps what was published", async () => {
    const [a, b] = await films(2);
    const { caller, calls } = stub(undefined, () => (calls.length === 1 ? chmod(stateDir(), 0o555) : undefined));
    const scenes = server(caller, { backoff: () => 60_000 });
    try {
      await look(scenes, 3);
      expect(calls).toHaveLength(1);
      expect([scenes.of(a).state, scenes.of(b).state]).toEqual(["summarised", "pending"]);
    } finally {
      await chmod(stateDir(), 0o755);
    }
    expect(await outcomes()).toEqual([[a, "reserved", "cap", 1]]);
  });

  it.skipIf(process.getuid?.() === 0)("pays for nothing it could not write down, and settles a paid answer that could not be published at its cost", async () => {
    const [a] = await films(1);
    const analysis = path.join(objectDir(a), "analysis");
    const { caller, calls } = stub(undefined, () => (calls.length === 1 ? chmod(analysis, 0o555) : undefined));
    const log: [string, Record<string, unknown>][] = [];
    const scenes = server(caller, { log: (event, fields) => void log.push([event, fields]) });
    try {
      await look(scenes, 5);
      // The first answer had nowhere to go; no call was made while the folder stayed read-only.
      expect(calls).toHaveLength(1);
      expect(await outcomes()).toEqual([[a, "failed", "reported", 0.12]]);
      expect(scenes.trouble()!.message).toMatch(/index folder cannot be written/);
    } finally {
      await chmod(analysis, 0o755);
    }
    await look(scenes);
    expect(scenes.of(a).state).toBe("summarised");
    // Logs hold ids, codes and costs only.
    expect(log).toContainEqual(["scenes_media_failed", { collectionId: "film", mediaId: a, code: "publish_failed", costUsd: 0.12 }]);
    expect(JSON.stringify(log)).not.toMatch(/jerk|Thom|\/data\//);
  });
});

describe("a video in production", () => {
  it("reads its footage without the summaries written after it was started, and with those written before", async () => {
    const [a] = await films(1);
    await look(server(stub().caller));
    const scenesAt = async (startedAt?: string) => (await readCollectionLibrary(registry(), "film", startedAt)).analysis(a)!.scenes.length;
    expect(await scenesAt()).toBe(2);
    expect(await scenesAt("2026-12-22T23:59:59.999Z")).toBe(0);
    expect(await scenesAt("2026-12-23T00:00:01.000Z")).toBe(2);
    // Summaries older than this record are read by every video, as they were.
    const file = path.join(objectDir(a), "analysis", encodeURIComponent(analyserKey(scenesIdentity(SUBTITLES, SHOTS))), "scenes.json");
    const { writtenAt, ...old } = JSON.parse(await readFile(file, "utf-8"));
    expect(writtenAt).toBe(AT);
    await writeFile(file, JSON.stringify(old));
    expect(await scenesAt("2026-12-01T00:00:00.000Z")).toBe(2);
  });

  it("is read once by all that read the same footage, and again when that has changed", async () => {
    await films(1);
    const [one, other] = [await readCollectionLibrary(registry(), "film"), await readCollectionLibrary(registry(), "film")];
    expect(other).toBe(one);
    await look(server(stub().caller));
    expect(await readCollectionLibrary(registry(), "film")).not.toBe(one);
  });
});
