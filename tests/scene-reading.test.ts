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
import {
  MAX_CHARACTER_CHARS,
  MAX_CHARACTERS,
  MAX_SUMMARY_CHARS,
  NO_DIALOGUE,
  SCENES_EFFORT,
  SCENES_MODEL,
  scenesFit,
  scenesFromAnswer,
  scenesIdentity,
  scenesInput,
  ScenesRefused,
  sentencesOf,
  silentScenes,
  type ScenesOutput,
} from "@/lib/video/library/scenes";
import { readStoredLibrarySnapshot } from "@/lib/video/library/snapshot";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { MediaRegistry } from "@/lib/video/media/registry";
import type { Transcript } from "@/types/production";
import type { SceneSummary, Shot } from "@/types/source-library";
import { analysedFilm as film, DIALOGUE, filmCollection, objectDir, S, sceneMediaId, SHOTS_A, shotsOf, transcript } from "./helpers/scene-fixtures";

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

  it("leaves out a character the dialogue never names, and a name given again in other case, and counts what it left out", () => {
    const { scenes, droppedCharacters } = scenesFromAnswer({ scenes: [{ firstShot: 1, summary: "An argument.", characters: ["Thom", "Barley", "thom", "Thom", "THOM"] }] }, SHOTS_A, t);
    expect(scenes[0].characters).toEqual(["Thom"]);
    expect(droppedCharacters).toBe(1);
  });

  it("keeps the first spelling of a name given again in other case or accents", () => {
    const named = transcript(sceneMediaId(1), [{ at: S, words: ["Zoë", "told", "René's", "friend", "to", "wait."] }]);
    const answer = (characters: string[]) => scenesFromAnswer({ scenes: [{ firstShot: 1, summary: "A message.", characters }] }, SHOTS_A, named);
    expect(answer(["zoe", "RENE", "Zoë", "René"]).scenes[0].characters).toEqual(["zoe", "RENE"]);
    expect(answer(["ZOË", "zoe"]).scenes[0].characters).toEqual(["ZOË"]);
  });

  describe("a character the dialogue names", () => {
    const said = (words: string[], characters: string[]) =>
      scenesFromAnswer({ scenes: [{ firstShot: 1, summary: "Talk.", characters }] }, SHOTS_A, transcript(sceneMediaId(1), [{ at: S, words }]));

    it("is a whole word of it, never part of another word", () => {
      const dialogue = "He wanted the announcement ready tomorrow".split(" ");
      const { scenes, droppedCharacters } = said(dialogue, ["Ted", "Ann", "Rea", "Tom", "Want", "He", "announcement"]);
      expect(scenes[0].characters).toEqual(["He", "announcement"]);
      expect(droppedCharacters).toBe(5);
    });

    it("is, for a name of several words, that run of consecutive words and no other", () => {
      const dialogue = ["Mister", "Tom", "Brown", "and", "Tom", "then", "Celia", "Brown", "left."];
      const { scenes, droppedCharacters } = said(dialogue, ["Tom Brown", "Brown Tom", "Mister Tom", "Mister Brown", "Tom Celia", "Celia  Brown"]);
      expect(scenes[0].characters).toEqual(["Tom Brown", "Mister Tom", "Celia  Brown"]);
      expect(droppedCharacters).toBe(3);
    });

    it("is found whatever its case, accents or punctuation in the dialogue", () => {
      const dialogue = ["RENÉ,", "said", "Zoë's", "Jean-Luc", "O'Brien."];
      const { scenes, droppedCharacters } = said(dialogue, ["rené", "Rene", "Zoe", "Jean Luc", "Jean-Luc", "OBrien", "O'Brien", "Zo"]);
      expect(scenes[0].characters).toEqual(["rené", "Zoe", "Jean Luc", "Jean-Luc", "O'Brien"]);
      expect(droppedCharacters).toBe(2);
    });

    it("is dropped when it holds no word at all", () => {
      expect(said(["Hello", "there."], ["...", "-"]).droppedCharacters).toBe(2);
    });

    it("is found as a run of characters when it is written in a script without spaces between words", () => {
      const japanese = said(["トトロはどこ？"], ["トトロ", "ネコ", "トトロは", "ト"]);
      expect(japanese.scenes[0].characters).toEqual(["トトロ", "トトロは", "ト"]);
      expect(japanese.droppedCharacters).toBe(1);
      const chinese = said(["小明你好吗？"], ["小明", "小红", "你好"]);
      expect(chinese.scenes[0].characters).toEqual(["小明", "你好"]);
      expect(chinese.droppedCharacters).toBe(1);
      const thai = said(["สมชายไปไหน"], ["สมชาย", "สมหญิง"]);
      expect(thai.scenes[0].characters).toEqual(["สมชาย"]);
      expect(thai.droppedCharacters).toBe(1);
    });

    it("is found in such a script whatever the marks it ends in, and as several words when the name is", () => {
      expect(said(["ルーシーはどこ？"], ["ルーシー", "ルシ"]).scenes[0].characters).toEqual(["ルーシー"]);
      expect(said(["ジョン・スミスさん"], ["ジョン・スミス", "スミスさん", "ジョンスミス"]).scenes[0].characters).toEqual(["ジョン・スミス", "スミスさん"]);
      expect(said(["ສົມຊາຍໄປໃສ", "សុខាទៅណា", "ཀུན་དགའ་ནི།", "မောင်မောင်ဘယ်မှာလဲ"], ["ສົມຊາຍ", "សុខា", "ཀུན", "မောင်မောင်"]).scenes[0].characters).toEqual(["ສົມຊາຍ", "សុខា", "ཀུན", "မောင်မောင်"]);
    });

    it("is, in such a script, never found across a sentence's end or a space of the dialogue", () => {
      const crossing = scenesFromAnswer(
        { scenes: [{ firstShot: 1, summary: "Talk.", characters: ["小明", "明天"] }] },
        SHOTS_A,
        transcript(sceneMediaId(1), [{ at: S, words: ["你好小"] }, { at: 5 * S, words: ["明天见"] }])
      );
      expect(crossing.scenes[0].characters).toEqual(["明天"]);
      expect(crossing.droppedCharacters).toBe(1);
    });

    it("stays whole words for every other script, in a film that also holds an unspaced one", () => {
      const dialogue = ["tomorrow", "announcement", "トトロはどこ？", "Tom小明は来る"];
      const { scenes, droppedCharacters } = said(dialogue, ["Tom", "Ann", "トトロ", "Tom小明", "tomorrow"]);
      // "Tom小明" mixes in a Latin letter, so it is compared as whole words and the dialogue's word is "tom小明は来る".
      expect(scenes[0].characters).toEqual(["トトロ", "tomorrow"]);
      expect(droppedCharacters).toBe(3);
    });
  });

  describe("a character name holding a hidden character", () => {
    const answer = (characters: string[], summary = "An argument.") => scenesFromAnswer({ scenes: [{ firstShot: 1, summary, characters }] }, SHOTS_A, t);

    it.each([
      ["a left-to-right mark", "Thom\u200E"],
      ["a zero-width space", "Cel\u200Bia"],
      ["a right-to-left override", "\u202EThom"],
      ["a byte order mark", "\uFEFFCelia"],
      ["a word joiner", "Thom\u2060"],
      ["a line separator", "Thom\u2028"],
      ["a control character", "Thom\u0007"],
      ["a tag character", "Thom\u{E0041}"],
    ])("is dropped and counted, not the answer, with %s", (_, name) => {
      const { scenes, droppedCharacters } = answer([name, "Celia"]);
      expect(scenes[0].characters).toEqual(["Celia"]);
      expect(droppedCharacters).toBe(1);
      expect(scenesFit(scenes, SHOTS_A)).toBe(true);
    });

    it("is counted once with the names the dialogue does not hold, and the other names are kept in order", () => {
      const { scenes, droppedCharacters } = answer(["Thom\u200E", "Barley", "Celia", "Thom\u200B", "Thom"]);
      expect(scenes[0].characters).toEqual(["Celia", "Thom"]);
      expect(droppedCharacters).toBe(3);
    });

    it("leaves the summary held to its own rule: a hidden character there still refuses the answer", () => {
      expect(() => answer(["Thom\u200E"], "An\u200Eargument")).toThrow(ScenesRefused);
      expect(() => answer(["Thom"], "An\u200Bargument")).toThrow(ScenesRefused);
    });

    it("still refuses a name that is not text, blank or over the maximum, which no model following the schema gives", () => {
      expect(() => answer([3 as unknown as string])).toThrow(ScenesRefused);
      expect(() => answer(["   "])).toThrow(ScenesRefused);
      expect(() => answer(["T".repeat(MAX_CHARACTER_CHARS + 1)])).toThrow(ScenesRefused);
    });
  });

  it.each([
    ["no scenes", { scenes: [] }],
    ["a first scene after shot 1", { scenes: [{ firstShot: 2, summary: "x", characters: [] }] }],
    ["scenes going backwards", { scenes: [{ firstShot: 1, summary: "x", characters: [] }, { firstShot: 3, summary: "y", characters: [] }, { firstShot: 3, summary: "z", characters: [] }] }],
    ["a shot past the last", { scenes: [{ firstShot: 1, summary: "x", characters: [] }, { firstShot: 5, summary: "y", characters: [] }] }],
    ["a blank summary", { scenes: [{ firstShot: 1, summary: "  ", characters: [] }] }],
    ["a summary with a hidden character", { scenes: [{ firstShot: 1, summary: "An‮argument", characters: [] }] }],
    ["characters that are not names", { scenes: [{ firstShot: 1, summary: "x", characters: [3] }] }],
    ["a first shot that is not a whole number", { scenes: [{ firstShot: 1.5, summary: "x", characters: [] }] }],
    ["a first shot given as text", { scenes: [{ firstShot: "1", summary: "x", characters: [] }] }],
    ["a second scene's first shot that is not a whole number", { scenes: [{ firstShot: 1, summary: "x", characters: [] }, { firstShot: 2.5, summary: "y", characters: [] }] }],
    ["a summary over the maximum", { scenes: [{ firstShot: 1, summary: "x".repeat(MAX_SUMMARY_CHARS + 1), characters: [] }] }],
    ["more characters than the maximum", { scenes: [{ firstShot: 1, summary: "x", characters: Array.from({ length: MAX_CHARACTERS + 1 }, () => "Thom") }] }],
    ["characters that are not a list", { scenes: [{ firstShot: 1, summary: "x", characters: "Thom" }] }],
    ["a character name over the maximum", { scenes: [{ firstShot: 1, summary: "x", characters: ["T".repeat(MAX_CHARACTER_CHARS + 1)] }] }],
    ["nothing at all", null],
  ])("refuses an answer with %s", (_, answer) => {
    expect(() => scenesFromAnswer(answer, SHOTS_A, t)).toThrow(ScenesRefused);
  });

  it("accepts a summary and as many characters as the maximum", () => {
    const names = Array.from({ length: MAX_CHARACTERS }, (_, i) => `Name${i}`);
    const named = transcript(sceneMediaId(1), [{ at: S, words: names }]);
    const { scenes, droppedCharacters } = scenesFromAnswer({ scenes: [{ firstShot: 1, summary: "x".repeat(MAX_SUMMARY_CHARS), characters: names }] }, SHOTS_A, named);
    expect(scenes[0].characters).toEqual(names);
    expect(scenes[0].summary).toHaveLength(MAX_SUMMARY_CHARS);
    expect(droppedCharacters).toBe(0);
  });

  it("makes one scene over every shot, saying there is no dialogue, for a media without words", () => {
    const silent = silentScenes(SHOTS_A);
    expect(silent).toEqual([{ id: "c0001", startUs: 0, endUs: 16 * S, shotIds: ["t00001", "t00002", "t00003", "t00004"], characters: [], summary: NO_DIALOGUE }]);
    expect(scenesFit(silent, SHOTS_A)).toBe(true);
    expect(silentScenes(shotsOf(7))).toEqual([{ id: "c0001", startUs: 0, endUs: 7 * S, shotIds: ["t00001"], characters: [], summary: NO_DIALOGUE }]);
    expect(scenesFit(silentScenes(shotsOf(7)), shotsOf(7))).toBe(true);
    expect(scenesFit(silent, shotsOf(4, 4, 4))).toBe(false);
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
    const later = scenesIdentity(SUBTITLES, SHOTS, SCENES_MODEL, "9");
    expect(later.version).toMatch(/^9\.[0-9a-f]{12}$/);
    expect(later.version.slice(2)).toBe(one.version.slice(2));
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

  it.each([
    ["an empty id", { id: "" }],
    ["an id of 200 characters", { id: "c".repeat(200) }],
    ["an id that is not text", { id: 1 }],
    ["a start that is not a whole number of microseconds", { startUs: 0.5 }],
    ["an end that is not a whole number of microseconds", { endUs: 12 * S + 0.5 }],
    ["a time that is text", { startUs: "0" }],
    ["a blank summary", { summary: "   " }],
    ["a summary that is not text", { summary: 3 }],
    ["characters that are not text", { characters: [7] }],
    ["a character that is empty", { characters: [""] }],
    ["characters that are not a list", { characters: "Thom" }],
    ["shot ids that are not text", { shotIds: [1, 2, 3] }],
  ])("are none, and the library still reads, when a stored scene has %s", async (_, over) => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    await publish(scenesIdentity(SUBTITLES, SHOTS).version, output([{ ...made[0], ...over } as SceneSummary, made[1]]));
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: [], analysers: { scenes: null } });
  });

  it("are none when a stored scene is not an object, and the library still reads", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    for (const scenes of [[null, made[1]], [made[0], "c0002"], [[], made[1]]]) {
      await publish(scenesIdentity(SUBTITLES, SHOTS).version, output(scenes as unknown as SceneSummary[]));
      expect((await library()).analysis(id(1))).toMatchObject({ scenes: [], analysers: { scenes: null } });
    }
  });

  it("are read with the contract's fields only, so a field the file holds beyond them neither reaches nor changes the library", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const version = scenesIdentity(SUBTITLES, SHOTS).version;
    await publish(version, output(made));
    const clean = await library();
    await publish(version, output(made.map((m) => ({ ...m, injected: "<script>", nested: { a: 1 } })) as SceneSummary[]));
    const read = await library();
    expect(read.analysis(id(1))!.scenes).toEqual(made);
    for (const scene of read.analysis(id(1))!.scenes) expect(Object.keys(scene).sort()).toEqual(["characters", "endUs", "id", "shotIds", "startUs", "summary"]);
    expect(read.version).toBe(clean.version);
  });

  it("are read for a media without words as its one silent scene", async () => {
    const silent = silentScenes(SHOTS_A);
    await analysedFilm(id(1), SHOTS_A, []);
    await collection([id(1)]);
    const version = scenesIdentity(SUBTITLES, SHOTS).version;
    await publish(version, output(silent, { costUsd: 0 }));
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: silent, analysers: { scenes: { version } } });
  });

  /** The folder a file made by `model` at `prompt` belongs in, from the inputs it records. */
  const folderOf = (prompt: string, model = SCENES_MODEL) => scenesIdentity(SUBTITLES, SHOTS, model, prompt).version;

  it("are the newest prompt version's when several fit", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    await publish(folderOf("1"), output(made));
    const newer = [{ ...made[0], summary: "A newer summary." }, made[1]];
    await publish(folderOf("10"), output(newer, { promptVersion: "10" }));
    await publish(folderOf("9"), output(made, { promptVersion: "9" }));
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: newer, analysers: { scenes: { version: folderOf("10") } } });
  });

  it("are read only from the folder their own prompt version, model and inputs name, whatever the file claims", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const none = { scenes: [], analysers: { scenes: null } };
    const claimed = [{ ...made[0], summary: "A claim of a newer version." }, made[1]];
    // A folder that is not its own version's, though the file claims a newer prompt version than the one it was made at.
    await publish("1.aaaaaaaaaaaa", output(claimed, { promptVersion: "99" }));
    expect((await library()).analysis(id(1))).toMatchObject(none);
    // The right hash with a prompt version other than the folder's, and the right prompt version with a model other than the one hashed.
    await publish(folderOf("1"), output(claimed, { promptVersion: "2" }));
    expect((await library()).analysis(id(1))).toMatchObject(none);
    await publish(folderOf("1"), output(claimed, { model: "another-model" }));
    expect((await library()).analysis(id(1))).toMatchObject(none);
    // A file with no model or prompt version is not read either.
    await publish(folderOf("1"), output(claimed, { model: undefined as unknown as string }));
    expect((await library()).analysis(id(1))).toMatchObject(none);
    await publish(folderOf("1"), output(claimed, { promptVersion: undefined as unknown as string }));
    expect((await library()).analysis(id(1))).toMatchObject(none);
  });

  it("are read under the effort the file records, and a file that records none under the run's own", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    const none = { scenes: [], analysers: { scenes: null } };
    const high = scenesIdentity(SUBTITLES, SHOTS, SCENES_MODEL, "1", "high").version;
    expect(high).not.toBe(folderOf("1"));
    // A file made at another effort is read from the folder that effort names.
    const folder = await publish(high, output(made, { effort: "high" }));
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: made, analysers: { scenes: { version: high } } });
    // It is not read from a folder that effort does not name, nor under an effort it does not record.
    await publish(high, output(made, { effort: "low" }));
    expect((await library()).analysis(id(1))).toMatchObject(none);
    await publish(high, output(made));
    expect((await library()).analysis(id(1))).toMatchObject(none);
    await rm(folder, { recursive: true });
    await publish(folderOf("1"), output(made, { effort: "high" }));
    expect((await library()).analysis(id(1))).toMatchObject(none);
    // A file written before the effort was recorded was made at the run's effort.
    await publish(folderOf("1"), output(made));
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: made, analysers: { scenes: { version: folderOf("1") } } });
  });

  it("names a version for the effort too", () => {
    expect(scenesIdentity(SUBTITLES, SHOTS, SCENES_MODEL, "1", "high")).not.toEqual(scenesIdentity(SUBTITLES, SHOTS));
    expect(scenesIdentity(SUBTITLES, SHOTS, SCENES_MODEL, "1", SCENES_EFFORT)).toEqual(scenesIdentity(SUBTITLES, SHOTS));
  });

  it("are not beaten by a mislabelled file that claims a newer prompt version", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    await publish(folderOf("1"), output(made));
    await publish("1.ffffffffffff", output([{ ...made[0], summary: "Claimed newer." }, made[1]], { promptVersion: "99" }));
    await publish(folderOf("2"), output([{ ...made[0], summary: "Claimed as 3." }, made[1]], { promptVersion: "3" }));
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: made, analysers: { scenes: { version: folderOf("1") } } });
  });

  it("are the current model's when another model's fit at the same prompt version, whichever version sorts later", async () => {
    await analysedFilm(id(1), SHOTS_A);
    await collection([id(1)]);
    // A model whose version sorts after the current model's, which the larger version alone would have chosen.
    let other = "another-model-0";
    for (let i = 1; folderOf("1", other) <= folderOf("1"); i++) other = `another-model-${i}`;
    const theirs = [{ ...made[0], summary: "Written by another model." }, made[1]];
    await publish(folderOf("1", other), output(theirs, { model: other }));
    // Alone, another model's summaries are read: they were made from these inputs.
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: theirs, analysers: { scenes: { version: folderOf("1", other) } } });
    await publish(folderOf("1"), output(made));
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: made, analysers: { scenes: { version: folderOf("1") } } });
    // A newer prompt version still comes first, whoever wrote it.
    await publish(folderOf("2", other), output(theirs, { model: other, promptVersion: "2" }));
    expect((await library()).analysis(id(1))).toMatchObject({ scenes: theirs, analysers: { scenes: { version: folderOf("2", other) } } });
  });
});
