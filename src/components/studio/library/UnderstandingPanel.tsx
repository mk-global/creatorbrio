"use client";

/**
 * How far a collection's videos were watched and understood (#534): how many
 * are done, the ones in hand, why none is being watched for now, and the few
 * that could not be, saying which are still tried. It can be paused, since it uses the person's Claude
 * sign-in for hours on a long series; what it has cost is shown, never asked for.
 */
import { useState } from "react";
import { Eye, Loader2, Pause, Play, RotateCcw } from "lucide-react";

import { StudioApiError } from "@/lib/video/studio/api";
import { dollars } from "@/lib/video/studio/scene-summaries";
import { understandingErrorMessage } from "@/lib/video/studio/studio-messages";
import type { CollectionUnderstandingView } from "@/lib/video/studio/types";
import { understandingCounts, understandingStatus, understandingTrouble } from "@/lib/video/studio/understanding-view";
import { useStudioApi } from "../workspace";
import { ProgressBar } from "./FolderProgress";

export function UnderstandingPanel({ view, held, nameOf, onChanged }: { view: CollectionUnderstandingView; held: boolean; nameOf: (mediaId: string) => string; onChanged: () => void }) {
  const api = useStudioApi();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { done, coming, ready } = understandingCounts(view);
  const attention = view.media.filter((m) => m.state === "attention");
  const trouble = understandingTrouble(view);
  const running = view.media.some((m) => m.state === "running");

  async function change(action: "pause" | "resume" | "retry") {
    setSending(true);
    setError(null);
    try {
      await api.changeUnderstanding(view.collectionId, action);
      onChanged();
    } catch (e) {
      setError(understandingErrorMessage(e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page")));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="panel p-5" aria-labelledby="understanding-title">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-[180px]">
          <h2 id="understanding-title" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            {running ? <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden /> : <Eye className="size-4 shrink-0" aria-hidden />}
            <span>{ready === 0 || !view.ready ? "Moments and stories" : `${done} of ${ready} ready ${ready === 1 ? "video" : "videos"} watched`}</span>
          </h2>
          <p className="mt-1 text-[14px] text-graphite" role="status">
            {understandingStatus(view, nameOf, held)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {(attention.length > 0 || trouble) && !view.paused && (
            <button type="button" className="btn btn-quiet btn-sm" disabled={sending} onClick={() => void change("retry")}>
              <RotateCcw className="size-4" aria-hidden />
              Try now
            </button>
          )}
          {view.enabled && view.ready && (coming > 0 || view.paused) && (
            <button type="button" className="btn btn-quiet btn-sm" disabled={sending} onClick={() => void change(view.paused ? "resume" : "pause")} aria-label={view.paused ? "Resume watching" : "Pause watching"}>
              {view.paused ? <Play className="size-4" aria-hidden /> : <Pause className="size-4" aria-hidden />}
              {view.paused ? "Resume" : "Pause"}
            </button>
          )}
        </div>
      </div>
      {ready > 0 && view.ready && (
        <>
          <progress className="sr-only" max={ready} value={done} aria-label="Videos watched" />
          <ProgressBar ready={done} total={ready} className="mt-4" />
        </>
      )}
      {trouble && <p className="mt-3 text-[14px] text-alert">{trouble}</p>}
      {attention.length > 0 && (
        <details className="mt-3 text-[14px]">
          <summary className="cursor-pointer text-alert">{attention.length === 1 ? "1 video could not be watched" : `${attention.length} videos could not be watched`}</summary>
          <ul className="mt-2 space-y-1 text-graphite">
            {attention.map((m) => (
              <li key={m.mediaId} className="break-words">
                <span className="text-ink">{nameOf(m.mediaId)}</span>: {m.message}
                {m.retrying && view.enabled && !view.paused ? ". CreatorBrio tries it again by itself." : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
      {error && (
        <p role="alert" className="mt-3 text-[14px] text-alert">
          {error}
        </p>
      )}
      <p className="mt-3 text-[13px] text-graphite">
        Claude watches each video with its dialogue, once, and keeps its moments, people and storylines. Open a video to see them. Pausing is for every collection.
        {view.spentUsd ? ` About ${dollars(view.spentUsd)} of Claude usage so far, for all collections.` : ""}
      </p>
    </section>
  );
}
