"use client";

/**
 * The video being learned from (#529), played where it lies. With a `stretch`
 * it loops that and nothing else. A video the browser cannot play is shown as
 * pictures of the stretch instead; one that is no longer there is told as that.
 * One on the web plays in YouTube's own player (#530).
 */
import { useEffect, useRef, useState, type RefObject } from "react";

import type { ReferenceView } from "@/lib/video/motion/reference-types";
import { problemOf } from "../useMotion";
import { useStudioApi } from "../../workspace";
import { referencePicturesUrl, referenceVideoUrl } from "@/lib/video/studio/api";
import { cn } from "@/lib/utils";
import { WebPlayer } from "./WebPlayer";

interface Props {
  reference: ReferenceView;
  stretch: { startUs: number; endUs: number };
  /** Plays only the stretch, again and again. */
  loop?: boolean;
  player?: RefObject<HTMLVideoElement | null>;
  onTime?: (us: number) => void;
  onPlaying?: (playing: boolean) => void;
  onUnplayable?: () => void;
  label: string;
  className?: string;
}

/** The stretch as pictures, read from the video once the person rests on it and not at every step of a drag. */
function StretchPictures({ id, startUs, endUs, label }: { id: string; startUs: number; endUs: number; label: string }) {
  const [shown, setShown] = useState({ startUs, endUs });
  useEffect(() => {
    const timer = setTimeout(() => setShown({ startUs, endUs }), 350);
    return () => clearTimeout(timer);
  }, [startUs, endUs]);
  const src = referencePicturesUrl(id, shown);
  const [failed, setFailed] = useState("");
  if (failed === src)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-[10px] bg-early-bg px-4 py-3 text-[14px] text-ink">
        <span className="min-w-0 flex-1 basis-[200px]">This browser cannot play this video, and these seconds could not be shown as pictures.</span>
        <button type="button" className="btn btn-quiet btn-sm" onClick={() => setFailed("")}>
          Try again
        </button>
      </div>
    );
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- a picture made on request, never cached */}
      <img src={src} onError={() => setFailed(src)} alt={`${label}, as pictures in order`} className="w-full rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-rule)]" />
      <figcaption className="mt-2 text-[13px] text-graphite">This browser cannot play this video, so these seconds are shown as pictures. It can still be studied.</figcaption>
    </>
  );
}

export function ReferencePlayer(props: Props) {
  const { web, width, height } = props.reference;
  return web ? <WebPlayer videoId={web.videoId} width={width} height={height} stretch={props.stretch} label={props.label} /> : <FilePlayer {...props} />;
}

function FilePlayer({ reference, stretch, loop = false, player, onTime, onPlaying, onUnplayable, label, className }: Props) {
  const own = useRef<HTMLVideoElement>(null);
  const video = player ?? own;
  const api = useStudioApi();
  // The browser says only that it could not: whether the file is there is asked.
  const [unplayable, setUnplayable] = useState<"format" | { gone: string } | null>(null);
  const { startUs, endUs } = stretch;
  useEffect(() => {
    const element = video.current;
    if (!loop || !element) return;
    const start = startUs / 1e6;
    const end = endUs / 1e6;
    let frame = 0;
    const back = () => {
      element.currentTime = start;
    };
    const watch = () => {
      if (element.currentTime >= end || element.currentTime < start - 0.25) back();
      frame = requestAnimationFrame(watch);
    };
    const begin = () => {
      back();
      frame = requestAnimationFrame(watch);
    };
    if (element.readyState >= 1) begin();
    else element.addEventListener("loadedmetadata", begin, { once: true });
    return () => {
      element.removeEventListener("loadedmetadata", begin);
      cancelAnimationFrame(frame);
    };
  }, [video, loop, startUs, endUs, unplayable]);

  if (unplayable && unplayable !== "format") {
    return (
      <p role="alert" className={cn("rounded-[10px] bg-early-bg px-4 py-3 text-[14px] text-ink", className)}>
        {unplayable.gone}
      </p>
    );
  }
  if (unplayable) {
    return (
      <figure className={className}>
        <StretchPictures id={reference.id} startUs={startUs} endUs={endUs} label={label} />
      </figure>
    );
  }
  return (
    <div className={cn("flex items-center justify-center overflow-hidden bg-ink", !loop && "rounded-[10px]", className)}>
      <video
        ref={video}
        src={referenceVideoUrl(reference.id)}
        preload="metadata"
        playsInline
        muted
        autoPlay={loop && !window.matchMedia("(prefers-reduced-motion: reduce)").matches}
        controls={loop}
        controlsList="nodownload nofullscreen noremoteplayback"
        disablePictureInPicture
        disableRemotePlayback
        aria-label={label}
        className="block max-h-[56dvh] w-full"
        style={{ aspectRatio: `${reference.width} / ${reference.height}` }}
        onTimeUpdate={(e) => onTime?.(Math.round(e.currentTarget.currentTime * 1e6))}
        onPlay={() => onPlaying?.(true)}
        onPause={() => onPlaying?.(false)}
        onError={() => {
          onUnplayable?.();
          void api.referenceIsThere(reference.id).then(
            () => setUnplayable("format"),
            (e) => setUnplayable({ gone: problemOf(e) })
          );
        }}
      />
    </div>
  );
}
