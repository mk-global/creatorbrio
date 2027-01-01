/**
 * The pictures a thumbnail is made from (#614): what the person gives, moments
 * of a video, cut-outs of both and pictures the local image service draws. All
 * work here is done on this computer. A picture of a real person is cropped,
 * cut out and coloured, and never drawn again.
 */
import { stat } from "node:fs/promises";
import sharp from "sharp";

import { fileUrl, runTool } from "@/lib/video/media/tools";
import type { MediaFacts } from "@/lib/video/media/facts";
import { sheetOf } from "@/lib/video/motion/document";
import { momentInput, stretchInput } from "@/lib/video/render/ffmpeg-graph";
import { displaySize } from "@/lib/video/render/placement";
import { cutOut, see, VisionFailure } from "@/lib/vision/vision";
import { apart } from "../alike";
import { kindOf, lookOf } from "../look";
import type { Asset, Part } from "./project";
import { keepBytes, readBytes } from "./store";

/** The longest side a picture is kept at: enough for a thumbnail of 3840 by 2160. */
const LONGEST = 3_840;
const MAX_PIXELS = 120_000_000;

export class PictureFailure extends Error {
  constructor(readonly code: "not_a_picture" | "video_unreadable" | "video_changed" | "no_subject" | "cannot_cut", message: string) {
    super(message);
  }
}

/** Keeps a picture upright, in sRGB, without its metadata, and looks for faces in it. */
export async function keepAsset(bytes: Buffer, about: Pick<Asset, "kind" | "name" | "from">, signal?: AbortSignal): Promise<Asset> {
  let kept: { bytes: Buffer; type: "image/jpeg" | "image/png" };
  let size: { width: number; height: number };
  // Told by the picture itself, before anything is decoded: a small drawing in markup (SVG) can keep the computer busy for minutes.
  if (!["jpeg", "png", "webp"].includes((await kindOf(bytes)) ?? "")) throw new PictureFailure("not_a_picture", "This is not a JPEG, PNG or WebP picture.");
  try {
    const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "error" }).rotate().resize(LONGEST, LONGEST, { fit: "inside", withoutEnlargement: true }).toColourspace("srgb");
    const see_through = (await sharp(bytes).metadata()).hasAlpha && !(await sharp(bytes).stats()).isOpaque;
    const { data, info } = await (see_through ? image.png({ compressionLevel: 9 }) : image.flatten({ background: "#ffffff" }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" })).toBuffer({ resolveWithObject: true });
    kept = { bytes: data, type: see_through ? "image/png" : "image/jpeg" };
    size = { width: info.width, height: info.height };
  } catch {
    throw new PictureFailure("not_a_picture", "This is not a picture that can be read.");
  }
  if (size.width < 32 || size.height < 32) throw new PictureFailure("not_a_picture", "This picture is too small to use.");
  const [seen] = await see([kept.bytes], signal).catch(() => [null]);
  return { id: await keepBytes(kept), ...about, ...size, faces: seen?.faces ?? [], addedAt: new Date().toISOString() };
}

