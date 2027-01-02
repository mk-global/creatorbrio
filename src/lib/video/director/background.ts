/** The picture behind a part that shows no film: the brand's own two colours, or the ground its motion graphics are drawn on. */
import { randomUUID } from "node:crypto";
import { writeFile, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { Production } from "@/types/production";
import { digest } from "@/lib/video/narration/fingerprint";
import { brandStyle, contrast } from "@/lib/video/motion/brand";
import type { BrandConfig } from "@/types/brand";

export const BACKGROUND_GENERATOR = { generator: "creatorbrio.brand-background", generatorVersion: "1" } as const;

const HEX = /^#[0-9a-fA-F]{6}$/;

const FALLBACK = { primary: "#1a1a2e", secondary: "#16213e" };

export interface BackgroundInput {
  canvas: { width: number; height: number };
  colors: { primary: string; secondary: string };
}

/** The least contrast of the captions' white with the ground they are read on. */
const READS_WHITE = 7;

/**
 * The background's colours in a video whose pictures are motion graphics (#615): the ground those are drawn on in the
 * brand's look, so that the video does not change design each time one ends. The brand's own two colours where that
 * ground is too light for the captions.
 */
export function groundOf(brand: Pick<BrandConfig, "colors" | "fonts">): { primary: string; secondary: string } {
  const { background, surface } = brandStyle(brand).palette;
  return Math.min(contrast(background, "#ffffff"), contrast(surface, "#ffffff")) >= READS_WHITE ? { primary: background, secondary: surface } : brand.colors;
}

/** The background's input, with colours a person typed reduced to safe hex values. */
export function backgroundInput(doc: Production, colors: { primary?: string; secondary?: string } | null): BackgroundInput {
  const primary = colors?.primary && HEX.test(colors.primary) ? colors.primary.toLowerCase() : FALLBACK.primary;
  const secondary = colors?.secondary && HEX.test(colors.secondary) ? colors.secondary.toLowerCase() : FALLBACK.secondary;
  return { canvas: { width: doc.format.width, height: doc.format.height }, colors: { primary, secondary } };
}

/**
 * Writes the background PNG into `generatedDir` and returns its path and the
 * generator's input digest. A diagonal gradient between the brand's primary
 * and secondary colours: dark enough for white text, and nothing but the
 * brand's own material goes into it.
 */
export async function writeBackground(generatedDir: string, input: BackgroundInput): Promise<{ file: string; inputSha256: string }> {
  const inputSha256 = digest({ ...BACKGROUND_GENERATOR, ...input });
  const { width, height } = input.canvas;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${input.colors.primary}"/><stop offset="1" stop-color="${input.colors.secondary}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><rect width="100%" height="100%" fill="#000" fill-opacity="0.25"/></svg>`;
  await mkdir(generatedDir, { recursive: true });
  const file = path.join(/*turbopackIgnore: true*/ generatedDir, `brand-background-${inputSha256.slice(0, 16)}.png`);
  // A temporary name of its own: two productions with the same brand and canvas write the same file.
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer());
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
  return { file, inputSha256 };
}
