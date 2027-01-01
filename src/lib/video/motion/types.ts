/**
 * A motion graphic's design (#528): validated data that says what is drawn and
 * how it moves, compiled by CreatorBrio to the script-free overlay document
 * (`emit.ts`). A model or a person writes a design, never CSS, markup or code.
 *
 * - Positions and sizes are pixels of a reference canvas: 1920x1080 for the
 *   `wide` layout, 1080x1920 for `tall`. A value that differs between the two
 *   is written `{ wide, tall }` (`Resp`).
 * - Times are seconds of the design's own `duration`. The first `intro` and
 *   last `outro` seconds keep their pace when a clip is longer or shorter;
 *   only the middle stretches (`TimeMap`).
 * - What changes from use to use is an input. Text and images name inputs, so
 *   one design is used again with other content.
 *
 * The format is documented in `docs/architecture/video-motion-graphics.md`.
 */
import type { MotionFontId } from "./fonts";

export const MOTION_FORMAT = 1;

export type CanvasLayout = "wide" | "tall";
export const REFERENCE: Record<CanvasLayout, { width: number; height: number }> = { wide: { width: 1920, height: 1080 }, tall: { width: 1080, height: 1920 } };
export type Resp<T> = T | { wide: T; tall: T };

export const PALETTE_ROLES = ["background", "surface", "primary", "secondary", "accent", "text", "muted"] as const;
export type PaletteRole = (typeof PALETTE_ROLES)[number];
export type Palette = Record<PaletteRole, string>;
/** `$role` or `#rrggbb`, each with an optional `/NN` opacity in percent. */
export type Color = string;

export interface GradientStop {
  color: Color;
  /** Percent along the gradient. */
  at: number;
}
export type Fill =
  | Color
  | { type: "linear"; angle: number; stops: GradientStop[] }
  | { type: "radial"; x: number; y: number; stops: GradientStop[] }
  | { type: "stripes"; angle: number; size: number; color: Color }
  | { type: "dots"; size: number; gap: number; color: Color };

export const EASES = ["linear", "in", "out", "in-out", "out-strong", "in-strong", "in-out-strong", "out-back", "in-back", "spring", "spring-soft", "bounce", "sine", "hold"] as const;
/** A named easing, or the four numbers of a cubic Bezier curve. */
export type Ease = (typeof EASES)[number] | [number, number, number, number];

export const NUMBER_PROPS = ["x", "y", "scale", "scaleX", "scaleY", "rotate", "opacity", "blur", "tiltX", "tiltY", "reveal", "draw", "zoom", "panX", "panY"] as const;
export type NumberProp = (typeof NUMBER_PROPS)[number];
export type TrackProp = NumberProp | "color";

export const SHARED_PROPS: readonly TrackProp[] = ["draw", "reveal", "scaleX", "scaleY"];

/** `[time, value]` or `[time, value, ease]`; the ease is how the value arrives at this key. */
export type Key<V> = [number, V] | [number, V, Ease];
export interface Loop {
  /** When it starts, in design seconds; its keys' times count from here. */
  from: number;
  /** One cycle's length in seconds, never stretched with the clip. */
  period: number;
}
/** With `by`, a number input: `draw`, `reveal`, `scaleX` and `scaleY` reach only its share, of its largest allowed value or, for a list's field, of the largest in the list. A bar or a ring is then as long as its number says. */
export type Track = { prop: NumberProp; keys: Key<number>[]; loop?: Loop; by?: string } | { prop: "color"; keys: Key<Color>[]; loop?: Loop };

export const TEXT_UNITS = ["block", "line", "word", "letter"] as const;
export const TEXT_EFFECTS = ["fade", "rise", "drop", "slide", "mask", "blur", "scale", "pop", "type"] as const;
export interface TextMotion {
  by: (typeof TEXT_UNITS)[number];
  effect: (typeof TEXT_EFFECTS)[number];
  /** When the first part starts. */
  at: number;
  /** The seconds from the first part starting to the last part starting, however many there are. */
  over: number;
  /** How long one part takes. */
  duration: number;
  ease?: Ease;
}

