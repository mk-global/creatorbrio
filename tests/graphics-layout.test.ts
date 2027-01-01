import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

// Where the plan's motion graphics are in a narrated scene (#531): on the words they are about, for long enough to be
// read, never two at once, and clear of the captions as they are really drawn. Synthetic lines at 30 frames a second.
import { placeGraphics, reachOf, shortestSeconds, type SaidLine, type SceneShown, type ShownGraphic } from "@/lib/video/autopilot/graphics-layout";
import type { DesiredClip } from "@/lib/video/autopilot/materialize";
import { wordTimes } from "@/lib/video/autopilot/picture-layout";
import { captionBox } from "@/lib/video/capabilities/captions";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { drawnBox, wordArea } from "@/lib/video/motion/measure";
import { STARTERS } from "@/lib/video/motion/starters";
import { REFERENCE, type GroupLayer, type MotionGraphic, type MotionValues } from "@/lib/video/motion/types";
import { chromeExecutable } from "@/lib/video/render/chrome";
import { buildOverlay, overlayFonts } from "@/lib/video/render/overlay";
import { DEFAULT_FRAME_DEADLINE_MS, DEFAULT_LOAD_DEADLINE_MS, OverlayBrowser, servedFiles } from "@/lib/video/render/overlay-browser";
import type { RenderPlan } from "@/lib/video/render/plan";
import type { JsonValue, PlannedGraphic } from "@/types/production";

const FPS = 30 as const;
const WIDE = { ...REFERENCE.wide, fps: FPS };
const TALL = { ...REFERENCE.tall, fps: FPS };
const BACKGROUND = "b".repeat(64);

const graphicOf = (id: string, values: MotionValues = {}, rest: Partial<MotionGraphic> = {}): MotionGraphic => {
  const starter = STARTERS.find((s) => s.id === `starter-${id}`)!;
  return { design: structuredClone(starter.design), values, style: {}, speed: 1, place: { x: 0, y: 0, scale: 1 }, from: { id: starter.id, name: starter.name }, ...rest };
};
const STATISTIC = graphicOf("statistic", { value: 40, label: "of the climb" });
const LABEL = graphicOf("lower-third", { name: "Ines Halvorsen", role: "Harbour pilot" });

