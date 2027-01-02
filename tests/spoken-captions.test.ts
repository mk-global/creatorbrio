import { describe, expect, it } from "vitest";
import { captionBox, TIMED_CAPTIONS } from "@/lib/video/capabilities/captions";
import { safeZoneFor } from "@/lib/video/capabilities/safe-zone";
import { wordCues, type TimedWord } from "@/lib/video/production/narration";

// Captions that say who speaks (#602): what a viewer reads, and when.
const FPS = 30;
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
const read = (text: string) => wordCues(said(text), 0, 3_000, FPS)!;
const texts = (text: string) => read(text).map((c) => c.text);

describe("captions phrased as somebody follows speech", () => {
  it("never put two speakers in one caption", () => {
    expect(texts("Is@a it@a safe?@a No.@b")).toEqual(["Is it safe?", "No."]);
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
    expect(texts("Because|0.1 she|1.2 went out alone.")).toEqual(["Because she went out alone."]);
    expect(texts("It was only ever about money|2.5")).toEqual(["It was only ever about", "money"]);
  });
});

describe("the film's own words on screen", () => {
  const frame = { canvas: { width: 1920, height: 1080 }, fps: FPS, durationFrames: 90 };
  const cues = [{ start: 0, end: 90, text: "I never said the boat was safe." }];
  const drawn = (more: object) => {
    const parsed = TIMED_CAPTIONS.parse({ preset: "sentence", position: "lower", wrap: "balanced", ...more, cues } as never, frame);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    return TIMED_CAPTIONS.emit(parsed.value, { ...frame, prefix: "c0", startFrame: 0, safeZone: safeZoneFor(frame.canvas), fontFamily: "Own", imageSrc: () => undefined });
  };

  it("are in the accent's colour, and the narrator's are drawn as they always were", () => {
    expect(drawn({ voice: "narrator" }).css).toBe(drawn({}).css);
    expect(drawn({ voice: "film", accent: "#ffd193" }).css).toContain("; color: #ffd193 }");
    expect(TIMED_CAPTIONS.parse({ preset: "sentence", position: "lower", voice: "crowd", cues } as never, frame).ok).toBe(false);
  });

  it("are raised by a whole box where the film prints words of its own, so neither is over the other", () => {
    const [low, up] = (["lower", "raised"] as const).map((position) => captionBox(frame.canvas, { preset: "sentence", position, cues }, cues)!);
    expect(up.bottom - up.top).toBe(low.bottom - low.top);
    // What a film prints low, its credits or a caption, begins below two thirds of its picture.
    expect(up.bottom).toBeLessThan((frame.canvas.height * 2) / 3);
    expect(drawn({ position: "raised" }).css).not.toBe(drawn({}).css);
  });
});
