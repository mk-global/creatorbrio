"use client";

/**
 * A still's controls in the Inspector (#513): how long it lasts, how it moves
 * and, for a frame held from a video, which moment it shows and the way back
 * to motion. Each control commits one change set, planned by
 * `src/lib/video/studio/hold-edits.ts`; nothing here keeps a draft but the
 * length while it is typed. Controls pressed again and again stay enabled
 * while an edit is saved, so the keyboard keeps its place: the session drops a
 * command sent meanwhile.
 */
import { ChevronLeft, ChevronRight, Film, Images, Minus, Plus } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Edit } from "@/lib/video/studio/edits";
import { isHeld, planHoldMoment, planReturnToMotion, planStillLength, planStillMotion, stillLengthRange, type HeldClip, type LengthRange, type ReturnPlan } from "@/lib/video/studio/hold-edits";
import { sourceFrames, stepFrameUs } from "@/lib/video/studio/source-frames";
import type { MediaView } from "@/lib/video/studio/types";
import { displaySize } from "@/lib/video/render/placement";
import type { StillClip } from "@/types/production";
import { FramePicker } from "./FramePicker";
import { secondsWords } from "./FreezeFrame";
import { FieldLabel } from "./InspectorFields";
import { StillMotionFields } from "./StillMotionFields";
import { useWorkspace } from "./workspace";

export function HoldControls({ clip }: { clip: StillClip }) {
  const { session, state, media, select } = useWorkspace();
  const production = state.view.production;
  const { fps, width, height } = production.format;
  const source = media.find((m) => m.mediaId === clip.mediaId);
  const picture = source?.facts.video ? displaySize(source.facts.video) : null;
  const range = useMemo(() => stillLengthRange(production, clip.id, media), [production, clip.id, media]);

  /** Commits an edit; true when the store took it. A refusal is shown by the workspace's banner. */
  const commit = async (edit: Edit | null, thenSelect?: string): Promise<boolean> => {
    if (!edit || (await session.apply(edit.summary, edit.ops)) !== "applied") return false;
    if (thenSelect !== undefined) select(thenSelect);
    return true;
  };

  return (
    <div className="flex flex-col divide-y divide-border">
      {range && (
        <LengthField
          key={clip.id}
          frames={clip.duration}
          fps={fps}
          range={range}
          busy={state.busy}
          onCommit={(frames) => {
            const plan = planStillLength(production, clip.id, frames, media);
            return commit(plan.ok ? plan.edit : null);
          }}
        />
      )}
      <StillMotionFields clip={clip} picture={picture} canvas={{ width, height }} onChange={(motion) => picture && void commit(planStillMotion(production, clip.id, motion, picture))} />
      {isHeld(clip) && <MomentFields key={clip.id} clip={clip} source={source} commit={commit} />}
    </div>
  );
}

/** Frames as a field shows them: seconds, with no more decimals than a frame needs. */
const asSeconds = (frames: number, fps: number) => String(Math.round((frames / fps) * 100) / 100);

