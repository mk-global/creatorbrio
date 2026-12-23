"use client";

/** One video in Media Library (#507): its frame, name and readiness; pressing the frame plays it. */
import { useState } from "react";
import { Play } from "lucide-react";

import type { MediaView } from "@/lib/video/studio/types";
import { mediaLabel } from "@/lib/video/studio/media-labels";
import { MediaCaption, MediaPicture, useSeen } from "../create/LibraryMediaCard";
import type { MediaReadiness } from "../create/useLibrary";
import { useStudioApi } from "../workspace";

export function EpisodeCard({ mediaId, media, readiness, withFolder, onPlay, onRetried }: { mediaId: string; media: MediaView | undefined; readiness: MediaReadiness | undefined; withFolder: boolean; onPlay: () => void; onRetried: () => void }) {
  const api = useStudioApi();
  const { ref, seen } = useSeen<HTMLDivElement>();
  const [retrying, setRetrying] = useState(false);
  const label = mediaLabel(media?.originalName ?? "");
  const playable = media?.derived.files.includes("proxy.mp4") ?? false;
  const failed = media?.derived.state === "failed" || readiness?.state === "failed";

  async function retry() {
    setRetrying(true);
    // One that is already being tried again is refused, which changes nothing; the card shows the state it is read in.
    if (media?.derived.state === "failed") await api.retryMedia(mediaId).catch(() => {});
    const analyses = await api.mediaAnalyses(mediaId).catch(() => []);
    for (const a of analyses) if (a.state === "failed") await api.retryAnalysis(mediaId, a.analyser).catch(() => {});
    onRetried();
    setRetrying(false);
  }

  return (
    <div ref={ref} className="flex min-w-0 flex-col">
      <button type="button" disabled={!playable} onClick={onPlay} aria-label={`Play ${[label.episode, label.title].filter(Boolean).join(" ")}`} aria-describedby={`media-${mediaId}-ready`} className="group rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-4 disabled:cursor-default">
        <MediaPicture mediaId={mediaId} media={media} seen={seen} dim={!playable}>
          {playable && (
            <span className="absolute inset-0 flex items-center justify-center bg-ink/0 opacity-0 transition-opacity duration-150 group-hover:bg-ink/20 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden>
              <span className="flex size-11 items-center justify-center rounded-full bg-sheet text-ink">
                <Play className="ml-0.5 size-5" />
              </span>
            </span>
          )}
        </MediaPicture>
      </button>
      <MediaCaption mediaId={mediaId} media={media} readiness={readiness} />
      {/* `withFolder`: tried again with its folder, by Rescan or Resume. */}
      {failed && !withFolder && (
        <button type="button" className="btn btn-quiet btn-sm mt-2 self-start" disabled={retrying} onClick={() => void retry()}>
          Try again
        </button>
      )}
    </div>
  );
}
