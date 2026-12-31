/**
 * Reading a reference video (#529): where it lies, never imported or copied.
 * Its frames are opened by the export's own rules (turned upright, HDR brought
 * to SDR), drawn on sheets in memory with their times, and forgotten.
 */
import { randomInt } from "node:crypto";
import { stat } from "node:fs/promises";
import sharp from "sharp";
import type { MediaFacts } from "@/lib/video/media/facts";
import type { MediaRegistry } from "@/lib/video/media/registry";
import { fileUrl, runTool, ToolError } from "@/lib/video/media/tools";
import { stretchInput } from "@/lib/video/render/ffmpeg-graph";
import { displaySize } from "@/lib/video/render/placement";
import { sheetOf, type SheetCell } from "./document";
import { clock, type Technique } from "./reference-types";
import type { MotionDesign } from "./types";

/** A local video as it was when it was chosen. */
export interface ReferenceFile {
  path: string;
  name: string;
  sizeBytes: number;
  modifiedMs: number;
  durationUs: number;
  video: NonNullable<MediaFacts["video"]>;
}

export class ReferenceFailure extends Error {
  constructor(readonly code: "reference_changed" | "unreadable_stretch" | "tool_missing", message: string) {
    super(message);
  }
}
const GONE = "The video is not where it was, or it has changed. Connect its drive, or choose it again.";

export async function inspectReference(registry: Pick<MediaRegistry, "inspectVideo">, path: unknown): Promise<ReferenceFile> {
  const { path: real, name, facts } = await registry.inspectVideo(path);
  return asReference(real, name, facts);
}

/** A video whose facts are already read, as `videoSheets` and the others take it. */
export async function asReference(file: string, name: string, facts: MediaFacts): Promise<ReferenceFile> {
  const { size, mtimeMs } = await stat(/*turbopackIgnore: true*/ file);
  return { path: file, name, sizeBytes: size, modifiedMs: Math.floor(mtimeMs), durationUs: facts.durationUs!, video: facts.video! };
}

/** Refuses a file that is not the one that was chosen any more. */
export async function sameFile(file: ReferenceFile): Promise<void> {
  const now = await stat(/*turbopackIgnore: true*/ file.path).catch(() => null);
  if (!now?.isFile() || now.size !== file.sizeBytes || Math.floor(now.mtimeMs) !== file.modifiedMs) throw new ReferenceFailure("reference_changed", GONE);
}

interface Frames {
  fromUs: number;
  /** Pictures a second. */
  rate: number;
  /** The most pictures to read. */
  count: number;
  width: number;
  height: number;
  /** Skips the pictures nothing else is made from: half the work, for a look through a whole video. */
  coarse?: boolean;
  timeoutMs: number;
  signal: AbortSignal;
}

/** Hands over each picture as raw RGB, in order; only the stretch is decoded. */
async function eachPicture(file: ReferenceFile, frames: Frames, take: (picture: Buffer) => void): Promise<number> {
  await sameFile(file);
  const { width, height, rate, count } = frames;
  const { dynamicRange, rotation } = file.video;
  const { options, steps } = stretchInput({ dynamicRange, rotation, display: displaySize(file.video) }, frames.fromUs, rate);
  const unread = frames.coarse ? "This video could not be read through. Go to a moment of it and study that instead." : "These seconds of the video could not be read. Choose others.";
  const size = width * height * 3;
  let held: Buffer[] = [];
  let bytes = 0;
  let given = 0;
  const onStdout = (chunk: Buffer) => {
    held.push(chunk);
    bytes += chunk.length;
    if (bytes < size) return;
    const all = Buffer.concat(held);
    let at = 0;
    // A copy, so a kept picture does not keep the whole chunk.
    for (; at + size <= all.length; at += size, given++) take(Buffer.from(all.subarray(at, at + size)));
    held = [all.subarray(at)];
    bytes = all.length - at;
  };
  const colour = "out_color_matrix=bt709:out_range=tv,format=yuv444p,scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24";
  try {
    await runTool(
      "ffmpeg",
      ["-nostdin", "-hide_banner", "-v", "error", ...(frames.coarse ? ["-skip_frame", "noref"] : []), ...options, "-i", fileUrl(file.path), "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", [...steps, `scale=w=${width}:h=${height}:flags=area:${colour}`].join(","), "-frames:v", String(count), "-f", "rawvideo", "pipe:1"],
      { timeoutMs: frames.timeoutMs, signal: frames.signal, maxStdout: size * (count + 1), onStdout }
    );
  } catch (error) {
    if (!(error instanceof ToolError) || error.reason === "aborted") throw error;
    if (error.reason === "missing") throw new ReferenceFailure("tool_missing", "FFmpeg is not installed, so videos cannot be read.");
    await sameFile(file);
    throw new ReferenceFailure("unreadable_stretch", unread);
  }
  if (given === 0) throw new ReferenceFailure("unreadable_stretch", unread);
  return given;
}

