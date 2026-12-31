/**
 * A brand's look as a graphic's style (#528): its colours in the roles a
 * design paints with, and the bundled typefaces closest to its fonts. It is
 * worked out from the brand's stored colours and fonts whenever it is needed,
 * so a brand has nothing more to fill in and its file is unchanged. The style
 * chosen for a use is copied into it: changing a brand never changes a video.
 */
import { DEFAULT_BRAND, type Brand, type BrandConfig } from "@/types/brand";
import { closestFont } from "./fonts";
import type { GraphicView, MotionContent } from "./library-types";
import type { MotionStyle, Palette } from "./types";

const HEX = /^#[0-9a-f]{6}$/;
const SHORT = /^#[0-9a-f]{3}$/;

function hex(value: string, otherwise: string): string {
  const text = value.trim().toLowerCase();
  if (HEX.test(text)) return text;
  return SHORT.test(text) ? `#${[...text.slice(1)].map((c) => c + c).join("")}` : otherwise;
}

const channels = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));

/** How light a colour is to the eye, 0 to 1. */
export function luminance(color: string): number {
  const [r, g, b] = channels(color).map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast of two colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

export function mix(a: string, b: string, share: number): string {
  const [from, to] = [channels(a), channels(b)];
  return `#${from.map((c, i) => Math.round(c + (to[i] - c) * share).toString(16).padStart(2, "0")).join("")}`;
}

/** The least contrast at which a shape can be told from the ground it is drawn on. */
const SEEN = 1.5;

/**
 * The text is the brand's own colour that reads best on its background, when one reads well; else near-black or white.
 * A primary or secondary colour that cannot be told from the background, as when a brand uses one colour for both,
 * becomes a tone between the background and the text (#615): a bar or a card drawn in it would not be seen at all.
 */
export function brandStyle(brand: Pick<BrandConfig, "colors" | "fonts">): MotionStyle {
  const { colors, fonts } = brand;
  const background = hex(colors.background, "#ffffff");
  const primary = hex(colors.primary, "#1a1a2e");
  const secondary = hex(colors.secondary, "#16213e");
  const accent = hex(colors.accent, "#e94560");
  const surface = hex(colors.surface, mix(background, primary, 0.06));
  const dark = "#14161a";
  const readable = [primary, secondary].filter((c) => contrast(c, background) >= 8).sort((a, b) => contrast(b, background) - contrast(a, background))[0];
  const text = readable ?? (contrast(dark, background) >= contrast("#ffffff", background) ? dark : "#ffffff");
  const seen = (color: string) => (contrast(color, background) >= SEEN ? color : mix(background, text, 0.34));
  const palette: Palette = { background, surface, primary: seen(primary), secondary: seen(secondary), accent, text, muted: mix(text, background, 0.36) };
  return { palette, fonts: { heading: closestFont(fonts.heading), body: closestFont(fonts.body) } };
}

/**
 * A graphic's content as a video starts with it (#529): one for every brand
 * takes the look of the video's brand, and one made for a brand keeps its own.
 * What the person then sets in the video wins over both. A brand whose colours
 * were never set has no look to give.
 */
export function inBrandOf(graphic: Pick<GraphicView, "brandId" | "content">, brand: Pick<Brand, "colors" | "fonts"> | undefined): MotionContent {
  return graphic.brandId === null && brand && JSON.stringify(brand.colors) !== JSON.stringify(DEFAULT_BRAND.colors) ? { ...graphic.content, style: brandStyle(brand) } : graphic.content;
}
