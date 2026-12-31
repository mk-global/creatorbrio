/**
 * Reading a video on this computer once (#613), before anybody is asked about
 * it: the pictures at which its screen changed, on sheets with their numbers
 * and times, and the words that are said. The file is decoded once, nothing is
 * written, and only the pictures of the sheet being filled are held.
 */
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import sharp from "sharp";

import type { MediaFacts } from "@/lib/video/media/facts";
import { fileUrl, runTool, ToolError } from "@/lib/video/media/tools";
import { sheetOf, type SheetCell } from "@/lib/video/motion/document";
import { stretchInput } from "@/lib/video/render/ffmpeg-graph";
import { displaySize } from "@/lib/video/render/placement";
import { transcribeSpeech, speechUnready } from "@/lib/video/library/speech";
import { extractSubRip, parseSubRip, subtitleStreams, transcriptFromCues } from "@/lib/video/library/subtitles";
import type { Transcript } from "@/types/production";
import { LocalFailure } from "../local";
import { gridOf, ScreenChanges, type Size, type Stretch } from "./changes";

export interface VideoFile {
  path: string;
  name: string;
  durationUs: number;
  video: NonNullable<MediaFacts["video"]>;
  audio: MediaFacts["audio"];
}

/** Pictures a second it is read at: enough for one that is shown for a third of a second. */
const RATE = 4;
/** A very long video is read with fewer pictures a minute, never beyond so many in all. */
const MOST = 2_400;
/** About how many pixels one picture has on a sheet, and the widest and highest a sheet may be. */
const CELL = 130_000;
const SHEET = { width: 1_960, height: 1_760 } as const;
/** The same for the first look through a long video. */
const SMALL_CELL = 26_000;
/** What `sheetOf` puts around and above each picture. */
const [GAP, LABEL] = [10, 26];

export const clockOf = (seconds: number): string => {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
};

/** A picture on a sheet, by its number: the moment it is from, and every time it was on screen, from when to when. */
export interface Shot {
  number: number;
  atUs: number;
  times: [fromUs: number, untilUs: number][];
}
export interface Reading {
  shots: Shot[];
  /** The numbers on each large sheet, and the sheet. */
  sheets: { shots: number[]; picture: Buffer }[];
  /** All of them once more, small; only for a video that needs more than one look. */
  overview: { shots: number[]; picture: Buffer }[];
}

const fitted = (display: Size, pixels: number): Size => {
  const scale = Math.min(1, Math.sqrt(pixels / (display.width * display.height)));
  return { width: Math.max(16, 2 * Math.round((display.width * scale) / 2)), height: Math.max(16, 2 * Math.round((display.height * scale) / 2)) };
};
const layout = ({ width, height }: Size) => ({ columns: Math.max(1, Math.floor((SHEET.width - GAP) / (width + GAP))), rows: Math.max(1, Math.floor((SHEET.height - GAP) / (height + LABEL + GAP))) });

/** Raw RGB pictures of a stretch, in order, as the export would open them: upright, and HDR brought to SDR. */
export async function eachFrame(file: Pick<VideoFile, "path" | "video">, stretch: { fromUs: number; rate: number; count: number } & Size, signal: AbortSignal, take: (picture: Buffer) => void): Promise<number> {
  const { width, height, count } = stretch;
  const { dynamicRange, rotation } = file.video;
  const { options, steps } = stretchInput({ dynamicRange, rotation, display: displaySize(file.video) }, stretch.fromUs, stretch.rate);
  const size = width * height * 3;
  let held: Buffer[] = [];
  let bytes = 0;
  let given = 0;
  const colour = "out_color_matrix=bt709:out_range=tv,format=yuv444p,scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24";
  try {
    await runTool("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", ...options, "-i", fileUrl(file.path), "-map", "0:V:0", "-an", "-sn", "-dn", "-vf", [...steps, `scale=w=${width}:h=${height}:flags=area:${colour}`].join(","), "-frames:v", String(count), "-f", "rawvideo", "pipe:1"], {
      timeoutMs: Math.max(120_000, count * 250),
      signal,
      maxStdout: size * (count + 1),
      onStdout: (chunk) => {
        held.push(chunk);
        bytes += chunk.length;
        if (bytes < size) return;
        const all = Buffer.concat(held);
        let at = 0;
        // A copy, so a kept picture does not keep the whole chunk.
        for (; at + size <= all.length; at += size, given++) take(Buffer.from(all.subarray(at, at + size)));
        held = [all.subarray(at)];
        bytes = all.length - at;
      },
    });
  } catch (error) {
    // A file that was cut short still shows what it has.
    if (!(error instanceof ToolError) || error.reason === "aborted" || error.reason === "missing" || given === 0) throw error;
  }
  return given;
}

/** The pictures of the whole video at which its screen changed. `perLook`: how many sheets one look takes; a video with more gets an overview. */
export async function readPictures(file: VideoFile, perLook: number, signal: AbortSignal): Promise<Reading> {
  const display = displaySize(file.video);
  const [size, small] = [fitted(display, CELL), fitted(display, SMALL_CELL)];
  const seconds = file.durationUs / 1e6;
  const own = file.video.frameRate ? file.video.frameRate.num / file.video.frameRate.den : RATE;
  const rate = Math.min(own, RATE);
  const at = new Map<number, number>();
  const large = drawing(size);
  const overview = drawing(small, size);
  const changes = new ScreenChanges<Buffer>((picture, number, when) => {
    at.set(number, when);
    const cell = { number: number + 1, cell: { label: `${number + 1} at ${clockOf(when)}`, picture, raw: true as const } };
    large.add(cell);
    overview.add(cell);
  }, seconds / MOST);
  let count = 0;
  const given = await eachFrame(file, { fromUs: 0, rate, count: Math.max(1, Math.ceil(seconds * rate)), ...size }, signal, (picture) => changes.add(count++ / rate, gridOf(picture, size), picture));
  if (given === 0) throw new LocalFailure("unreadable", "This video could not be read through. Choose another file.");
  const stretches = changes.end(count / rate);
  const sheets = await large.all();
  return { shots: shotsOf(stretches, at), sheets, overview: sheets.length > perLook ? await overview.all() : [] };
}

