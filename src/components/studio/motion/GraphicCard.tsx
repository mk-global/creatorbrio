"use client";

/** A graphic in the library (#528): its own picture, still until it is pointed at or focused, its name and what it is. */
import { useEffect, useRef, useState } from "react";
import { Star } from "lucide-react";

import type { GraphicSummary, MotionPreviewView } from "@/lib/video/motion/library-types";
import type { CanvasLayout } from "@/lib/video/motion/types";
import { CATEGORY_LABELS, secondsLabel } from "@/lib/video/studio/motion-library";
import { useStudioApi } from "../workspace";
import { GraphicStage } from "./GraphicPlayer";
import { storedPreview } from "./useMotion";

export function GraphicCard({ graphic, layout = "wide", brandName, action, onOpen }: { graphic: GraphicSummary; layout?: CanvasLayout; brandName?: string | null; action: string; onOpen: () => void }) {
  const api = useStudioApi();
  const card = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  const [preview, setPreview] = useState<MotionPreviewView | null>(null);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);

  // Only what is near the screen is drawn: a library can be long.
  useEffect(() => {
    const element = card.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: "300px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const state = `${graphic.revision}.${graphic.updatedAt}`;
  useEffect(() => {
    if (!near) return;
    let current = true;
    storedPreview(api, graphic.id, state, layout).then(
      (p) => {
        if (!current) return;
        setPreview(p);
        setFailed(false);
      },
      () => current && setFailed(true)
    );
    return () => {
      current = false;
    };
  }, [api, near, graphic.id, state, layout]);

  return (
    <button
      ref={card}
      type="button"
      onClick={onOpen}
      onPointerEnter={() => setPlaying(true)}
      onPointerLeave={() => setPlaying(false)}
      onFocus={() => setPlaying(true)}
      onBlur={() => setPlaying(false)}
      aria-label={`${action} ${graphic.name}`}
      className="group flex w-full min-w-0 flex-col rounded-[12px] text-left focus-visible:outline-2 focus-visible:outline-offset-4"
    >
      <span className="paper relative block aspect-video w-full bg-ink">
        {near && preview && <GraphicStage preview={preview} layout={layout} at={playing ? null : preview.posterFrame} className={layout === "tall" ? "mx-auto h-full" : "w-full"} />}
        {failed && <span className="absolute inset-0 grid place-items-center text-[13px] text-sheet/80">It could not be shown</span>}
        <span className="meta absolute right-2 bottom-2 rounded-[4px] bg-ink/80 px-1.5 py-0.5 text-sheet">{secondsLabel(graphic.durationSeconds)}</span>
      </span>
      <span className="mt-3 flex w-full min-w-0 items-start gap-2">
        <span className="line-clamp-2 min-w-0 flex-1 text-[15px] leading-snug font-semibold text-ink group-hover:underline group-hover:decoration-rule-strong group-hover:underline-offset-4">{graphic.name}</span>
        {graphic.favourite && <Star className="mt-0.5 size-4 shrink-0 fill-crop text-crop" aria-label="Favourite" />}
      </span>
      <span className="mt-1 block w-full truncate text-[13px] text-graphite">
        {CATEGORY_LABELS[graphic.category]}
        {brandName && ` · ${brandName}`}
        {graphic.collection && ` · ${graphic.collection}`}
      </span>
    </button>
  );
}
