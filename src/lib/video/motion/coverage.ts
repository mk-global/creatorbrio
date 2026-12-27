/**
 * When a graphic hides everything under it (#528), for the usage report: the
 * frames on which a layer that fills the canvas is opaque and at rest. It is
 * told from the design and where the clip puts it, and errs towards not covering, so film under a
 * graphic is counted unless it certainly cannot be seen.
 */
import type { ClipFrame } from "@/lib/video/capabilities/types";
import type { OutputFormat } from "@/types/production";
import { layoutFor } from "./layout";
import { TimeMap } from "./timing";
import type { Color, Fill, Layer, MotionGraphic } from "./types";

const opaque = (color: Color): boolean => !color.includes("/") || color.endsWith("/100");
const solid = (fill: Fill | undefined): boolean => (typeof fill === "string" ? opaque(fill) : fill !== undefined && (fill.type === "linear" || fill.type === "radial") && fill.stops.every((s) => opaque(s.color)));

/** What each property is when a layer is wholly there. */
const REST: Partial<Record<string, number>> = { x: 0, y: 0, rotate: 0, opacity: 1, tiltX: 0, tiltY: 0, blur: 0 };

/** From when to when, in design seconds, a layer hides what is under it; null when it never surely does. */
function hidden(layer: Layer, layout: "wide" | "tall", duration: number): [number, number] | null {
  if (!layer.bleed || (layer.only && layer.only !== layout) || layer.if || layer.blend || (layer.opacity ?? 1) < 1 || (layer.rotate ?? 0) !== 0) return null;
  // Pictures may be transparent, and a shape with round corners shows what is behind them.
  if (!((layer.type === "rect" || layer.type === "group") && solid(layer.fill) && (layer.radius === undefined || layer.radius === 0))) return null;
  let [from, to] = [0, duration];
  for (const track of layer.tracks ?? []) {
    if (track.prop === "zoom" || track.prop === "panX" || track.prop === "panY" || track.prop === "draw") continue;
    // How far it goes depends on a number, so it may stop short of the edge.
    if (track.prop !== "color" && track.by) return null;
    if (track.prop === "color") {
      if (!track.keys.every((k) => opaque(k[1]))) return null;
      continue;
    }
    const there = (v: number) => (track.prop.startsWith("scale") ? v >= 1 : track.prop === "reveal" ? v === 1 : v === REST[track.prop]);
    if (track.keys.every((k) => there(k[1]))) continue;
    if (track.loop) return null;
    const first = track.keys.findIndex((k) => there(k[1]));
    if (first === -1) return null;
    let last = first;
    while (last + 1 < track.keys.length && there(track.keys[last + 1][1])) last++;
    if (first > 0) from = Math.max(from, track.keys[first][0]);
    if (last < track.keys.length - 1) to = Math.min(to, track.keys[last][0]);
  }
  return to > from ? [from, to] : null;
}

/** The clip's frames, from the first to before the last, on which nothing under the graphic can be seen. */
export function coverage(graphic: MotionGraphic, clip: ClipFrame): { fromFrame: number; toFrame: number } | null {
  // Moved or made smaller, it leaves a part of the canvas open.
  const { x, y, scale } = graphic.place;
  if (50 * scale - 50 < Math.max(Math.abs(x), Math.abs(y))) return null;
  const layout = layoutFor(clip.canvas);
  const time = new TimeMap(graphic.design, clip.durationFrames / clip.fps, graphic.speed);
  let best: { fromFrame: number; toFrame: number } | null = null;
  for (const layer of graphic.design.layers) {
    const span = hidden(layer, layout, graphic.design.duration);
    if (!span) continue;
    const found = { fromFrame: Math.ceil(time.at(span[0]) * clip.fps - 1e-6), toFrame: Math.floor(time.at(span[1]) * clip.fps + 1e-6) };
    if (found.toFrame > found.fromFrame && (!best || found.toFrame - found.fromFrame > best.toFrame - best.fromFrame)) best = found;
  }
  return best;
}

/** Whether a graphic shown at its own length fills the picture, or leaves the film in view. */
export const covers = (graphic: MotionGraphic, { fps, ...canvas }: Pick<OutputFormat, "width" | "height" | "fps">): boolean =>
  coverage(graphic, { canvas, fps, durationFrames: Math.max(1, Math.round((graphic.design.duration / graphic.speed) * fps)) }) !== null;
