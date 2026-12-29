"use client";

/**
 * What a review of the whole video found (#557): what works, then the
 * improvements, each with where it is, what is wrong, what would change and
 * what it costs. All are chosen to begin with; one press makes those chosen.
 */
import { memo, useId, useMemo, useState } from "react";
import { Check } from "lucide-react";

import type { Review, ReviewIdea } from "@/lib/video/assistant/types";
import { narrationLabel } from "@/lib/video/studio/assistant";
import { frameTime, sceneRanges } from "@/lib/video/studio/story";
import { useWorkspace } from "../workspace";

interface Props {
  review: Review;
  /** The review's own turn is under way, or another request is. */
  disabled: boolean;
  onApply(ideas: string[]): void;
}

function Where({ idea }: { idea: ReviewIdea }) {
  const { playhead, state } = useWorkspace();
  const production = state.view.production;
  const start = useMemo(() => (idea.sceneId ? sceneRanges(production).get(idea.sceneId)?.start : undefined), [production, idea.sceneId]);
  if (idea.sceneId === null) return <span className="text-xs text-muted-foreground">Whole video</span>;
  if (start === undefined) return null;
  const time = frameTime(start, production.format.fps);
  return (
    <button type="button" className="rounded text-xs font-medium tabular-nums text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Go to ${time}`} onClick={() => playhead.seek(start)}>
      {time}
    </button>
  );
}

export const ReviewView = memo(function ReviewView({ review, disabled, onApply }: Props) {
  // A conversation can hold several reviews, whose ideas are numbered alike.
  const uid = useId();
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const open = review.ideas.filter((i) => !i.made);
  const chosen = open.filter((i) => !left.has(i.id));
  const toggle = (id: string) =>
    setLeft((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  if (review.ideas.length === 0 && !review.open) return null;
  return (
    <div className="mt-3">
      <ul className="space-y-2.5">
        {review.ideas.map((idea) => (
          <li key={idea.id} className="rounded-md border border-border p-2.5">
            <div className="flex items-start gap-2">
              {idea.made ? (
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-label="Made" />
              ) : (
                <input id={`${uid}-${idea.id}`} type="checkbox" className="mt-1 shrink-0" checked={!left.has(idea.id)} disabled={disabled} onChange={() => toggle(idea.id)} />
              )}
              <label htmlFor={idea.made ? undefined : `${uid}-${idea.id}`} className="min-w-0 flex-1 font-semibold">
                {idea.title}
              </label>
              <Where idea={idea} />
            </div>
            <p className="mt-1">{idea.problem}</p>
            <p className="mt-1 text-muted-foreground">{idea.fix}</p>
            {idea.narration && !idea.made && <p className="mt-1 text-xs text-muted-foreground">{narrationLabel(idea.narration, false)}</p>}
            <details className="mt-1">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                {idea.changes.length} {idea.changes.length === 1 ? "change" : "changes"}
              </summary>
              <ul className="mt-1 space-y-1 border-l-2 border-border pl-2.5 text-xs text-muted-foreground">
                {idea.changes.map((change, i) => (
                  <li key={i}>{change}</li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
      {review.open && (
        <div className="mt-3 text-muted-foreground">
          <p className="font-medium text-foreground">Still there, and nothing I can change here puts it right:</p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {review.open.map((problem, i) => (
              <li key={i}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {open.length > 0 && (
        <button type="button" className="btn btn-primary btn-sm mt-3" disabled={disabled || chosen.length === 0} onClick={() => onApply(chosen.map((i) => i.id))}>
          {chosen.length === 0 ? "Tick what should be made" : chosen.length === open.length && open.length > 1 ? `Make all ${open.length} improvements` : `Make ${chosen.length} ${chosen.length === 1 ? "improvement" : "improvements"}`}
        </button>
      )}
      <p className="mt-2 text-xs text-muted-foreground">{review.watched ? "From the finished video, a picture every moment and how loud it is, with its script. It cannot hear how the voice sounds." : "From the script, the timing and notes on the footage. It cannot hear the voice or watch the film move."}</p>
    </div>
  );
});
