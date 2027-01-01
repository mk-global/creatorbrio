/**
 * Cutting a thumbnail out of the video that shows it (#613), at the video's
 * full size: the moments around the one that was named are opened, the frame is
 * found by the computer where it can (`vision.ts`) and taken from the look
 * where it cannot, its sides are moved onto the lines that are really there
 * (`edges.ts`), and the sharpest moment is kept. Only what the video
 * shows is kept: nothing hidden is filled in.
 */
import sharp from "sharp";

import { displaySize } from "@/lib/video/render/placement";
import { see, visionReady, type Box } from "@/lib/vision/vision";
import { apart, likeCells } from "../alike";
import { lookOf } from "../look";
import type { Size } from "./changes";
import { onItsEdges } from "./edges";
import { eachFrame, type VideoFile } from "./read";
import type { Example } from "./viewings";

/** The longest side a moment is opened at: what a phone records, and enough of 4K. */
const LONGEST = 1_920;
/** Moments looked at around the one that was named, and how close together. */
const MOMENTS = 6;
const EVERY = 0.25;
/** Of them, how many the computer looks for frames in. */
const SEARCHED = 2;
/** How much a found frame must agree with where the look saw it. */
const AGREES = 0.62;
/** Two moments of one thumbnail are both shown to the check when they are so far apart, of 255: one may be less covered. */
const OTHERWISE = 6;
/** How much of a moment must still show what the look saw there: a hand may move over it, another thumbnail may not take its place. */
const STILL = 0.6;
/** How much around a cut is shown to the check, of the cut's size. */
const AROUND = 0.12;

export interface Moment {
  atUs: number;
  /** The whole picture of the video, as JPEG. */
  picture: Buffer;
  size: Size;
}
/** One way to cut an example out. */
export interface Cut {
  moment: Moment;
  box: Box;
  /** All four sides stand on a line in the picture. */
  found: boolean;
}

export const overlap = (a: Box, b: Box): number => {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a[2] * a[3] + b[2] * b[3] - w * h);
};

const inside = (box: Box, { width, height }: Size) => {
  const [left, top] = [Math.round((box[0] / 100) * width), Math.round((box[1] / 100) * height)];
  return { left, top, width: Math.max(16, Math.min(width - left, Math.round((box[2] / 100) * width))), height: Math.max(16, Math.min(height - top, Math.round((box[3] / 100) * height))) };
};
/** The part of a moment inside a box. */
export function cut({ picture, size }: Pick<Moment, "picture" | "size">, box: Box): Promise<Buffer> {
  const at = inside(box, size);
  return sharp(picture).extract({ ...at, left: Math.min(at.left, size.width - 16), top: Math.min(at.top, size.height - 16) }).jpeg({ quality: 94 }).toBuffer();
}

/** How much fine detail a picture has: the least blurred moment has the most. */
async function sharpness(picture: Buffer): Promise<number> {
  const { channels } = await sharp(await sharp(picture).greyscale().resize({ width: 480 }).convolve({ width: 3, height: 3, kernel: [0, -1, 0, -1, 4, -1, 0, -1, 0], offset: 128 }).toBuffer()).stats();
  return channels[0].stdev;
}

/** The moments around one, while what it shows is on screen. */
async function momentsAt(file: VideoFile, { atUs, fromUs, untilUs }: Pick<Example, "atUs" | "fromUs" | "untilUs">, signal: AbortSignal): Promise<Moment[]> {
  const display = displaySize(file.video);
  const scale = Math.min(1, LONGEST / Math.max(display.width, display.height));
  const size = { width: 2 * Math.round((display.width * scale) / 2), height: 2 * Math.round((display.height * scale) / 2) };
  // Never the first and last instants, in which a cut may still be under way.
  const step = EVERY * 1e6;
  const first = Math.max(Math.min(fromUs + step / 2, atUs), atUs - 2 * step);
  const count = Math.max(1, Math.min(MOMENTS, 1 + Math.floor((Math.max(atUs, untilUs - step / 2) - first) / step)));
  const raw: Buffer[] = [];
  await eachFrame(file, { fromUs: Math.round(first), rate: 1 / EVERY, count, ...size }, signal, (p) => void raw.push(p));
  return Promise.all(raw.map(async (picture, i) => ({ atUs: Math.round(first + i * step), size, picture: await sharp(picture, { raw: { ...size, channels: 3 } }).jpeg({ quality: 92, chromaSubsampling: "4:4:4" }).toBuffer() })));
}

