/**
 * How a narrator scene with chosen pictures is laid out (#513): when each
 * picture's line is said, the frames held and the cards shown then, the held
 * shot's own footage running up to the frame and on from it, so motion stops
 * and resumes without a jump, and other footage for the rest of the scene.
 * Pure and deterministic: the same take, pictures and film always give the
 * same shots, and they always fill the scene exactly.
 */
import { spokenWords, type TakeWord } from "@/lib/video/production/narration";
import { framesToSourceSpanUs, MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import type { FrameRate, Keyframe, Rect, SourceRange } from "@/types/production";
import type { Stretch } from "./held-frames";

/** One shot of a scene laid out with pictures, `frames` long: moving footage, a held frame, or a card's words on the brand background. */
export type SceneShot =
  | { kind: "film"; frames: number; source: SourceRange; /** The film's own sound under the narration (#554); absent leaves it silent. */ gainDb?: Keyframe<number>[]; /** It moves on from a frame held before it, let go in a silence (#554). */ released?: true }
  | { kind: "hold"; frames: number; mediaId: string; frameUs: number; framing?: Keyframe<Rect>[] }
  | { kind: "card"; frames: number; text: string };

/** The seconds a picture is shown, at least and at most, whatever its line's length. */
const HOLD_SECONDS = [3, 6] as const;
const CARD_SECONDS = [2.5, 5] as const;
/** The shortest piece of motion shown: anything shorter flashes by, so the picture beside it lasts that much longer instead. */
const LEAST_MOTION_SECONDS = 0.8;

/** When a line is said, in frames from its scene's start: from its first word to the next line's, or the scene's end. */
export interface LineTime {
  from: number;
  to: number;
}

/** The frame each word of a scene is said at, by its place among them: by its take's words when they are the lines' own, else in proportion. */
function saidAt(total: number, words: readonly TakeWord[] | null, frames: number, fps: FrameRate): (word: number) => number {
  return (word) => Math.min(frames, Math.round(words?.length === total ? (words[word]?.startUs ?? 0) * (fps / MICROSECONDS_PER_SECOND) : (frames * word) / Math.max(1, total)));
}

/** When each of a scene's spoken lines is said: by its take's words when they are the lines' own, else in proportion to the lines' words. */
export function lineTimes(lines: readonly string[], words: readonly TakeWord[] | null, frames: number, fps: FrameRate): LineTime[] {
  const counts = lines.map((text) => spokenWords(text).length);
  const at = saidAt(counts.reduce((sum, n) => sum + n, 0), words, frames, fps);
  const starts: number[] = [];
  let said = 0;
  for (const count of counts) {
    starts.push(Math.max(starts.at(-1) ?? 0, at(said)));
    said += count;
  }
  return starts.map((from, i) => ({ from, to: starts[i + 1] ?? frames }));
}

/** The frame each word of each line is said at (#531), as `lineTimes` tells when a line is. */
export function wordTimes(lines: readonly string[], words: readonly TakeWord[] | null, frames: number, fps: FrameRate): number[][] {
  const counts = lines.map((text) => spokenWords(text).length);
  const at = saidAt(counts.reduce((sum, n) => sum + n, 0), words, frames, fps);
  let said = 0;
  return counts.map((count) => Array.from({ length: count }, () => at(said++)));
}

export type ShownPicture =
  | { kind: "hold"; mediaId: string; frameUs: number; stretch: Stretch; framing: (frames: number) => Keyframe<Rect>[] }
  | { kind: "card"; text: string };

interface Window {
  start: number;
  end: number;
  shows: ShownPicture;
}

export interface PictureLayout {
  fps: FrameRate;
  /** The scene's length, which the shots fill exactly. */
  frames: number;
  pictures: ReadonlyArray<LineTime & { shows: ShownPicture }>;
  /** The longest piece of moving footage, in frames, and the lengths a stretch of it, starting so many frames into the scene, is cut into. */
  longest: number;
  pieces: (frames: number, at: number) => number[];
  /** What the film beside a held frame must not show of its video: it stops there. The frame itself is shown all the same. */
  avoid: (mediaId: string) => readonly SourceRange[];
  /** What else is shown for a length or the start of it, given what the scene shows already and how many frames into the scene it starts; null when there is nothing. */
  film: (frames: number, used: readonly SourceRange[], at: number) => SceneShot | null;
}

/** When each picture is on screen: about its line, inside the scene, touching what is beside it or leaving room for motion. One that would start before the last ends is left out. */
function windowsOf({ fps, frames, pictures }: PictureLayout, least: number): Window[] {
  const windows: Window[] = [];
  for (const { from, to, shows } of pictures) {
    const [min, max] = shows.kind === "card" ? CARD_SECONDS : HOLD_SECONDS;
    const length = Math.min(frames, Math.max(Math.ceil(min * fps), Math.min(Math.floor(max * fps), to - from)));
    const start = Math.min(from, frames - length);
    const last = windows.at(-1);
    if (start < (last?.end ?? 0)) continue;
    const near = start - (last?.end ?? 0) < least;
    if (near && last) last.end = start;
    windows.push({ start: near && !last ? 0 : start, end: start + length, shows });
  }
  const last = windows.at(-1);
  if (last && frames - last.end < least) last.end = frames;
  return windows;
}

/** The frames of its own shot that can play after a held frame, or before it, up to what the scene shows already or must not show. */
function playable(window: Window | undefined, way: "after" | "before", used: readonly SourceRange[], { fps, longest, avoid }: PictureLayout): number {
  if (window?.shows.kind !== "hold") return 0;
  const { mediaId, frameUs, stretch } = window.shows;
  let { inUs, outUs } = stretch;
  for (const r of [...used, ...avoid(mediaId)]) {
    if (r.mediaId !== mediaId) continue;
    if (r.outUs <= frameUs) inUs = Math.max(inUs, r.outUs);
    else if (r.inUs >= frameUs) outUs = Math.min(outUs, r.inUs);
    else return 0;
  }
  return Math.min(longest, Math.max(0, Math.floor(((way === "after" ? outUs - frameUs : frameUs - inUs) * fps) / MICROSECONDS_PER_SECOND)));
}

/**
 * How `gap` frames of motion are shared by the last hold's shot playing on, the next one's running up, and other
 * footage between, none of them shorter than `least`. What fits nowhere (`grow`) is added to the picture beside it.
 */
function share(gap: number, after: number, before: number, least: number): { after: number; fill: number; before: number; grow: number } {
  const on = after >= least;
  const up = before >= least;
  let a = 0;
  let b = 0;
  if (on && up && gap >= 2 * least) {
    a = Math.min(after, Math.max(Math.floor(gap / 2), gap - before));
    b = Math.min(before, gap - a);
  } else if (on && !(up && after < gap && before >= gap)) a = Math.min(after, gap);
  else if (up) b = Math.min(before, gap);
  const fill = gap - a - b;
  const short = least - fill;
  if (fill === 0 || short <= 0) return { after: a, fill, before: b, grow: 0 };
  if (a - short >= least) return { after: a - short, fill: least, before: b, grow: 0 };
  if (b - short >= least) return { after: a, fill: least, before: b - short, grow: 0 };
  return { after: a, fill: 0, before: b, grow: fill };
}

/** The film a scene's shots show, held frames as the moment they hold: what is not offered again as footage. */
export const shotRanges = (shots: readonly SceneShot[]): SourceRange[] =>
  shots.flatMap((s) => (s.kind === "film" ? [s.source] : s.kind === "hold" ? [{ mediaId: s.mediaId, inUs: s.frameUs, outUs: s.frameUs + 1 }] : []));

/** A time filled with film: one shot, or several where the one chosen is shorter than the time (#554); null when nothing can fill it. */
export function fillTime(frames: number, at: number, used: readonly SourceRange[], film: PictureLayout["film"]): SceneShot[] | null {
  const shots: SceneShot[] = [];
  for (let left = frames; left > 0; ) {
    const shot = film(left, [...used, ...shotRanges(shots)], at + frames - left);
    if (!shot || shot.frames < 1) return null;
    shots.push(shot);
    left -= shot.frames;
  }
  return shots;
}

/** The shots of a scene with pictures, in order, or null when none can be shown or the rest of the scene cannot be filled. */
export function layoutPictures(layout: PictureLayout): SceneShot[] | null {
  const { fps, frames } = layout;
  const least = Math.ceil(LEAST_MOTION_SECONDS * fps);
  const windows = windowsOf(layout, least);
  if (windows.length === 0) return null;
  const moment = (w: Window): SourceRange[] => (w.shows.kind === "hold" ? [{ mediaId: w.shows.mediaId, inUs: w.shows.frameUs, outUs: w.shows.frameUs + 1 }] : []);
  const used: SourceRange[] = [];
  /** A held shot's own footage, `n` frames up to its frame or on from it. */
  const run = (w: Window | undefined, way: "after" | "before", n: number): SourceRange | null => {
    if (n === 0 || w?.shows.kind !== "hold") return null;
    const { mediaId, frameUs } = w.shows;
    const span = framesToSourceSpanUs(n, fps);
    return way === "after" ? { mediaId, inUs: frameUs, outUs: frameUs + span } : { mediaId, inUs: frameUs - span, outUs: frameUs };
  };

  // Every hold's own footage is settled first, so nothing found for the rest of the scene repeats it.
  const gaps = [...windows, undefined].map((next, i) => {
    const prev = windows[i - 1];
    const gap = (next?.start ?? frames) - (prev?.end ?? 0);
    const others = (own: Window | undefined) => [...used, ...windows.filter((w) => w !== own).flatMap(moment)];
    const on = playable(prev, "after", others(prev), layout);
    const up = playable(next, "before", others(next), layout);
    let shared = share(gap, on, up, least);
    let after = run(prev, "after", shared.after);
    let before = run(next, "before", shared.before);
    if (after && before && after.mediaId === before.mediaId && after.inUs < before.outUs && before.inUs < after.outUs) {
      // Two holds of one shot: it plays on from the first, and is not shown again on its way to the second.
      shared = share(gap, on, 0, least);
      after = run(prev, "after", shared.after);
      before = null;
    }
    if (prev) prev.end += shared.grow;
    else if (next) next.start -= shared.grow;
    for (const r of [after, before]) if (r) used.push(r);
    return { after, afterFrames: shared.after, fill: shared.fill, before, beforeFrames: shared.before };
  });

  used.push(...windows.flatMap(moment));
  const shots: SceneShot[] = [];
  for (const [i, gap] of gaps.entries()) {
    if (gap.after) shots.push({ kind: "film", frames: gap.afterFrames, source: gap.after });
    const before = shots.reduce((sum, s) => sum + s.frames, 0);
    let at = before;
    for (const length of gap.fill > 0 ? layout.pieces(gap.fill, before) : []) {
      const filled = fillTime(length, at, used, layout.film);
      if (!filled) return null;
      at += length;
      used.push(...shotRanges(filled));
      shots.push(...filled);
    }
    if (gap.before) shots.push({ kind: "film", frames: gap.beforeFrames, source: gap.before });
    const window = windows[i];
    if (!window) continue;
    const length = window.end - window.start;
    if (window.shows.kind === "card") {
      shots.push({ kind: "card", frames: length, text: window.shows.text });
      continue;
    }
    const { mediaId, frameUs, framing } = window.shows;
    const moves = framing(length);
    shots.push({ kind: "hold", frames: length, mediaId, frameUs, ...(moves.length > 0 ? { framing: moves } : {}) });
  }
  return shots;
}