/** A part of a picture, or its subject without the background, as a picture of its own. */
export async function takeFrom(asset: Asset, { part, cut }: { part?: Part; cut?: boolean }, signal?: AbortSignal): Promise<Asset> {
  let { bytes } = await readBytes(asset.id);
  let { width, height } = asset;
  if (part) {
    const left = Math.max(0, Math.min(width - 32, Math.round((part[0] / 100) * width)));
    const top = Math.max(0, Math.min(height - 32, Math.round((part[1] / 100) * height)));
    [width, height] = [Math.max(32, Math.min(width - left, Math.round((part[2] / 100) * width))), Math.max(32, Math.min(height - top, Math.round((part[3] / 100) * height)))];
    bytes = await sharp(bytes).extract({ left, top, width, height }).png().toBuffer();
  }
  if (cut) {
    // A subject of a few hundred pixels is cut out more finely when it is first made larger.
    const grown = Math.max(width, height) < 1_400 ? await sharp(bytes).resize({ width: width * 2, kernel: "lanczos3" }).png().toBuffer() : bytes;
    const made = await cutOut(grown, signal).catch((error: unknown) => {
      if (!(error instanceof VisionFailure) || error.code === "stopped") throw error;
      throw new PictureFailure(error.code === "no_subject" ? "no_subject" : "cannot_cut", error.message);
    });
    // Nearly everything or nearly nothing is no subject in front of a background.
    if (made.share > 92 || made.share < 1.5) throw new PictureFailure("no_subject", "Nothing in this picture stands clearly in front of its background.");
    const { width: w = 0, height: h = 0 } = await sharp(made.png).metadata();
    const [x, y, bw, bh] = made.box;
    const left = Math.max(0, Math.floor((x / 100) * w) - 2);
    const top = Math.max(0, Math.floor((y / 100) * h) - 2);
    bytes = await sharp(made.png).extract({ left, top, width: Math.min(w - left, Math.ceil((bw / 100) * w) + 4), height: Math.min(h - top, Math.ceil((bh / 100) * h) + 4) }).png().toBuffer();
  }
  return keepAsset(bytes, { kind: cut ? "cut" : asset.kind, name: asset.name, from: { ...asset.from, asset: asset.id, ...(part ? { part } : {}) } }, signal);
}

/* ------------------------------- video ------------------------------- */

export interface Film {
  path: string;
  name: string;
  durationUs: number;
  video: NonNullable<MediaFacts["video"]>;
  /** The same moment from the footage it was cut from, without captions or graphics; null where that is away. */
  clean?: (atUs: number, signal: AbortSignal) => Promise<{ bytes: Buffer; mediaId: string; frameUs: number } | null>;
}

const SMALL = { width: 480, height: 270 };
/** The most moments looked at on this computer, and the most a model is shown. */
const SAMPLED = 150;
const OFFERED = 40;
const PER_SHEET = 20;
const unreadable = () => new PictureFailure("video_unreadable", "This video could not be read. Its drive may be away, or it is damaged.");
const sourceOf = (film: Film) => ({ dynamicRange: film.video.dynamicRange, rotation: film.video.rotation, display: displaySize(film.video) });
const RGB = "out_color_matrix=bt709:out_range=tv,format=yuv444p,scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24";

export interface Moment {
  n: number;
  atUs: number;
}

/**
 * The moments of a video worth choosing from, in its order, and sheets of them
 * for a model: read once from end to end at a small size, without those that
 * are black, blurred or like another. Those with a face come first.
 */
