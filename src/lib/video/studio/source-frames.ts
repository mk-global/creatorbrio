/**
 * The frames of a source video, for choosing the one a held frame shows
 * (#513). A held frame is stored as a source time in microseconds; a person
 * steps by the video's own frames, which can run at another rate than the
 * timeline. A frame starts at `index / rate` seconds, written to the nearest
 * microsecond, and is on screen until the next one starts.
 */
import type { MediaView } from "./types";

export interface SourceFrames {
  /** Frames per second, as a rational. */
  rate: { num: number; den: number };
  /** The last frame's index. */
  last: number;
}

/** The slack the preview and the export allow a rounded time (`HELD_TOLERANCE_US`). */
const ROUNDING_US = 100;

/** The media's frames: its own rate, or the timeline's when its own is not known. Null without a length or a picture. */
export function sourceFrames(media: MediaView | undefined, fps: number): SourceFrames | null {
  const durationUs = media?.facts.durationUs;
  if (!media?.facts.video || durationUs === undefined || durationUs <= 0) return null;
  const own = media.facts.video.frameRate;
  const rate = own && own.num > 0 && own.den > 0 ? own : { num: fps, den: 1 };
  let last = Math.max(0, Math.ceil((durationUs * rate.num) / (1_000_000 * rate.den)));
  while (last > 0 && frameStartUs({ rate, last }, last) >= durationUs) last--;
  return { rate, last };
}

/** When a frame starts, in whole microseconds. */
export function frameStartUs(frames: SourceFrames, index: number): number {
  return Math.round((index * 1_000_000 * frames.rate.den) / frames.rate.num);
}

/** The frame on screen at a source time. */
export function frameIndexAt(frames: SourceFrames, us: number): number {
  const index = Math.floor(((us + ROUNDING_US) * frames.rate.num) / (1_000_000 * frames.rate.den));
  return Math.min(Math.max(0, index), frames.last);
}

/** The source time one frame before or after the frame on screen at `us`, or null at the video's end. */
export function stepFrameUs(frames: SourceFrames, us: number, direction: -1 | 1): number | null {
  const to = frameIndexAt(frames, us) + direction;
  return to < 0 || to > frames.last ? null : frameStartUs(frames, to);
}

/** A moment of the source for people: `m:ss.hh`, or `h:mm:ss.hh` past an hour. Rounded down, so it never reads as after the frame. */
export function momentLabel(us: number): string {
  const hundredths = Math.floor(Math.max(0, us + ROUNDING_US) / 10_000);
  const two = (n: number) => String(n).padStart(2, "0");
  const seconds = Math.floor(hundredths / 100);
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return `${h > 0 ? `${h}:${two(m)}` : m}:${two(s)}.${two(hundredths % 100)}`;
}
