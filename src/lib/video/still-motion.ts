/**
 * The simple motions a still can have (#513): a gentle push-in or pull-out, a
 * short pan, or a steady crop on a detail. Each is a pair of framing
 * keyframes (`StillClip.framing`), so the document, the preview and the
 * export know only crops, and a person sees the motion by its name
 * (`motionOf`). Used by the Studio's controls and by Claude's tools.
 */
import type { Keyframe, Rect } from "@/types/production";

export const STILL_MOVES = ["none", "push-in", "pull-out", "pan-right", "pan-left", "detail"] as const;
export type StillMove = (typeof STILL_MOVES)[number];

/** How close the crop gets, as a magnification of the whole picture. */
export const CLOSENESS = { gentle: 1.12, closer: 1.35, close: 1.8 } as const;
export type Closeness = keyof typeof CLOSENESS;

/** The point of the picture the motion keeps in view, 0 to 1 from its left and top. */
export interface FocusPoint {
  x: number;
  y: number;
}

export interface StillMotion {
  move: StillMove;
  closeness: Closeness;
  focus: FocusPoint;
}

export interface PictureSize {
  width: number;
  height: number;
}

/** The part of the picture that covers the canvas at `zoom`, centred as near `focus` as the picture allows, in upright source pixels. */
function cropAt(picture: PictureSize, canvas: PictureSize, zoom: number, focus: FocusPoint): Rect {
  const scale = Math.min(picture.width / canvas.width, picture.height / canvas.height) / zoom;
  const width = canvas.width * scale;
  const height = canvas.height * scale;
  const place = (point: number, size: number, whole: number) => round(Math.min(Math.max(point * whole - size / 2, 0), whole - size));
  return { x: place(focus.x, width, picture.width), y: place(focus.y, height, picture.height), width: round(width), height: round(height) };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The most a pan travels, as a share of the crop's width: enough to read as movement, slow enough to look at. */
const PAN_TRAVEL = 0.12;

/** The framing keyframes of a motion over a still of `duration` frames, or none for a still that does not move. */
export function framingFor(motion: StillMotion, picture: PictureSize, canvas: PictureSize, duration: number): Keyframe<Rect>[] {
  if (motion.move === "none") return [];
  const near = cropAt(picture, canvas, CLOSENESS[motion.closeness], motion.focus);
  if (motion.move === "detail") return [{ frame: 0, value: near }];
  const between = (from: Rect, to: Rect): Keyframe<Rect>[] => [{ frame: 0, value: from }, { frame: duration, value: to }];
  // The wide end of a push keeps the whole picture's own framing, so it meets the moving clip beside it without a jump.
  const wide = cropAt(picture, canvas, 1, { x: 0.5, y: 0.5 });
  if (motion.move === "push-in") return between(wide, near);
  if (motion.move === "pull-out") return between(near, wide);
  const half = Math.min(PAN_TRAVEL * near.width, picture.width - near.width) / 2;
  const middle = Math.min(Math.max(near.x, half), picture.width - near.width - half);
  const left = { ...near, x: round(middle - half) };
  const right = { ...near, x: round(middle + half) };
  return motion.move === "pan-right" ? between(left, right) : between(right, left);
}

/** The points a person chooses between: thirds of the picture. */
export const FOCUS_POINTS: readonly FocusPoint[] = [0.2, 0.5, 0.8].flatMap((y) => [0.2, 0.5, 0.8].map((x) => ({ x, y })));

/** Where a still looks when nobody chose a point: the middle, a little above centre, where faces usually are. */
export const DEFAULT_FOCUS: FocusPoint = { x: 0.5, y: 0.42 };

/** The motion a still's framing is, or null for a crop none of the named motions makes. */
export function motionOf(framing: readonly Keyframe<Rect>[] | undefined, picture: PictureSize, canvas: PictureSize, duration: number): StillMotion | null {
  if (!framing || framing.length === 0) return { move: "none", closeness: "gentle", focus: { x: 0.5, y: 0.5 } };
  const same = (a: Rect, b: Rect) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
  for (const move of STILL_MOVES) {
    if (move === "none") continue;
    for (const closeness of Object.keys(CLOSENESS) as Closeness[]) {
      for (const focus of [{ x: 0.5, y: 0.5 }, ...FOCUS_POINTS, DEFAULT_FOCUS]) {
        const wanted = framingFor({ move, closeness, focus }, picture, canvas, duration);
        if (wanted.length === framing.length && wanted.every((k, i) => k.frame === framing[i].frame && !framing[i].ease && same(k.value, framing[i].value))) return { move, closeness, focus };
      }
    }
  }
  return null;
}
