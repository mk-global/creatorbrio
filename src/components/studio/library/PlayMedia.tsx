"use client";

/** A library video played from its preview copy (#507), with what it is ready for, where its original is, and its moments once it was watched (#534). */
import { useEffect, useRef } from "react";

import { mediaFileUrl } from "@/lib/video/studio/api";
import type { MediaView } from "@/lib/video/studio/types";
import { ReadinessLine } from "../create/LibraryMediaCard";
import type { MediaReadiness } from "../create/useLibrary";
import type { Moment } from "@/types/understanding";
import { MomentList } from "./MomentList";

export function PlayMedia({ mediaId, media, readiness, watched }: { mediaId: string; media: MediaView | undefined; readiness: MediaReadiness | undefined; watched: boolean }) {
  const player = useRef<HTMLVideoElement>(null);
  // One sound at a time: a moment still playing on the page behind is paused.
  useEffect(() => {
    for (const other of document.querySelectorAll("video")) if (other !== player.current) other.pause();
  }, []);
  function play(moment: Moment) {
    const video = player.current;
    if (!video) return;
    video.currentTime = moment.startUs / 1_000_000;
    void video.play().catch(() => undefined);
    video.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  return (
    <div className="mt-4">
      <div className="paper aspect-video w-full bg-ink">
        <video ref={player} src={mediaFileUrl(mediaId, "proxy.mp4")} controls autoPlay playsInline preload="metadata" className="h-full w-full" aria-label="Preview" />
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-[13px]">
        <ReadinessLine readiness={readiness} />
        <span className="text-graphite">{media?.inPlace ? "The original is read from its own folder." : "The original is a copy in CreatorBrio\u2019s library."}</span>
      </div>
      {media && <p className="meta mt-2 text-[12.5px] break-words text-graphite">{media.originalName}</p>}
      {watched && <MomentList mediaId={mediaId} onPlay={play} />}
    </div>
  );
}
