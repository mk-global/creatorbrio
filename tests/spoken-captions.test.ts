import { describe, expect, it } from "vitest";
import { withTurns } from "@/lib/video/autopilot/film-turns";
import { captionBox, TIMED_CAPTIONS } from "@/lib/video/capabilities/captions";
import { safeZoneFor } from "@/lib/video/capabilities/safe-zone";
import { contrast } from "@/lib/video/motion/brand";
import { filmStyle } from "@/lib/video/motion/film-look";
import { phrasedAs, wordCues, type TimedWord } from "@/lib/video/production/narration";
import type { Clip } from "@/types/production";

// Captions that say who speaks (#602): what a viewer reads, and when.
const FPS = 30;
const S = 1_000_000;
/** Words said a third of a second apart, each with the silence before it when it has one: "word|1.2", and a turn after "@". */
function said(text: string): TimedWord[] {
  let at = 0;
  return text.split(" ").map((entry) => {
    const [, word, pause, turn] = /^([^|@]+)(?:\|([\d.]+))?(?:@(\w+))?$/.exec(entry)!;
    at += pause ? Number(pause) * FPS : 0;
    const frame = Math.round(at);
    at += 0.35 * FPS;
    return { text: word, frame, ...(turn ? { turn } : {}) };
  });
}
const read = (text: string, spoken = true) => wordCues(said(text), 0, 3_000, { fps: FPS, ...(spoken ? { spoken: true as const } : {}) }, true)!;
const texts = (text: string, spoken = true) => read(text, spoken).map((c) => c.text);

describe("captions phrased as somebody follows speech", () => {
  it("never put two speakers in one caption, where captions made before did", () => {
    const talk = "Is@a it@a safe?@a No.@b";
    expect(texts(talk)).toEqual(["Is it safe?", "No."]);
    expect(texts(talk, false)).toEqual(["Is it safe? No."]);
    expect(texts("I@a agree.@a Good.@b")).toEqual(["I agree.", "Good."]);
    expect(texts("I@a agree.@a Good.@a")).toEqual(["I agree. Good."]);
    // Also where one breaks into the other's sentence.
    expect(texts("We@a should@a Stop@b there.@b")).toEqual(["We should", "Stop there."]);
  });

  it("show an answer only once it is said", () => {
    const cues = read("What did he want? Nothing.|0.4");
    expect(cues.map((c) => c.text)).toEqual(["What did he want?", "Nothing."]);
    expect(cues[1].start).toBe(said("What did he want? Nothing.|0.4")[4].frame);
  });

  it("do not end a sentence at a title, or where the sentence goes on", () => {
    expect(texts("Ask Dr. Quill about it.")).toEqual(["Ask Dr. Quill about it."]);
    expect(texts("He waited... and nobody came.")).toEqual(["He waited... and nobody came."]);
    expect(texts("The harbour was closed for the whole of that winter. Dr. Quill stayed.")).toEqual(["The harbour was closed for the whole of that winter.", "Dr. Quill stayed."]);
  });

  it("leave no word of a sentence alone, unless a long silence was waiting for it", () => {
    expect(texts("She went out to the boat again|1.1")).toEqual(["She went out to the boat again"]);
    expect(texts("She went out to the boat again|1.1", false)).toEqual(["She went out to the boat", "again"]);
    expect(texts("Because|0.1 she|1.2 went out alone.")).toEqual(["Because she went out alone."]);
    expect(texts("It was only ever about money|2.5")).toEqual(["It was only ever about", "money"]);
  });

  it("are phrased this way only in a clip that says who speaks", () => {
    const clip = (params: object) => ({ kind: "graphics", capability: { id: "captions.timed", version: "1.0.0", params } }) as unknown as Clip;
    expect(phrasedAs(clip({ voice: "narrator" }), { fps: 30 })).toEqual({ fps: 30, spoken: true });
    expect(phrasedAs(clip({ wrap: "balanced" }), { fps: 30 })).toEqual({ fps: 30 });
    expect(phrasedAs(clip({ voice: "narrator" }), null)).toBeNull();
  });
});

describe("whose turn a film's words are said in", () => {
  const words = ["Is", "it", "safe?", "Ask", "Dr.", "Quill."].map((text, i) => ({ id: `w${i}`, text, startUs: i * S, endUs: i * S + S / 2, kind: "word" as const }));
  const transcript = { mediaId: "film", engine: "e", language: "en", words, utterances: [{ id: "u1", wordIds: ["w0", "w1", "w2"] }, { id: "u2", wordIds: ["w3", "w4"] }, { id: "u3", wordIds: ["w5"] }], corrections: [] };
  const played = words.map(({ text, startUs, endUs }) => ({ text, startUs, endUs }));
  const moment = (sure: boolean) => ({ moments: [{ said: [{ wordIds: [], startUs: 0, endUs: 3 * S, by: "Ada", to: null, sure }, { wordIds: [], startUs: 3 * S, endUs: 6 * S, by: "Ada", to: null, sure }] }] }) as never;

  it("is the person's who is known to speak, and else each sentence's own, which a title does not end", () => {
    expect(withTurns(played, { transcript }, moment(true)).map((w) => w.turn)).toEqual(Array(6).fill("by Ada"));
    for (const watched of [undefined, moment(false)]) expect(withTurns(played, { transcript }, watched).map((w) => w.turn)).toEqual(["u1", "u1", "u1", "u2", "u2", "u2"]);
  });
});

