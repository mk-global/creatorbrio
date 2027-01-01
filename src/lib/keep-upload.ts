/** Keeps a picture as an upload: upright, in sRGB, without what else its file held, and named so that slides can show it. */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { imageTypeOf } from "@/lib/upload-files";
import { generateId } from "@/lib/utils";

/** The longest side an upload from the page keeps: what a slide is wide. */
const USUAL = 1080;

export async function keepUploadedImage(bytes: Buffer, longest = USUAL): Promise<{ id: string; url: string; width: number; height: number }> {
  // By its own bytes, before anything is decoded: a small drawing in markup (SVG) can keep the computer busy for minutes.
  if (!imageTypeOf(bytes)) throw new Error("not_a_picture");
  // Stood upright from its EXIF orientation before EXIF is stripped: a phone portrait is often stored sideways with a rotation tag.
  const { data, info } = await sharp(bytes).rotate().resize(longest, longest, { fit: "inside", withoutEnlargement: true }).toColorspace("srgb").png().toBuffer({ resolveWithObject: true });
  const id = generateId();
  const folder = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "public/uploads");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(/*turbopackIgnore: true*/ folder, `${id}.png`), data);
  return { id, url: `/uploads/${id}.png`, width: info.width, height: info.height };
}
