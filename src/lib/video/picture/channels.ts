/**
 * The channels a treatment may move (#615), each with the value that changes
 * nothing and how far it may go. The order is the order the shader reads them
 * in (`shader.ts`), so a channel is only ever added at the end.
 */
export interface ChannelRule {
  neutral: number;
  min: number;
  max: number;
  /** Whether an edit's strength makes it more or less. Where a picture is, and how it moves, is not a matter of strength. */
  look: boolean;
  what: string;
}

const c = (neutral: number, min: number, max: number, look: boolean, what: string): ChannelRule => ({ neutral, min, max, look, what });

export const LAYER_CHANNELS = {
  zoom: c(1, 0.2, 8, false, "size of the picture; 2 is twice as close"),
  x: c(0, -2, 2, false, "moved right by this share of the frame's width; -1 is just out of the frame on the left"),
  y: c(0, -2, 2, false, "moved down by this share of the frame's height"),
  rotate: c(0, -360, 360, false, "turned clockwise, in degrees"),
  blur: c(0, 0, 1, true, "out of focus; 0.1 soft, 0.4 only shapes, 1 only colour"),
  bend: c(0, -1, 1, true, "lens bulge outwards, or inwards when negative"),
  fringe: c(0, 0, 1, true, "red and blue drawn apart at the edges; 0.2 is plain to see"),
  exposure: c(0, -5, 5, true, "brighter or darker, in stops; 4 is nearly white, -5 nearly black"),
  contrast: c(1, 0, 3, true, "1 as filmed, 0 flat grey"),
  saturation: c(1, 0, 3, true, "1 as filmed, 0 black and white"),
  tint: c(0, 0, 1, true, "how far the picture is turned into the layer's two tint colours"),
  vignette: c(0, 0, 1, true, "dark towards the corners"),
  grain: c(0, 0, 1, true, "film grain; 0.25 is gentle"),
  dust: c(0, 0, 1, true, "specks and scratches of old film"),
  flicker: c(0, 0, 1, true, "uneven light of an old projector, always gentle"),
  glitch: c(0, 0, 1, true, "blocks of the picture torn sideways, with the colours apart"),
  shake: c(0, 0, 1, true, "a camera held by hand; 0.15 is a gentle drift, 1 a hard jolt"),
  pixelate: c(0, 0, 1, true, "coarse squares"),
  ripple: c(0, 0, 1, true, "waves through the picture, as in water or heat"),
  bars: c(0, 0, 0.4, true, "black bars above and below, each this share of the height"),
  dim: c(0, 0, 1, true, "everything outside the region darker"),
  soften: c(0, 0, 1, true, "everything outside the region out of focus"),
  drain: c(0, 0, 1, true, "everything outside the region without colour"),
  lift: c(1, 1, 4, true, "the region drawn this much larger, as under a magnifying glass"),
  ring: c(0, 0, 1, true, "a line round the region"),
  region: c(0.25, 0.03, 1.5, false, "how large the region is: its radius as a share of the frame's height"),
  feather: c(0.3, 0, 1, false, "how soft the region's edge is"),
} as const satisfies Record<string, ChannelRule>;

export const MIX_CHANNELS = {
  mix: c(0, 0, 1, false, "how much of the incoming picture has come: 0 at the beginning, 1 at the end"),
  flash: c(0, 0, 1, true, "a flash of the light colour over both"),
  leak: c(0, 0, 1, true, "warm light leaking across the frame, in the light colour"),
  dark: c(0, 0, 1, true, "both pictures darkened towards black"),
} as const satisfies Record<string, ChannelRule>;

export type LayerChannel = keyof typeof LAYER_CHANNELS;
export type MixChannel = keyof typeof MIX_CHANNELS;
export const LAYER_ORDER = Object.keys(LAYER_CHANNELS) as LayerChannel[];
export const MIX_ORDER = Object.keys(MIX_CHANNELS) as MixChannel[];
/** Channels that say how large the region is and not that there is one. */
export const REGION_USES: readonly LayerChannel[] = ["dim", "soften", "drain", "lift", "ring"];
