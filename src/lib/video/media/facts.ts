/**
 * What a media file is, read with ffprobe and parsed strictly. ffprobe's JSON
 * describes whatever file a person pointed at, so it is treated as untrusted
 * input: only a known shape is accepted, numbers are bounded, and anything
 * that is not clearly video, audio or a still image is refused.
 *
 * A still image's orientation (EXIF Orientation in JPEG and PNG) is not in
 * the stream's data: FFmpeg's decoder attaches it to the decoded frame as a
 * display matrix, and FFmpeg's autorotation turns the picture upright from
 * it. So for images the first decoded frame is probed as well
 * (`parseImageOrientation`), and its quarter turn becomes `rotation`; the
 * export, the image proxy and the placement then all see the same upright
 * size. Mirrored orientations (EXIF 2, 4, 5 and 7) are refused, since
 * `rotation` cannot describe them.
 *
 * An FFmpeg whose PNG decoder has no eXIf support (8.0, which Ubuntu 26.04
 * packages, has none; 9 has it) neither reads a PNG's orientation nor turns
 * the picture, so the image would be placed sideways everywhere. Where
 * ffprobe reports no orientation for a PNG, its eXIf chunk is therefore read
 * here (`pngExifOrientation`), and a PNG that asks for any orientation but
 * upright is refused rather than placed as stored (#142).
 */
import { open } from "node:fs/promises";

import type { MediaKind } from "@/types/production";
import { ffmpegDecodesSound, fileUrl, runTool, ToolError } from "./tools";

export type DynamicRange = "sdr" | "hlg" | "pq";

export interface VideoFacts {
  codec: string;
  /** Coded size, before rotation. */
  width: number;
  height: number;
  /**
   * Clockwise rotation a player applies: 0, 90, 180 or 270. For video, from
   * the stream's display matrix; for a still image, from its decoded first
   * frame's (EXIF orientation).
   */
  rotation: 0 | 90 | 180 | 270;
  /** Frame rate as a rational, from the stream's nominal rate. */
  frameRate: { num: number; den: number } | null;
  /** The average rate differs from the nominal rate by more than 1 %. */
  variableFrameRate: boolean;
  pixelFormat: string | null;
  bitDepth: number | null;
  color: { primaries: string | null; transfer: string | null; matrix: string | null; range: string | null };
  dynamicRange: DynamicRange;
}

export interface AudioFacts {
  /** Which of the file's audio streams this is, from 0; absent in a record from before #544, which holds the first one's facts. */
  track?: number;
  codec: string;
  sampleRate: number;
  channels: number;
}

export interface MediaFacts {
  kind: MediaKind;
  container: string;
  /** Whole microseconds, rounded down; absent for still images. */
  durationUs?: number;
  video?: VideoFacts;
  audio?: AudioFacts;
}

export class UnsupportedMedia extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedMedia";
  }
}

/** The film's sound as FFmpeg names a stream of one input, such as `a:0`: every reader of an original maps this one. */
export function soundStream(audio: Pick<AudioFacts, "track"> | undefined): string {
  return `a:${audio?.track ?? 0}`;
}

