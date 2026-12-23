"use client";

/**
 * Freeze frame in the Inspector of a moving clip (#513): holds the frame at
 * the playhead and returns to motion from it. Beside the button it says in
 * plain words which of the two things will happen, that nothing else moves or
 * that everything after the playhead does, or why it cannot be done here.
 */
import { Pause } from "lucide-react";

import { Button } from "@/components/ui/button";
import { freezeOutcome, planFreeze } from "@/lib/video/studio/hold-edits";
import { useWorkspace } from "./workspace";

/** Frames as seconds in words: "3 seconds", "1 second", "2.5 seconds". */
export function secondsWords(frames: number, fps: number): string {
  const seconds = Math.round((frames / fps) * 100) / 100;
  return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
}

/** What Freeze frame does here, before it is pressed, or why it cannot be done. */
export function freezeHint(outcome: ReturnType<typeof freezeOutcome>, fps: number): string {
  if (!outcome.ok) return outcome.reason;
  const length = secondsWords(outcome.frames, fps);
  if (outcome.moves) return `This clip's own sound is heard, so the hold is added: everything after the playhead moves ${length} later.`;
  return outcome.resumes
    ? `This clip is silent, so nothing else moves: the picture holds for ${length}, then carries on from that frame.`
    : `This clip is silent, so nothing else moves: the picture holds for ${length}, to the end of the clip.`;
}

export function FreezeFrame({ clipId }: { clipId: string }) {
  const { session, state, playhead, playheadState, media, select } = useWorkspace();
  const production = state.view.production;
  const outcome = freezeOutcome(production, clipId, playheadState.frame, media);

  const freeze = async () => {
    const plan = planFreeze(production, clipId, playhead.currentFrame(), media);
    if (plan.ok && (await session.apply(plan.edit.summary, plan.edit.ops)) === "applied") select(plan.clipId);
  };

  return (
    <div className="border-b border-border px-4 py-3">
      <Button variant="outline" size="sm" className="gap-1.5" disabled={state.busy || !outcome.ok} aria-describedby="studio-freeze-hint" onClick={() => void freeze()}>
        <Pause className="h-3.5 w-3.5" aria-hidden />
        Freeze frame
      </Button>
      <p id="studio-freeze-hint" className="mt-2 text-[11px] leading-4 text-muted-foreground">
        {freezeHint(outcome, production.format.fps)}
      </p>
    </div>
  );
}
