/** Whether a motion graphic can be read where it is shown: for how long it must be, against what is under it, and clear of the captions. */
import { captionBox } from "@/lib/video/capabilities/captions";
import { unit } from "@/lib/video/capabilities/emit";
import type { SafeZone } from "@/lib/video/capabilities/types";
import type { OutputFormat } from "@/types/production";
import { covers } from "./coverage";
import { layOut, layoutFor, type LaidNode } from "./layout";
import { captionsThrough, dimWords, drawnBox, drawnWords, fillsCanvas, wordArea } from "./measure";
import { TimeMap } from "./timing";
import { MOTION_LIMITS, type MotionGraphic } from "./types";

/** The least time a text can be read in, and what each of its words takes, in seconds: the narrator is speaking meanwhile. */
const READ = { least: 0.8, word: 0.3 } as const;

/** How long a graphic stands still at least between its opening and its closing, in seconds. */
const LEAST_STILL = 0.5;

/** Every text and number of a graphic: how many words it has, and between which seconds of the clip they can be read. */
function texts(nodes: readonly LaidNode[], time: TimeMap): Array<{ words: number; from: number; to: number }> {
  const found: Array<{ words: number; from: number; to: number }> = [];
  const walk = (node: LaidNode, shown: number, gone: number) => {
    const { layer, delay } = node;
    let [from, to] = [shown, gone];
    for (const track of layer.tracks ?? []) {
      if ((track.prop !== "opacity" && track.prop !== "reveal") || track.loop) continue;
      // On its way from one key to the next, or, held, all at once at the next.
      const leaves = (i: number) => time.later(track.keys[track.keys[i + 1][2] === "hold" ? i + 1 : i][0], delay);
      const appears = track.keys.findIndex((k) => k[1] > 0);
      if (appears > 0) from = Math.max(from, leaves(appears - 1));
      const last = track.keys.findLastIndex((k) => k[1] > 0);
      if (last >= 0 && last < track.keys.length - 1) to = Math.min(to, leaves(last));
    }
    if (node.text) {
      const motion = layer.type === "text" ? layer : null;
      if (motion?.reveal) from = Math.max(from, time.later(motion.reveal.at, delay));
      const words = node.text.lines.reduce((sum, line) => sum + line.split(" ").filter(Boolean).length, 0);
      if (words > 0) found.push({ words, from, to: Math.min(to, motion?.exit ? time.later(motion.exit.at, delay) : Infinity) });
    }
    for (const child of node.children) walk(child, from, to);
  };
  for (const node of nodes) walk(node, 0, time.at(time.closing));
  return found;
}

/** The shortest a graphic can be shown for its words to be read, each and together, in seconds; Infinity when no length is enough. */
export function shortestSeconds(graphic: MotionGraphic, canvas: { width: number; height: number }): number {
  const { design, speed } = graphic;
  const nodes = layOut(graphic, layoutFor(canvas)).order.map((o) => o.node);
  const least = (design.intro + design.outro) / speed + LEAST_STILL;
  for (let seconds = least; seconds <= Math.max(least, MOTION_LIMITS.duration.max); seconds += 0.1) {
    const all = texts(nodes, new TimeMap(design, seconds, speed));
    const together = Math.max(0, ...all.map((t) => t.to)) - Math.min(Infinity, ...all.map((t) => t.from));
    if (all.every((t) => t.to - t.from >= Math.max(READ.least, READ.word * t.words)) && (all.length === 0 || together >= READ.word * all.reduce((sum, t) => sum + t.words, 0))) return seconds;
  }
  return Infinity;
}

type Format = Pick<OutputFormat, "width" | "height" | "fps">;

/** The least text a graphic over the film must stand clear of: captions of three lines. */
const LONG_CAPTION = "harbour ".repeat(15).trim();

/** How far a graphic stays from the captions, in units of the canvas. */
const CLEAR_OF_CAPTIONS = 24;

const CAPTIONS = { preset: "sentence", position: "lower", cues: [{ text: LONG_CAPTION }] } as const;

/** The highest a caption of the video can reach: a long one is set smaller, so it is not the tallest. */
function tallestCaption(format: Format): SafeZone {
  const boxes = Array.from({ length: 15 }, (_, i) => [{ text: "harbour ".repeat(i + 1).trim() }]).map((cues) => captionBox(format, { ...CAPTIONS, cues }, cues)!);
  return boxes.reduce((a, b) => (b.top < a.top ? b : a));
}

/** What cannot be read of a graphic that dims the film without hiding it: its own words over some film, or the captions under it. Null when both can, and for any other graphic. */
function lostOverFilm(graphic: MotionGraphic, format: Format): string | null {
  if (!fillsCanvas(graphic, format) || covers(graphic, format)) return null;
  const lost = drawnWords(graphic, format).find((w) => !w.overAnyFilm);
  if (lost) return `it lies over the whole film, and the words of "${lost.layer}" cannot be read over every film`;
  const captions = tallestCaption(format);
  if (!captionsThrough(graphic, format, captions)) return "it lies over the whole film, and captions cannot be read through it";
  // It cannot be moved up from them: what it lays over the film would leave an edge uncovered.
  return (drawnBox(graphic, format)?.bottom ?? 0) > captions.top - unit(format, CLEAR_OF_CAPTIONS) ? "it lies over the whole film, and its own words reach down to the captions" : null;
}

/** Why a graphic cannot be read where it is shown, for as long as it is shown; null when it can. */
export function unreadable(graphic: MotionGraphic, format: Format, seconds: number): string | null {
  const words = drawnWords(graphic, format);
  const [dim] = dimWords(words);
  if (dim) return `the words of "${dim.layer}" cannot be told from what is under them`;
  const over = !covers(graphic, format);
  const bare = over ? words.find((w) => w.bare) : undefined;
  if (bare) return `the words of "${bare.layer}" have nothing under them to be read on over the film`;
  const least = shortestSeconds(graphic, format);
  if (least > seconds) return `it takes ${least.toFixed(1)} seconds to read, and there are ${seconds.toFixed(1)}`;
  if (!over) return null;
  const lost = lostOverFilm(graphic, format);
  if (lost) return lost;
  return hasRoom(graphic, format) ? null : "there is no room for it above the captions";
}

/** Whether a graphic over the film is clear of captions of three lines, or is once it is moved up from them. */
function hasRoom(graphic: MotionGraphic, format: Format): boolean {
  const drawn = drawnBox(graphic, format);
  const captions = captionBox(format, CAPTIONS, [{ text: LONG_CAPTION }]);
  const gap = unit(format, CLEAR_OF_CAPTIONS);
  if (!drawn || !captions || drawn.bottom <= captions.top - gap || drawn.top >= captions.bottom + gap) return true;
  // In tenths of a percent of the canvas's height, as a place is given.
  const up = Math.ceil(((drawn.bottom - captions.top + gap) / format.height) * 1000) / 10;
  return !fillsCanvas(graphic, format) && drawn.top - (up / 100) * format.height >= wordArea(format, false).top;
}
