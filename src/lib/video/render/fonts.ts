/**
 * The overlay's bundled fonts. The overlay's own font (#144) is Inter, from the pinned
 * `@fontsource/inter` 5.3.0 package (SIL Open Font License 1.1), latin and
 * latin-ext subsets at weights 400, 700 and 800.
 *
 * The overlay document names it by a private family, so a system-installed
 * Inter (or any other font) can never stand in for it. The export browser is
 * served these bytes from memory at each face's `urlPath` on the overlay
 * origin; the preview document carries the same bytes as `data:` URLs. No
 * user-supplied font ever reaches the overlay.
 *
 * A motion graphic (#528) may use the other families of `MOTION_FONTS`, from
 * their own pinned `@fontsource` packages under the same licence and subsets.
 * They are read, and put in a document, only when a graphic of it uses them,
 * so a video without one has the document it always had.
 *
 * Characters outside latin and latin-ext (emoji, Arabic, Hebrew, CJK and so
 * on) are not in the bundle and are drawn by the browser's system fallback
 * fonts, so their pixels can differ between machines.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { MOTION_FONTS, type MotionFontId } from "@/lib/video/motion/fonts";
import type { FontAsset } from "./execute-types";
import { RenderFailure } from "./execute-types";

/** The private `font-family` name of the bundled font. */
export const OVERLAY_FONT_FAMILY = "CreatorBrio Inter";
/** The family as a CSS `font-family` value. There is deliberately no fallback family, so a font that failed to load is noticed. */
export const OVERLAY_FONT_CSS = `"${OVERLAY_FONT_FAMILY}"`;

export const FONT_PACKAGE = { name: "@fontsource/inter", version: "5.3.0" } as const;

/**
 * Each subset's `unicode-range`, exactly as `@fontsource/inter` 5.3.0 declares
 * it (its CSS and `unicode.json`). `bundledFonts()` checks the installed
 * package still says the same, so these can be emitted without reading it.
 */
const UNICODE_RANGES = {
  latin:
    "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
  "latin-ext":
    "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF",
} as const;

export const FONT_WEIGHTS = [400, 700, 800] as const;

export interface BundledFace {
  /** The private `font-family` name it is declared under. */
  family: string;
  /** Where the overlay document requests it, e.g. `/fonts/inter-latin-800-normal.woff2`. */
  urlPath: string;
  /** The file's name in the package's `files/` folder. */
  file: string;
  weight: number;
  /** Its ascent and descent in percent when they are not the file's own: a motion graphics family's, which centre its capitals in a line (#528). */
  metrics?: { ascent: number; descent: number };
  unicodeRange: string;
}

export const BUNDLED_FACES: readonly BundledFace[] = Object.freeze(
  (Object.keys(UNICODE_RANGES) as (keyof typeof UNICODE_RANGES)[]).flatMap((subset) =>
    FONT_WEIGHTS.map((weight) => {
      const file = `inter-${subset}-${weight}-normal.woff2`;
      return { family: OVERLAY_FONT_FAMILY, urlPath: `/fonts/${file}`, file, weight, unicodeRange: UNICODE_RANGES[subset] };
    })
  )
);

/** The version of every motion graphics font package (#528). */
export const GRAPHIC_FONT_VERSION = "5.3.1";

/** The faces of one motion graphics family; the overlay's own font's are `BUNDLED_FACES`. */
export function familyFaces(id: MotionFontId): readonly BundledFace[] {
  const font = MOTION_FONTS[id];
  const family = font.css.slice(1, -1);
  if (family === OVERLAY_FONT_FAMILY) return BUNDLED_FACES;
  // As tall together as Inter's.
  const metrics = { ascent: Math.round((121 + font.cap * 100) / 2), descent: Math.round((121 - font.cap * 100) / 2) };
  return (Object.keys(UNICODE_RANGES) as (keyof typeof UNICODE_RANGES)[]).flatMap((subset) =>
    font.weights.map((weight) => {
      const file = `${font.package}-${subset}-${weight}-normal.woff2`;
      return { family, urlPath: `/fonts/${file}`, file, weight, metrics, unicodeRange: UNICODE_RANGES[subset] };
    })
  );
}

