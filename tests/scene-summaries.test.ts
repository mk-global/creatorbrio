/**
 * Scene summary runs (#419): the person-started run under its cap, every
 * call in the ledger, and summaries the library then reads. The model is a
 * stub: no call leaves the test.
 */
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { analyserKey, SHOTS, SUBTITLES } from "@/lib/video/library/analysers";
import { SceneRunRefused, SceneRuns, type CallOutcome, type ScenesCaller } from "@/lib/video/library/scene-run";
import { SceneRunLock } from "@/lib/video/library/scene-run-lock";
import { SceneSpendLedger, SpendLedgerUnwritable, type SpendEntry } from "@/lib/video/library/scene-spend";
import { NO_DIALOGUE, SCENES_CALL_CAP_USD, SCENES_EFFORT, scenesIdentity } from "@/lib/video/library/scenes";
import { readStoredLibrarySnapshot } from "@/lib/video/library/snapshot";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { MediaRegistry } from "@/lib/video/media/registry";
import { currentProcess } from "@/lib/video/process-owner";
import type { Shot } from "@/types/source-library";
import { analysedFilm as film, filmCollection, objectDir as objectIn, S, sceneMediaId, SHOTS_A, shotsOf } from "./helpers/scene-fixtures";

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

/** A stub model: answers each call with `answer`, at `costUsd`, and counts its calls; a `gate` holds every answer until it is released. */
function stub(outcome: (call: number) => CallOutcome = () => ({ status: "succeeded", output: { scenes: [{ firstShot: 1, summary: "Thom and Celia argue.", characters: ["Thom", "Celia"] }, { firstShot: 4, summary: "The laser is readied.", characters: [] }] }, costUsd: 0.12 }), gate?: Promise<void>) {
  const calls: { input: string; capUsd: number }[] = [];
  const caller: ScenesCaller = async (input, capUsd) => {
    calls.push({ input, capUsd });
    await gate;
    return outcome(calls.length);
  };
  return { caller, calls };
}

/** A gate: `held` waits until `release` is called. */
function gate() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  return { held, release };
}

const runs = (caller: ScenesCaller) => new SceneRuns(registry(), { caller, now: () => "2026-12-17T00:00:00.000Z", log: () => undefined });


