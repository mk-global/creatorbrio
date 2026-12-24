"use client";

/**
 * A motion graphic, played (#528). It is the overlay document a video draws,
 * in an `<iframe sandbox="">` the size of the reference canvas, scaled to fit:
 * what is seen here is what is exported. The document plays by itself; pausing
 * and scrubbing load it again at that frame, in a second frame behind the one
 * on screen, so the picture never blinks.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";

import type { MotionPreviewView } from "@/lib/video/motion/library-types";
import { REFERENCE, type CanvasLayout } from "@/lib/video/motion/types";
import { previewOverlayAt, previewOverlayPlaying } from "@/lib/video/render/overlay-time";
import { cn } from "@/lib/utils";

/** Behind a graphic that does not cover the picture, something like footage, so a light and a dark one both show. */
const GROUND = "bg-[radial-gradient(120%_90%_at_75%_10%,#8b95a3_0%,#4d5665_45%,#252a34_100%)]";

const stillness = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The picture alone. `at` is a frame to hold, or `null` to play from the start; `turn` changes to play again. */
export function GraphicStage({ preview, layout, at, from = 0, turn = 0, onStart, className }: { preview: MotionPreviewView | null; layout: CanvasLayout; at: number | null; from?: number; turn?: number; onStart?: () => void; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const frames = useRef<(HTMLIFrameElement | null)[]>([null, null]);
  const front = useRef(0);
  const loading = useRef(false);
  const wanted = useRef<string | null>(null);
  const [scale, setScale] = useState(0);
  const canvas = REFERENCE[layout];

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const fit = () => setScale(element.clientWidth / canvas.width);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [canvas.width]);

  const load = useCallback((srcdoc: string) => {
    if (loading.current) {
      wanted.current = srcdoc;
      return;
    }
    const back = frames.current[1 - front.current];
    if (!back) return;
    loading.current = true;
    back.srcdoc = srcdoc;
  }, []);

  useEffect(() => {
    if (!preview) return;
    load(at === null ? previewOverlayPlaying(preview, from / preview.fps) : previewOverlayAt(preview, at, preview.fps));
  }, [preview, at, from, turn, load]);

  const loaded = (index: number) => {
    if (!loading.current || index === front.current) return;
    loading.current = false;
    front.current = index;
    frames.current[index]!.style.visibility = "visible";
    frames.current[1 - index]!.style.visibility = "hidden";
    const next = wanted.current;
    wanted.current = null;
    if (next !== null) load(next);
    else onStart?.();
  };

  return (
    <div ref={box} className={cn("relative overflow-hidden", GROUND, className)} style={{ aspectRatio: `${canvas.width} / ${canvas.height}` }}>
      {[0, 1].map((i) => (
        <iframe
          key={i}
          ref={(node) => {
            frames.current[i] = node;
          }}
          sandbox=""
          title="Motion graphic"
          aria-hidden
          tabIndex={-1}
          width={canvas.width}
          height={canvas.height}
          onLoad={() => loaded(i)}
          style={{ transform: `scale(${scale})`, visibility: "hidden" }}
          className="pointer-events-none absolute top-0 left-0 block max-w-none origin-top-left border-0"
        />
      ))}
    </div>
  );
}

/** The picture with play, a scrubber and its time. It loops, unless the person asked their system for less motion. */
export function GraphicPlayer({ preview, layout, className }: { preview: MotionPreviewView | null; layout: CanvasLayout; className?: string }) {
  const [playing, setPlaying] = useState(() => !stillness());
  const [frame, setFrame] = useState(0);
  const [from, setFrom] = useState(0);
  const [turn, setTurn] = useState(0);
  const [held, setHeld] = useState<number | null>(null);
  const started = useRef<number | null>(null);
  const last = (preview?.frames ?? 1) - 1;
  const fps = preview?.fps ?? 30;

  const play = useCallback((start: number) => {
    started.current = null;
    setFrom(start);
    setFrame(start);
    setHeld(null);
    setTurn((n) => n + 1);
    setPlaying(true);
  }, []);

  // The clock starts when the document on screen does, and follows it.
  useEffect(() => {
    if (!playing || !preview) return;
    let request = 0;
    const tick = () => {
      if (started.current !== null) {
        const now = from + Math.floor(((performance.now() - started.current) / 1000) * fps);
        setFrame(Math.min(last, now));
        // A breath at the end, then again from the start.
        if (now > last + fps * 0.6) return play(0);
      }
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
    // Each turn has a clock of its own: playing again from the same moment changes nothing else here.
  }, [playing, preview, from, turn, fps, last, play]);

  // Another document (an edit) plays from its start, or holds the moment looked at.
  const [shown, setShown] = useState(preview);
  if (preview !== shown) {
    setShown(preview);
    if (playing) {
      setFrom(0);
      setFrame(0);
    } else if (preview) setHeld(shown ? Math.min(frame, preview.frames - 1) : preview.posterFrame);
  }

  const hold = (at: number) => {
    setPlaying(false);
    setFrame(at);
    setHeld(at);
  };
  const time = (f: number) => (f / fps).toFixed(1);

  return (
    <div className={className}>
      <div className="paper mx-auto" style={layout === "tall" ? { width: "min(100%, calc(52vh * 9 / 16))" } : undefined}>
        <GraphicStage preview={preview} layout={layout} at={playing ? null : (held ?? preview?.posterFrame ?? 0)} from={from} turn={turn} onStart={() => (started.current = performance.now())} />
      </div>
      <div className="mt-3 flex items-center gap-2">
        <button type="button" className="btn btn-quiet btn-sm btn-icon" disabled={!preview} aria-label={playing ? "Pause" : "Play"} onClick={() => (playing ? hold(frame) : play(frame >= last ? 0 : frame))}>
          {playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
        </button>
        <button type="button" className="btn btn-quiet btn-sm btn-icon" disabled={!preview} aria-label="Play from the start" onClick={() => play(0)}>
          <RotateCcw className="size-4" aria-hidden />
        </button>
        <input type="range" min={0} max={last} value={Math.min(frame, last)} disabled={!preview} onChange={(e) => hold(Number(e.target.value))} aria-label="Moment" aria-valuetext={`${time(frame)} seconds`} className="min-w-0 flex-1 accent-[var(--color-ink)]" />
        <span className="meta shrink-0 text-graphite">
          {time(Math.min(frame, last))} / {time(last + 1)} s
        </span>
      </div>
    </div>
  );
}