function LengthField({ frames, fps, range, busy, onCommit }: { frames: number; fps: number; range: LengthRange; busy: boolean; onCommit(frames: number): Promise<boolean> }) {
  const id = useId();
  const [draft, setDraft] = useState(() => asSeconds(frames, fps));
  // A new length from anywhere (an undo, the timeline) replaces what is typed.
  const [drawn, setDrawn] = useState(frames);
  if (drawn !== frames) {
    setDrawn(frames);
    setDraft(asSeconds(frames, fps));
  }
  const fixed = range.reason !== undefined || (range.max !== null && range.min >= range.max);
  const step = fps / 2;

  const commit = async (to: number) => {
    // An unreadable or unchanged length, or one the store refused, goes back to the stored one.
    if (!Number.isFinite(to) || to === frames || !(await onCommit(to))) setDraft(asSeconds(frames, fps));
  };
  const typed = () => {
    if (draft === asSeconds(frames, fps)) return;
    void commit(draft.trim() === "" ? NaN : Math.round(Number(draft) * fps));
  };

  return (
    <div className="px-4 py-3">
      <FieldLabel htmlFor={id} aside={range.max !== null && !fixed ? `up to ${asSeconds(range.max, fps)} s` : undefined}>
        Length in seconds
      </FieldLabel>
      <div className="flex items-center gap-1.5">
        <Button variant="outline" size="sm" className="h-8 w-8 px-0" aria-label="Half a second shorter" disabled={fixed || frames <= range.min} onClick={() => void commit(Math.round(frames - step))}>
          <Minus className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          // No `min`: the browser would count its half-second steps from it. A shorter length is taken as the shortest.
          step={0.5}
          max={range.max === null ? undefined : asSeconds(range.max, fps)}
          value={draft}
          disabled={fixed}
          readOnly={busy}
          aria-describedby={`${id}-hint`}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={typed}
          onKeyDown={(e) => {
            if (e.key === "Enter") typed();
            else if (e.key === "Escape") setDraft(asSeconds(frames, fps));
          }}
          className="h-8 w-20 text-xs tabular-nums"
        />
        <Button variant="outline" size="sm" className="h-8 w-8 px-0" aria-label="Half a second longer" disabled={fixed || (range.max !== null && frames >= range.max)} onClick={() => void commit(Math.round(frames + step))}>
          <Plus className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
      <p id={`${id}-hint`} className="mt-1.5 text-[11px] leading-4 text-muted-foreground">
        {range.reason ?? (range.moves ? "Everything after it moves along with its end." : fixed ? "There is no room to change it here." : "Nothing else on the timeline moves.")}
      </p>
    </div>
  );
}

function MomentFields({ clip, source, commit }: { clip: HeldClip; source: MediaView | undefined; commit(edit: Edit | null, thenSelect?: string): Promise<boolean> }) {
  const { state, media, playhead } = useWorkspace();
  const [picking, setPicking] = useState(false);
  const hint = useId();
  const production = state.view.production;
  const { fps } = production.format;
  const frames = sourceFrames(source, fps);
  const [earlier, later] = [frames && stepFrameUs(frames, clip.frameUs, -1), frames && stepFrameUs(frames, clip.frameUs, 1)];
  const back = useMemo(() => planReturnToMotion(production, clip.id, media), [production, clip.id, media]);
  const hold = (us: number | null) => us !== null && void commit(planHoldMoment(production, clip.id, us));

  return (
    <>
      <div className="px-4 py-3">
        <p className="mb-1.5 text-xs font-medium text-foreground">Moment held</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="sm" className="h-8 gap-1 px-2" disabled={earlier === null} onClick={() => hold(earlier)} aria-label="Hold one frame earlier">
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
            Frame
          </Button>
          <Button variant="outline" size="sm" className="h-8 gap-1 px-2" disabled={later === null} onClick={() => hold(later)} aria-label="Hold one frame later">
            Frame
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 px-2.5"
            disabled={state.busy || !source || !frames}
            onClick={() => {
              playhead.pause();
              setPicking(true);
            }}
          >
            <Images className="h-3.5 w-3.5" aria-hidden />
            Choose another moment
          </Button>
        </div>
        {!frames && <p className="mt-1.5 text-[11px] leading-4 text-muted-foreground">Its video is not in the library right now, so its moment cannot be changed.</p>}
      </div>
      <div className="px-4 py-3">
        <Button variant="outline" size="sm" className="gap-1.5" disabled={state.busy || !back.plan.ok} aria-describedby={hint} onClick={() => back.plan.ok && void commit(back.plan.edit, back.plan.clipId)}>
          <Film className="h-3.5 w-3.5" aria-hidden />
          Return to motion
        </Button>
        <p id={hint} className="mt-2 text-[11px] leading-4 text-muted-foreground">
          {returnHint(back, clip.duration, fps)}
        </p>
      </div>
      {picking && source && (
        <FramePicker
          media={source}
          fps={fps}
          title="Choose another moment"
          confirmLabel="Hold this frame"
          startUs={clip.frameUs}
          busy={state.busy}
          onChoose={(us) => {
            setPicking(false);
            hold(us);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

/** What Return to motion does, before it is pressed, or why it cannot be done. */
function returnHint({ plan, how, moves }: ReturnPlan, frames: number, fps: number): string {
  if (!plan.ok) return plan.reason;
  if (how === "play") return "Plays the video from this moment, without its sound, in the same place.";
  return moves ? `The clip carries on without the hold, and everything after it moves ${secondsWords(frames, fps)} earlier.` : "The clip carries on without the hold. Nothing else on the timeline moves.";
}