describe("whose turn a word is said in once the film's subtitles moved it", () => {
  const BY = { id: "speech", version: "1" };
  const word = (id: string, text: string, from: number, to: number) => ({ id, text, startUs: from * S, endUs: to * S, kind: "word" as const });
  // "Take" was heard at 2 s and is subtitled from 1.8 s, and a correction made two words of "gonna".
  const transcript = { mediaId: "film", engine: "e", language: "en", corrections: [{ wordId: "w2", text: "going to" }], words: [word("w1", "Take", 1.8, 2.2), word("w2", "gonna", 2.2, 2.8), word("w3", "row.", 2.8, 3)], utterances: [{ id: "u1", wordIds: ["w1", "w2", "w3"] }] };
  const played = [["Take", 1.8, 2.2], ["going", 2.2, 2.6], ["to", 2.6, 2.8], ["row.", 2.8, 3]].map(([text, from, to]) => ({ text: text as string, startUs: (from as number) * S, endUs: (to as number) * S }));
  const watched = { transcript: BY, moments: [{ said: [{ wordIds: ["w1", "w2", "w3"], startUs: 2 * S, endUs: 3 * S, by: "Ada", to: null, sure: true }] }] } as never;
  const turns = (version: string) => withTurns(played, { transcript, analysers: { transcript: { ...BY, version }, shots: BY, scenes: null } }, watched).map((w) => w.turn);

  it("is still the one it was given to, and by time alone where the ids are another transcript's", () => {
    expect(turns("1")).toEqual(Array(4).fill("by Ada"));
    expect(turns("2")).toEqual(["u1", "by Ada", "by Ada", "by Ada"]);
  });
});

describe("the film's own words on screen", () => {
  const frame = { canvas: { width: 1920, height: 1080 }, fps: FPS, durationFrames: 90 };
  const cues = [{ start: 0, end: 90, text: "I never said the boat was safe." }];
  const drawn = (more: object) => {
    const parsed = TIMED_CAPTIONS.parse({ preset: "sentence", position: "lower", wrap: "balanced", ...more, cues } as never, frame);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    return { value: parsed.value, ...TIMED_CAPTIONS.emit(parsed.value, { ...frame, prefix: "c0", startFrame: 0, safeZone: safeZoneFor(frame.canvas), fontFamily: "Own", imageSrc: () => undefined }) };
  };

  it("are in the accent's colour, and the narrator's are drawn as they always were", () => {
    expect(drawn({ voice: "narrator" }).css).toBe(drawn({}).css);
    expect(drawn({ voice: "film", accent: "#ffd193" }).css).toContain("; color: #ffd193 }");
    // Made again from words said at other times, a caption still says who speaks.
    const { value } = drawn({ voice: "film", accent: "#ffd193" });
    expect(TIMED_CAPTIONS.retime!(value, cues)).toMatchObject({ voice: "film", accent: "#ffd193" });
    expect(TIMED_CAPTIONS.recaption!(value, "Other words", 90)).toMatchObject({ voice: "film" });
    expect(TIMED_CAPTIONS.parse({ preset: "sentence", position: "lower", voice: "crowd", cues } as never, frame).ok).toBe(false);
  });

  it("are raised by a whole box where the film prints words of its own, so neither is over the other", () => {
    const [low, up] = (["lower", "raised"] as const).map((position) => captionBox(frame.canvas, { preset: "sentence", position, cues }, cues)!);
    expect(up.bottom - up.top).toBe(low.bottom - low.top);
    // What a film prints low, its credits or a caption, begins below two thirds of its picture.
    expect(up.bottom).toBeLessThan((frame.canvas.height * 2) / 3);
    const { value } = drawn({ position: "raised" });
    expect(TIMED_CAPTIONS.retime!(value, cues)).toMatchObject({ position: "raised" });
  });

  it("read as easily as white ones in any brand, and its labels on their ground", () => {
    const fonts = { heading: "Inter", body: "Inter" };
    for (const accent of ["#7a1f3d", "#0000ff", "#ffb24b", "#101010"]) {
      const style = filmStyle({ colors: { primary: "#142337", secondary: "#33506b", accent, background: "#faf8f2", surface: "#ffffff" }, fonts });
      expect(contrast(style.quoted, "#000000")).toBeGreaterThan(13);
      expect(contrast(style.accent, style.ground)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(style.text, style.ground)).toBeGreaterThan(7);
    }
  });
});
