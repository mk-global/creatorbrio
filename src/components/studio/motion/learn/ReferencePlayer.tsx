"use client";

/**
 * The video being learned from (#529), played where it lies. With a `stretch`
 * it loops that and nothing else. A video the browser cannot play is shown as
 * pictures of the stretch instead.
 */
import { useEffect, useRef, useState, type RefObject } from "react";

import type { ReferenceView } from "@/lib/video/motion/reference-types";
import { referencePicturesUrl, referenceVideoUrl } from "@/lib/video/studio/api";
import { cn } from "@/lib/utils";

interface Props {
  reference: ReferenceView;
  stretch: { startUs: number; endUs: number };
  /** Plays only the stretch, again and again. */
  loop?: boolean;
  player?: RefObject<HTMLVideoElement | null>;
  onTime?: (us: number) => void;
  label: string;
  className?: string;
}

export function ReferencePlayer({ reference, stretch, loop = false, player, onTime, label, className }: Props) {
  const own = useRef<HTMLVideoElement>(null);
  const video = player ?? own;
  const [unplayable, setUnplayable] = useState(false);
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

  if (unplayable) {
    return (
      <figure className={className}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a picture made on request, never cached */}
        <img src={referencePicturesUrl(reference.id, stretch)} alt={`${label}, as pictures in order`} className="w-full rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-rule)]" />
        <figcaption className="mt-2 text-[13px] text-graphite">This browser cannot play this video, so these seconds are shown as pictures. It can still be studied.</figcaption>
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
        onError={() => setUnplayable(true)}
      />
    </div>
  );
}
