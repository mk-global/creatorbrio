/**
 * What a picture looks like, measured on this computer (#609): enough to know
 * the same one again, to find similar compositions and to show its colours
 * (`alike.ts`), so none of that is ever asked of a model.
 */
import { createHash } from "node:crypto";
import sharp from "sharp";

import type { Look } from "./types";

/** The size a picture is studied at: a thumbnail is made to be read small, and a larger one costs more and tells no more. */
export const STUDY_SIZE = { width: 480, height: 270 };
/** About how large a phone shows one in a list. */
export const PHONE_SIZE = { width: 168, height: 94 };
const GRID = { width: 8, height: 5 };
const MAX_PIXELS = 100_000_000;

const open = (picture: Buffer) => sharp(picture, { limitInputPixels: MAX_PIXELS, failOn: "error" }).rotate().flatten({ background: "#ffffff" }).toColourspace("srgb");

/** What a picture is by its own header, whatever it is called; AVIF is a HEIF packed with AV1. Null for what is no picture. */
export async function kindOf(picture: Buffer): Promise<string | null> {
  const meta = await sharp(picture, { limitInputPixels: MAX_PIXELS }).metadata().catch(() => null);
  return meta?.format === "heif" && meta.compression === "av1" ? "avif" : (meta?.format ?? null);
}

/** A picture as wide as a thumbnail; what does not fit is left on a dark ground rather than cut off. */
export const forStudy = (picture: Buffer): Promise<Buffer> => open(picture).resize({ ...STUDY_SIZE, fit: "contain", background: "#111111" }).jpeg({ quality: 82 }).toBuffer();

/** What is kept of a picture a person gave: large enough to work from, without its metadata. */
export const forKeeping = (picture: Buffer): Promise<Buffer> => open(picture).resize({ width: 1280, height: 1280, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();

/** YouTube's usual picture stands between black bars; the shape of the video is cut out of it. */
export async function withoutBars(picture: Buffer): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(picture).metadata();
  const inner = Math.round((width * 9) / 16);
  if (width === 0 || Math.abs(width / height - 4 / 3) > 0.02) return picture;
  return sharp(picture).extract({ left: 0, top: Math.floor((height - inner) / 2), width, height: inner }).jpeg({ quality: 92 }).toBuffer();
}

const hex = (r: number, g: number, b: number): string => [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export async function lookOf(picture: Buffer): Promise<Look> {
  const small = await open(picture).resize({ width: 64, height: 36, fit: "fill" }).removeAlpha().raw().toBuffer();
  const [grey, grid] = await Promise.all([
    open(picture).greyscale().resize({ width: 9, height: 8, fit: "fill" }).raw().toBuffer({ resolveWithObject: true }),
    open(picture).resize({ ...GRID, fit: "fill" }).removeAlpha().raw().toBuffer(),
  ]);
  const step = grey.info.channels;
  let bits = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += grey.data[(y * 9 + x) * step] > grey.data[(y * 9 + x + 1) * step] ? "1" : "0";

  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  let sum = 0;
  let squares = 0;
  let colour = 0;
  const count = small.length / 3;
  for (let i = 0; i < small.length; i += 3) {
    const [r, g, b] = [small[i], small[i + 1], small[i + 2]];
    const l = luma(r, g, b);
    sum += l;
    squares += l * l;
    colour += Math.max(r, g, b) - Math.min(r, g, b);
    const key = ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6);
    const bucket = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    buckets.set(key, { n: bucket.n + 1, r: bucket.r + r, g: bucket.g + g, b: bucket.b + b });
  }
  const mean = sum / count;
  const colours: [number, number, number][] = [];
  for (const { n, r, g, b } of [...buckets.values()].sort((a, b) => b.n - a.n)) {
    if (colours.length === 4 || n < count * 0.03) break;
    const c: [number, number, number] = [r / n, g / n, b / n];
    // Two shades of one colour say no more than one.
    if (colours.every((k) => Math.hypot(k[0] - c[0], k[1] - c[1], k[2] - c[2]) > 56)) colours.push(c);
  }
  return {
    bytes: createHash("sha256").update(picture).digest("hex"),
    print: bits.replace(/.{4}/g, (four) => parseInt(four, 2).toString(16)),
    grid: grid.toString("hex"),
    colours: colours.map((c) => `#${hex(...c)}`),
    brightness: Math.round((mean / 255) * 100),
    contrast: Math.round((Math.sqrt(Math.max(0, squares / count - mean * mean)) / 128) * 100),
    colourfulness: Math.round((colour / count / 255) * 100),
  };
}

/** The pictures as a phone shows them, eight in a row, in one picture. */
export async function phoneSheet(pictures: readonly Buffer[]): Promise<Buffer> {
  const columns = 8;
  const gap = 6;
  const small = await Promise.all(pictures.map((p) => sharp(p).resize({ ...PHONE_SIZE, fit: "cover" }).toBuffer()));
  return sharp({ create: { width: columns * (PHONE_SIZE.width + gap) + gap, height: Math.ceil(small.length / columns) * (PHONE_SIZE.height + gap) + gap, channels: 3, background: "#ffffff" } })
    .composite(small.map((input, i) => ({ input, left: gap + (i % columns) * (PHONE_SIZE.width + gap), top: gap + Math.floor(i / columns) * (PHONE_SIZE.height + gap) })))
    .jpeg({ quality: 82 })
    .toBuffer();
}
