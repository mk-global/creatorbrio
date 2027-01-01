/**
 * The frames a transition takes (#615). It lies over the cut and moves
 * nothing: the pictures it needs beyond the cut are more of the same film,
 * and where the film changes there, or ends, the transition leans to the side
 * that has more, and only then does film run slower under it (`filmFrame`).
 */
import type { TransitionRecipe } from "@/types/picture";
import { channelAt } from "./recipe";

/** The share of a shot a transition may take, so that the shot is still seen and two never meet. */
const SHARE = 0.5;
/** The shortest a transition can be and still be one. */
const LEAST_FRAMES = 3;

export interface Placed {
  /** Frames before the cut and from it on. */
  before: number;
  after: number;
}

/** Where the outgoing picture gives way at once, as a share of the transition. */
function switchAt(recipe: TransitionRecipe): number {
  for (let i = 0; i <= 200; i++) if (channelAt(recipe.mix.channels.mix, 0, i / 200) >= 0.5) return i / 200;
  return 0.5;
}

/** `room` is how many frames more each picture can be shown beyond the cut; `shots` how long they are, and `beside` what its track leaves free on each side of the cut. Null when there is too little for it. */
export function placeTransition(recipe: TransitionRecipe, frames: number, shots: { out: number | null; in: number }, room: { out: number; in: number }, beside: Placed = { before: Infinity, after: Infinity }): Placed | null {
  const most = { before: shots.out === null ? 0 : Math.min(beside.before, Math.floor(shots.out * SHARE)), after: Math.min(beside.after, Math.floor(shots.in * SHARE)) };
  let before: number;
  let whole = frames;
  if (shots.out === null) {
    // Out of nothing: it begins with its shot.
    before = 0;
  } else if (recipe.mix.shape === "cut") {
    const at = switchAt(recipe);
    whole = Math.min(frames, at > 0 ? Math.floor(most.before / at) : frames, at < 1 ? Math.floor(most.after / (1 - at)) : frames);
    before = Math.round(whole * at);
  } else {
    whole = Math.min(frames, most.before + most.after);
    const half = whole / 2;
    const [least, highest] = [whole - room.out, room.in];
    const wanted = least <= highest ? Math.min(highest, Math.max(least, half)) : room.in + room.out > 0 ? (whole * room.in) / (room.in + room.out) : half;
    // The new shot's first frame is always part of it, so that the cut itself is never seen.
    before = Math.round(Math.min(most.before, whole - 1, Math.max(whole - most.after, wanted)));
  }
  const after = Math.min(most.after, whole - before);
  return before + after < Math.min(LEAST_FRAMES, frames) || after < 1 ? null : { before, after };
}
