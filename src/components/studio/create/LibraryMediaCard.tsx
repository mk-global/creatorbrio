"use client";

/**
 * One film or episode on the footage step (#498): its poster, title and
 * episode code read from its file name, running time, and whether it can be
 * used: a transcript, its shots and its scene summaries. Selecting it puts it
 * in the video; one that is not ready cannot be selected, and says why.
 * Media Library's card is drawn with the same parts (#507).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Film, Loader2 } from "lucide-react";

import { mediaLabel, runningTime, thumbnailAtUs } from "@/lib/video/studio/media-labels";
import type { MediaView } from "@/lib/video/studio/types";
import { cn } from "@/lib/utils";
import type { MediaReadiness } from "./useLibrary";
import { MediaFrame } from "./ProductionCardView";

const count = (n: number) => n.toLocaleString("en-US");

export function ReadinessLine({ readiness }: { readiness: MediaReadiness | undefined }) {
  if (!readiness) {
    return (
      <span className="flex items-center gap-1.5 text-graphite">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        Checking…
      </span>
    );
  }
  if (readiness.state === "preparing") {
    return (
      <span className="flex items-center gap-1.5 text-graphite">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        Preparing the transcript and shots
      </span>
    );
  }
  if (readiness.state === "failed" || readiness.state === "no-speech") {
    return (
      <span className="flex items-center gap-1.5 text-alert">
        <AlertTriangle className="size-3.5" aria-hidden />
        {readiness.state === "failed" ? "Its analysis failed" : "No dialogue was found in it"}
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-graphite">
      <span className="flex items-center gap-1 text-ok">
        <Check className="size-3.5" aria-hidden />
        Transcript
      </span>
      {readiness.words !== null && <span>{count(readiness.words)} words</span>}
      {readiness.shots !== null && <span>{count(readiness.shots)} shots</span>}
      {readiness.scenes !== null && <span>{count(readiness.scenes)} {readiness.scenes === 1 ? "scene" : "scenes"}</span>}
      {readiness.summary === "running" && <span>Summarising scenes…</span>}
      {readiness.summary === "pending" && <span>Scenes to come</span>}
    </span>
  );
}

/** True once the element has come near the screen, and from then on: a series' frames load as they are scrolled to, not all at once (#505). */
export function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "300px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [seen]);
  return { ref, seen };
}

const durationOf = (media: MediaView | undefined) => (media?.facts && "durationUs" in media.facts ? (media.facts.durationUs as number | null) : null);

/** The video's frame and running time, with whatever its card marks on it. */
export function MediaPicture({ mediaId, media, seen, dim, children }: { mediaId: string; media: MediaView | undefined; seen: boolean; dim: boolean; children?: ReactNode }) {
  const hasFrame = media?.derived?.files.some((f) => f === "poster.jpg" || f === "proxy.mp4") ?? false;
  const duration = durationOf(media);
  return (
    <span className="paper relative block aspect-video w-full bg-ink">
      {hasFrame && seen ? (
        <MediaFrame mediaId={mediaId} atUs={media?.derived?.files.includes("proxy.mp4") ? thumbnailAtUs(duration) : null} className={cn("transition-opacity", dim && "opacity-60")} />
      ) : (
        <span className="flex h-full w-full items-center justify-center">
          <Film className="size-8 text-sheet/40" aria-hidden />
        </span>
      )}
      {duration !== null && <span className="meta absolute right-2 bottom-2 rounded-[4px] bg-ink/80 px-1.5 py-0.5 text-sheet">{runningTime(duration)}</span>}
      {children}
    </span>
  );
}

/** The episode code and title read from its file name, and what it is ready for. */
export function MediaCaption({ mediaId, media, readiness }: { mediaId: string; media: MediaView | undefined; readiness: MediaReadiness | undefined }) {
  const label = mediaLabel(media?.originalName ?? mediaId.slice(0, 12));
  return (
    <>
      <span className="mt-3 flex min-w-0 items-baseline gap-2">
        {label.episode && <span className="meta shrink-0 text-graphite">{label.episode}</span>}
        <span className="min-w-0 truncate text-[16px] font-semibold text-ink" title={label.title}>
          {label.title}
        </span>
      </span>
      {label.series && <span className="mt-0.5 truncate text-[13px] text-graphite">{label.series}</span>}
      <span id={`media-${mediaId}-ready`} className="mt-1.5 text-[13px]">
        <ReadinessLine readiness={readiness} />
      </span>
    </>
  );
}

export function LibraryMediaCard({ mediaId, media, readiness, selected, onToggle }: { mediaId: string; media: MediaView | undefined; readiness: MediaReadiness | undefined; selected: boolean; onToggle: () => void }) {
  const usable = readiness?.state === "ready";
  const { ref, seen } = useSeen<HTMLLabelElement>();
  return (
    <label ref={ref} className={cn("group flex min-w-0 cursor-pointer flex-col", !usable && "cursor-not-allowed")}>
      <input type="checkbox" className="sr-only" checked={selected} disabled={!usable} onChange={onToggle} aria-describedby={`media-${mediaId}-ready`} />
      <span className="crop block" data-selected={selected}>
        <MediaPicture mediaId={mediaId} media={media} seen={seen} dim={!usable}>
          <span
            className={cn(
              "absolute top-2.5 left-2.5 flex size-6 items-center justify-center rounded-full ring-2 transition-colors group-has-[:focus-visible]:outline-2 group-has-[:focus-visible]:outline-offset-2",
              selected ? "bg-create text-sheet ring-create" : "bg-ink/40 text-transparent ring-sheet/80"
            )}
            aria-hidden
          >
            <Check className="size-4" />
          </span>
        </MediaPicture>
      </span>
      <MediaCaption mediaId={mediaId} media={media} readiness={readiness} />
    </label>
  );
}
