/**
 * Moving a box's sides onto the lines that are really there (#613). A look
 * and a rectangle finder are both off by a percent or two; a thumbnail shown
 * in a video ends in a straight line, and that can be measured.
 */
import sharp from "sharp";

import type { Box } from "@/lib/vision/vision";
import type { Size } from "./changes";

/** How far a side may be off, of the box's own size, and never less than so many pixels. */
const OFF = 0.055;
const LEAST = 6;
/** Of 255: how much the colour must change across a line. */
const STEP = 14;
/** How much of a side must show the line: a hand or a rounded corner may hide some of it. */
const SEEN = 0.42;

/** The box with each side on its line, and how many of the four were found. */
export async function onItsEdges(picture: Buffer, size: Size, box: Box): Promise<{ box: Box; sides: number }> {
  const [x, y, w, h] = [(box[0] / 100) * size.width, (box[1] / 100) * size.height, (box[2] / 100) * size.width, (box[3] / 100) * size.height];
  const [rx, ry] = [Math.max(LEAST, w * OFF), Math.max(LEAST, h * OFF)];
  const left = Math.max(0, Math.floor(x - rx) - 1);
  const top = Math.max(0, Math.floor(y - ry) - 1);
  const width = Math.min(size.width, Math.ceil(x + w + rx) + 1) - left;
  const height = Math.min(size.height, Math.ceil(y + h + ry) + 1) - top;
  if (width < 16 || height < 16) return { box, sides: 0 };
  const px = await sharp(picture).extract({ left, top, width, height }).removeAlpha().raw().toBuffer();
  const differ = (a: number, b: number) => Math.max(Math.abs(px[a] - px[b]), Math.abs(px[a + 1] - px[b + 1]), Math.abs(px[a + 2] - px[b + 2])) > STEP;
  // How much of a line across, or down, separates two colours: compared two pixels apart, because a video blurs its edges.
  const across = (col: number, from: number, to: number) => {
    let n = 0;
    for (let row = from; row < to; row++) if (differ((row * width + col - 1) * 3, (row * width + col + 1) * 3)) n++;
    return n / Math.max(1, to - from);
  };
  const down = (row: number, from: number, to: number) => {
    let n = 0;
    for (let col = from; col < to; col++) if (differ(((row - 1) * width + col) * 3, ((row + 1) * width + col) * 3)) n++;
    return n / Math.max(1, to - from);
  };
  let sides = 0;
  /** The line nearest to `at` that is nearly as clear as the clearest one. */
  const line = (at: number, reach: number, most: number, share: (i: number) => number): number => {
    // A side at the picture's own edge has no line there, and stays: a line further in, as of a border, is not it.
    if (at <= 1 || at >= most - 1) {
      sides++;
      return at;
    }
    const tried: { i: number; seen: number }[] = [];
    for (let i = Math.max(1, Math.ceil(at - reach)); i <= Math.min(most - 2, Math.floor(at + reach)); i++) tried.push({ i, seen: share(i) });
    const clearest = Math.max(0, ...tried.map((t) => t.seen));
    if (clearest < SEEN) return at;
    sides++;
    const lines = tried.filter((t) => t.seen >= clearest * 0.9);
    const nearest = lines.reduce((a, b) => (Math.abs(b.i - at) < Math.abs(a.i - at) ? b : a)).i;
    // A blurred edge is seen from two neighbours: the line runs between them.
    const run = lines.filter((t) => Math.abs(t.i - nearest) <= 1).map((t) => t.i);
    return run.reduce((a, b) => a + b, 0) / run.length + 0.5;
  };
  const [bx, by] = [x - left, y - top];
  // Without the corners, which may be round.
  const rows = [Math.max(0, Math.round(by + h * 0.08)), Math.min(height, Math.round(by + h * 0.92))] as const;
  const cols = [Math.max(0, Math.round(bx + w * 0.06)), Math.min(width, Math.round(bx + w * 0.94))] as const;
  const l = line(bx, rx, width, (i) => across(i, ...rows));
  const r = line(bx + w, rx, width, (i) => across(i, ...rows));
  const t = line(by, ry, height, (i) => down(i, ...cols));
  const b = line(by + h, ry, height, (i) => down(i, ...cols));
  const at = (value: number, whole: number) => Math.min(100, Math.max(0, (value / whole) * 100));
  const [x0, y0, x1, y1] = [at(left + l, size.width), at(top + t, size.height), at(left + r, size.width), at(top + b, size.height)];
  return { box: [x0, y0, x1 - x0, y1 - y0], sides };
}
