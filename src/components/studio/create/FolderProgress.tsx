"use client";

/**
 * A folder's indexing in its collection (#505): how many of its videos are
 * ready, the one in hand, why it paused, and the videos that could not be
 * indexed. Pause stops after the video in hand; Resume also finds new videos
 * and tries the failed ones again.
 */
import { useState } from "react";
import { FolderSync, Loader2, Pause, Play } from "lucide-react";

import { StudioApiError } from "@/lib/video/studio/api";
import { mediaLabel } from "@/lib/video/studio/media-labels";
import { folderErrorMessage } from "@/lib/video/studio/studio-messages";
import type { FolderIndexView } from "@/lib/video/studio/types";
import { useStudioApi } from "../workspace";

const STEP = { reading: "Reading the file", preview: "Making the preview", transcript: "Writing the transcript", shots: "Finding the shots" } as const;

const nameOf = (file: string) => {
  const label = mediaLabel(file);
  return label.episode && label.episode !== label.title ? `${label.episode} ${label.title}` : label.title;
};

/** The line under the title: what is happening now, or why nothing is. */
export function folderStatus(folder: FolderIndexView): string {
  if (folder.state === "finished") return folder.failed.length === 0 ? "Every video is ready." : "Finished, except the videos listed below.";
  if (folder.state === "paused") return folder.message ? `Paused: ${folder.message}.` : "Paused. The video in hand is finished first.";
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
    <section className="panel mt-6 p-5" aria-label={`Indexing ${folder.path}`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            {running ? <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden /> : <FolderSync className="size-4 shrink-0" aria-hidden />}
            <span>
              {folder.ready} of {folder.total} {folder.total === 1 ? "video" : "videos"} ready
            </span>
          </h3>
          <p className={folder.message ? "mt-1 text-[14px] text-alert" : "mt-1 text-[14px] text-graphite"} role="status">
            {folderStatus(folder)}
          </p>
        </div>
        <button type="button" className="btn btn-quiet btn-sm" disabled={sending} onClick={() => void control()}>
          {running ? <Pause className="size-4" aria-hidden /> : folder.state === "paused" ? <Play className="size-4" aria-hidden /> : <FolderSync className="size-4" aria-hidden />}
          {running ? "Pause" : folder.state === "paused" ? "Resume" : "Check for new videos"}
        </button>
      </div>
      <progress className="sr-only" max={folder.total} value={folder.ready} aria-label="Videos ready" />
      <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-ground" aria-hidden>
        <div className="h-full rounded-full bg-create transition-[width] duration-300" style={{ width: `${(100 * folder.ready) / Math.max(1, folder.total)}%` }} />
      </div>
      <p className="meta mt-3 break-words text-[12.5px] text-graphite">{folder.path}</p>
      <p className="mt-1 text-[13px] text-graphite">Previews and transcripts are kept on the same drive, in “{folder.workFolder}”.</p>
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
    </section>
  );
}
