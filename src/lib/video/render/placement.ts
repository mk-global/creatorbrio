/**
 * Cover-fit placement of a picture on the canvas (#144), in upright display
 * pixels and integer arithmetic only, so the export's `scale` and `crop` and
 * the preview's element box (`layerBox` in `plan.ts`) use the same numbers.
 */
import type { VideoFacts } from "@/lib/video/media/facts";
import { easeAt } from "@/lib/video/production/framing";
import type { Keyframe, Rect } from "@/types/production";
import type { CoverPlacement, FrameWindow } from "./plan";

export interface Size {
  width: number;
  height: number;
}

/**
 * The upright size a player shows: the coded size, with width and height
 * swapped for a quarter turn. Still images carry the same picture facts as
 * video (`facts.ts`), their rotation read from the decoded frame's EXIF
 * orientation, so this serves both.
 */
export function displaySize(picture: Pick<VideoFacts, "width" | "height" | "rotation">): Size {
  const quarterTurn = picture.rotation === 90 || picture.rotation === 270;
  return quarterTurn ? { width: picture.height, height: picture.width } : { width: picture.width, height: picture.height };
}

/**
 * Scales the picture by `s = max(W / dw, H / dh)` so it covers the canvas,
 * never rounding below the canvas on either side, and centres the canvas
 * window on it. Where the scaled picture is wider (or taller) than the canvas
 * by an odd number of pixels, the extra pixel is on the right (or bottom).
 */
export function coverPlacement(display: Size, canvas: Size): CoverPlacement {
  const s = Math.max(canvas.width / display.width, canvas.height / display.height);
  const scaledWidth = Math.max(canvas.width, Math.round(display.width * s));
  const scaledHeight = Math.max(canvas.height, Math.round(display.height * s));
  return {
    scaledWidth,
    scaledHeight,
    offsetX: Math.floor((scaledWidth - canvas.width) / 2),
    offsetY: Math.floor((scaledHeight - canvas.height) / 2),
  };
}

/** The closest a still may be framed: beyond this a source pixel is a visible block. */
export const MAX_FRAMING_ZOOM = 8;

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * A still's framing as windows on its scaled picture (#513): the largest part
 * of each crop with the canvas's shape, centred in it, so a crop of the whole
 * picture is the cover placement itself. Answers what is wrong instead when a
 * crop leaves the picture or is closer than `MAX_FRAMING_ZOOM`.
 */
export function framingWindows(framing: readonly Keyframe<Rect>[], display: Size, canvas: Size, placement: CoverPlacement): FrameWindow[] | { problem: string } {
  const sx = placement.scaledWidth / display.width;
  const sy = placement.scaledHeight / display.height;
  const shape = canvas.width / canvas.height;
  const windows: FrameWindow[] = [];
  for (const { frame, value, ease } of framing) {
    // Half a source pixel of slack, for crops worked out in fractions.
    if (value.x < -0.5 || value.y < -0.5 || value.x + value.width > display.width + 0.5 || value.y + value.height > display.height + 0.5) return { problem: "a still's framing must stay inside its picture" };
    const crop = { x: value.x * sx, y: value.y * sy, width: value.width * sx, height: value.height * sy };
    const width = Math.min(crop.width, crop.height * shape, placement.scaledWidth, placement.scaledHeight * shape);
    const height = width / shape;
    if (width * MAX_FRAMING_ZOOM < canvas.width) return { problem: `a still cannot be framed closer than ${MAX_FRAMING_ZOOM} times` };
    const inside = (at: number, size: number, whole: number) => round3(Math.min(Math.max(at, 0), whole - size));
    windows.push({
      frame,
      x: inside(crop.x + (crop.width - width) / 2, width, placement.scaledWidth),
      y: inside(crop.y + (crop.height - height) / 2, height, placement.scaledHeight),
      width: round3(width),
      height: round3(height),
      ...(ease && ease !== "linear" ? { ease } : {}),
    });
  }
  return windows;
}

/** The window shown at a frame of the clip: constant before the first and after the last. */
export function windowAt(windows: readonly FrameWindow[], frame: number): Omit<FrameWindow, "frame" | "ease"> {
  const next = windows.findIndex((w) => w.frame > frame);
  const at = next === 0 ? windows[0] : next < 0 ? windows[windows.length - 1] : null;
  if (at) return { x: at.x, y: at.y, width: at.width, height: at.height };
  const a = windows[next - 1];
  const b = windows[next];
  const t = easeAt(b.ease ?? "linear", (frame - a.frame) / (b.frame - a.frame));
  const mix = (from: number, to: number) => from + (to - from) * t;
  return { x: mix(a.x, b.x), y: mix(a.y, b.y), width: mix(a.width, b.width), height: mix(a.height, b.height) };
}
