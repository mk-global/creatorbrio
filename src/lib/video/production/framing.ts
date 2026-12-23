/**
 * The keyframe maths of a clip's framing (#513): how a crop travels between
 * keyframes, and what happens to it when the clip's length changes. Pure, and
 * shared by the change engine, the compiler, the automatic editor and the
 * Studio, so all of them mean the same crop at a frame.
 */
import type { Keyframe, Rect } from "@/types/production";

type Ease = NonNullable<Keyframe<unknown>["ease"]>;

/** How far along a segment is at `u` in [0, 1] under an ease; `hold` stays at the start until the segment ends. */
export function easeAt(kind: Ease, u: number): number {
  switch (kind) {
    case "linear":
      return u;
    case "ease-in":
      return u * u;
    case "ease-out":
      return 1 - (1 - u) * (1 - u);
    case "ease-in-out":
      return u * u * (3 - 2 * u);
    case "hold":
      return 0;
  }
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The crop at `frame`: constant before the first keyframe and after the last. `frames` holds at least one. */
export function rectAt(frames: readonly Keyframe<Rect>[], frame: number): Rect {
  const next = frames.findIndex((k) => k.frame > frame);
  if (next === 0) return { ...frames[0].value };
  if (next < 0) return { ...frames[frames.length - 1].value };
  const a = frames[next - 1];
  const b = frames[next];
  const t = easeAt(b.ease ?? "linear", (frame - a.frame) / (b.frame - a.frame));
  return { x: mix(a.value.x, b.value.x, t), y: mix(a.value.y, b.value.y, t), width: mix(a.value.width, b.value.width, t), height: mix(a.value.height, b.value.height, t) };
}

/**
 * A still's framing after its length changes from `from` to `to` frames: the
 * same move over the new length, so a push-in still ends on the last frame. A
 * keyframe that would share a frame with the one after it is left out.
 */
export function stretchFraming(frames: readonly Keyframe<Rect>[], from: number, to: number): Keyframe<Rect>[] {
  const moved = frames.map((k) => ({ ...k, frame: Math.min(to, Math.round((k.frame * to) / from)) }));
  return moved.filter((k, i) => i === moved.length - 1 || k.frame < moved[i + 1].frame);
}

/**
 * A still's framing cut at `at` frames from its start: a move under way at
 * the cut ends the first half and begins the second with the crop shown
 * there, so it runs on across the cut. A move finished before the cut leaves
 * the first half as it was.
 */
export function splitFraming(frames: readonly Keyframe<Rect>[], at: number): { left: Keyframe<Rect>[]; right: Keyframe<Rect>[] } {
  if (frames.length === 0) return { left: [], right: [] };
  const cut = rectAt(frames, at);
  const before = frames.filter((k) => k.frame < at);
  // The keyframe the crop is travelling to at the cut, or has just reached there: its ease is that segment's.
  const to = frames.find((k) => k.frame >= at);
  return {
    left: to ? [...before, { frame: at, value: cut, ...(to.ease && before.length > 0 ? { ease: to.ease } : {}) }] : before,
    right: [{ frame: 0, value: cut }, ...frames.filter((k) => k.frame > at).map((k) => ({ ...k, frame: k.frame - at }))],
  };
}