const FACES: ReadonlyMap<string, BundledFace> = new Map((Object.keys(MOTION_FONTS) as MotionFontId[]).flatMap(familyFaces).map((face) => [face.urlPath, face]));

/** The bundled face served at `urlPath`, or undefined for anything that is not one. */
export function bundledFace(urlPath: string): BundledFace | undefined {
  return FACES.get(urlPath);
}

let cached: Promise<FontAsset[]> | null = null;

/**
 * The bundled faces with their bytes and SHA-256, read once per process from
 * `node_modules/@fontsource/inter` under the working directory. A read
 * failure is not cached, so a later render retries.
 *
 * Fails with `RenderFailure("configuration", "font_bundle_missing")` when the
 * package or a face cannot be read, and `"font_bundle_mismatch"` when the
 * installed package is not 5.3.0 or declares other unicode ranges.
 */
export function bundledFonts(): Promise<FontAsset[]> {
  if (!cached) {
    // Runtime data, not build input: the ignore comment stops Next.js tracing the whole project.
    const dir = path.join(/*turbopackIgnore: true*/ process.cwd(), "node_modules", "@fontsource", "inter");
    cached = loadBundledFonts(dir);
    cached.catch(() => {
      cached = null;
    });
  }
  return cached;
}

const families = new Map<MotionFontId, Promise<FontAsset[]>>();

/** The faces of these motion graphics families with their bytes, each read once per process; the overlay's own font is `bundledFonts()`. */
export async function graphicFonts(ids: Iterable<MotionFontId>): Promise<FontAsset[]> {
  const loaded = [...new Set(ids)].map((id) => {
    if (familyFaces(id) === BUNDLED_FACES) return bundledFonts();
    let family = families.get(id);
    if (!family) {
      const name = MOTION_FONTS[id].package;
      const dir = path.join(/*turbopackIgnore: true*/ process.cwd(), "node_modules", "@fontsource", name);
      family = loadFaces(dir, { name: `@fontsource/${name}`, version: GRAPHIC_FONT_VERSION }, familyFaces(id));
      family.catch(() => families.delete(id));
      families.set(id, family);
    }
    return family;
  });
  return (await Promise.all(loaded)).flat();
}

/** Reads the bundled faces from a `@fontsource/inter` package folder. Exported for tests. */
export function loadBundledFonts(packageDir: string): Promise<FontAsset[]> {
  return loadFaces(packageDir, FONT_PACKAGE, BUNDLED_FACES);
}

async function loadFaces(packageDir: string, expected: { name: string; version: string }, faces: readonly BundledFace[]): Promise<FontAsset[]> {
  const source = `${expected.name}@${expected.version}`;
  const read = async (...parts: string[]): Promise<Buffer> => {
    try {
      return await readFile(path.join(/*turbopackIgnore: true*/ packageDir, ...parts));
    } catch {
      throw new RenderFailure("configuration", "font_bundle_missing", `the bundled font package ${source} is not installed or incomplete`);
    }
  };
  const mismatch = () => new RenderFailure("configuration", "font_bundle_mismatch", `the installed font package is not ${source}`);
  const parse = (bytes: Buffer): unknown => {
    try {
      return JSON.parse(bytes.toString("utf-8"));
    } catch {
      throw mismatch();
    }
  };

  const pkg = parse(await read("package.json")) as { name?: unknown; version?: unknown } | null;
  if (pkg?.name !== expected.name || pkg?.version !== expected.version) throw mismatch();
  const ranges = parse(await read("unicode.json")) as Record<string, unknown> | null;
  for (const [subset, range] of Object.entries(UNICODE_RANGES)) {
    if (ranges?.[subset] !== range) throw mismatch();
  }

  const fonts: FontAsset[] = [];
  for (const face of faces) {
    const bytes = await read("files", face.file);
    fonts.push({
      urlPath: face.urlPath,
      family: face.family,
      weight: face.weight,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      source,
    });
  }
  return fonts;
}