const MAX_DIMENSION = 16384;
const MAX_DURATION_US = 6 * 60 * 60 * 1_000_000;
const IMAGE_CODECS = new Set(["png", "mjpeg", "webp", "bmp", "tiff"]);

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 && v.length < 200 ? v : null);
const int = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : null;
};
const seconds = (v: unknown): number | null => {
  const n = typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

function rational(v: unknown): { num: number; den: number } | null {
  const m = typeof v === "string" ? /^(\d{1,9})\/(\d{1,9})$/.exec(v) : null;
  if (!m) return null;
  const num = Number(m[1]);
  const den = Number(m[2]);
  return num > 0 && den > 0 && num / den <= 1000 ? { num, den } : null;
}

function rotationOf(stream: Json): VideoFacts["rotation"] {
  let degrees = 0;
  const sideData = Array.isArray(stream.side_data_list) ? stream.side_data_list : [];
  for (const entry of sideData) {
    if (isObject(entry) && typeof entry.rotation === "number") degrees = entry.rotation;
  }
  const tags = isObject(stream.tags) ? stream.tags : {};
  if (degrees === 0 && typeof tags.rotate === "string" && /^-?\d+$/.test(tags.rotate)) degrees = Number(tags.rotate);
  // Display-matrix rotation is counter-clockwise; players turn the picture the other way.
  const clockwise = (((-degrees % 360) + 360) % 360) as number;
  return clockwise === 90 || clockwise === 180 || clockwise === 270 ? clockwise : 0;
}

function dynamicRange(transfer: string | null): DynamicRange {
  if (transfer === "arib-std-b67") return "hlg";
  if (transfer === "smpte2084") return "pq";
  return "sdr";
}

/** Parses ffprobe's `-show_format -show_streams` JSON. Exported for tests. */
export function parseProbe(text: string): MediaFacts {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new UnsupportedMedia("the file could not be read as media");
  }
  if (!isObject(parsed) || !isObject(parsed.format) || !Array.isArray(parsed.streams)) {
    throw new UnsupportedMedia("the file could not be read as media");
  }
  const format = parsed.format;
  const container = str(format.format_name);
  if (!container) throw new UnsupportedMedia("the file has no recognised container");
  const streams = parsed.streams.filter(isObject);

  const pictures = streams.filter((s) => s.codec_type === "video");
  const isCoverArt = (s: Json) => isObject(s.disposition) && s.disposition.attached_pic === 1;
  const moving = pictures.filter((s) => !isCoverArt(s) && !IMAGE_CODECS.has(String(s.codec_name)));
  const still = pictures.find((s) => !isCoverArt(s) && IMAGE_CODECS.has(String(s.codec_name)));
  const sounds = streams.filter((s) => s.codec_type === "audio");

  const durationSeconds = seconds(format.duration);
  const durationUs = durationSeconds === null ? null : Math.floor(durationSeconds * 1_000_000);
  if (durationUs !== null && durationUs > MAX_DURATION_US) throw new UnsupportedMedia("the media is longer than six hours");

  const audio = filmSound(sounds);

  if (moving.length > 0) {
    const video = videoFacts(moving[0]);
    if (!durationUs) throw new UnsupportedMedia("the video has no duration");
    return { kind: "video", container, durationUs, video, ...(audio ? { audio } : {}) };
  }
  if (still && sounds.length === 0 && /(^|,)(image2|png_pipe|jpeg_pipe|webp_pipe|bmp_pipe|tiff_pipe)(,|$)/.test(container)) {
    return { kind: "image", container, video: videoFacts(still) };
  }
  if (audio) {
    if (!durationUs) throw new UnsupportedMedia("the audio has no duration");
    return { kind: "audio", container, durationUs, audio };
  }
  throw new UnsupportedMedia("the file has no video, audio or image stream");
}

function videoFacts(stream: Json): VideoFacts {
  const codec = str(stream.codec_name);
  const width = int(stream.width);
  const height = int(stream.height);
  if (!codec || !width || !height || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new UnsupportedMedia("the picture size is missing or too large");
  }
  const nominal = rational(stream.r_frame_rate);
  const average = rational(stream.avg_frame_rate);
  const variableFrameRate = !!(nominal && average && Math.abs(nominal.num / nominal.den - average.num / average.den) / (nominal.num / nominal.den) > 0.01);
  const transfer = str(stream.color_transfer);
  return {
    codec,
    width,
    height,
    rotation: rotationOf(stream),
    frameRate: nominal,
    variableFrameRate,
    pixelFormat: str(stream.pix_fmt),
    bitDepth: int(stream.bits_per_raw_sample),
    color: { primaries: str(stream.color_primaries), transfer, matrix: str(stream.color_space), range: str(stream.color_range) },
    dynamicRange: dynamicRange(transfer),
  };
}

function audioFacts(stream: Json): AudioFacts | undefined {
  const codec = str(stream.codec_name);
  const sampleRate = int(stream.sample_rate);
  const channels = int(stream.channels);
  if (!codec || !sampleRate || !channels || sampleRate > 768000 || channels > 64) return undefined;
  return { codec, sampleRate, channels };
}

/** A title that names a commentary or an audio description, in the languages films are commonly sold in. */
const ASIDE_TITLE = /[ck]omm?ent|audio.?des[ck]ri|descripti(ve|on)|described|\bDVS\b/i;

/**
 * The film's own sound among a file's audio streams (#544), since a file can
 * hold a commentary first. Each rule only narrows what the one before it left:
 * one the installed FFmpeg can decode; not a track marked or titled as a commentary or an audio description; the
 * language of the track the file would play by itself (its default, else its
 * first), an unnamed language being one of its own; the most channels; the
 * default; the first.
 */
