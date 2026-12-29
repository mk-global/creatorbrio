/**
 * A brand's look in a video made from film (#602). Between two shots a pale
 * page is a flash of white and film dimmed with somebody else's black is
 * nobody's, so where a brand's own background is light, its motion graphics
 * stand on the darkest colour it has, are written in its light one and keep
 * its accent; a brand that is dark already is as it is. Worked out for the
 * video, never stored in the brand and never offered as a setting. Only the
 * copies a video takes are made this way: the library's graphics stay as they
 * are, for a video without film and for everybody else.
 */
import { DEFAULT_ACCENT } from "@/lib/video/capabilities/emit";
import { DEFAULT_BRAND, type Brand, type BrandConfig } from "@/types/brand";
import { brandStyle, contrast, luminance, mix } from "./brand";
import type { MotionContent } from "./library-types";
import { DARK } from "./starters/dimmed-film";
import type { Color, Layer, MotionDesign, MotionStyle } from "./types";

type Look = Pick<Brand, "colors" | "fonts">;
/** How light a background is that reads as a white page between two shots of film. */
const LIGHT = 0.18;
/** The least contrast of a brand's own dark colour with its light one: words are read over it at a glance. */
const READ = 7;
/** The ground of a brand that has no dark colour of its own. */
const NIGHT = "#14161a";

/** Whether the look is somebody's own, and not what every brand starts with. */
const isSet = ({ colors }: Look): boolean => JSON.stringify(colors) !== JSON.stringify(DEFAULT_BRAND.colors);

/** The look a brand has beside film: its own where that is dark, else with its dark and light changed about. */
export function lookBesideFilm<B extends Look>(brand: B): B {
  if (!isSet(brand)) return brand;
  const { palette } = brandStyle(brand);
  if (luminance(palette.background) <= LIGHT) return brand;
  const own = [palette.primary, palette.secondary, palette.text].filter((c) => contrast(c, palette.background) >= READ).sort((a, b) => luminance(a) - luminance(b))[0];
  const background = own ?? NIGHT;
  const colors: BrandConfig["colors"] = { ...brand.colors, background, surface: mix(background, palette.background, 0.1), primary: palette.background, secondary: mix(palette.background, background, 0.25) };
  return { ...brand, colors };
}

/** What film is dimmed with in a brand's video: the darkness it always was, in the colour of the brand's own. */
export const dimOf = (brand: Look): string => (isSet(brand) ? mix(DARK, brandStyle(lookBesideFilm(brand)).palette.background, 0.5) : DARK);

/** How what is not a motion graphic is drawn over film in a brand's video (#602): labels, cards and the film's own words, of one family with the graphics beside them. */
export interface FilmStyle {
  ground: string;
  text: string;
  accent: string;
  fonts: MotionStyle["fonts"];
  /** What the film's own words are captioned in: white with a little of the accent in it, told from the narrator's at a glance and read as easily. */
  quoted: string;
}

/** `color` made lighter until `enough` holds, at most white. */
function lighter(color: string, enough: (color: string) => boolean): string {
  for (let share = 0; share < 1; share += 0.05) if (enough(mix(color, "#ffffff", share))) return mix(color, "#ffffff", share);
  return "#ffffff";
}

/** A brand that never chose its colours has no accent of its own: the warm yellow captions have always had stands in. */
export function filmStyle(brand: Look | undefined): FilmStyle {
  const { palette, fonts } = brandStyle(brand && isSet(brand) ? lookBesideFilm(brand) : { ...DEFAULT_BRAND, colors: { ...DEFAULT_BRAND.colors, background: NIGHT, accent: DEFAULT_ACCENT }, fonts: brand?.fonts ?? DEFAULT_BRAND.fonts });
  return { ground: palette.background, text: palette.text, accent: lighter(palette.accent, (c) => contrast(c, palette.background) >= 4.5), fonts, quoted: lighter(mix(palette.accent, "#ffffff", 0.4), (c) => luminance(c) >= 0.66) };
}

/** Every colour of some layers put through `change`; what is no colour is left as it is. */
const recoloured = (value: unknown, change: (color: Color) => Color): unknown =>
  typeof value === "string" ? change(value) : Array.isArray(value) ? value.map((v) => recoloured(v, change)) : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "text" || k === "name" ? v : recoloured(v, change)])) : value;

const everyLayer = (layers: readonly Layer[]): Layer[] => layers.flatMap((l) => [l, ...("children" in l ? everyLayer(l.children) : [])]);

/** What a half of a design fades back to when the other one answers: light words on a dark ground are lost sooner than dark ones on a light page. */
const FADED = 0.68;
const notLost = (layer: Layer): Layer => ({ ...layer, ...(layer.tracks ? { tracks: layer.tracks.map((t) => (t.prop === "opacity" ? { ...t, keys: t.keys.map((k) => (k[1] >= 0.3 && k[1] < FADED ? [k[0], FADED, ...k.slice(2)] : k) as typeof k) } : t)) } : {}) });

/** A design whose ground is painted in the colour of its words and written on in the colour of its ground: half of it would be light on a dark brand, so that half stands on the brand's second ground. */
function withoutLightHalf(design: MotionDesign): MotionDesign {
  const all = everyLayer(design.layers);
  if (!all.some((l) => l.type === "rect" && l.fill === "$text") || !all.some((l) => l.type === "text" && l.color === "$background")) return design;
  const put = (layers: readonly Layer[]): Layer[] =>
    layers.map((l) => {
      const own = l.type === "rect" && l.fill === "$text" ? { ...l, fill: "$surface" } : l.type === "text" && l.color === "$background" ? { ...l, color: "$text" } : l;
      return "children" in own ? ({ ...notLost(own), children: put(own.children) } as Layer) : own;
    });
  return { ...design, layers: put(design.layers) };
}

/** A library graphic as a video made from film copies it: film dimmed with the brand's own dark, and no half of it a light page. One made for a brand keeps what it was made with. */
export function besideFilm<G extends { brandId: string | null; content: MotionContent }>(graphic: G, brand: Look): G {
  if (graphic.brandId !== null || !isSet(brand)) return graphic;
  const dim = dimOf(brand);
  const design = withoutLightHalf(graphic.content.design);
  return { ...graphic, content: { ...graphic.content, design: { ...design, layers: recoloured(design.layers, (c) => (c.startsWith(DARK) ? `${dim}${c.slice(DARK.length)}` : c)) as Layer[] } } };
}
