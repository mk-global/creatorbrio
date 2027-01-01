/**
 * Pictures on this computer (#609): the ones in a folder, and what a video file
 * has to show for itself. A cover stored with a video is told from a frame of
 * it, and neither is ever called its thumbnail.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import { fileUrl, runTool } from "@/lib/video/media/tools";
import { apart } from "./alike";
import { kindOf, lookOf } from "./look";

const PICTURE = /\.(jpe?g|png|webp|avif|gif|tiff?)$/i;
/**
 * What is opened, told by the picture itself: never SVG or anything else under
 * such a name, since a small drawing in markup can keep the computer busy for
 * minutes. What is uploaded is what the page offers: no TIFF.
 */
const UPLOADED = ["jpeg", "png", "webp", "avif", "gif"];
const READ = [...UPLOADED, "tiff"];
const MAX_BYTES = 40 * 1024 * 1024;
/** How many levels of folders are read, the chosen one included. */
const DEEP = 5;
const FRAMES = 3;
const LOOKED_AT = 12;

export class LocalFailure extends Error {
  constructor(readonly code: "not_found" | "not_a_folder" | "inside_data_directory" | "no_pictures" | "not_a_picture" | "unreadable", message: string) {
    super(message);
  }
}

/** The pictures in a folder and the folders in it, by name; at most `limit`, how many more there are, and how many folders lie too deep to be read. */
export async function picturesIn(folder: string, limit: number): Promise<{ paths: string[]; more: number; tooDeep: number }> {
  if (!path.isAbsolute(folder) || folder.includes("\0")) throw new LocalFailure("not_found", "Choose a folder on this computer.");
  const real = await realpath(/*turbopackIgnore: true*/ folder).catch(() => null);
  if (!real) throw new LocalFailure("not_found", "There is no folder at that place any more. Choose it again.");
  if (!(await stat(/*turbopackIgnore: true*/ real)).isDirectory()) throw new LocalFailure("not_a_folder", "Choose a folder, not a file.");
  const own = await realpath(path.join(/*turbopackIgnore: true*/ process.cwd(), "data")).catch(() => null);
  const inside = (p: string) => own !== null && (p === own || p.startsWith(`${own}${path.sep}`));
  if (inside(real)) throw new LocalFailure("inside_data_directory", "Files inside CreatorBrio's own data folder cannot be studied.");
  const paths: string[] = [];
  let tooDeep = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (inside(dir)) return;
    const entries = (await readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true }).catch(() => [])).filter((e) => !e.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
    // Links are not followed: they could lead anywhere, or round in a circle.
    for (const e of entries) if (e.isFile() && PICTURE.test(e.name)) paths.push(path.join(/*turbopackIgnore: true*/ dir, e.name));
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (depth < DEEP) await walk(path.join(/*turbopackIgnore: true*/ dir, e.name), depth + 1);
      else tooDeep++;
    }
  };
  await walk(real, 1);
  if (paths.length === 0) throw new LocalFailure("no_pictures", tooDeep > 0 ? `There are no pictures in the first ${DEEP} levels of this folder. Choose a folder further in.` : "There are no pictures in this folder.");
  return { paths: paths.slice(0, limit), more: Math.max(0, paths.length - limit), tooDeep };
}

/** Refuses anything that is not a picture that can be opened. */
export async function checkPicture(bytes: Buffer, only: readonly string[] = READ): Promise<Buffer> {
  if (!only.includes((await kindOf(bytes)) ?? "")) throw new LocalFailure("not_a_picture", "It is not a JPEG, PNG, WebP, AVIF or GIF picture.");
  const { width = 0, height = 0 } = await sharp(bytes, { limitInputPixels: 100_000_000 }).metadata().catch(() => ({ width: 0, height: 0 }));
  if (width < 64 || height < 36) throw new LocalFailure("not_a_picture", "It is not a picture that can be read, or it is too small.");
  return bytes;
}

/** A picture sent from the page. */
export const checkUpload = (bytes: Buffer): Promise<Buffer> => checkPicture(bytes, UPLOADED);

export async function readPicture(file: string): Promise<Buffer> {
  const { size } = await stat(/*turbopackIgnore: true*/ file).catch(() => ({ size: -1 }));
  if (size < 0) throw new LocalFailure("not_found", "The file is not there any more.");
  if (size > MAX_BYTES) throw new LocalFailure("not_a_picture", "It is larger than 40 MB.");
  return checkPicture(await readFile(/*turbopackIgnore: true*/ file));
}

async function pictureFrom(args: string[], signal: AbortSignal): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  try {
    await runTool("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", ...args, "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1"], { timeoutMs: 60_000, signal, maxStdout: 80 * 1024 * 1024, onStdout: (c) => void chunks.push(c) });
    return await checkPicture(Buffer.concat(chunks));
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

/** The cover a video was stored with, beside it under its own name or inside it; or else a few of its frames that say most by themselves. */
export async function videoPictures(file: string, durationUs: number, signal: AbortSignal): Promise<{ kind: "cover" | "frame"; pictures: Buffer[] }> {
  const stem = file.slice(0, file.length - path.extname(file).length);
  for (const ending of [".jpg", ".jpeg", ".png", ".webp"]) {
    const beside = await readPicture(`${stem}${ending}`).catch(() => null);
    if (beside) return { kind: "cover", pictures: [beside] };
  }
  // Every picture stream that is not the video itself.
  const inside = await pictureFrom(["-i", fileUrl(file), "-map", "0:v", "-map", "-0:V"], signal);
  if (inside) return { kind: "cover", pictures: [inside] };
  const frames: { picture: Buffer; worth: number; look: Awaited<ReturnType<typeof lookOf>> }[] = [];
  for (let i = 0; i < LOOKED_AT; i++) {
    const at = (durationUs / 1e6) * (0.06 + (0.88 * i) / (LOOKED_AT - 1));
    const picture = await pictureFrom(["-ss", at.toFixed(3), "-i", fileUrl(file), "-map", "0:V:0", "-vf", "scale=w='min(1280,iw)':h=-2"], signal);
    if (!picture) continue;
    const look = await lookOf(picture);
    // Black, white or empty.
    if (look.contrast < 12 || look.brightness < 8 || look.brightness > 94) continue;
    frames.push({ picture, look, worth: look.contrast + look.colourfulness });
  }
  const chosen: typeof frames = [];
  for (const f of frames.sort((a, b) => b.worth - a.worth)) if (chosen.length < FRAMES && chosen.every((c) => apart(c.look, f.look) > 18)) chosen.push(f);
  return { kind: "frame", pictures: chosen.map((c) => c.picture) };
}
