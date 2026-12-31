/**
 * How a picture is treated over time (#615): a transition between two shots,
 * or an effect on film. A treatment is data, never code: a few named channels
 * that move between keys, read strictly (`picture/recipe.ts`) and drawn by one
 * rule in the preview and in the export (`picture/engine.ts`). So a technique
 * learned from a reference becomes usable by being written in this format, and
 * nothing in it can hold CSS, markup, an address or a script.
 */
import type { EASINGS } from "./production";

type Easing = (typeof EASINGS)[number];

/** One value of a channel: at `t`, from 0 (the beginning) to 1 (the end), travelling to the next as the next one's ease says. */
export interface PictureKey {
  t: number;
  v: number;
  ease?: Easing;
}

/** Channels by name; one that is left out keeps the value that changes nothing. A single number stands throughout. */
export type PictureChannels = Record<string, number | PictureKey[]>;

/** What is seen where a moved picture no longer covers the frame: its mirror image, itself again, black, or whatever is under it. */
export const PICTURE_EDGES = ["mirror", "repeat", "black", "clear"] as const;
export type PictureEdge = (typeof PICTURE_EDGES)[number];

/** How a picture itself is treated. */
export interface PictureLayer {
  channels: PictureChannels;
  edge?: PictureEdge;
  /** The two colours `tint` turns the picture's dark and light parts into. */
  tint?: { dark: string; light: string };
}

/** How the incoming picture takes the place of the outgoing one. */
export const MIX_SHAPES = ["cut", "dissolve", "linear", "radial", "blinds", "noise", "luma", "over", "under"] as const;
export type MixShape = (typeof MIX_SHAPES)[number];

export interface TransitionRecipe {
  v: 1;
  kind: "transition";
  name: string;
  /** How long it lasts, in seconds. */
  seconds: number;
  /** Smears what moves, as a camera would. */
  motionBlur?: boolean;
  out: PictureLayer;
  in: PictureLayer;
  mix: { shape: MixShape; angle?: number; count?: number; feather?: number; channels: PictureChannels; light?: string };
}

export interface EffectRecipe {
  v: 1;
  kind: "effect";
  name: string;
  /** How long it takes to come and to leave, in seconds. */
  comes: number;
  leaves: number;
  motionBlur?: boolean;
  layer: PictureLayer;
  /** The part of the picture `dim`, `soften`, `drain`, `lift` and `ring` are about. */
  region?: { shape: "circle" | "box"; ring?: string };
}

export type PictureRecipe = TransitionRecipe | EffectRecipe;

/**
 * A clip as an edit knows it: by its id, and by the film it shows, because
 * automatic production makes a scene's clips again under other ids. An edit
 * whose film left the video is not drawn on whatever came in its place.
 */
export interface ClipAnchor {
  clipId: string;
  sceneId?: string;
  /** A moment of the film the clip showed. */
  film?: { mediaId: string; us: number };
}

/** What an effect lies on: one shot, some scenes, or the whole video. */
export type EffectOver = { clip: ClipAnchor; from?: number; seconds?: number } | { scenes: { from: string; to: string } } | { video: true };

interface EditBase {
  id: string;
  /** How strong its look is, 1 being as designed. */
  strength?: number;
  /** Where in the picture it is about, from 0 to 1 across and down. */
  point?: { x: number; y: number };
  /** Who chose it, and why. */
  by: "user" | "agent" | "system";
  why?: string;
  /** The technique of the Creative Library it came from. */
  from?: { id: string; name: string };
}

/** A transition into a scene, or into one shot. */
export type TransitionEdit = EditBase & { kind: "transition"; into: { scene: string } | { clip: ClipAnchor }; recipe: TransitionRecipe; seconds?: number };
export type EffectEdit = EditBase & { kind: "effect"; over: EffectOver; recipe: EffectRecipe };
export type PictureEdit = TransitionEdit | EffectEdit;
