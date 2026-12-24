"use client";

/**
 * A motion graphic in the video (#528): what it says and shows here, its look,
 * its length and pace, and where it sits. It belongs to this video: Save is
 * one change set, and the library's graphic is not touched. While something is
 * not saved yet, it plays here as it will look.
 */
import { useEffect, useId, useState } from "react";
import { Eye, Loader2, RefreshCw, Save, Undo2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { GraphicView, MotionPreviewView } from "@/lib/video/motion/library-types";
import { MOTION_LIMITS, type MotionGraphic } from "@/lib/video/motion/types";
import { layoutFor } from "@/lib/video/motion/layout";
import { lengthRange, motionOf, refreshed, setGraphicOps } from "@/lib/video/studio/motion-library";
import type { ProductionOp } from "@/lib/video/studio/types";
import type { GraphicsClip } from "@/types/production";
import { ReadOnlyParams } from "./InspectorClip";
import { GraphicPlayer } from "./motion/GraphicPlayer";
import { MotionFields } from "./motion/MotionFields";
import { problemOf } from "./motion/useMotion";
import { useWorkspace } from "./workspace";

export interface MotionDraft {
  graphic: MotionGraphic;
  /** The length asked for here, in frames; null follows the clip, which may be trimmed on the timeline meanwhile. */
  duration: number | null;
}

interface Props {
  clip: GraphicsClip;
  draft: MotionDraft | null;
  onDraft(draft: MotionDraft | null): void;
}

export function InspectorMotion({ clip, draft, onDraft }: Props) {
  const { api, session, state, media, refreshMedia } = useWorkspace();
  const production = state.view.production;
  const { fps } = production.format;
  const stored = motionOf(clip);
  const [latest, setLatest] = useState<GraphicView | null>(null);
  const fromId = stored?.from?.id ?? null;
  useEffect(() => {
    if (!fromId) return;
    let current = true;
    // It may have been deleted since: then there is nothing newer to offer.
    api.motionGraphic(fromId).then(
      (g) => current && setLatest(g),
      () => current && setLatest(null)
    );
    return () => {
      current = false;
    };
  }, [api, fromId]);
  if (!stored) return <ReadOnlyParams params={clip.capability.params} note="This graphic is not in a shape this form shows, so it is shown as stored." />;

  const { graphic, duration } = draft ?? { graphic: stored, duration: null };
  const frames = duration ?? clip.duration;
  const range = lengthRange(production, clip);
  const change = (next: MotionDraft) => onDraft((next.duration ?? clip.duration) === clip.duration && JSON.stringify(next.graphic) === JSON.stringify(stored) ? null : next);
  const newer = latest !== null && JSON.stringify(latest.content.design) !== JSON.stringify(graphic.design);

  const save = async () => {
    if (!draft || state.busy) return;
    const ops: ProductionOp[] = [];
    if (JSON.stringify(graphic) !== JSON.stringify(stored)) {
      const known = await refreshMedia().then(() => api.listMedia(), () => media);
      ops.push(...setGraphicOps(production, clip.id, graphic, known));
    }
    if (duration !== null && duration !== clip.duration) ops.push({ op: "trimClip", clipId: clip.id, edge: "out", toFrame: clip.start + duration });
    if ((await session.apply(`Edit ${graphic.from?.name ?? "motion graphic"}`.slice(0, 80), ops)) === "applied") onDraft(null);
  };

  return (
    <div className="flex flex-col">
      {draft && <DraftPreview graphic={graphic} layout={layoutFor(production.format)} seconds={frames / fps} />}
      <div className="space-y-6 px-4 py-4">
        <LengthField frames={frames} fps={fps} range={range} onChange={(asked) => change({ graphic, duration: asked })} />
        <MotionFields design={graphic.design} state={graphic} onChange={({ values, style, speed }) => change({ duration, graphic: { ...graphic, values, style, speed } })} />
        <PlaceFields place={graphic.place} onChange={(place) => change({ duration, graphic: { ...graphic, place } })} />
        {newer && (
          <div className="rounded-[10px] bg-ground p-3 text-[12.5px] text-graphite">
            <p>The library has another version of this graphic. This video keeps its own until you take the new one.</p>
            <button type="button" className="btn btn-quiet btn-sm mt-2" onClick={() => change({ duration, graphic: refreshed(graphic, latest.content) })}>
              <RefreshCw className="size-3.5" aria-hidden />
              Take the library&rsquo;s version
            </button>
          </div>
        )}
      </div>
      <div className="sticky bottom-0 flex items-center gap-2 border-t border-border bg-surface px-4 py-3">
        <span className="mr-auto text-[11px] text-muted-foreground" aria-live="polite">
          {draft ? "Unsaved changes" : "Saved"}
        </span>
        <Button type="button" variant="ghost" size="sm" disabled={!draft} onClick={() => onDraft(null)}>
          <Undo2 className="h-3.5 w-3.5" aria-hidden />
          Revert
        </Button>
        <Button type="button" variant="accent" size="sm" disabled={!draft || state.busy} onClick={() => void save()}>
          <Save className="h-3.5 w-3.5" aria-hidden />
          Save
        </Button>
      </div>
    </div>
  );
}

/** What is not saved yet, playing by itself. */
function DraftPreview({ graphic, layout, seconds }: { graphic: MotionGraphic; layout: "wide" | "tall"; seconds: number }) {
  const { api } = useWorkspace();
  const [preview, setPreview] = useState<MotionPreviewView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const key = JSON.stringify([graphic, layout, seconds]);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      api.motionClipPreview(graphic, layout, seconds).then(
        (p) => current && (setPreview(p), setProblem(null)),
        (e) => current && setProblem(problemOf(e))
      );
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // `key` stands for the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key]);
  return (
    <div className="border-b border-border bg-ground px-4 py-3">
      <p className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-foreground">
        {preview ? <Eye className="h-3.5 w-3.5" aria-hidden /> : <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
        As it will look, not in the video yet
      </p>
      <GraphicPlayer preview={preview} layout={layout} className={layout === "tall" ? "mx-auto max-w-[180px]" : undefined} />
      {problem && (
        <p role="alert" className="mt-2 text-[12px] text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

function LengthField({ frames, fps, range, onChange }: { frames: number; fps: number; range: { min: number; max: number }; onChange(frames: number): void }) {
  const id = useId();
  const seconds = String(Math.round((frames / fps) * 100) / 100);
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-[12.5px] font-medium text-ink">
        Length in seconds
      </label>
      <input
        id={id}
        key={seconds}
        type="number"
        step={0.5}
        defaultValue={seconds}
        aria-describedby={`${id}-hint`}
        onBlur={(e) => {
          const typed = Math.round(Number(e.target.value) * fps);
          const next = e.target.value.trim() === "" || !Number.isFinite(typed) ? frames : Math.min(range.max, Math.max(range.min, typed));
          e.target.value = String(Math.round((next / fps) * 100) / 100);
          if (next !== frames) onChange(next);
        }}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="h-9 w-28 rounded-[8px] bg-sheet px-2.5 text-[13px] text-ink tabular-nums shadow-[inset_0_0_0_1px_var(--color-field)] focus-visible:outline-2 focus-visible:outline-offset-1"
      />
      <p id={`${id}-hint`} className="mt-1 text-[12px] text-graphite">
        Its entrance and exit keep their pace; the middle holds for longer or shorter.
      </p>
    </div>
  );
}

function PlaceFields({ place, onChange }: { place: MotionGraphic["place"]; onChange(place: MotionGraphic["place"]): void }) {
  const id = useId();
  const moved = place.x !== 0 || place.y !== 0 || place.scale !== 1;
  const row = (key: "x" | "y" | "scale", label: string, min: number, max: number, step: number, value: number, text: string) => (
    <div>
      <div className="mb-0.5 flex justify-between text-[12.5px]">
        <label htmlFor={`${id}-${key}`} className="font-medium text-ink">
          {label}
        </label>
        <span className="text-graphite tabular-nums">{text}</span>
      </div>
      <input id={`${id}-${key}`} type="range" min={min} max={max} step={step} value={value} aria-valuetext={text} onChange={(e) => onChange({ ...place, [key]: key === "scale" ? Number(e.target.value) / 100 : Number(e.target.value) })} className="block w-full accent-[var(--color-ink)]" />
    </div>
  );
  return (
    <section aria-labelledby={`${id}-title`}>
      <div className="mb-3 flex min-h-7 items-center justify-between">
        <h3 id={`${id}-title`} className="text-[14px] font-semibold text-ink">
          Place in the picture
        </h3>
        {moved && (
          <button type="button" className="btn btn-ghost btn-sm !h-7 !px-2 !text-[12px]" onClick={() => onChange({ x: 0, y: 0, scale: 1 })}>
            As designed
          </button>
        )}
      </div>
      <div className="space-y-3">
        {row("x", "Across", -100, 100, 1, place.x, `${place.x}%`)}
        {row("y", "Down", -100, 100, 1, place.y, `${place.y}%`)}
        {row("scale", "Size", MOTION_LIMITS.scale.min * 100, 200, 5, Math.round(place.scale * 100), `${Math.round(place.scale * 100)}%`)}
      </div>
    </section>
  );
}
