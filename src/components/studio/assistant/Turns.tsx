"use client";

/**
 * What was asked and what came of it (#556). Every change is listed in the
 * server's own words, written from the change itself, so what is said here is
 * what happened. Drawn apart from the rest of the panel, which is drawn again
 * on every frame while the video plays.
 */
import { memo } from "react";
import { Loader2, Undo2 } from "lucide-react";

import type { AssistantTurn } from "@/lib/video/assistant/types";
import { narrationLabel, workingLabel, type TurnAction } from "@/lib/video/studio/assistant";
import { LessonOffer } from "./LessonOffer";
import { ReviewView } from "./ReviewView";

interface Props {
  turns: readonly AssistantTurn[];
  undoable: string | null;
  brandId: string;
  /** What automatic production is doing with the last change. */
  following: string | null;
  disabled: boolean;
  /** A request is worked on: only it can be answered, by stopping it. */
  busy: boolean;
  onAnswer(turnId: string, action: TurnAction, ideas?: string[]): void;
}

const SHOWN = 4;

function Changes({ changes }: { changes: readonly string[] }) {
  if (changes.length === 0) return null;
  const list = (
    <ul className="mt-1.5 space-y-1 border-l-2 border-border pl-2.5 text-xs text-muted-foreground">
      {changes.map((change, i) => (
        <li key={i}>{change}</li>
      ))}
    </ul>
  );
  if (changes.length <= SHOWN) return list;
  return (
    <details className="mt-1.5">
      <summary className="cursor-pointer text-xs font-medium text-muted-foreground">{changes.length} changes</summary>
      {list}
    </details>
  );
}

function Turn({ turn, last, ...p }: { turn: AssistantTurn; last: boolean } & Omit<Props, "turns">) {
  const button = "btn btn-sm";
  return (
    <li className="space-y-2">
      <div className="ml-8 rounded-lg bg-muted px-3 py-2 text-[13px]">
        {turn.automatic && <p className="mb-0.5 text-xs text-muted-foreground">CreatorBrio, before the video was finished</p>}
        {turn.about && <p className="mb-0.5 text-xs text-muted-foreground">{turn.about}</p>}
        <p className="whitespace-pre-wrap break-words">{turn.asked}</p>
      </div>
      <div className="text-[13px]">
        {turn.state === "working" ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            {workingLabel(turn)}
            <button type="button" className="btn btn-ghost btn-sm ml-auto" disabled={p.disabled} onClick={() => p.onAnswer(turn.id, "stop")}>
              Stop
            </button>
          </p>
        ) : (
          <>
            {/* What is told as done is not said before it is: a yes is still to come, or never came. */}
            {turn.reply && !((turn.state === "asking" || turn.state === "declined") && !turn.review) && <p className="whitespace-pre-wrap break-words">{turn.reply}</p>}
            {turn.state === "asking" && turn.changes.length > 0 && <p>Nothing has changed yet. This would be done:</p>}
            {turn.state === "declined" && turn.changes.length > 0 && <p>Not done:</p>}
            {turn.error && <p className="text-destructive">{turn.error}</p>}
            {turn.review && <ReviewView review={turn.review} disabled={p.disabled || p.busy || turn.state === "asking"} onApply={(ideas) => p.onAnswer(turn.id, "apply", ideas)} />}
            <Changes changes={turn.changes} />
            {turn.missed.length > 0 && (
              <ul className="mt-1.5 space-y-1 text-xs text-foreground">
                {turn.missed.map((missed, i) => (
                  <li key={i}>Not done: {missed}</li>
                ))}
              </ul>
            )}
            {turn.narration && turn.state !== "declined" && !turn.undone && <p className="mt-1.5 text-xs text-muted-foreground">{narrationLabel(turn.narration, turn.state === "changed")}</p>}
            {turn.state === "asking" && (
              <div className="mt-2 rounded-md border border-warning/40 bg-warning-surface p-2.5">
                <p>{turn.asks}</p>
                <div className="mt-2 flex gap-2">
                  <button type="button" className={`${button} btn-primary`} disabled={p.disabled} onClick={() => p.onAnswer(turn.id, "agree")}>
                    Go ahead
                  </button>
                  <button type="button" className={`${button} btn-quiet`} disabled={p.disabled} onClick={() => p.onAnswer(turn.id, "decline")}>
                    Leave it
                  </button>
                </div>
              </div>
            )}
            {turn.state === "declined" && <p className="mt-1.5 text-xs text-muted-foreground">Left as it was.</p>}
            {turn.undone && <p className="mt-1.5 text-xs text-muted-foreground">Taken back.</p>}
            {/* Offered once the change is there to judge, never beside the question whether to make it. */}
            {turn.lesson && turn.state !== "asking" && turn.state !== "declined" && <LessonOffer lesson={turn.lesson} answered={turn.lessonAnswer ?? null} brandId={p.brandId} onAnswer={(said) => p.onAnswer(turn.id, said === "kept" ? "lesson_kept" : "lesson_left")} />}
            {last && turn.state === "changed" && !turn.undone && p.following && <p className="mt-1.5 text-xs text-muted-foreground">{p.following}</p>}
            {p.undoable === turn.id && !p.busy && (
              <button type="button" className={`${button} btn-quiet mt-2`} disabled={p.disabled} onClick={() => p.onAnswer(turn.id, "undo")}>
                <Undo2 className="h-3.5 w-3.5" aria-hidden />
                Take this back
              </button>
            )}
            {turn.kept && !turn.undone && p.undoable !== turn.id && !p.busy && (
              <button type="button" className={`${button} btn-quiet mt-2`} disabled={p.disabled} onClick={() => p.onAnswer(turn.id, "go_back")}>
                <Undo2 className="h-3.5 w-3.5" aria-hidden />
                Go back to the video before this
              </button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

export const Turns = memo(function Turns({ turns, ...rest }: Props) {
  return (
    <ol className="space-y-5" aria-live="polite">
      {turns.map((turn, i) => (
        <Turn key={turn.id} turn={turn} last={i === turns.length - 1} {...rest} />
      ))}
    </ol>
  );
});
