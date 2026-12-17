/**
 * Scene summaries as the library reads them (#440): the model's answer turned
 * into scenes that tile the shots, and the library reading only summaries
 * made from the transcript and shots it reads, never refusing itself over a
 * stale or damaged file. No model is called.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SHOTS, SUBTITLES } from "@/lib/video/library/analysers";
import { scenesFit, scenesFromAnswer, scenesIdentity, scenesInput, ScenesRefused, sentencesOf, type ScenesOutput } from "@/lib/video/library/scenes";
import { readStoredLibrarySnapshot } from "@/lib/video/library/snapshot";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { MediaRegistry } from "@/lib/video/media/registry";
import type { Transcript } from "@/types/production";
import type { SceneSummary, Shot } from "@/types/source-library";
import { analysedFilm as film, DIALOGUE, filmCollection, objectDir, S, sceneMediaId, SHOTS_A, transcript } from "./helpers/scene-fixtures";

describe("the model's answer as scenes", () => {
  const t = transcript(sceneMediaId(1), DIALOGUE);

  it("tiles the shots from each scene's first shot, with the shots' times and ids made by the server", () => {
    const { scenes, droppedCharacters } = scenesFromAnswer(
      { scenes: [{ firstShot: 1, summary: "Celia and Thom argue.", characters: ["Thom", "Celia"] }, { firstShot: 4, summary: "Someone orders the laser readied.", characters: [] }] },
      SHOTS_A,
      t
    );
    expect(droppedCharacters).toBe(0);
    expect(scenes).toEqual([
      { id: "c0001", startUs: 0, endUs: 12 * S, shotIds: ["t00001", "t00002", "t00003"], characters: ["Thom", "Celia"], summary: "Celia and Thom argue." },
      { id: "c0002", startUs: 12 * S, endUs: 16 * S, shotIds: ["t00004"], characters: [], summary: "Someone orders the laser readied." },
    ]);
    expect(scenesFit(scenes, SHOTS_A)).toBe(true);
  });

  it("leaves out a character the dialogue never names, and a name given twice, and counts what it left out", () => {
    const { scenes, droppedCharacters } = scenesFromAnswer({ scenes: [{ firstShot: 1, summary: "An argument.", characters: ["Thom", "Barley", "thom", "Thom"] }] }, SHOTS_A, t);
    expect(scenes[0].characters).toEqual(["Thom", "thom"]);
    expect(droppedCharacters).toBe(1);
  });

  it.each([
    ["no scenes", { scenes: [] }],
    ["a first scene after shot 1", { scenes: [{ firstShot: 2, summary: "x", characters: [] }] }],
    ["scenes going backwards", { scenes: [{ firstShot: 1, summary: "x", characters: [] }, { firstShot: 3, summary: "y", characters: [] }, { firstShot: 3, summary: "z", characters: [] }] }],
    ["a shot past the last", { scenes: [{ firstShot: 1, summary: "x", characters: [] }, { firstShot: 5, summary: "y", characters: [] }] }],
    ["a blank summary", { scenes: [{ firstShot: 1, summary: "  ", characters: [] }] }],
    ["a summary with a hidden character", { scenes: [{ firstShot: 1, summary: "An‮argument", characters: [] }] }],
    ["characters that are not names", { scenes: [{ firstShot: 1, summary: "x", characters: [3] }] }],
    ["nothing at all", null],
  ])("refuses an answer with %s", (_, answer) => {
    expect(() => scenesFromAnswer(answer, SHOTS_A, t)).toThrow(ScenesRefused);
  });

  it("gives the model the shots and the dialogue as it reads, corrections applied and breaths left out", () => {
    const corrected: Transcript = {
      ...t,
      words: [...t.words, { id: "w000099", text: "(breath)", startUs: 15 * S, endUs: 15.2 * S, kind: "breath" }],
      corrections: [{ wordId: "w000004", text: "Tom." }],
    };
    expect(sentencesOf(corrected).map((s) => s.text)).toEqual(["You're a jerk, Tom.", "Look Celia, we have to go.", "Ready the laser."]);
    expect(scenesInput(16 * S, SHOTS_A, corrected)).toBe(
      ["Film length: 0:16.000", "", "Shots (4):", "1 0:00.000-0:04.000", "2 0:04.000-0:08.000", "3 0:08.000-0:12.000", "4 0:12.000-0:16.000", "", "Dialogue:", "[0:01.000] You're a jerk, Tom.", "[0:05.000] Look Celia, we have to go.", "[0:13.000] Ready the laser."].join("\n")
    );
  });

  it("names a version for the model and the transcript and shots it read", () => {
    const one = scenesIdentity(SUBTITLES, SHOTS);
    expect(one).toEqual({ id: "creatorbrio.scenes", version: expect.stringMatching(/^1\.[0-9a-f]{12}$/) });
    expect(scenesIdentity({ ...SUBTITLES, version: "2" }, SHOTS)).not.toEqual(one);
    expect(scenesIdentity(SUBTITLES, SHOTS, "another-model")).not.toEqual(one);
  });
});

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

describe("the library's scenes", () => {
  const output = (scenes: SceneSummary[], over: Partial<ScenesOutput> = {}): ScenesOutput => ({
    promptVersion: "1",
    model: "claude-sonnet-5-5",
    inputs: { transcript: SUBTITLES, shots: SHOTS },
    costUsd: 0.1,
    droppedCharacters: 0,
    scenes,
    ...over,
  });
  const made = scenesFromAnswer({ scenes: [{ firstShot: 1, summary: "Thom and Celia argue.", characters: ["Thom", "Celia"] }, { firstShot: 4, summary: "The laser is readied.", characters: [] }] }, SHOTS_A, transcript(id(1), DIALOGUE)).scenes;

  async function publish(version: string, content: unknown): Promise<string> {
    const folder = path.join(objectDir(dataDir, id(1)), "analysis", encodeURIComponent(`creatorbrio.scenes@${version}`));
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "scenes.json"), typeof content === "string" ? content : JSON.stringify(content));
    return folder;
  }

  it("are read when made from the transcript and shots the library reads, with the version that made them", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: [], analysers: { scenes: null } });
    const version = scenesIdentity(SUBTITLES, SHOTS).version;
    await publish(version, output(made));
    const read = (await library()).analysis(id(1))!;
    expect(read.analysers.scenes).toEqual({ id: "creatorbrio.scenes", version });
    expect(read.scenes).toEqual(made);
  });

  it("are none when the stored summaries were made from other inputs, no longer fit the shots or are damaged, and the library still reads", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const version = scenesIdentity(SUBTITLES, SHOTS).version;
    for (const content of [
      output(made, { inputs: { transcript: SUBTITLES, shots: { ...SHOTS, version: "2" } } }),
      output(made, { inputs: { transcript: { ...SUBTITLES, version: "7" }, shots: SHOTS } }),
      output([{ ...made[0], shotIds: ["t00001", "t00003"] }, made[1]]),
      output([made[0]]),
      output([{ ...made[0], endUs: made[0].endUs + 1 }, made[1]]),
      output([{ ...made[0], summary: "" }, made[1]]),
      "{ damaged",
    ]) {
      await publish(version, content);
      expect((await library()).analysis(id(1))).toMatchObject({ scenes: [], analysers: { scenes: null } });
    }
  });

  it("are the newest prompt version's when several fit", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    await publish("1.aaaaaaaaaaaa", output(made));
    const newer = [{ ...made[0], summary: "A newer summary." }, made[1]];
    await publish("10.bbbbbbbbbbbb", output(newer, { promptVersion: "10" }));
    await publish("9.cccccccccccc", output(made, { promptVersion: "9" }));
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: newer, analysers: { scenes: { version: "10.bbbbbbbbbbbb" } } });
  });
});