export interface Box {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}
export interface Shadow {
  x: number;
  y: number;
  blur: number;
  color: Color;
}
export interface Stroke {
  color: Color;
  width: number;
}

export const WHEN = ["first", "last", "notFirst", "notLast", "odd", "even"] as const;
export const BLENDS = ["screen", "multiply", "overlay", "soft-light", "lighten"] as const;
export const REVEAL_FROM = ["left", "right", "top", "bottom", "center", "middle-x", "middle-y"] as const;

export interface LayerBase {
  /** What it is, for people and for later edits. */
  name?: string;
  box?: Resp<Box>;
  /** Fills the whole canvas, whatever its shape. Top level only. */
  bleed?: true;
  only?: CanvasLayout;
  /** In a repeat: the items it is drawn for. */
  when?: (typeof WHEN)[number];
  /** Drawn only when this input has a value. */
  if?: string;
  opacity?: number;
  rotate?: number;
  /** The point it scales and turns about, in percent of its box. */
  origin?: [number, number];
  blend?: (typeof BLENDS)[number];
  revealFrom?: (typeof REVEAL_FROM)[number];
  tracks?: Track[];
}

export interface TextStyle {
  font: "heading" | "body";
  weight: number;
  size: Resp<number>;
  /** The smallest it is shrunk to so its text fits; 45% of `size` when absent. */
  minSize?: number;
  color: Fill;
  align?: Resp<"left" | "center" | "right">;
  valign?: "top" | "middle" | "bottom";
  lineHeight?: number;
  /** Letter spacing in em. */
  tracking?: number;
  caps?: boolean;
  shadow?: Shadow;
}
export interface TextLayer extends LayerBase, TextStyle {
  type: "text";
  /** Words, with `{{input}}`, `{{item.field}}` or `{{n}}` (the item's number) where content goes. */
  text: string;
  maxLines?: Resp<number>;
  reveal?: TextMotion;
  exit?: TextMotion;
}
export interface NumberLayer extends LayerBase, TextStyle {
  type: "number";
  /** The number input, or `item.field`. */
  input: string;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  /** Counts up from `from` while it plays; without it the number simply stands. */
  count?: { at: number; duration: number; from: number; ease?: Ease };
}
export interface ShapeLayer extends LayerBase {
  type: "rect" | "ellipse";
  fill?: Fill;
  stroke?: Stroke;
  radius?: Resp<number>;
  shadow?: Shadow;
}
export interface PathLayer extends LayerBase {
  type: "path";
  /** SVG path data, in the units of `view`. */
  d: string;
  view: [number, number];
  fill?: Color;
  stroke?: Stroke & { cap?: "round" | "butt" };
  shadow?: Shadow;
}
export interface ImageLayer extends LayerBase {
  type: "image";
  /** The image input, or `item.field`. */
  input: string;
  fit?: "cover" | "contain";
  radius?: Resp<number>;
  stroke?: Stroke;
  shadow?: Shadow;
  /** Each from 0 to 2; 1 leaves brightness, contrast and saturation alone, 0 leaves grey and sepia off. */
  filter?: { brightness?: number; contrast?: number; saturate?: number; grayscale?: number; sepia?: number };
}
export interface Stack {
  /** `free` places children by their own boxes; `row` and `column` one after another. */
  layout?: Resp<"free" | "row" | "column">;
  gap?: Resp<number>;
  padding?: Resp<number>;
  /** Along the row or column. */
  justify?: Resp<"start" | "center" | "end" | "between">;
  /** Across it. */
  align?: Resp<"start" | "center" | "end">;
}
export interface GroupLayer extends LayerBase, Stack {
  type: "group";
  children: Layer[];
  /** Hides what leaves its box. */
  clip?: boolean;
  fill?: Fill;
  stroke?: Stroke;
  radius?: Resp<number>;
  shadow?: Shadow;
}
export interface RepeatLayer extends LayerBase, Stack {
  type: "repeat";
  /** The list input: the children are drawn once for each of its items. */
  input: string;
  children: Layer[];
  /** Seconds between one item's motion and the next one's. */
  stagger?: number;
}
export interface ParticlesLayer extends LayerBase {
  type: "particles";
  shape?: "circle" | "square" | "streak";
  count: number;
  size: [number, number];
  colors: Color[];
  /** How far one drifts in its life, in pixels. */
  drift: { x: number; y: number; spread: number };
  /** Seconds one lives, from and to. */
  life: [number, number];
  opacityMax?: number;
  seed?: number;
}
export type Layer = TextLayer | NumberLayer | ShapeLayer | PathLayer | ImageLayer | GroupLayer | RepeatLayer | ParticlesLayer;