describe("a scene summary run", () => {
  it("summarises each media once, publishes scenes the library reads, and records what each call cost", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await analysedFilm(id(2), shotsOf(5, 5, 6));
    await collection([id(1), id(2)]);
    const { caller, calls } = stub();
    const scenes = runs(caller);
    const run = await scenes.start("film", 5);
    await scenes.idle();
    expect(run.state).toBe("finished");
    // The second media has three shots: the stub's scene at shot 4 is past its last, so that answer is refused.
    expect(run.media).toEqual([
      { mediaId: id(1), state: "summarised", costUsd: 0.12 },
      { mediaId: id(2), state: "failed", code: "answer_refused", message: "a scene starts at a shot the media does not have", costUsd: 0.12 },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0].capUsd).toBe(SCENES_CALL_CAP_USD);
    expect(await scenes.spentUsd()).toBe(0.24);
    expect((await new SceneSpendLedger(registry()).entries()).map((e) => [e.mediaId, e.costUsd, e.counted, e.outcome])).toEqual([
      [id(1), 0.12, "reported", "summarised"],
      [id(2), 0.12, "reported", "failed"],
    ]);

    const read = (await library()).analysis(id(1))!;
    expect(read.analysers.scenes).toEqual(scenesIdentity(SUBTITLES, SHOTS));
    expect(read.scenes.map((s) => [s.id, s.shotIds.length, s.characters])).toEqual([
      ["c0001", 3, ["Thom", "Celia"]],
      ["c0002", 1, []],
    ]);
    expect((await library()).analysis(id(2))!.analysers.scenes).toBeNull();
    expect((await readdir(path.join(objectDir(id(1)), "analysis"))).filter((n) => n.startsWith(".scenes-"))).toEqual([]);
  });

  it("publishes a paid answer that names a character with a hidden character, leaving that name out and counting it", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const { caller } = stub(() => ({ status: "succeeded", output: { scenes: [{ firstShot: 1, summary: "Thom and Celia argue.", characters: ["Thom\u200E", "Celia", "Barley"] }] }, costUsd: 0.12 }));
    const scenes = runs(caller);
    const run = await scenes.start("film", 5);
    await scenes.idle();
    expect(run.media).toEqual([{ mediaId: id(1), state: "summarised", costUsd: 0.12 }]);
    expect((await new SceneSpendLedger(registry()).entries()).map((e) => e.outcome)).toEqual(["summarised"]);
    expect((await library()).analysis(id(1))!.scenes.map((s) => s.characters)).toEqual([["Celia"]]);
    const file = path.join(objectDir(id(1)), "analysis", encodeURIComponent(analyserKey(scenesIdentity(SUBTITLES, SHOTS))), "scenes.json");
    expect(JSON.parse(await readFile(file, "utf-8"))).toMatchObject({ droppedCharacters: 2, effort: SCENES_EFFORT });
  });

  it("keeps the names of a script written without spaces in the summaries it publishes", async () => {
    await analysedFilm(id(1), SHOTS_A, [{ at: S, words: ["トトロはどこ？"] }, { at: 9 * S, words: ["小明你好吗？"] }]);
    await collection([id(1)]);
    const { caller } = stub(() => ({ status: "succeeded", output: { scenes: [{ firstShot: 1, summary: "Two people are asked for.", characters: ["トトロ", "小明", "ネコ"] }] }, costUsd: 0.12 }));
    const scenes = runs(caller);
    await scenes.start("film", 5);
    await scenes.idle();
    expect((await library()).analysis(id(1))!.scenes.map((s) => s.characters)).toEqual([["トトロ", "小明"]]);
  });

  it("makes no call a second time over the same media and inputs", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const { caller, calls } = stub();
    const scenes = runs(caller);
    await scenes.start("film", 5);
    await scenes.idle();
    const again = await scenes.start("film", 5);
    await scenes.idle();
    expect(again.media).toEqual([{ mediaId: id(1), state: "summarised" }]);
    expect(calls).toHaveLength(1);
  });

  it("refuses a call the cap would not cover, before making it, for that media and every one after", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await analysedFilm(id(2), SHOTS_A);
    await collection([id(1), id(2)]);
    const { caller, calls } = stub();
    const scenes = runs(caller);
    // 0.12 spent after the first call; the second needs 0.12 + 1 within 1.10, which it is not.
    await scenes.start("film", 1.1);
    await scenes.idle();
    expect(scenes.lastRun("film")!.media.map((m) => m.state)).toEqual(["summarised", "over_cap"]);
    expect(calls).toHaveLength(1);

    const nothing = runs(stub().caller);
    await nothing.start("film", 0.5);
    await nothing.idle();
    expect(nothing.lastRun("film")!.media.map((m) => m.state)).toEqual(["summarised", "over_cap"]);
  });

  it("counts a call whose cost is unknown at its cap, and a failed call at what it reported", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await analysedFilm(id(2), SHOTS_A);
    await collection([id(1), id(2)]);
    const { caller } = stub((n) => (n === 1 ? { status: "uncertain", costUsd: null, message: "the model call timed out" } : { status: "failed", costUsd: 0.05, message: "the call reached its spending cap" }));
    const scenes = runs(caller);
    await scenes.start("film", 5);
    await scenes.idle();
    expect(scenes.lastRun("film")!.media).toEqual([
      { mediaId: id(1), state: "failed", code: "call_uncertain", message: "the model call timed out", costUsd: SCENES_CALL_CAP_USD },
      { mediaId: id(2), state: "failed", code: "call_failed", message: "the call reached its spending cap", costUsd: 0.05 },
    ]);
    expect((await new SceneSpendLedger(registry()).entries()).map((e) => [e.counted, e.outcome])).toEqual([
      ["cap", "uncertain"],
      ["reported", "failed"],
    ]);
    expect(await scenes.spentUsd()).toBe(1.05);
  });

  it("summarises a media with no words as one silent scene without a call, and leaves one not yet analysed waiting", async () => {
    await analysedFilm(id(1), SHOTS_A, []);
    await mkdir(objectDir(id(2)), { recursive: true });
    await analysedFilm(id(3), SHOTS_A);
    await rm(path.join(objectDir(id(3)), "analysis", encodeURIComponent(analyserKey(SHOTS))), { recursive: true });
    await collection([id(1), id(3)]);
    const { caller, calls } = stub();
    const scenes = runs(caller);
    await scenes.start("film", 5);
    await scenes.idle();
    expect(scenes.lastRun("film")!.media).toEqual([
      { mediaId: id(1), state: "summarised", costUsd: 0 },
      { mediaId: id(3), state: "waiting" },
    ]);
    expect(calls).toHaveLength(0);
    expect((await library()).analysis(id(1))!.scenes).toEqual([{ id: "c0001", startUs: 0, endUs: 16 * S, shotIds: SHOTS_A.map((s) => s.id), characters: [], summary: NO_DIALOGUE }]);
  });

  it("refuses a cap out of range, an unknown collection, a second run while one goes, and an unreadable ledger", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const scenes = runs(async () => {
      await held;
      return { status: "succeeded", output: { scenes: [{ firstShot: 1, summary: "x", characters: [] }] }, costUsd: 0.1 };
    });
    for (const cap of [0, 0.001, 21, Number.NaN, "5", null]) {
      await expect(scenes.start("film", cap)).rejects.toMatchObject({ name: "SceneRunRefused", code: "invalid_cap" });
    }
    await expect(scenes.start("nowhere", 5)).rejects.toMatchObject({ code: "collection_not_found" });
    await scenes.start("film", 5);
    await expect(scenes.start("film", 5)).rejects.toMatchObject({ code: "run_in_progress" });
    release();
    await scenes.idle();

    await writeFile(new SceneSpendLedger(registry()).file, "{ not json");
    await expect(runs(stub().caller).start("film", 5)).rejects.toBeInstanceOf(SceneRunRefused);
    await expect(runs(stub().caller).start("film", 5)).rejects.toMatchObject({ code: "ledger_unreadable" });
  });
});


