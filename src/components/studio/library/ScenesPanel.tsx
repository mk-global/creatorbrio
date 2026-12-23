"use client";

/**
 * A collection's scene summaries in Media Library: part of indexing, written
 * by themselves once a video is ready. The panel says how many are done, the
 * one in hand, why none is written for now, and the few that need the person;
 * what they have cost is shown, never asked for.
 */
import { useState } from "react";
import { Loader2, RotateCcw, Sparkles } from "lucide-react";

import { StudioApiError } from "@/lib/video/studio/api";
import { dollars, sceneCounts, scenesStatus, scenesTrouble } from "@/lib/video/studio/scene-summaries";
import { scenesErrorMessage } from "@/lib/video/studio/studio-messages";
import type { CollectionScenesView } from "@/lib/video/studio/types";
import { useStudioApi } from "../workspace";
import { ProgressBar } from "./FolderProgress";

export function ScenesPanel({ collectionId, scenes, held, nameOf, onRetried }: { collectionId: string; scenes: CollectionScenesView; held: boolean; nameOf: (mediaId: string) => string; onRetried: () => void }) {
  const api = useStudioApi();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { done, indexed } = sceneCounts(scenes);
  const attention = scenes.media.filter((m) => m.state === "attention");
  const trouble = scenesTrouble(scenes);
  const running = scenes.media.some((m) => m.state === "running");

  async function retry() {
    setSending(true);
    setError(null);
    try {
      await api.retryScenes(collectionId);
      onRetried();
    } catch (e) {
      setError(scenesErrorMessage(e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page")));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="panel p-5" aria-labelledby="scenes-title">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-[180px]">
          <h2 id="scenes-title" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            {running ? <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden /> : <Sparkles className="size-4 shrink-0" aria-hidden />}
            <span>{indexed === 0 || !scenes.ready ? "Scene summaries" : `${done} of ${indexed} ready ${indexed === 1 ? "video" : "videos"} summarised`}</span>
          </h2>
          <p className="mt-1 text-[14px] text-graphite" role="status">
            {scenesStatus(scenes, nameOf, held)}
          </p>
        </div>
        {(attention.length > 0 || trouble) && (
          <button type="button" className="btn btn-quiet btn-sm" disabled={sending} onClick={() => void retry()}>
            <RotateCcw className="size-4" aria-hidden />
            Try now
          </button>
        )}
      </div>
      {indexed > 0 && scenes.ready && (
        <>
          <progress className="sr-only" max={indexed} value={done} aria-label="Videos summarised" />
          <ProgressBar ready={done} total={indexed} className="mt-4" />
        </>
      )}
      {trouble && <p className="mt-3 text-[14px] text-alert">{trouble}</p>}
      {attention.length > 0 && (
        <details className="mt-3 text-[14px]">
          <summary className="cursor-pointer text-alert">{attention.length === 1 ? "1 video could not be summarised" : `${attention.length} videos could not be summarised`}</summary>
          <ul className="mt-2 space-y-1 text-graphite">
            {attention.map((m) => (
              <li key={m.mediaId} className="break-words">
                <span className="text-ink">{nameOf(m.mediaId)}</span>: {m.message}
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
        Claude reads each video&rsquo;s transcript and describes its scenes, so a video finds the right footage. Videos can be used meanwhile.
        {scenes.spentUsd ? ` About ${dollars(scenes.spentUsd)} of Claude usage so far, for all collections.` : ""}
      </p>
    </section>
  );
}