/** The largest even size of the video's shape inside a box. */
function fitted(file: ReferenceFile, box: { w: number; h: number }): { width: number; height: number } {
  const { width, height } = displaySize(file.video);
  const scale = Math.min(box.w / width, box.h / height);
  return { width: Math.max(2, 2 * Math.round((width * scale) / 2)), height: Math.max(2, 2 * Math.round((height * scale) / 2)) };
}

/** A sheet for Claude: its pictures, and the code printed on it, which an answer has to give back to show it was read. */
export interface Sheet {
  code: string;
  bytes: Buffer;
}
const SIGNS = "ACDEFHJKMNPRTVWXY34679";
const codeOf = () => Array.from({ length: 4 }, () => SIGNS[randomInt(SIGNS.length)]).join("");
/** The widest a sheet may be: more would be made smaller before it is looked at. */
const SHEET_SIDE = 1_960;

async function drawn(cells: SheetCell[], size: { width: number; height: number }): Promise<Sheet> {
  const code = codeOf();
  const columns = Math.floor(SHEET_SIDE / (size.width + 10));
  return { code, bytes: await sheetOf(cells, { columns, ...size, title: `Sheet ${code}` }).jpeg({ quality: 88, chromaSubsampling: "4:4:4" }).toBuffer() };
}

const CLOSE = 120;
const CLOSE_SHEETS = 8;

/** Every moment of a stretch, close together, each with its time from the stretch's start: at most `CLOSE` pictures on `CLOSE_SHEETS` sheets. */
export async function stretchSheets(file: ReferenceFile, range: { startUs: number; endUs: number }, signal: AbortSignal): Promise<{ sheets: Sheet[]; rate: number }> {
  const seconds = (range.endUs - range.startUs) / 1e6;
  const own = file.video.frameRate ? file.video.frameRate.num / file.video.frameRate.den : 30;
  const rate = Math.min(own, 30, CLOSE / seconds);
  const size = fitted(file, { w: 382, h: 382 });
  const cells: SheetCell[] = [];
  await eachPicture(file, { fromUs: range.startUs, rate, count: Math.max(1, Math.min(CLOSE, Math.ceil(seconds * rate - 1e-6))), ...size, timeoutMs: 120_000, signal }, (picture) => void cells.push({ label: `${(cells.length / rate).toFixed(2)} s`, picture, raw: true }));
  const each = Math.ceil(cells.length / Math.min(CLOSE_SHEETS, Math.ceil(cells.length / 15)));
  const sheets: Sheet[] = [];
  for (let at = 0; at < cells.length; at += each) sheets.push(await drawn(cells.slice(at, at + each), size));
  return { sheets, rate };
}

/** A look through a whole video: small pictures at even times, each with its time in the video. */
export const LOOK = { pictures: 1_080, onSheet: 36 } as const;
/** Seconds between two pictures of the look: close for a short video, two for most, more only when it would be too many. */
export const lookEvery = (durationUs: number): number => {
  const seconds = durationUs / 1e6;
  return Math.max(seconds / LOOK.pictures, Math.min(2, Math.max(0.5, seconds / 120)));
};
/** Seconds between two pictures when every graphic is wanted (#606): the same for any length, so a longer video takes more looks and not coarser ones. */
export const lookEveryForAll = (durationUs: number): number => Math.min(1, lookEvery(durationUs));
/** `until` is the second the pictures reach: a file that was cut short ends before the length it states, and nothing else says so. */
export async function lookSheets(file: ReferenceFile, signal: AbortSignal, all = false): Promise<{ sheets: Sheet[]; every: number; until: number }> {
  const every = all ? lookEveryForAll(file.durationUs) : lookEvery(file.durationUs);
  const sheets = await videoSheets(file, { every, most: all ? Number.MAX_SAFE_INTEGER : LOOK.pictures, onSheet: LOOK.onSheet, box: { w: 316, h: 316 }, label: (s) => `${s.toFixed(1)} s` }, signal);
  const last = sheets.at(-1)!;
  return { sheets, every, until: last.from + last.pictures * every };
}