const ledger = () => new SceneSpendLedger(registry());
const lockFile = () => new SceneRunLock(path.dirname(ledger().file)).file;
const exists = (file: string) => stat(file).then(() => true, () => false);
/** The folder of the scene summaries' ledger and run lock. */
const stateDir = () => path.dirname(ledger().file);
/** What the ledger holds for a call reserved and never settled, as a stopped server leaves it. */
const reserved = (mediaId: string): SpendEntry => ({ id: "res-left-behind", at: "2026-12-16T00:00:00.000Z", collectionId: "film", mediaId, costUsd: SCENES_CALL_CAP_USD, counted: "cap", outcome: "reserved" });
async function seedLedger(entries: SpendEntry[]) {
  await mkdir(stateDir(), { recursive: true });
  await writeFile(ledger().file, JSON.stringify({ version: 1, entries }));
}
/** The id of a process that has exited, as a stopped server's. */
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;

describe("one run at a time", () => {
  it("lets one of two starts at once run: the other is refused before any call, so the cap holds", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const { held, release } = gate();
    const { caller, calls } = stub(() => ({ status: "succeeded", output: { scenes: [{ firstShot: 1, summary: "x", characters: [] }] }, costUsd: 0.9 }), held);
    const scenes = runs(caller);
    try {
      const started = await Promise.allSettled([scenes.start("film", 1.5), scenes.start("film", 1.5)]);
      expect(started.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect((started.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ name: "SceneRunRefused", code: "run_in_progress" });
    } finally {
      release();
      await scenes.idle();
    }
    expect(calls).toHaveLength(1);
    expect(await scenes.spentUsd()).toBe(0.9);
    expect((await ledger().entries()).map((e) => e.outcome)).toEqual(["summarised"]);
  });

  it("gives the slot and the lock back after a refusal and after a run", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const scenes = runs(stub().caller);
    await expect(scenes.start("nowhere", 5)).rejects.toMatchObject({ code: "collection_not_found" });
    await seedLedger([]);
    await writeFile(ledger().file, "{ not json");
    await expect(scenes.start("film", 5)).rejects.toMatchObject({ code: "ledger_unreadable" });
    expect(await exists(lockFile())).toBe(false);
    await rm(ledger().file);
    await scenes.start("film", 5);
    expect(await exists(lockFile())).toBe(true);
    await scenes.idle();
    expect(await exists(lockFile())).toBe(false);
    await scenes.start("film", 5);
    await scenes.idle();
    expect(scenes.lastRun("film")!.state).toBe("finished");
  });

  it("refuses a start while a live process holds the run lock, and leaves its lock and the ledger alone", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const theirs = JSON.stringify({ ...currentProcess(), instance: "another-server" });
    await mkdir(stateDir(), { recursive: true });
    await writeFile(lockFile(), theirs);
    const { caller, calls } = stub();
    const scenes = runs(caller);
    await expect(scenes.start("film", 5)).rejects.toMatchObject({ code: "run_in_progress" });
    expect(calls).toHaveLength(0);
    expect(await readFile(lockFile(), "utf-8")).toBe(theirs);
    expect(await exists(ledger().file)).toBe(false);
    // Nor is a lock owned on another host taken, or one that cannot be read.
    await writeFile(lockFile(), JSON.stringify({ pid: deadPid(), host: `${hostname()}-elsewhere`, instance: "another-server" }));
    await expect(scenes.start("film", 5)).rejects.toMatchObject({ code: "run_in_progress" });
    await writeFile(lockFile(), "not a lock");
    await expect(scenes.start("film", 5)).rejects.toMatchObject({ code: "run_in_progress" });
    expect(await readFile(lockFile(), "utf-8")).toBe("not a lock");
    expect(calls).toHaveLength(0);
  });

  it("takes over a lock whose owner process is gone, and releases it when the run ends", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    await mkdir(stateDir(), { recursive: true });
    await writeFile(lockFile(), JSON.stringify({ pid: deadPid(), host: hostname(), instance: "a-server-that-stopped" }));
    const { caller, calls } = stub();
    const scenes = runs(caller);
    await scenes.start("film", 5);
    expect(JSON.parse(await readFile(lockFile(), "utf-8"))).toMatchObject({ pid: process.pid, host: hostname() });
    await scenes.idle();
    expect(calls).toHaveLength(1);
    expect(await exists(lockFile())).toBe(false);
  });

  it("refuses a second run from another instance in this process while the first goes, and its call is the only one", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const { held, release } = gate();
    const { caller, calls } = stub(undefined, held);
    const first = runs(caller);
    await first.start("film", 5);
    try {
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      await expect(runs(stub().caller).start("film", 5)).rejects.toMatchObject({ code: "run_in_progress" });
    } finally {
      release();
      await first.idle();
    }
    expect(calls).toHaveLength(1);
  });
});

