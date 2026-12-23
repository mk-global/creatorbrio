"use client";

/** A library video played from its preview copy (#507), with what it is ready for and where its original is. */
import { useEffect, useRef } from "react";

import { mediaFileUrl } from "@/lib/video/studio/api";
import type { MediaView } from "@/lib/video/studio/types";
import { ReadinessLine } from "../create/LibraryMediaCard";
import type { MediaReadiness } from "../create/useLibrary";

export function PlayMedia({ mediaId, media, readiness }: { mediaId: string; media: MediaView | undefined; readiness: MediaReadiness | undefined }) {
  const player = useRef<HTMLVideoElement>(null);
  // One sound at a time: a moment still playing on the page behind is paused.
  useEffect(() => {
    for (const other of document.querySelectorAll("video")) if (other !== player.current) other.pause();
  }, []);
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
    </div>
  );
}