/** A whole video on sheets, a picture `every` so many seconds and `most` at the most; `from` is the time of a sheet's first and `pictures` how many it holds. */
export async function videoSheets(file: ReferenceFile, { every, most, onSheet, box, label }: { every: number; most: number; onSheet: number; box: { w: number; h: number }; label: (seconds: number) => string }, signal: AbortSignal): Promise<Array<Sheet & { from: number; pictures: number }>> {
  const size = fitted(file, box);
  const sheets: Promise<Sheet & { from: number; pictures: number }>[] = [];
  let cells: SheetCell[] = [];
  let count = 0;
  const flush = () => {
    const pictures = cells.length;
    const from = (count - pictures) * every;
    if (cells.length > 0) sheets.push(drawn(cells, size).then((sheet) => ({ ...sheet, from, pictures })));
    // A sheet that cannot be drawn is told below, once the reading has ended.
    sheets.at(-1)?.catch(() => undefined);
    cells = [];
  };
  await eachPicture(file, { fromUs: 0, rate: 1 / every, count: Math.min(most, Math.max(1, Math.ceil(file.durationUs / 1e6 / every))), ...size, coarse: true, timeoutMs: 30 * 60_000, signal }, (picture) => {
    cells.push({ label: label(count++ * every), picture, raw: true });
    if (cells.length === onSheet) flush();
  });
  flush();
  return Promise.all(sheets);
}

/** Pictures of a stretch for the person, each with its time in the video, when their browser cannot play it. */
export async function stretchPicture(file: ReferenceFile, range: { startUs: number; endUs: number }, signal: AbortSignal): Promise<Buffer> {
  const seconds = (range.endUs - range.startUs) / 1e6;
  const count = 15;
  const size = fitted(file, { w: 320, h: 320 });
  const cells: SheetCell[] = [];
  await eachPicture(file, { fromUs: range.startUs, rate: count / seconds, count, ...size, timeoutMs: 120_000, signal }, (picture) => void cells.push({ label: clock(range.startUs + (cells.length * (range.endUs - range.startUs)) / count), picture, raw: true }));
  return sheetOf(cells, { columns: 5, ...size }).jpeg({ quality: 85 }).toBuffer();
}

/** The pictures a reference is made of for a comparison: twelve across, in which not even a word that fills the picture can be read, and where things are and when they come still can be seen. */
const BLURRED = { w: 12, h: 22 } as const;

/**
 * The reference at the moments a graphic's own sheet shows, in the same order
 * and under the graphic's own times: seconds from the start while it arrives,
 * seconds before the end while it leaves, and the same share in between. Grey,
 * and too coarse for its words or marks to be read. Null when no moment of the
 * two can be paired.
 */
export async function comparisonSheet(file: ReferenceFile, startUs: number, technique: Technique, design: Pick<MotionDesign, "duration" | "intro" | "outro">, moments: readonly number[], signal: AbortSignal): Promise<Buffer | null> {
  const length = (technique.toUs - technique.fromUs) / 1e6;
  const { duration, intro, outro } = design;
  const paired: { t: number; at: number }[] = [];
  for (const t of moments.map((share) => share * duration)) {
    const leaving = duration - t;
    if (t <= intro) {
      if (!technique.startsBefore && t < length) paired.push({ t, at: t });
    } else if (leaving <= outro) {
      if (!technique.endsAfter && leaving < length) paired.push({ t, at: length - leaving });
    } else {
      const from = Math.min(intro, length);
      const to = Math.max(from, length - outro);
      paired.push({ t, at: from + ((t - intro) / Math.max(0.001, duration - outro - intro)) * (to - from) });
    }
  }
  if (paired.length === 0) return null;
  const rate = 15;
  const small = fitted(file, BLURRED);
  const pictures: Buffer[] = [];
  await eachPicture(file, { fromUs: startUs + technique.fromUs, rate, count: Math.max(1, Math.ceil(length * rate)), ...small, timeoutMs: 120_000, signal }, (picture) => void pictures.push(picture));
  const size = fitted(file, { w: 240, h: 240 });
  const cells = await Promise.all(
    paired.map(async ({ t, at }) => {
      const picture = pictures[Math.min(pictures.length - 1, Math.max(0, Math.round(at * rate)))];
      return { label: `${t.toFixed(2)} s`, picture: await sharp(picture, { raw: { ...small, channels: 3 } }).greyscale().resize(size.width, size.height, { kernel: "cubic", fit: "fill" }).png().toBuffer() };
    })
  );
  return sheetOf(cells, { columns: 5, ...size }).jpeg({ quality: 88 }).toBuffer();
}
