"use client";

/**
 * One selected clip in the Inspector (#150): its kind, track and timing, then
 * the editor its kind has. Media clips show their source range read-only; a
 * moving clip can be frozen, and a still has its length, motion and moment
 * (#513);
 * graphics clips of a capability the Studio has no form for show their
 * parameters read-only.
 */
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { graphicKindOf } from "@/lib/video/studio/capability-forms";
import type { ClipFacts } from "@/lib/video/studio/clip-placement";
import { formatTimecode } from "@/lib/video/studio/frames";
import { isMotionClip } from "@/lib/video/studio/motion-library";
import { momentLabel } from "@/lib/video/studio/source-frames";
import { trackLabel } from "@/lib/video/studio/timeline-view";
import { FreezeFrame } from "./FreezeFrame";
import { HoldControls } from "./HoldControls";
import { Fact } from "./InspectorFields";
import { InspectorGraphic, type DraftEntry } from "./InspectorGraphic";
import { InspectorMotion, type MotionDraft } from "./InspectorMotion";
import { PictureTreatments } from "./PictureTreatments";
import { useWorkspace } from "./workspace";

interface Props {
  facts: ClipFacts;
  draft: DraftEntry | null;
  updateDraft(clipId: string, update: (previous: DraftEntry | null) => DraftEntry | null): void;
  motionDraft: MotionDraft | null;
  setMotionDraft(clipId: string, draft: MotionDraft | null): void;
}

export function InspectorClip({ facts, draft, updateDraft, motionDraft, setMotionDraft }: Props) {
  const { state, select } = useWorkspace();
  const fps = state.view.production.format.fps;
  const { clip } = facts;
  const tc = (frame: number) => formatTimecode(frame, fps);
  const isFade = clip.kind === "graphics" && clip.capability.id === "graphics.fade";
  const isLabel = clip.kind === "graphics" && clip.capability.id === "graphics.episode-label";
  const kind = clip.kind === "graphics" ? graphicKindOf(clip.capability.id, clip.capability.version) : null;

  return (
    <div className="flex flex-col">
      <div className="flex items-start gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{facts.kindLabel}</h2>
          <p className="truncate text-[11px] text-muted-foreground">
            {facts.mediaLabel ?? (clip.kind === "graphics" ? (kind || isFade || isLabel || isMotionClip(clip) ? null : `${clip.capability.id} ${clip.capability.version}`) : clip.id)}
          </p>
        </div>
        <Button variant="ghost" size="icon" className="-mr-1 h-7 w-7 shrink-0" onClick={() => select(null)} aria-label="Deselect clip">
          <X className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 border-b border-border px-4 py-3 text-xs">
        <Fact label="Track" value={trackLabel(facts.track)} />
        <Fact label="Start" value={tc(facts.start)} meta />
        <Fact label="End" value={tc(facts.end)} meta />
        <Fact label="Length" value={`${tc(facts.length)} (${facts.length} frames)`} meta />
        {facts.source && (
          <>
            <Fact label="Source in" value={tc(facts.source.inFrame)} meta />
            <Fact label="Source out" value={tc(facts.source.outFrame)} meta />
          </>
        )}
        {facts.heldUs !== null && <Fact label="Moment in the source" value={momentLabel(facts.heldUs)} meta />}
      </dl>

      {clip.kind === "graphics" && kind && (
        <InspectorGraphic
          key={clip.id}
          clip={clip}
          info={kind}
          entry={draft}
          update={(fn) => updateDraft(clip.id, fn)}
        />
      )}
      {clip.kind === "graphics" && isMotionClip(clip) && <InspectorMotion key={clip.id} clip={clip} draft={motionDraft} onDraft={(next) => setMotionDraft(clip.id, next)} />}
      {isFade && <p className="px-4 py-3 text-xs text-muted-foreground">The picture fades to black over this clip. Trim it on the timeline to make the fade longer or shorter.</p>}
      {isLabel && <p className="px-4 py-3 text-xs text-muted-foreground">Names the season and episode when the story moves to another one. To leave these labels out of the whole video, ask the assistant.</p>}
      {clip.kind === "graphics" && !kind && !isFade && !isLabel && !isMotionClip(clip) && <ReadOnlyParams params={clip.capability.params} note="The Studio has no form for this capability, so its parameters are shown as stored." />}
      {(clip.kind === "video" || clip.kind === "still") && <PictureTreatments key={clip.id} clip={clip} />}
      {clip.kind === "video" && <FreezeFrame clipId={clip.id} />}
      {clip.kind === "still" && <HoldControls clip={clip} />}
      {(clip.kind === "video" || clip.kind === "audio") && (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          Trim and move this clip on the timeline. Its source range is shown in the production&apos;s timecode.
        </p>
      )}
    </div>
  );
}

export function ReadOnlyParams({ params, note }: { params: unknown; note: string }) {
  return (
    <div className="px-4 py-3">
      <p className="text-xs text-muted-foreground">{note}</p>
      <pre className="mt-2 max-h-80 overflow-auto rounded-lg border border-border bg-muted p-2 font-mono text-[11px] leading-4 text-foreground">
        {JSON.stringify(params, null, 2)}
      </pre>
    </div>
  );
}
