"use client";

/**
 * A folder's indexing in its collection (#505, #507): how many of its videos
 * are ready, the one in hand, why it paused, the videos that could not be
 * indexed, and where the originals and the index are. Pause stops after the
 * video in hand; Resume and Rescan also find new videos and try the failed
 * ones again.
 */
import { useState } from "react";
import { FolderSync, Loader2, Pause, Play } from "lucide-react";

import { StudioApiError } from "@/lib/video/studio/api";
import { mediaLabel } from "@/lib/video/studio/media-labels";
import { folderErrorMessage } from "@/lib/video/studio/studio-messages";
import type { FolderIndexView } from "@/lib/video/studio/types";
import { cn } from "@/lib/utils";
import { useStudioApi } from "../workspace";

const STEP = { reading: "Reading the file", preview: "Making the preview", transcript: "Writing the transcript", shots: "Finding the shots" } as const;

const nameOf = (file: string) => {
  const label = mediaLabel(file);
  return label.episode && label.episode !== label.title ? `${label.episode} ${label.title}` : label.title;
};

/** Whether a failed video of these folders is tried again by Rescan or Resume; one its folder has finished with is tried again by itself. */
export function rescanRetries(file: string, folders: readonly FolderIndexView[]): boolean {
  return folders.some((f) => f.state !== "finished" || f.failed.some((x) => x.name === file));
}

/** The line under the title: what is happening now, or why nothing is. */
export function folderStatus(folder: FolderIndexView): string {
  if (folder.state === "finished") return folder.failed.length === 0 ? "Every video is ready." : "Finished, except the videos listed below.";
  if (folder.state === "paused") return folder.message ? `Paused: ${folder.message}.` : folder.current ? `Paused. ${nameOf(folder.current.name)} is finished first.` : "Paused.";
  return folder.current ? `${nameOf(folder.current.name)}: ${STEP[folder.current.step].toLowerCase()}` : "Waiting for its turn";
}

export function FolderProgress({ folder, onChanged }: { folder: FolderIndexView; onChanged: () => void }) {
  const api = useStudioApi();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = folder.state === "running";

  async function control() {
    setSending(true);
    setError(null);
    try {
      await api.controlFolder(folder.id, running ? "pause" : "resume");
      onChanged();
    } catch (e) {
      setError(folderErrorMessage(e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page")));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="panel p-5" aria-label={`Indexing ${folder.path}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-[180px]">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            {running ? <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden /> : <FolderSync className="size-4 shrink-0" aria-hidden />}
            <span>
              {folder.ready} of {folder.total} {folder.total === 1 ? "video" : "videos"} ready
            </span>
          </h2>
          <p className={cn("mt-1 text-[14px]", folder.message ? "text-alert" : "text-graphite")} role="status">
            {folderStatus(folder)}
          </p>
        </div>
        <button type="button" className="btn btn-quiet btn-sm" disabled={sending} onClick={() => void control()}>
          {running ? <Pause className="size-4" aria-hidden /> : folder.state === "paused" ? <Play className="size-4" aria-hidden /> : <FolderSync className="size-4" aria-hidden />}
          {running ? "Pause" : folder.state === "paused" ? "Resume" : "Rescan"}
        </button>
      </div>
      <progress className="sr-only" max={folder.total} value={folder.ready} aria-label="Videos ready" />
      <ProgressBar ready={folder.ready} total={folder.total} className="mt-4" />
      {folder.state === "finished" && <p className="mt-3 text-[13px] text-graphite">Rescan finds videos added to the folder{folder.failed.length > 0 && " and tries the ones below again"}.</p>}
      {folder.failed.length > 0 && (
        <details className="mt-3 text-[14px]">
          <summary className="cursor-pointer text-alert">{folder.failed.length === 1 ? "1 video could not be indexed" : `${folder.failed.length} videos could not be indexed`}</summary>
          <ul className="mt-2 space-y-1 text-graphite">
            {folder.failed.map((f, i) => (
              <li key={i} className="break-words">
                <span className="text-ink">{f.name}</span>: {f.message}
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
      <dl className="mt-4 space-y-3 border-t border-rule pt-4 text-[13px]">
        <div>
          <dt className="font-semibold text-graphite">Original videos, never changed</dt>
          <dd className="meta mt-0.5 [overflow-wrap:anywhere] text-ink">{folder.path}</dd>
        </div>
        <div>
          <dt className="font-semibold text-graphite">Index: previews, transcripts, shots and scene summaries</dt>
          <dd className="meta mt-0.5 [overflow-wrap:anywhere] text-ink">{folder.indexPath}</dd>
        </div>
      </dl>
    </section>
  );
}

/** How much of a folder is ready, beside words that say the same. */
export function ProgressBar({ ready, total, className }: { ready: number; total: number; className?: string }) {
  return (
    <span className={cn("block h-1.5 overflow-hidden rounded-full bg-ground", className)} aria-hidden>
      <span className="block h-full rounded-full bg-create transition-[width] duration-300" style={{ width: `${(100 * ready) / Math.max(1, total)}%` }} />
    </span>
  );
}