interface InputBase {
  id: string;
  label: string;
  hint?: string;
  /** May be left empty; layers that show it are then not drawn. */
  optional?: boolean;
}
export type FieldInput =
  | (InputBase & { type: "text"; default: string; max: number })
  | (InputBase & { type: "number"; default: number; min: number; max: number })
  | (InputBase & { type: "image" });
export type MotionInput = FieldInput | (InputBase & { type: "list"; item: FieldInput[]; default: Record<string, MotionFieldValue>[]; min: number; max: number });

/** A picture of the media registry: an image, or one frame of a video. */
export interface ImageRef {
  mediaId: string;
  /** The source time of the frame, in microseconds, when the media is a video. */
  frameUs?: number;
}
export interface ImageValue extends ImageRef {
  /** The point kept in view when it is cropped, in percent. */
  focus?: [number, number];
}
export type MotionFieldValue = string | number | ImageValue | null;
export type MotionValue = MotionFieldValue | Record<string, MotionFieldValue>[];
export type MotionValues = Record<string, MotionValue>;

export interface MotionStyle {
  palette: Palette;
  fonts: { heading: MotionFontId; body: MotionFontId };
}
/** What one use changes of a design's style. */
export interface StyleOverride {
  palette?: Partial<Palette>;
  fonts?: Partial<MotionStyle["fonts"]>;
}

export interface MotionDesign {
  format: typeof MOTION_FORMAT;
  /** Its natural length in seconds. */
  duration: number;
  intro: number;
  outro: number;
  /** The moment that shows it best, for a still picture of it. */
  poster: number;
  style: MotionStyle;
  inputs: MotionInput[];
  /** Bottom to top. */
  layers: Layer[];
}

/** Where a graphic sits on a video's canvas. */
export interface Placement {
  /** Percent of the canvas's width and height it is moved by. */
  x: number;
  y: number;
  scale: number;
}

/** What a clip, a preview or the library shows: a design with its content. The parameters of `graphics.motion`. */
export interface MotionGraphic {
  design: MotionDesign;
  values: MotionValues;
  style: StyleOverride;
  /** 1 plays at the design's own pace, 0.5 at half of it. */
  speed: number;
  place: Placement;
  /** The library graphic it came from, for people; nothing is read from it. */
  from?: { id: string; name: string };
}

/** The layer a video puts under its own copy of a graphic that cannot be read over film (#615). The library's graphic has none. */
export const OWN_GROUND = "Ground in this video";

export const MOTION_LIMITS = {
  duration: { min: 0.5, max: 60 },
  speed: { min: 0.25, max: 4 },
  scale: { min: 0.1, max: 3 },
  /** Layers as written, before a repeat draws them for each item. */
  layers: 120,
  depth: 3,
  tracks: 8,
  keys: 24,
  inputs: 16,
  fields: 6,
  items: 12,
  /** Different pictures one graphic may show: each is prepared for every preview and export. */
  pictures: 24,
  particles: 60,
  text: 400,
  pathData: 4_000,
  stops: 6,
  /** Characters one text may show once its inputs are filled in, and all of a graphic's texts together. */
  words: 1_200,
  allWords: 40_000,
  /** Elements and animations one graphic may compile to. */
  elements: 1_500,
} as const;
