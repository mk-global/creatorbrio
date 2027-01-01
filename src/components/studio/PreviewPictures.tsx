"use client";

/**
 * Transitions and effects in the preview (#615): one canvas for each track
 * that has any, over that track's pictures and shown only at the frames that
 * are treated. It draws what `drawingAt` says from the elements already in the
 * page, with the engine and the shaders the export uses, so both show the
 * same. Where a picture is not there yet the last one drawn stays. A browser
 * that cannot draw them, without WebGL or having lost it, shows the film as it
 * is, and `onUndrawn` has that told: the export has them all the same.
 */
import { useEffect, useMemo, useRef } from "react";

import { drawingAt, treatedRanges } from "@/lib/video/picture/drawing";
import { pictureEngine, type EngineSource } from "@/lib/video/picture/engine";
import { LAYER, MIX, VERTEX } from "@/lib/video/picture/shader";
import type { RenderPlan } from "@/lib/video/render/plan";
import type { Playhead } from "@/lib/video/studio/playhead";
import { sourceWindow } from "@/lib/video/studio/preview-layout";

/** The longer side it is drawn at: that of the previews' own files. */
const LONG_SIDE = 960;

/** A clip's picture as its element has it now, or null while it has none. */
function sourceOf(root: Element, plan: RenderPlan, clipId: string, frame: number): (EngineSource & { at: string }) | null {
  const layer = plan.video.find((l) => l.clipId === clipId);
  const el = root.querySelector(`[data-clip-id="${CSS.escape(clipId)}"]`);
  if (!layer || !el) return null;
  const window = sourceWindow(layer, plan.canvas, frame);
  if (el instanceof HTMLVideoElement) return el.readyState >= 2 && el.videoWidth > 0 ? { pixels: el, width: el.videoWidth, height: el.videoHeight, window, at: `${clipId} ${el.currentTime} ${el.seeking}` } : null;
  if (el instanceof HTMLImageElement) return el.complete && el.naturalWidth > 0 ? { pixels: el, width: el.naturalWidth, height: el.naturalHeight, window, at: clipId } : null;
  return null;
}

function TrackPictures({ plan, trackIndex, playhead, onUndrawn }: { plan: RenderPlan; trackIndex: number; playhead: Playhead; onUndrawn: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const latest = useRef(plan);
  useEffect(() => {
    latest.current = plan;
  }, [plan]);
  const { width, height } = plan.canvas;
  const scale = Math.min(1, LONG_SIDE / Math.max(width, height));
  const [w, h] = [Math.round(width * scale), Math.round(height * scale)];

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let engine: ReturnType<typeof pictureEngine> = null;
    try {
      engine = pictureEngine(canvas, { vertex: VERTEX, layer: LAYER, mix: MIX }, w, h);
    } catch (error) {
      console.error("[studio] transitions and effects cannot be drawn", error);
    }
    if (!engine) {
      onUndrawn();
      return;
    }
    let handle = 0;
    let drawn = "";
    const tick = () => {
      handle = requestAnimationFrame(tick);
      const now = latest.current;
      const frame = playhead.currentFrame();
      const drawing = drawingAt(now, trackIndex, frame);
      const root = canvas.parentElement;
      if (!drawing || !root) {
        if (canvas.style.visibility !== "hidden") canvas.style.visibility = "hidden";
        drawn = "";
        return;
      }
      const sources = drawing.layers.map((l) => (l ? sourceOf(root, now, l.clipId, l.frame) : null));
      // A picture that is still coming: what was drawn stays, and at first the film itself shows.
      if (drawing.layers.some((l, i) => l && !sources[i])) return;
      const key = JSON.stringify([frame, sources.map((s) => s?.at), drawing]);
      if (key !== drawn) {
        engine.draw(drawing, [sources[0], sources[1]], true);
        drawn = key;
        canvas.dataset.frame = String(frame);
      }
      if (canvas.style.visibility !== "visible") canvas.style.visibility = "visible";
    };
    handle = requestAnimationFrame(tick);
    const lost = () => {
      cancelAnimationFrame(handle);
      canvas.style.visibility = "hidden";
      onUndrawn();
    };
    canvas.addEventListener("webglcontextlost", lost);
    return () => {
      cancelAnimationFrame(handle);
      canvas.removeEventListener("webglcontextlost", lost);
    };
  }, [playhead, trackIndex, w, h, onUndrawn]);

  return <canvas ref={ref} data-studio-pictures={trackIndex} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" style={{ zIndex: trackIndex, visibility: "hidden" }} />;
}

export function PreviewPictures({ plan, playhead, onUndrawn }: { plan: RenderPlan; playhead: Playhead; onUndrawn: () => void }) {
  const tracks = useMemo(() => [...new Set(treatedRanges(plan).map((r) => r.trackIndex))], [plan]);
  const { width, height } = plan.canvas;
  return tracks.map((t) => <TrackPictures key={`${t} ${width}x${height}`} plan={plan} trackIndex={t} playhead={playhead} onUndrawn={onUndrawn} />);
}