/** The best ways to cut out these examples, which are all from one moment: for each the sharpest, and another one where the picture differs. */
export async function cutsOf(file: VideoFile, examples: readonly Example[], signal: AbortSignal): Promise<Map<number, Cut[]>> {
  const moments = await momentsAt(file, examples[0], signal);
  const ready = moments.length > 0 && (await visionReady());
  const frames = new Map<Moment, Box[]>();
  const cuts = new Map<number, Cut[]>();
  for (const { n, box: told, atUs } of examples) {
    const judged = (await Promise.all(moments.map(async (moment) => ({ moment, picture: await cut(moment, told!) })))).map(async ({ moment, picture }) => ({ moment, sharp: await sharpness(picture), look: await lookOf(picture) }));
    const all = await Promise.all(judged);
    if (all.length === 0) continue;
    const meant = all.reduce((a, b) => (Math.abs(b.moment.atUs - atUs) < Math.abs(a.moment.atUs - atUs) ? b : a));
    const best = all.filter((m) => likeCells(m.look.grid, meant.look.grid) >= STILL).sort((a, b) => b.sharp - a.sharp);
    // A moment that only moved a little says nothing new.
    const other = best.find((b) => apart(b.look, best[0].look) > OTHERWISE);
    const chosen = [best[0], ...(other ? [other] : [])].slice(0, SEARCHED).map((b) => b.moment);
    const missing = ready ? chosen.filter((m) => !frames.has(m)) : [];
    if (missing.length > 0) {
      // Without it the box of the look stands, and the check may correct it.
      const seen = await see(missing.map((m) => m.picture), signal).catch((e: unknown) => (signal.aborted ? Promise.reject(e) : missing.map(() => null)));
      missing.forEach((m, i) => frames.set(m, seen[i]?.frames ?? []));
    }
    cuts.set(n, await Promise.all(chosen.map(async (moment) => {
      const [nearest] = (frames.get(moment) ?? []).map((box) => ({ box, agrees: overlap(box, told!) })).sort((a, b) => b.agrees - a.agrees);
      const { box, sides } = await onItsEdges(moment.picture, moment.size, nearest && nearest.agrees >= AGREES ? nearest.box : told!);
      return { moment, box, found: sides === 4 };
    })));
  }
  return cuts;
}

/** A cut with a little of what is around it, its edges drawn in, for whoever judges it; and where that picture stands in the moment. */
export async function framed({ moment, box }: Cut, width: number): Promise<{ picture: Buffer; around: Box }> {
  const [x, y] = [box[2] * AROUND, box[3] * AROUND];
  const left = Math.max(0, box[0] - x);
  const top = Math.max(0, box[1] - y);
  const around: Box = [left, top, Math.min(100, box[0] + box[2] + x) - left, Math.min(100, box[1] + box[3] + y) - top];
  const at = inside(around, moment.size);
  const height = Math.max(8, Math.round((width * at.height) / at.width));
  const edge = { x: ((box[0] - left) / around[2]) * width, y: ((box[1] - top) / around[3]) * height, w: (box[2] / around[2]) * width, h: (box[3] / around[3]) * height };
  const line = Buffer.from(`<svg width="${width}" height="${height}"><rect x="${edge.x - 1.5}" y="${edge.y - 1.5}" width="${edge.w + 3}" height="${edge.h + 3}" fill="none" stroke="#ff00d4" stroke-width="3"/></svg>`);
  const picture = await sharp(await sharp(await cut(moment, around)).resize({ width, height, fit: "fill" }).toBuffer()).composite([{ input: line }]).jpeg({ quality: 86 }).toBuffer();
  return { picture, around };
}
/** A thumbnail with what stood in front of it greyed out, for whoever studies it: a presenter's face is no part of the design. The kept picture stays as the video shows it. */
export async function withoutCover(picture: Buffer, box: Box, over: Box): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(picture).metadata();
  const [x, y] = [((over[0] - box[0]) / box[2]) * width, ((over[1] - box[1]) / box[3]) * height];
  const [w, h] = [(over[2] / box[2]) * width, (over[3] / box[3]) * height];
  const grey = Buffer.from(`<svg width="${width}" height="${height}"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#8a8a8a"/></svg>`);
  return sharp(picture).composite([{ input: grey }]).jpeg({ quality: 88 }).toBuffer();
}

/** A box told in percent of such a picture, in percent of the moment. */
export const outOf = (box: Box, around: Box): Box => [around[0] + (box[0] * around[2]) / 100, around[1] + (box[1] * around[3]) / 100, (box[2] * around[2]) / 100, (box[3] * around[3]) / 100];