function filmSound(streams: Json[]): AudioFacts | undefined {
  const flagged = (s: Json, ...names: string[]) => names.some((name) => isObject(s.disposition) && s.disposition[name] === 1);
  const tag = (s: Json, name: string) => (isObject(s.tags) ? str(s.tags[name]) : null);
  const language = (s: Json) => tag(s, "language")?.toLowerCase() ?? "und";
  const aside = (s: Json) => flagged(s, "comment", "visual_impaired", "descriptions") || ["title", "name", "handler_name"].some((name) => ASIDE_TITLE.test(tag(s, name) ?? ""));
  const played = streams.find((s) => flagged(s, "default")) ?? streams[0];

  let left = streams.flatMap((stream, track) => {
    const facts = audioFacts(stream);
    return facts ? [{ stream, facts: { track, ...facts } }] : [];
  });
  const prefer = (test: (t: (typeof left)[number]) => boolean) => {
    const kept = left.filter(test);
    if (kept.length > 0) left = kept;
  };
  if (left.length > 1) prefer((t) => ffmpegDecodesSound(t.facts.codec));
  prefer((t) => !aside(t.stream));
  prefer((t) => language(t.stream) === language(played));
  const channels = Math.max(...left.map((t) => t.facts.channels));
  prefer((t) => t.facts.channels === channels);
  prefer((t) => flagged(t.stream, "default"));
  return left[0]?.facts;
}

const QUARTER_TURN = 1 << 16;

/** The nine 16.16 and 2.30 fixed-point entries of ffprobe's printed display matrix, or null when it is not in that form. */
function matrixEntries(printed: unknown): number[] | null {
  if (typeof printed !== "string" || printed.length > 400) return null;
  const rows = printed.split("\n").filter((line) => line.trim() !== "");
  if (rows.length !== 3) return null;
  const entries: number[] = [];
  for (const row of rows) {
    const m = /^[0-9a-f]{8}:\s+(-?\d{1,10})\s+(-?\d{1,10})\s+(-?\d{1,10})$/.exec(row.trim());
    if (!m) return null;
    entries.push(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  return entries;
}

/**
 * The clockwise quarter turn a still image's decoded frame asks for, from
 * ffprobe's `-show_frames` JSON of its first frame; null when the frame has
 * no display matrix (no orientation, or an FFmpeg that does not read it,
 * which then also does not turn the picture). Exported for tests.
 *
 * The matrix is read rather than ffprobe's `rotation`, which reports a
 * mirrored orientation as a rotation (EXIF 2 as 180, 5 as 90). Only the four
 * unscaled quarter turns are accepted; a mirror (negative determinant) or any
 * other matrix is refused, because `rotation` cannot describe it and a wrong
 * upright size would distort the export.
 */
export function parseImageOrientation(text: string): VideoFacts["rotation"] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new UnsupportedMedia("the image could not be decoded");
  }
  const frames = isObject(parsed) && Array.isArray(parsed.frames) ? parsed.frames.filter(isObject) : [];
  if (frames.length === 0) throw new UnsupportedMedia("the image could not be decoded");
  const sideData = Array.isArray(frames[0].side_data_list) ? frames[0].side_data_list.filter(isObject) : [];
  const display = sideData.filter((entry) => "displaymatrix" in entry);
  if (display.length === 0) return null;
  if (display.length > 1) throw new UnsupportedMedia("the image has more than one orientation");
  const m = matrixEntries(display[0].displaymatrix);
  if (!m) throw new UnsupportedMedia("the image's orientation could not be read");
  // The 2x2 part [a b; c d], applied to a row vector (x, y) as FFmpeg's display matrix is.
  const [a, b, , c, d] = m;
  const unit = (v: number) => v === 0 || Math.abs(v) === QUARTER_TURN;
  const quarter = [a, b, c, d].every(unit) && (a === 0) === (d === 0) && (b === 0) === (c === 0) && (a === 0) !== (b === 0);
  if (!quarter) throw new UnsupportedMedia("the image's orientation is not a quarter turn");
  if (a * d - b * c < 0) throw new UnsupportedMedia("mirrored images (EXIF orientation 2, 4, 5 or 7) are not supported");
  if (a > 0) return 0;
  if (a < 0) return 180;
  // A clockwise quarter turn on screen is [0 1; -1 0] here (EXIF 6), the other way [0 -1; 1 0] (EXIF 8).
  return b > 0 ? 90 : 270;
}

