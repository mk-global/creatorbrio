/**
 * Scene summary runs (#419): the person-started run under its cap, every
 * call in the ledger, and summaries the library then reads. The model is a
 * stub: no call leaves the test.
 */
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { analyserKey, SHOTS, SUBTITLES } from "@/lib/video/library/analysers";
import { SceneRunRefused, SceneRuns, type CallOutcome, type ScenesCaller } from "@/lib/video/library/scene-run";
import { SceneSpendLedger } from "@/lib/video/library/scene-spend";
import { NO_DIALOGUE, SCENES_CALL_CAP_USD, scenesIdentity } from "@/lib/video/library/scenes";
import { readStoredLibrarySnapshot } from "@/lib/video/library/snapshot";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { MediaRegistry } from "@/lib/video/media/registry";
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

/** A stub model: answers each call with `answer`, at `costUsd`, and counts its calls. */
function stub(outcome: (call: number) => CallOutcome = () => ({ status: "succeeded", output: { scenes: [{ firstShot: 1, summary: "Thom and Celia argue.", characters: ["Thom", "Celia"] }, { firstShot: 4, summary: "The laser is readied.", characters: [] }] }, costUsd: 0.12 })) {
  const calls: { input: string; capUsd: number }[] = [];
  const caller: ScenesCaller = async (input, capUsd) => {
    calls.push({ input, capUsd });
    return outcome(calls.length);
  };
  return { caller, calls };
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
    expect(JSON.parse(await readFile(file, "utf-8"))).toMatchObject({ droppedCharacters: 2 });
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

