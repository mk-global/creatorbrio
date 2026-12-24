/**
 * Setting a graphic's text (#528): how wide it is, where its lines break and
 * how small it must be to fit, from the bundled fonts' own widths
 * (`font-metrics.json`, made by `scripts/motion-font-metrics.mjs`). The layout
 * decides this rather than the browser, so other words in the same design are
 * set again without anyone adjusting it, and each line, word and letter is
 * known where it can be animated.
 */
import metrics from "./font-metrics.json";
import { nearestWeight, type MotionFontId } from "./fonts";

const INDEX = new Map(Array.from(metrics.chars).map((c, i) => [c, i]));
const WIDTHS = metrics.widths as Record<string, number[]>;
/** Room for kerning and rounding, so a line the layout says fits never runs over. */
const MARGIN = 1.012;
const SHRINK = 0.96;
const SMALLEST = 0.45;

export interface Face {
  font: MotionFontId;
  weight: number;
  /** Letter spacing in em. */
  tracking: number;
}

/** The width of text in em, without line breaks. */
export function widthEm(text: string, face: Face): number {
  const widths = WIDTHS[`${face.font}-${nearestWeight(face.font, face.weight)}`];
  let sum = 0;
  let count = 0;
  for (const c of text) {
    if (/\p{M}|\u200d|\ufe0f/u.test(c)) continue;
    const i = INDEX.get(c);
    // A character the bundle does not hold is drawn by a system font: wide for the scripts and symbols that are, else as an average letter.
    sum += i !== undefined ? widths[i] : c.codePointAt(0)! >= 0x1100 ? 1_050 : 620;
    count++;
  }
  return (sum / 1000 + face.tracking * count) * MARGIN;
}

function wrap(words: readonly string[], face: Face, em: number): string[] | null {
  const space = widthEm(" ", face);
  const lines: string[] = [];
  let line = "";
  let width = 0;
  for (const word of words) {
    const w = widthEm(word, face);
    if (w > em) return null;
    if (line !== "" && width + space + w <= em) {
      line += ` ${word}`;
      width += space + w;
    } else {
      if (line !== "") lines.push(line);
      line = word;
      width = w;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

/** The fewest lines the text needs, broken so they are as even as they can be: a last word is not left alone. */
function balanced(words: readonly string[], face: Face, em: number): string[] | null {
  const greedy = wrap(words, face, em);
  if (!greedy || greedy.length < 2) return greedy;
  let [low, high] = [em / 2, em];
  let best = greedy;
  for (let i = 0; i < 8; i++) {
    const middle = (low + high) / 2;
    const tried = wrap(words, face, middle);
    if (tried && tried.length === greedy.length) [best, high] = [tried, middle];
    else low = middle;
  }
  return best;
}

export interface SetText {
  lines: string[];
  size: number;
  /** The widest line, in pixels. */
  width: number;
  /** It did not fit at its smallest, so its end is missing. */
  cut: boolean;
}

export interface TextRoom {
  width: number;
  /** Without it, any height will do. */
  height?: number;
  maxLines: number;
  lineHeight: number;
  size: number;
  minSize?: number;
}

/** Sets text in a room: at its size when it fits, smaller when it does not, and cut short only at its smallest. */
export function setText(text: string, face: Face, room: TextRoom): SetText {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const smallest = Math.min(room.size, room.minSize ?? room.size * SMALLEST);
  const lineRoom = (size: number) => Math.max(1, Math.min(room.maxLines, room.height === undefined ? Infinity : Math.floor(room.height / (size * room.lineHeight) + 0.02)));
  const done = (lines: string[], size: number, cut: boolean): SetText => ({ lines, size, width: Math.max(0, ...lines.map((l) => widthEm(l, face) * size)), cut });
  for (let size = room.size; ; size = Math.max(smallest, size * SHRINK)) {
    const lines = balanced(words, face, room.width / size);
    if (lines && lines.length <= lineRoom(size)) return done(lines, size, false);
    if (size > smallest) continue;
    const count = lineRoom(size);
    const kept = (wrap(words.map((w) => shorten(w, face, room.width / size)), face, room.width / size) ?? []).slice(0, count);
    if (lines === null && kept.length <= count) return done(kept, size, true);
    kept[count - 1] = shorten(`${kept[count - 1]}…`, face, room.width / size);
    return done(kept, size, true);
  }
}

/** A word cut with an ellipsis so it is no wider than `em`. */
function shorten(word: string, face: Face, em: number): string {
  if (widthEm(word, face) <= em) return word;
  const letters = Array.from(word.replace(/…$/, ""));
  while (letters.length > 1 && widthEm(`${letters.join("")}…`, face) > em) letters.pop();
  return `${letters.join("").trimEnd()}…`;
}