export async function momentsOf(film: Film, signal: AbortSignal): Promise<{ moments: Moment[]; sheets: Buffer[] }> {
  await there(film);
  const step = Math.max(1, film.durationUs / 1e6 / SAMPLED);
  const bytes = SMALL.width * SMALL.height * 3;
  const pictures: Buffer[] = [];
  let held = Buffer.alloc(0);
  const { options, steps } = stretchInput(sourceOf(film), 0, 1 / step);
  await runTool(
    "ffmpeg",
    ["-nostdin", "-hide_banner", "-v", "error", ...options, "-i", fileUrl(film.path), "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", [...steps, `scale=w=${SMALL.width}:h=${SMALL.height}:force_original_aspect_ratio=decrease:flags=area:${RGB}`, `pad=${SMALL.width}:${SMALL.height}:-1:-1`].join(","), "-frames:v", String(SAMPLED), "-f", "rawvideo", "pipe:1"],
    {
      timeoutMs: 15 * 60_000,
      signal,
      maxStdout: bytes * (SAMPLED + 1),
      onStdout: (chunk) => {
        held = Buffer.concat([held, chunk]);
        for (; held.length >= bytes; held = held.subarray(bytes)) pictures.push(Buffer.from(held.subarray(0, bytes)));
      },
    }
  ).catch((error: unknown) => Promise.reject(signal.aborted ? error : unreadable()));
  const raw = { raw: { ...SMALL, channels: 3 as const } };
  const looked = await Promise.all(
    pictures.map(async (picture, i) => {
      const jpeg = await sharp(picture, raw).jpeg({ quality: 85 }).toBuffer();
      return { atUs: Math.round(i * step * 1e6), jpeg, look: await lookOf(jpeg), sharp: sharpness(picture) };
    })
  );
  const usable = looked.filter(({ look }) => look.contrast >= 10 && look.brightness >= 6 && look.brightness <= 95);
  const seen = await see(usable.map((u) => u.jpeg), signal).catch(() => usable.map(() => null));
  const middle = [...usable].sort((a, b) => a.sharp - b.sharp)[Math.floor(usable.length / 2)]?.sharp || 1;
  const worth = usable.map((u, i) => {
    const largest = Math.max(0, ...(seen[i]?.faces ?? []).map((f) => f[3]));
    return { ...u, worth: Math.min(2, u.sharp / middle) + Math.min(1.5, largest / 25) + u.look.contrast / 60 };
  });
  const chosen: typeof worth = [];
  // Unlike ones first; if that leaves too few, those a little less unlike.
  for (const far of [16, 9]) for (const w of [...worth].sort((a, b) => b.worth - a.worth)) if (chosen.length < OFFERED && !chosen.includes(w) && chosen.every((c) => apart(c.look, w.look) > far)) chosen.push(w);
  chosen.sort((a, b) => a.atUs - b.atUs);
  const sheets: Buffer[] = [];
  for (let from = 0; from < chosen.length; from += PER_SHEET)
    sheets.push(
      await sheetOf(await Promise.all(chosen.slice(from, from + PER_SHEET).map(async (c, i) => ({ label: `F${from + i + 1}   ${clock(c.atUs)}`, picture: await sharp(c.jpeg).resize(384, 216).toBuffer() }))), { columns: 5, width: 384, height: 216 })
        .jpeg({ quality: 82 })
        .toBuffer()
    );
  return { moments: chosen.map((c, i) => ({ n: i + 1, atUs: c.atUs })), sheets };
}

export const clock = (us: number): string => {
  const s = Math.floor(us / 1e6);
  return `${s >= 3_600 ? `${Math.floor(s / 3_600)}:${String(Math.floor((s % 3_600) / 60)).padStart(2, "0")}` : Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** How much fine detail a picture has: the spread of what is left when its neighbours are taken from each point. */
function sharpness(rgb: Buffer): number {
  const { width, height } = SMALL;
  let sum = 0;
  let squares = 0;
  let count = 0;
  for (let y = 2; y < height - 2; y += 2)
    for (let x = 2; x < width - 2; x += 2) {
      const g = (dx: number, dy: number) => rgb[((y + dy) * width + x + dx) * 3 + 1];
      const d = 4 * g(0, 0) - g(1, 0) - g(-1, 0) - g(0, 1) - g(0, -1);
      sum += d;
      squares += d * d;
      count++;
    }
  return squares / count - (sum / count) ** 2;
}

const there = async (film: Film): Promise<void> => {
  if (!(await stat(/*turbopackIgnore: true*/ film.path).catch(() => null))?.isFile()) throw unreadable();
};

/** A moment of a video as large as it is there. */
export async function momentAt(film: Film, atUs: number, signal: AbortSignal): Promise<Asset> {
  const clean = await film.clean?.(atUs, signal).catch(() => null);
  if (clean) return keepAsset(clean.bytes, { kind: "film", name: `${film.name}, ${clock(atUs)}`, from: { video: film.name, atUs, mediaId: clean.mediaId } }, signal);
  await there(film);
  const chunks: Buffer[] = [];
  const { options, steps } = momentInput(sourceOf(film), atUs, 30);
  await runTool("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", ...options, "-i", fileUrl(film.path), "-map", "0:v:0", "-an", "-vf", [...steps, `scale=${RGB}`].join(","), "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1"], { timeoutMs: 60_000, signal, maxStdout: 120 * 1024 * 1024, onStdout: (c) => void chunks.push(c) }).catch((error: unknown) => Promise.reject(signal.aborted ? error : unreadable()));
  return keepAsset(Buffer.concat(chunks), { kind: "film", name: `${film.name}, ${clock(atUs)}`, from: { video: film.name, atUs } }, signal);
}