const us = (seconds: number): number => Math.round(seconds * 1e6);
/** Numbers begin at 1, as they are printed. */
const shotsOf = (stretches: readonly Stretch[], at: ReadonlyMap<number, number>): Shot[] => [...at].map(([picture, when]) => ({ number: picture + 1, atUs: us(when), times: stretches.filter((s) => s.picture === picture).map((s) => [us(s.from), us(s.until)]) }));

/** Pictures that follow each other this closely show one thing without a break. */
const BREAK_US = 300_000;
/** From when to when what these pictures show was on screen without a break, at the moment of `best`. */
export function runOf(best: Shot, shots: readonly Shot[]): { fromUs: number; untilUs: number } {
  const runs: { fromUs: number; untilUs: number }[] = [];
  for (const [fromUs, untilUs] of shots.flatMap((s) => s.times).sort((a, b) => a[0] - b[0])) {
    const last = runs.at(-1);
    if (last && fromUs <= last.untilUs + BREAK_US) last.untilUs = Math.max(last.untilUs, untilUs);
    else runs.push({ fromUs, untilUs });
  }
  return runs.find((r) => r.fromUs <= best.atUs && best.atUs <= r.untilUs) ?? { fromUs: best.atUs, untilUs: best.atUs };
}

/** Sheets that are drawn as soon as each is full, so the pictures of a long video are never held together. */
function drawing(size: Size, given: Size = size) {
  const { columns, rows } = layout(size);
  const done: Promise<{ shots: number[]; picture: Buffer }>[] = [];
  let held: { number: number; cell: SheetCell }[] = [];
  const draw = () => {
    if (held.length === 0) return;
    const cells = held;
    held = [];
    const drawn = (async () => {
      const scaled = given === size ? cells.map((c) => c.cell) : await Promise.all(cells.map(async ({ cell }) => ({ label: cell.label.split(" ")[0], picture: await smaller(cell.picture, given, size), raw: true as const })));
      return { shots: cells.map((c) => c.number), picture: await sheetOf(scaled, { columns: Math.min(columns, cells.length), ...size }).jpeg({ quality: 88, chromaSubsampling: "4:4:4" }).toBuffer() };
    })();
    // One that cannot be drawn is told by `all`, once the reading has ended.
    drawn.catch(() => undefined);
    done.push(drawn);
  };
  return {
    add(cell: { number: number; cell: SheetCell }) {
      held.push(cell);
      if (held.length === columns * rows) draw();
    },
    all() {
      draw();
      return Promise.all(done);
    },
  };
}
function smaller(picture: Buffer, { width, height }: Size, to: Size): Promise<Buffer> {
  return sharp(picture, { raw: { width, height, channels: 3 } }).resize({ ...to, fit: "fill" }).raw().toBuffer();
}

export interface Sentence {
  atUs: number;
  text: string;
}
export type Heard = "subtitles" | "speech" | "silent" | "not_set_up" | "not_heard";

/** What is said in it, sentence by sentence: its own English subtitles, or else heard on this computer. Never a failure of the whole: a video can teach by what it shows. */
export async function readWords(file: VideoFile, key: string, signal: AbortSignal): Promise<{ heard: Heard; said: Sentence[] }> {
  try {
    const [stream] = await subtitleStreams(file.path, signal).catch((e: unknown) => (signal.aborted ? Promise.reject(e) : []));
    if (stream) {
      const said = sentences(await transcriptFromCues(key, parseSubRip(await extractSubRip(file.path, stream, signal)), file.durationUs, "en", "subtitles", signal));
      if (said.length > 0) return { heard: "subtitles", said };
    }
    if (!file.audio) return { heard: "silent", said: [] };
    if (await speechUnready()) return { heard: "not_set_up", said: [] };
    const said = sentences((await transcribeSpeech(file.path, key, file.durationUs, "whisper.cpp", signal, { audio: file.audio })).transcript);
    return { heard: said.length > 0 ? "speech" : "silent", said };
  } catch (error) {
    if (signal.aborted) throw error;
    return { heard: "not_heard", said: [] };
  }
}
function sentences({ words, utterances }: Transcript): Sentence[] {
  const byId = new Map(words.map((w) => [w.id, w]));
  return utterances.flatMap(({ wordIds }) => {
    const its = wordIds.flatMap((id) => byId.get(id) ?? []);
    return its.length > 0 ? [{ atUs: its[0].startUs, text: its.map((w) => w.text).join(" ").slice(0, 1_000) }] : [];
  });
}

const SAMPLE = 4 * 1024 * 1024;
/** What tells this file from every other, wherever it lies and whatever it is called: its size and what is at its beginning, middle and end. */
export async function identityOf(file: string): Promise<string> {
  const handle = await open(/*turbopackIgnore: true*/ file, "r");
  try {
    const { size } = await handle.stat();
    const hash = createHash("sha256").update(`${size}:`);
    for (const from of new Set([0, Math.max(0, Math.floor(size / 2) - SAMPLE / 2), Math.max(0, size - SAMPLE)])) {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(SAMPLE), 0, SAMPLE, from);
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}
