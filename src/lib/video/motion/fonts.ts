/**
 * The typefaces a motion graphic can use (#528), by a short id. Each is a
 * bundled SIL Open Font License family (`src/lib/video/render/fonts.ts` reads
 * its files), so a graphic looks the same on every computer and no person's
 * font reaches the overlay document. Pure: the page and the server share it.
 *
 * `cap` is the height of its capitals in em. Families sit at different heights
 * in a line; the overlay document centres each on its capitals, as Inter
 * already is, so a gap looks the same whatever typeface is chosen.
 */
export const MOTION_FONTS = {
  sans: { label: "Inter", css: '"CreatorBrio Inter"', package: "inter", weights: [400, 700, 800], cap: 0.728, feel: "neutral modern sans" },
  geometric: { label: "Outfit", css: '"CreatorBrio Outfit"', package: "outfit", weights: [400, 600, 800], cap: 0.706, feel: "geometric contemporary sans" },
  rounded: { label: "Nunito", css: '"CreatorBrio Nunito"', package: "nunito", weights: [400, 700, 900], cap: 0.713, feel: "soft friendly rounded sans" },
  condensed: { label: "Oswald", css: '"CreatorBrio Oswald"', package: "oswald", weights: [400, 600, 700], cap: 0.81, feel: "tall condensed sans for posters and headlines" },
  serif: { label: "Playfair Display", css: '"CreatorBrio Playfair Display"', package: "playfair-display", weights: [400, 700, 900], cap: 0.708, feel: "high-contrast dramatic serif" },
  elegant: { label: "Cormorant Garamond", css: '"CreatorBrio Cormorant Garamond"', package: "cormorant-garamond", weights: [400, 600, 700], cap: 0.625, feel: "light refined serif, reads small for its size" },
  mono: { label: "JetBrains Mono", css: '"CreatorBrio JetBrains Mono"', package: "jetbrains-mono", weights: [400, 700], cap: 0.73, feel: "technical monospace" },
  hand: { label: "Caveat", css: '"CreatorBrio Caveat"', package: "caveat", weights: [400, 700], cap: 0.723, feel: "casual handwriting, reads small for its size" },
} as const;

export type MotionFontId = keyof typeof MOTION_FONTS;
export const MOTION_FONT_IDS = Object.keys(MOTION_FONTS) as MotionFontId[];

/** The bundled weight closest to the one asked for; between two as close, the heavier. */
export function nearestWeight(font: MotionFontId, weight: number): number {
  return [...MOTION_FONTS[font].weights].reduce<number>((best, w) => (Math.abs(w - weight) <= Math.abs(best - weight) ? w : best), MOTION_FONTS[font].weights[0]);
}

/** Google families a brand may name that a bundled one stands in for best; anything else is read by its name's own words. */
const STAND_INS: Record<MotionFontId, readonly string[]> = {
  sans: ["inter", "roboto", "open sans", "helvetica", "arial", "work sans", "source sans", "ibm plex sans", "public sans"],
  geometric: ["outfit", "montserrat", "poppins", "raleway", "lato", "manrope", "dm sans", "plus jakarta sans", "space grotesk", "sora", "urbanist", "figtree", "jost", "syne"],
  rounded: ["nunito", "quicksand", "varela round", "comfortaa", "rubik", "fredoka", "baloo", "mulish"],
  condensed: ["oswald", "bebas neue", "anton", "league gothic", "barlow condensed", "archivo narrow", "fjalla one", "teko", "big shoulders"],
  serif: ["playfair display", "abril fatface", "dm serif", "merriweather", "lora", "bodoni", "libre baskerville", "yeseva one", "prata", "fraunces"],
  elegant: ["cormorant", "eb garamond", "garamond", "cinzel", "crimson", "spectral", "marcellus", "italiana", "gilda display"],
  mono: ["jetbrains mono", "space mono", "roboto mono", "fira code", "courier", "ibm plex mono"],
  hand: ["caveat", "dancing script", "pacifico", "patrick hand", "shadows into light", "satisfy", "great vibes", "indie flower", "kalam"],
};

/** The bundled family closest to a font a brand names, by name and then by the kind of font its name says it is. */
export function closestFont(family: string): MotionFontId {
  const name = family.trim().toLowerCase();
  // The longest name that fits: "Roboto Mono" is not Roboto.
  const known = MOTION_FONT_IDS.flatMap((id) => STAND_INS[id].filter((k) => name === k || name.startsWith(`${k} `)).map((k) => ({ id, length: k.length }))).sort((a, b) => b.length - a.length)[0];
  if (/condensed|narrow/.test(name) && known?.id === "sans") return "condensed";
  if (/\b(serif|slab)\b/.test(name) && known?.id === "sans") return "serif";
  if (known) return known.id;
  if (/\bmono\b|\bcode\b/.test(name)) return "mono";
  if (/\bscript\b|\bhand\b/.test(name)) return "hand";
  if (/condensed|narrow|gothic/.test(name)) return "condensed";
  if (/rounded|round\b/.test(name)) return "rounded";
  if (/\bserif\b/.test(name) && !/sans/.test(name)) return "serif";
  return "sans";
}