/** Lines said one after another, a word every 12 frames. */
function lines(...texts: string[]): SaidLine[] {
  let at = 0;
  return texts.map((text, i) => {
    const words = text.split(" ").map((_, k) => at + k * 12);
    const from = at;
    at += words.length * 12;
    return { lineId: `line-${i + 1}`, text, from, to: at, words };
  });
}
const film = (frames: number): SceneShown["clips"] => [{ trackId: "t-images", clip: { kind: "video", id: "film", start: 0, duration: frames, source: { mediaId: "c".repeat(64), inUs: 0, outUs: 1 } } as DesiredClip }];
const captions = (cues: Array<{ start: number; end: number; text: string }>, frames: number) => ({ trackId: "t-captions", clip: { kind: "graphics", id: "cap", start: 0, duration: frames, layer: "front", capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", cues } } } as unknown as DesiredClip });
const scene = (said: SaidLine[], rest: Partial<SceneShown> = {}): SceneShown => {
  const frames = rest.frames ?? said.at(-1)!.to + 12;
  return { format: WIDE, frames, said, clips: film(frames), backgroundId: BACKGROUND, ...rest };
};
const planned = (id: string, graphic: MotionGraphic, from: number, to = from, rest: Partial<PlannedGraphic> = {}): ShownGraphic => ({
  entry: { id, fromLineId: `line-${from}`, toLineId: `line-${to}`, basis: "a".repeat(64), kind: "statistic", graphic, why: "It is the point of the line.", ...rest },
  graphic: rest.changed?.graphic ?? graphic,
});
const placed = (shown: ShownGraphic[], where: SceneShown) => {
  const { placed: clips, left } = placeGraphics(shown, where);
  return { at: clips.map((p) => [p.id, p.start, p.duration]), left: left.map((l) => l.why) };
};
const LONG = "a b c d e f g h i j k l m n o p q r s t";
const NO_TIME = "there is not enough time for it to be read where its lines are said";

describe("when a graphic is shown", () => {
  const said = lines("one two three four five six", "The trail climbs forty percent, of the way before noon and then on", LONG);

  it("is complete on the words it lands on, whatever their case and punctuation, and never before its first line", () => {
    // "forty" is the fourth word of the second line, at frame 72 + 36; the statistic's opening takes 72 frames.
    const at = (landsOn: string | undefined, graphic = STATISTIC, from = 2) => placeGraphics([planned("g", graphic, from, 2, landsOn ? { landsOn } : {})], scene(said)).placed[0];
    expect(at("before noon")).toMatchObject({ start: 72 + 8 * 12 - 72, plannedAt: 72 + 8 * 12 - 72 });
    expect(at("Forty percent of the", { ...STATISTIC, speed: 4 })).toMatchObject({ start: 108 - 18, plannedAt: 108 - 18 });
    expect(at("forty percent")).toMatchObject({ start: 72, plannedAt: 72 });
    expect(at("Forty percent", STATISTIC, 1)).toMatchObject({ start: 36, plannedAt: 36 });
    // Words its lines do not say, or none: with its first line.
    for (const none of ["sixty percent", "...", undefined]) expect(at(none).start).toBe(72);
  });

  it("lasts as long as its lines, but no longer than its design does and no shorter than it can be read", () => {
    expect(placed([planned("g", STATISTIC, 2)], scene(said)).at).toEqual([["g", 72, 150]]);
    expect(placed([planned("g", { ...STATISTIC, speed: 0.5 }, 2)], scene(said)).at[0][2]).toBe(195);
    // The first line lasts 72 frames, and the opening and closing alone take 90.
    expect(placed([planned("g", STATISTIC, 1)], scene(said)).at).toEqual([["g", 0, 105]]);
  });

  it("is never on screen outside its reach, which goes past its last line when it lands late", () => {
    const words = LONG.split(" ");
    let past = 0;
    for (let n = 2; n <= words.length; n++) for (let at = 0; at < n; at++) for (const others of [[], [planned("next", STATISTIC, 2)]]) {
      const where = scene(lines(words.slice(0, n).join(" "), LONG));
      const own = planned("g", LABEL, 1, 1, { landsOn: words[at] });
      const [clip] = placeGraphics([own, ...others], where).placed.filter((p) => p.id === "g");
      if (!clip) continue;
      const reach = reachOf(own.entry, where)!;
      expect(clip.start).toBeGreaterThanOrEqual(reach.from);
      expect(clip.start + clip.duration).toBeLessThanOrEqual(reach.to);
      if (clip.start + clip.duration > where.said[0].to) past += 1;
    }
    expect(past).toBeGreaterThan(50);
    expect(reachOf(planned("g", LABEL, 9).entry, scene(said))).toBeNull();
  });

  it("can be read: each text from when it appears until it goes, and all of them together", () => {
    expect(shortestSeconds(STATISTIC, WIDE)).toBeCloseTo(3.5);
    // Eighteen words that arrive after 1.2 seconds need 5.4, and leave with the closing's 0.6.
    const long = graphicOf("statistic", { value: 40, label: Array.from({ length: 18 }, () => "of").join(" ") });
    const seconds = shortestSeconds(long, WIDE);
    expect(seconds).toBeGreaterThan(1.2 + 5.4 + 0.6 - 0.01);
    expect(seconds).toBeLessThan(1.2 + 5.4 + 0.6 + 0.11);
    // Played faster it opens sooner, and its words still take as long to read.
    expect(shortestSeconds({ ...long, speed: 2 }, WIDE)).toBeCloseTo(0.6 + 5.4 + 0.3, 0);
    // A text that appears by fading in with what holds it is not read before.
    const fades = structuredClone(LABEL);
    fades.design.layers[0].tracks = [{ prop: "opacity", keys: [[1, 0], [1.1, 1]] }];
    expect(shortestSeconds(fades, WIDE)).toBeGreaterThan(shortestSeconds(LABEL, WIDE));
    // It must be read before it fades out again, which the design has it do half way.
    const leaves = structuredClone(LABEL);
    leaves.design.layers[0].tracks = [{ prop: "opacity", keys: [[2, 1], [2.2, 0]] }];
    expect(shortestSeconds(leaves, WIDE)).toBeGreaterThan(shortestSeconds(LABEL, WIDE));
    // Nor one that never can be, however long it is shown.
    const gone = structuredClone(LABEL);
    gone.design.layers[0].tracks = [{ prop: "opacity", keys: [[0, 0], [4.4, 0], [4.5, 1]] }];
    expect(shortestSeconds(gone, WIDE)).toBe(Infinity);
    expect(placed([planned("g", gone, 2)], scene(said))).toEqual({ at: [], left: [NO_TIME] });
  });

  it("holds one that fills the picture until the next line begins where graphics are all there is to see, and never one over film (#615)", () => {
    const said = lines(LONG, LONG, LONG, LONG).map((l, i) => ({ ...l, from: l.from + i * 20, to: l.to + i * 20, words: l.words.map((w) => w + i * 20) }));
    const shown = [planned("a", STATISTIC, 1), planned("b", STATISTIC, 2, 2, { landsOn: "h" }), planned("c", STATISTIC, 4)];
    const usual = placed(shown, scene(said)).at as Array<[string, number, number]>;
    const held = placed(shown, scene(said, { stay: true })).at as Array<[string, number, number]>;
    expect(held.map(([id, start]) => [id, start])).toEqual(usual.map(([id, start]) => [id, start]));
    // The first until the second begins, a little into its line; the second until the line that has none; the last to the end of the scene.
    expect(held.map(([, start, length]) => start + length)).toEqual([held[1][1], said[2].from, scene(said).frames]);
    expect(usual.every(([, , length], i) => length <= held[i][2])).toBe(true);
    const over = [planned("n", LABEL, 1)];
    expect(placed(over, scene(said, { stay: true })).at).toEqual(placed(over, scene(said)).at);
    // One whose length a person set keeps it.
    const theirs = [planned("a", STATISTIC, 1, 1, { changed: { duration: 150 } }), shown[1]];
    expect(placed(theirs, scene(said, { stay: true })).at[0]).toEqual(["a", 0, 150]);
  });

  it("stays inside its scene: cut at its end, and earlier when it could not be read there", () => {
    const short = lines("one two three four five six", "seven eight nine ten");
    expect(placed([planned("g", STATISTIC, 1, 2, { landsOn: "seven" })], scene(short, { frames: 125 })).at).toEqual([["g", 0, 120]]);
    expect(placed([planned("g", STATISTIC, 1, 2, { landsOn: "ten" })], scene(short, { frames: 130 })).at).toEqual([["g", 25, 105]]);
    // Never before its first line: then there is no time for it.
    expect(placed([planned("g", STATISTIC, 2)], scene(short, { frames: 125 }))).toEqual({ at: [], left: [NO_TIME] });
  });

  it("is nothing for lines the scene does not narrate, in that order", () => {
    expect(placed([planned("g", STATISTIC, 9), planned("h", STATISTIC, 3, 2)], scene(said))).toEqual({ at: [], left: [] });
  });
});

describe("graphics that need the same time", () => {
  it("never overlap: one ends where the next begins, or begins earlier, or the later is left out", () => {
    const said = lines("a b c d e f g h i j", "k l m n o p q r s t", LONG);
    expect(placed([planned("b", STATISTIC, 2), planned("a", STATISTIC, 1)], scene(said)).at).toEqual([["a", 0, 120], ["b", 120, 120]]);
    // Lines too short for two: the first keeps its length.
    const near = lines("a b c", "d e f", LONG);
    expect(placed([planned("a", STATISTIC, 1), planned("b", STATISTIC, 2)], scene(near))).toEqual({ at: [["a", 0, 105]], left: [NO_TIME] });
    // The first begins earlier, to be read before the second begins.
    const late = lines("a b c d e f g h i j k l m n o p q r", LONG);
    expect(placed([planned("a", STATISTIC, 1, 1, { landsOn: "r" }), planned("b", STATISTIC, 2)], scene(late)).at).toEqual([["a", 216 - 105, 105], ["b", 216, 150]]);
    // The first also makes room for one that has to begin earlier than it is wanted.
    const last = lines("a b c d e f g h i j", "k l m n o p q r s t");
    expect(placed([planned("a", STATISTIC, 1, 2), planned("b", STATISTIC, 1, 2, { landsOn: "s" })], scene(last, { frames: 240 })).at).toEqual([["a", 0, 135], ["b", 135, 105]]);
  });

  it("give way to one the person changed, which is where and as long as they left it", () => {
    const said = lines("a b c d e f g h i j", "k l m n o p q r s t", LONG);
    const theirs = planned("b", STATISTIC, 2, 2, { changed: { offset: -70, duration: 60 } });
    expect(placed([planned("a", STATISTIC, 1), theirs], scene(said))).toEqual({ at: [["b", 50, 60]], left: [NO_TIME] });
    // Too close to another of theirs after new narration, it goes after it.
    const both = [planned("a", STATISTIC, 1, 1, { changed: { duration: 130 } }), planned("b", STATISTIC, 2, 2, { changed: { offset: -10 } })];
    expect(placed(both, scene(said)).at).toEqual([["a", 0, 110], ["b", 110, 120]]);
    // Changing how one looks takes no other away: it still ends where the next begins.
    const look = { changed: { graphic: { ...STATISTIC, speed: 1.2 } } };
    expect(placed([planned("a", STATISTIC, 1, 2, look), planned("b", STATISTIC, 2)], scene(said)).at).toEqual([["a", 0, 120], ["b", 120, 120]]);
    // One they made longer keeps its length, and the next has to go when it cannot be read after it.
    expect(placed([planned("a", STATISTIC, 1, 1, { changed: { duration: 140 } }), planned("b", STATISTIC, 2)], scene(said))).toEqual({ at: [["a", 0, 140]], left: [NO_TIME] });
    // How they changed its look or its pace moves nothing: they saw it there.
    expect(placed([planned("a", STATISTIC, 1, 1, { landsOn: "h", changed: { graphic: { ...STATISTIC, speed: 0.6 } } })], scene(said)).at).toEqual(placed([planned("a", STATISTIC, 1, 1, { landsOn: "h" })], scene(said)).at);
  });

  it("never move or cut one the person put somewhere for the sake of another", () => {
    const said = lines("a b c d e f g h i j k l m n o p q r", "k l m n o p q r s t", LONG);
    const theirs = (changed: PlannedGraphic["changed"]) => [planned("a", STATISTIC, 1, 1, { changed }), planned("b", STATISTIC, 2)];
    // The other begins at frame 216: it has to go, though there was room for both had theirs begun earlier.
    for (const changed of [{ offset: 150 }, { offset: 150, duration: 150 }]) expect(placed(theirs(changed), scene(said))).toEqual({ at: [["a", 150, 150]], left: [NO_TIME] });
    expect(placed(theirs({ offset: 60, duration: 150 }), scene(said)).at).toEqual([["a", 60, 150], ["b", 216, 120]]);
  });

  it("can still be read when its scene became shorter, unless the person made it shorter than that", () => {
    const said = lines("a b c d e f g h i j", LONG);
    // Moved to 300 of a scene that now ends at 372: it needs 105 frames.
    expect(placed([planned("a", STATISTIC, 1, 1, { changed: { offset: 300, duration: 150 } })], scene(said)).at).toEqual([["a", 372 - 105, 105]]);
    expect(placed([planned("a", STATISTIC, 1, 1, { changed: { offset: 340, duration: 60 } })], scene(said)).at).toEqual([["a", 372 - 60, 60]]);
  });

  it("are kept in the scene however far one was moved", () => {
    const said = lines("a b c d e f g h i j", LONG);
    expect(placed([planned("a", STATISTIC, 1, 1, { changed: { offset: 4000 } })], scene(said)).at).toEqual([["a", 372 - 105, 105]]);
    expect(placed([planned("a", STATISTIC, 2, 2, { changed: { offset: -4000 } })], scene(said)).at).toEqual([["a", 0, 150]]);
    expect(placed([planned("a", STATISTIC, 1, 1, { changed: { duration: 5 } })], scene(said)).at).toEqual([["a", 0, 15]]);
    expect(placed([planned("a", STATISTIC, 1, 1, { changed: { duration: 5000 } })], scene(said)).at).toEqual([["a", 0, 372]]);
  });
});

describe("a graphic over the film", () => {
  const said = lines("a b c d e f g h i j", LONG);
  const TWO = "The harbour lights were left burning all night and nobody could say why";
  /** Too tall to go above two lines of captions. */
  const HIGH = structuredClone(LABEL);
  HIGH.design.layers[0].box = { x: 120, y: 120, w: 760, h: 760 };
  Object.assign((HIGH.design.layers[0] as GroupLayer).children[0], { box: { x: 0, y: 0, w: 760, h: 760 } });
  const at = (canvas: typeof WIDE, cues: Array<{ start: number; end: number; text: string }>, shown = planned("g", LABEL, 1)) => {
    const frames = 372;
    return placeGraphics([shown], scene(said, { format: canvas, clips: [...film(frames), captions(cues, frames)] }));
  };

  it.each([["wide", WIDE], ["tall", TALL]] as const)("moves up from the captions said while it is shown, and only from them, in a %s video", (_, canvas) => {
    const later = [{ start: 300, end: 372, text: TWO }];
    expect(at(canvas, later).placed[0].graphic).toEqual(LABEL);
    const cues = [{ start: 0, end: 60, text: "Short." }, { start: 60, end: 120, text: TWO }];
    const { graphic } = at(canvas, cues).placed[0];
    const box = captionBox(canvas, { preset: "sentence", position: "lower", cues }, cues)!;
    const drawn = drawnBox(graphic, canvas)!;
    expect(drawn.bottom).toBeLessThanOrEqual(box.top - 24);
    expect(drawn.bottom).toBeGreaterThan(box.top - 24 - 3);
    expect(drawn.top).toBeGreaterThan(wordArea(canvas, false).top);
    expect({ ...graphic, place: LABEL.place }).toEqual(LABEL);
  });

  it("is left out when there is no room above them, and one that fills the picture never is", () => {
    const cues = [{ start: 0, end: 120, text: TWO }];
    expect(at(WIDE, cues, planned("g", HIGH, 1))).toEqual({ placed: [], left: [{ name: "Sweep name label", why: "it would lie over the captions" }] });
    expect(at(WIDE, cues, planned("g", STATISTIC, 1)).placed[0].graphic).toEqual(STATISTIC);
  });

  it("is left out where there is no film behind it, but not a graphic that fills the picture", () => {
    const card = (start: number, duration: number): SceneShown["clips"] => [...film(372), { trackId: "t-images", clip: { kind: "still", id: "bg", start, duration, mediaId: BACKGROUND } as DesiredClip }];
    const over = (graphic: MotionGraphic, clips: SceneShown["clips"]) => placed([planned("g", graphic, 1)], scene(said, { clips }));
    expect(over(LABEL, card(100, 50))).toEqual({ at: [], left: ["there is no film behind it when its lines are said"] });
    expect(over(LABEL, card(200, 50)).at).toHaveLength(1);
    expect(over(STATISTIC, card(100, 50)).at).toHaveLength(1);
  });

  it("stays where the person put it, and one they changed is never taken away for the captions", () => {
    const cues = [{ start: 0, end: 372, text: TWO }];
    const lower = { ...LABEL, place: { x: 0, y: 2, scale: 1 } };
    expect(at(WIDE, cues, planned("g", LABEL, 1, 1, { changed: { graphic: lower, placed: true } })).placed[0].graphic).toEqual(lower);
    // Also where it was designed, when that is where they put it.
    expect(at(WIDE, cues, planned("g", LABEL, 1, 1, { changed: { placed: true } })).placed[0].graphic).toEqual(LABEL);
    // Their words, and not their place: it still moves up.
    const renamed = { ...LABEL, values: { name: "Ines", role: "Pilot" } };
    expect(at(WIDE, cues, planned("g", LABEL, 1, 1, { changed: { graphic: renamed } })).placed[0].graphic.place.y).toBeLessThan(0);
    expect(at(WIDE, cues, planned("g", HIGH, 1, 1, { changed: { offset: 3 } })).placed[0].graphic).toEqual(HIGH);
  });

  it.runIf(chromeExecutable())("is clear of the captions as they are drawn, wide and tall", async () => {
    for (const canvas of [WIDE, TALL]) {
      const cues = [{ start: 0, end: 120, text: TWO }];
      const [g] = at(canvas, cues).placed;
      const clip = captions(cues, 372).clip as unknown as { capability: { id: string; version: string; params: Record<string, JsonValue> } };
      /** The rows with ink, half way through, of one of the two by itself. */
      const rows = async (capability: typeof clip.capability, durationFrames: number) => {
        const plan = { canvas, durationFrames, graphics: [{ clipId: "c", trackId: "t", trackIndex: 0, capability, startFrame: 0, durationFrames }] } as Pick<RenderPlan, "canvas" | "graphics" | "durationFrames">;
        const files = await overlayFonts(plan, DEFAULT_CATALOG);
        const profileDir = await mkdtemp(path.join(tmpdir(), "creatorbrio-clear-"));
        const browser = await OverlayBrowser.launch(0, { signal: new AbortController().signal, executablePath: chromeExecutable()!, profileDir, canvas, fps: FPS, frameDeadlineMs: DEFAULT_FRAME_DEADLINE_MS, loadDeadlineMs: DEFAULT_LOAD_DEADLINE_MS, served: servedFiles(buildOverlay(plan, { catalog: DEFAULT_CATALOG, fonts: files, target: "export" }), files) });
        try {
          const { data, info } = await sharp(await browser.capture(60)).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
          return Array.from({ length: info.height }, (_, y) => y).filter((y) => data.subarray(y * info.width, (y + 1) * info.width).some((a) => a > 40));
        } finally {
          await browser.close();
          await rm(profileDir, { recursive: true, force: true });
        }
      };
      const graphic = await rows({ id: "graphics.motion", version: "1.0.0", params: g.graphic as unknown as Record<string, JsonValue> }, g.duration);
      const said = await rows(clip.capability, 120);
      expect(graphic.length).toBeGreaterThan(100);
      expect(graphic.at(-1)!).toBeLessThan(said[0] - 24);
      expect(said[0] - graphic.at(-1)!).toBeLessThan(80);
    }
  }, 120_000);
});

describe("the frame a word is said at", () => {
  it("is the take's own when it says the lines, else its share of the scene", () => {
    const words = "one two three four".split(" ").map((text, i) => ({ text, startUs: i * 1_000_000 + 100_000, endUs: i * 1_000_000 + 900_000 }));
    expect(wordTimes(["one two", "three four"], words, 90, FPS)).toEqual([[3, 33], [63, 90]]);
    expect(wordTimes(["one two", "three four"], null, 120, FPS)).toEqual([[0, 30], [60, 90]]);
  });
});
