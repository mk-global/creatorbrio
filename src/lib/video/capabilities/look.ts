/**
 * The look a label or a card may be given (#602): the brand's dark, light and
 * accent colours and its typefaces, as parameters of the clip, so a video
 * keeps the look it was made with. A clip without one is drawn as it always
 * was.
 */
import type { JsonValue } from "@/types/production";
import { MOTION_FONT_IDS, MOTION_FONTS, type MotionFontId } from "@/lib/video/motion/fonts";
import { pointer, type Reader } from "./params";

export interface ClipLook {
  ground: string;
  text: string;
  accent: string;
  heading: MotionFontId;
  body: MotionFontId;
}

/** The look in some parameters, null when it is malformed; every part of it is required. */
export function readLook(r: Reader, value: JsonValue | undefined, path: string): ClipLook | null {
  const o = r.object(value as JsonValue, path, ["ground", "text", "accent", "heading", "body"]);
  if (!o) return null;
  const [ground, text, accent] = (["ground", "text", "accent"] as const).map((k) => (k in o ? r.color(o[k], pointer(path, k)) : null));
  const [heading, body] = (["heading", "body"] as const).map((k) => (k in o ? r.oneOf(o[k], pointer(path, k), MOTION_FONT_IDS) : null));
  return ground && text && accent && heading && body ? { ground, text, accent, heading, body } : null;
}

export const lookFonts = (look: ClipLook | undefined): MotionFontId[] => (look ? [...new Set([look.heading, look.body])] : []);

/** A typeface as CSS, and how much larger it is set to look as large as the overlay's own. */
export const face = (font: MotionFontId): { css: string; scale: number } => ({ css: MOTION_FONTS[font].css, scale: Math.min(1.16, MOTION_FONTS.sans.cap / MOTION_FONTS[font].cap) });