/** How much of a PNG's start is read for its eXIf chunk, which the format places before the image data. */
export const PNG_HEAD_BYTES = 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EXIF_ORIENTATION_TAG = 0x0112;
const TIFF_SHORT = 3;

/** The Orientation tag (1 to 8) of a TIFF-structured EXIF block's first directory; null when it has none or cannot be read. */
function tiffOrientation(tiff: Buffer): number | null {
  if (tiff.length < 8) return null;
  const order = tiff.toString("latin1", 0, 2);
  if (order !== "II" && order !== "MM") return null;
  const little = order === "II";
  const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at: number) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  if (u16(2) !== 42) return null;
  const directory = u32(4);
  if (directory > tiff.length - 2) return null;
  const entries = u16(directory);
  for (let i = 0; i < entries; i++) {
    const entry = directory + 2 + i * 12;
    if (entry > tiff.length - 12) return null;
    if (u16(entry) !== EXIF_ORIENTATION_TAG) continue;
    if (u16(entry + 2) !== TIFF_SHORT || u32(entry + 4) !== 1) return null;
    const value = u16(entry + 8);
    return value >= 1 && value <= 8 ? value : null;
  }
  return null;
}

/**
 * The EXIF Orientation of a PNG's eXIf chunk, read from the file's first
 * bytes; null when the bytes are not a PNG, have no eXIf chunk before the
 * image data, or it cannot be read. Bounded and never trusted: it only
 * decides whether a PNG is refused. Exported for tests.
 */
export function pngExifOrientation(head: Buffer): number | null {
  if (head.length < PNG_SIGNATURE.length || !head.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return null;
  let at = PNG_SIGNATURE.length;
  while (at <= head.length - 8) {
    const length = head.readUInt32BE(at);
    const type = head.toString("latin1", at + 4, at + 8);
    const data = at + 8;
    if (type === "IDAT" || type === "IEND" || length > head.length - data) return null;
    if (type === "eXIf") return tiffOrientation(head.subarray(data, data + length));
    at = data + length + 4;
  }
  return null;
}

/**
 * A still image's clockwise quarter turn: from the decoded frame's display
 * matrix (`parseImageOrientation`), or, for a PNG whose frame has none, null
 * when its eXIf chunk asks for nothing but upright. A PNG that asks for
 * another orientation the FFmpeg did not read is refused. Exported for tests.
 */
export function stillRotation(frameJson: string, pngHead: Buffer | null): VideoFacts["rotation"] | null {
  const rotation = parseImageOrientation(frameJson);
  if (rotation !== null || pngHead === null) return rotation;
  const orientation = pngExifOrientation(pngHead);
  if (orientation === null || orientation === 1) return null;
  throw new UnsupportedMedia("this FFmpeg does not read a PNG's EXIF orientation (FFmpeg 9 does), so the image would be placed sideways: save it upright or update FFmpeg");
}

async function readHead(file: string, bytes: number): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const head = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(head, 0, bytes, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Probes a file. Rejects with UnsupportedMedia for anything that is not usable media. */
export async function probeFile(file: string, signal?: AbortSignal): Promise<MediaFacts> {
  try {
    const { stdout } = await runTool("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", fileUrl(file)], {
      timeoutMs: 30_000,
      maxStdout: 4 * 1024 * 1024,
      signal,
    });
    const facts = parseProbe(stdout);
    if (facts.kind !== "image" || !facts.video) return facts;
    // The orientation is only on the decoded frame, so the first one is decoded.
    const frame = await runTool("ffprobe", ["-v", "error", "-print_format", "json", "-select_streams", "v:0", "-read_intervals", "%+#1", "-show_frames", fileUrl(file)], {
      timeoutMs: 30_000,
      maxStdout: 256 * 1024,
      signal,
    });
    const png = facts.video.codec === "png" || facts.video.codec === "apng";
    const rotation = stillRotation(frame.stdout, png ? await readHead(file, PNG_HEAD_BYTES) : null);
    return rotation === null ? facts : { ...facts, video: { ...facts.video, rotation } };
  } catch (error) {
    if (error instanceof ToolError && error.reason === "failed") throw new UnsupportedMedia("the file could not be read as media");
    throw error;
  }
}