describe("a call reserved before it is made", () => {
  it("counts at its cap while the call goes, for a fresh process too, and settles at its reported cost", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const { held, release } = gate();
    const { caller, calls } = stub(undefined, held);
    const scenes = runs(caller);
    await scenes.start("film", 5);
    let during: SpendEntry[] = [];
    try {
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      // The reservation was written before the call began.
      during = await ledger().entries();
      expect(during).toEqual([expect.objectContaining({ id: expect.stringMatching(/^res-/), mediaId: id(1), costUsd: SCENES_CALL_CAP_USD, counted: "cap", outcome: "reserved" })]);
      expect(await runs(stub().caller).spentUsd()).toBe(SCENES_CALL_CAP_USD);
      expect((await runs(stub().caller).spend()).unsettled).toEqual(new Set([id(1)]));
    } finally {
      release();
      await scenes.idle();
    }
    const after = await ledger().entries();
    expect(after).toEqual([expect.objectContaining({ id: during[0].id, costUsd: 0.12, counted: "reported", outcome: "summarised", settledAt: expect.any(String) })]);
    expect(await scenes.spentUsd()).toBe(0.12);
    expect((await scenes.spend()).unsettled.size).toBe(0);
  });

  it("stays counted at its cap after a server stops in mid-call, and its media is not called by the run that finds it", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await analysedFilm(id(2), SHOTS_A);
    await collection([id(1), id(2)]);
    // What a server that stopped during its call for the first media left behind: the reservation, and a lock whose owner is gone.
    await seedLedger([reserved(id(1))]);
    await writeFile(lockFile(), JSON.stringify({ pid: deadPid(), host: hostname(), instance: "a-server-that-stopped" }));
    expect(await runs(stub().caller).spentUsd()).toBe(SCENES_CALL_CAP_USD);
    expect((await runs(stub().caller).spend()).unsettled).toEqual(new Set([id(1)]));

    const { caller, calls } = stub();
    const scenes = runs(caller);
    await scenes.start("film", 3);
    await scenes.idle();
    // Only the second media is called; the first, whose outcome is not known, reads as such and counts at its cap.
    expect(calls).toHaveLength(1);
    expect(scenes.lastRun("film")!.media).toEqual([
      { mediaId: id(1), state: "failed", code: "call_uncertain", message: expect.stringMatching(/left unfinished when the server stopped/), costUsd: SCENES_CALL_CAP_USD },
      expect.objectContaining({ mediaId: id(2), state: "summarised" }),
    ]);
    expect((await ledger().entries()).map((e) => [e.mediaId, e.counted, e.outcome, e.costUsd])).toEqual([
      [id(1), "cap", "uncertain", SCENES_CALL_CAP_USD],
      [id(2), "reported", "summarised", 0.12],
    ]);
    expect(await scenes.spentUsd()).toBe(1.12);

    // Once found, it is a call of unknown outcome like any other: a later run a person starts treats the media as one still to summarise, and the cap decides.
    const more = runs(stub().caller);
    await more.start("film", 1.1);
    await more.idle();
    expect(more.lastRun("film")!.media.map((m) => m.state)).toEqual(["over_cap", "summarised"]);
  });

  it("leaves another collection's call left by a stopped server reserved and counted, for that collection's own run to show", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await analysedFilm(id(2), SHOTS_A);
    await collection([id(1)]);
    await filmCollection(dataDir, [id(2)], "other");
    // A server stopped during its call for the other collection's media.
    await seedLedger([{ ...reserved(id(2)), collectionId: "other" }]);

    const { caller, calls } = stub();
    const scenes = runs(caller);
    await scenes.start("film", 3);
    await scenes.idle();
    expect(calls).toHaveLength(1);
    // The other collection's reservation is untouched: still reserved, still counted at its cap, still shown as unsettled.
    expect((await ledger().entries()).map((e) => [e.collectionId, e.mediaId, e.outcome, e.costUsd])).toEqual([
      ["other", id(2), "reserved", SCENES_CALL_CAP_USD],
      ["film", id(1), "summarised", 0.12],
    ]);
    expect((await scenes.spend()).unsettled).toEqual(new Set([id(2)]));
    expect(await scenes.spentUsd()).toBe(1.12);

    // Its own collection's run finds it, shows it, and does not call it.
    await scenes.start("other", 3);
    await scenes.idle();
    expect(calls).toHaveLength(1);
    expect(scenes.lastRun("other")!.media).toEqual([
      { mediaId: id(2), state: "failed", code: "call_uncertain", message: expect.stringMatching(/left unfinished when the server stopped/), costUsd: SCENES_CALL_CAP_USD },
    ]);
    expect((await ledger().entries()).map((e) => [e.mediaId, e.outcome])).toEqual([[id(2), "uncertain"], [id(1), "summarised"]]);
  });

  it("says a call was made and stays counted at its cap when its outcome cannot be recorded", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const settle = vi.spyOn(SceneSpendLedger.prototype, "settle").mockRejectedValue(new SpendLedgerUnwritable());
    try {
      const scenes = runs(async () => ({ status: "failed", costUsd: 0.3, message: "the model call did not return a usable answer" }));
      await scenes.start("film", 5);
      await scenes.idle();
      expect(scenes.lastRun("film")!.media).toEqual([
        { mediaId: id(1), state: "failed", code: "ledger_unwritable", message: expect.stringMatching(/the call was made, but the spending ledger could not record its outcome, so it stays counted at its cap/), costUsd: SCENES_CALL_CAP_USD },
      ]);
    } finally {
      settle.mockRestore();
    }
    // The reservation is all the ledger holds for it, at its cap.
    expect((await ledger().entries()).map((e) => [e.mediaId, e.outcome, e.costUsd])).toEqual([[id(1), "reserved", SCENES_CALL_CAP_USD]]);
  });

  it("is not made when its reservation cannot be written, and the run ends", async () => {
    // A collection lists media added in one millisecond by id, so the ids are taken in that order.
    const [a, b, c] = [id(1), id(2), id(3)].sort();
    await analysedFilm(a, SHOTS_A);
    await analysedFilm(b, SHOTS_A);
    await analysedFilm(c, SHOTS_A);
    await collection([a, b, c]);
    const real = SceneSpendLedger.prototype.reserve;
    let reservations = 0;
    const reserve = vi.spyOn(SceneSpendLedger.prototype, "reserve").mockImplementation(function (this: SceneSpendLedger, call) {
      return ++reservations === 2 ? Promise.reject(new SpendLedgerUnwritable()) : real.call(this, call);
    });
    try {
      const { caller, calls } = stub();
      const scenes = runs(caller);
      await scenes.start("film", 9);
      await scenes.idle();
      expect(calls).toHaveLength(1);
      expect(scenes.lastRun("film")!.media.map((m) => [m.state, m.code])).toEqual([["summarised", undefined], ["failed", "ledger_unwritable"], ["failed", "ledger_unwritable"]]);
      expect((await ledger().entries()).map((e) => e.mediaId)).toEqual([a]);
    } finally {
      reserve.mockRestore();
    }
  });

  it.skipIf(process.getuid?.() === 0)("ends the run at once when the ledger cannot be written after a call, leaving that call counted at its cap and making no more", async () => {
    const [a, b, c] = [id(1), id(2), id(3)].sort();
    await analysedFilm(a, SHOTS_A);
    await analysedFilm(b, SHOTS_A);
    await analysedFilm(c, SHOTS_A);
    await collection([a, b, c]);
    const outcome = { status: "succeeded", output: { scenes: [{ firstShot: 1, summary: "x", characters: [] }] }, costUsd: 0.12 } as const;
    const calls: number[] = [];
    const scenes = runs(async () => {
      calls.push(calls.length + 1);
      // The folder stops being writable while the first call goes: the settlement cannot be written.
      if (calls.length === 1) await chmod(stateDir(), 0o555);
      return outcome;
    });
    try {
      await scenes.start("film", 9);
      await scenes.idle();
      expect(calls).toHaveLength(1);
      expect(scenes.lastRun("film")!.media).toEqual([
        { mediaId: a, state: "failed", code: "ledger_unwritable", message: expect.stringMatching(/scenes were published, but the spending ledger could not be used/), costUsd: 0.12 },
        { mediaId: b, state: "failed", code: "ledger_unwritable", message: expect.any(String) },
        { mediaId: c, state: "failed", code: "ledger_unwritable", message: expect.any(String) },
      ]);
    } finally {
      await chmod(stateDir(), 0o755);
    }
    // The call is still in the ledger at its cap, and its scenes are published.
    expect((await ledger().entries()).map((e) => [e.mediaId, e.outcome, e.costUsd])).toEqual([[a, "reserved", SCENES_CALL_CAP_USD]]);
    expect((await library()).analysis(a)!.analysers.scenes).not.toBeNull();
    // The lock a failed release left is this instance's own, so the next run goes on from there.
    await scenes.start("film", 9);
    await scenes.idle();
    expect(scenes.lastRun("film")!.media.map((m) => m.state)).toEqual(["summarised", "summarised", "summarised"]);
    expect(calls).toHaveLength(3);
    // The first call's reservation, which nothing settled, is now a call of unknown outcome, still at its cap.
    expect((await ledger().entries()).map((e) => [e.mediaId, e.outcome, e.costUsd])).toEqual([[a, "uncertain", SCENES_CALL_CAP_USD], [b, "summarised", 0.12], [c, "summarised", 0.12]]);
  });

  it.skipIf(process.getuid?.() === 0)("settles a paid answer that cannot be published as failed, at its cost, and goes on", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await analysedFilm(id(2), SHOTS_A);
    await collection([id(1), id(2)]);
    const analysis = path.join(objectDir(id(1)), "analysis");
    const log: [string, Record<string, unknown>][] = [];
    const { caller, calls } = stub();
    const scenes = new SceneRuns(registry(), {
      caller: async (input, capUsd, signal) => {
        // The first media's folder stops being writable while its call goes, so its answer cannot be published.
        if (calls.length === 0) await chmod(analysis, 0o555);
        return caller(input, capUsd, signal);
      },
      now: () => "2026-12-17T00:00:00.000Z",
      log: (event, fields) => void log.push([event, fields]),
    });
    try {
      await scenes.start("film", 5);
      await scenes.idle();
    } finally {
      await chmod(analysis, 0o755);
    }
    expect(scenes.lastRun("film")!.media).toEqual([
      { mediaId: id(1), state: "failed", code: "publish_failed", message: expect.any(String), costUsd: 0.12 },
      expect.objectContaining({ mediaId: id(2), state: "summarised" }),
    ]);
    expect((await ledger().entries()).map((e) => [e.mediaId, e.outcome, e.costUsd])).toEqual([[id(1), "failed", 0.12], [id(2), "summarised", 0.12]]);
    expect((await library()).analysis(id(1))!.analysers.scenes).toBeNull();
    // A paid call that did not end in scenes is logged by id and cost only.
    expect(log.filter(([event]) => event === "scenes_media_failed")).toEqual([["scenes_media_failed", { collectionId: "film", mediaId: id(1), code: "publish_failed", costUsd: 0.12 }]]);
  });

  it("settles a call that throws as one whose outcome is not known, counted at its cap", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const scenes = runs(async () => {
      throw new Error("the process went wrong");
    });
    await scenes.start("film", 5);
    await scenes.idle();
    expect(scenes.lastRun("film")!.media).toEqual([{ mediaId: id(1), state: "failed", code: "call_uncertain", message: "the model call ended unexpectedly", costUsd: SCENES_CALL_CAP_USD }]);
    expect((await ledger().entries()).map((e) => [e.counted, e.outcome, e.costUsd])).toEqual([["cap", "uncertain", SCENES_CALL_CAP_USD]]);
  });

  it("reads a ledger written before reservations existed, and logs a call that fails or is uncertain by id and cost only", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    await mkdir(stateDir(), { recursive: true });
    await writeFile(ledger().file, JSON.stringify({ version: 1, entries: [{ at: "2026-12-16T00:00:00.000Z", collectionId: "other", mediaId: id(9), costUsd: 0.3, counted: "reported", outcome: "summarised" }] }));
    const log: [string, Record<string, unknown>][] = [];
    const scenes = new SceneRuns(registry(), { caller: stub(() => ({ status: "uncertain", costUsd: null, message: "the model call timed out" })).caller, now: () => "2026-12-17T00:00:00.000Z", log: (event, fields) => void log.push([event, fields]) });
    await scenes.start("film", 5);
    await scenes.idle();
    expect(await scenes.spentUsd()).toBe(1.3);
    expect(log.filter(([event]) => event === "scenes_media_failed")).toEqual([["scenes_media_failed", { collectionId: "film", mediaId: id(1), code: "call_uncertain", costUsd: SCENES_CALL_CAP_USD }]]);
    expect(JSON.stringify(log)).not.toMatch(/jerk|Thom|timed out|\/data\//);
  });
});
