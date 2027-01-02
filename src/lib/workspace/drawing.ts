/** Pictures for Claude: one large, or several side by side with their names. */
import sharp from "sharp";
import { picture, type Block } from "@/lib/claude-session/tool";
import { sheetOf } from "@/lib/video/motion/document";

/** The longest side of one picture: what the model sees without it being made smaller. */
const LARGE = 1_400;

export async function one(bytes: Buffer): Promise<Block> {
  return picture(await sharp(bytes).rotate().resize(LARGE, LARGE, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 88 }).toBuffer());
}

const plain = (label: string): string => label.replace(/[<>&]/g, " ");

/** One picture as it is, and several on one sheet, each as large as there is room. */
export async function shown(pictures: ReadonlyArray<{ label: string; bytes: Buffer }>): Promise<Block[]> {
  if (pictures.length === 0) return [];
  if (pictures.length === 1) return [await one(pictures[0].bytes)];
  const { width: w = 1, height: h = 1 } = await sharp(pictures[0].bytes).metadata();
  const columns = Math.min(pictures.length, w > h ? (pictures.length > 6 ? 4 : 2) : pictures.length > 8 ? 5 : 4);
  const width = Math.floor((LARGE * 1.15) / columns);
  const height = Math.round((width * h) / w);
  const cells = await Promise.all(pictures.map(async ({ label, bytes }) => ({ label: plain(label), picture: await sharp(bytes).resize(width, height, { fit: "contain", background: "#ffffff" }).flatten({ background: "#ffffff" }).png().toBuffer() })));
  return [picture(await sheetOf(cells, { columns, width, height }).flatten({ background: "#ffffff" }).jpeg({ quality: 88 }).toBuffer())];
}
