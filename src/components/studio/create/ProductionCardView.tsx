"use client";

/**
 * One recent production on the Studio home (#498): a frame of its own footage,
 * its name, status, length, the collection it came from and when it changed.
 * The frame is the media's existing preview file at that moment, then its
 * poster, then a plain fallback; nothing is generated for it.
 */
import { useState } from "react";
import { AlertTriangle, Clapperboard, Library } from "lucide-react";

import { editedPhrase } from "@/lib/relative-time";
import { mediaFileUrl } from "@/lib/video/studio/api";
import { runningTime } from "@/lib/video/studio/media-labels";
import type { CardTone, ProductionCard } from "@/lib/video/studio/production-cards";
import { cn } from "@/lib/utils";

const TONE: Record<CardTone, string> = {
  working: "bg-ink text-sheet",
  ready: "tag-ok",
  decision: "bg-warning-surface text-ink ring-1 ring-inset ring-warning/40",
  attention: "tag-alert",
  neutral: "tag-neutral",
};

export function StatusPill({ label, tone }: ProductionCard["status"]) {
  return <span className={cn("tag h-6 shrink-0 px-2 text-[12px]", TONE[tone])}>{label}</span>;
}

/** A frame of a media: its preview file at `atUs`, else its poster, else nothing. */
export function MediaFrame({ mediaId, atUs, className }: { mediaId: string; atUs: number | null; className?: string }) {
  const [stage, setStage] = useState<"video" | "poster" | "none">(atUs === null ? "poster" : "video");
  if (stage === "video" && atUs !== null) {
    return (
      <video
        src={`${mediaFileUrl(mediaId, "proxy.mp4")}#t=${(atUs / 1_000_000).toFixed(2)}`}
        preload="metadata"
        muted
        playsInline
        aria-hidden
        tabIndex={-1}
        onError={() => setStage("poster")}
        className={cn("pointer-events-none h-full w-full object-cover", className)}
      />
    );
  }
  if (stage === "poster") {
    // eslint-disable-next-line @next/next/no-img-element -- a local derived file, served by the app itself
    return <img src={mediaFileUrl(mediaId, "poster.jpg")} alt="" onError={() => setStage("none")} className={cn("h-full w-full object-cover", className)} />;
  }
  return null;
}

export function ProductionCardView({ card, onOpen }: { card: ProductionCard; onOpen: (id: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(card.id)}
      aria-label={`Open ${card.name}`}
      className="group flex min-w-0 flex-col rounded-[12px] text-left focus-visible:outline-2 focus-visible:outline-offset-4"
    >
      <div className={cn("paper relative aspect-video w-full bg-ink", !card.landscape && "flex justify-center")}>
        {card.thumbnail ? (
          <div className={cn("h-full", card.landscape ? "w-full" : "aspect-[9/16]")}>
            <MediaFrame mediaId={card.thumbnail.mediaId} atUs={card.thumbnail.atUs} />
          </div>
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-[radial-gradient(120%_80%_at_30%_20%,var(--color-ink-soft)_0%,var(--color-ink)_70%)]">
            <Clapperboard className="size-7 text-sheet/50" aria-hidden />
          </div>
        )}
        {card.durationUs !== null && <span className="meta absolute right-2 bottom-2 rounded-[4px] bg-ink/80 px-1.5 py-0.5 text-sheet">{runningTime(card.durationUs)}</span>}
        <span className="absolute inset-0 bg-ink/0 transition-colors duration-150 group-hover:bg-ink/10" aria-hidden />
      </div>
      <div className="mt-3 flex min-w-0 items-start gap-2">
        <h3 className="line-clamp-2 min-w-0 flex-1 text-[15px] leading-snug font-semibold text-ink group-hover:underline group-hover:decoration-rule-strong group-hover:underline-offset-4">{card.name}</h3>
        <StatusPill {...card.status} />
      </div>
      <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[13px] text-graphite">
        {card.collectionTitle && (
          <>
            <Library className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{card.collectionTitle}</span>
            <span aria-hidden>·</span>
          </>
        )}
        <span className="shrink-0">Edited {editedPhrase(card.updatedAt)}</span>
      </p>
    </button>
  );
}

export function UnreadableCard({ name, message }: { name: string; message: string }) {
  return (
    <div className="flex min-w-0 flex-col" aria-disabled="true">
      <div className="flex aspect-video w-full items-center justify-center rounded-[2px] bg-sheet shadow-[inset_0_0_0_1px_var(--color-rule)]">
        <AlertTriangle className="size-6 text-alert" aria-hidden />
      </div>
      <p className="mt-3 truncate text-[15px] font-semibold text-ink">{name}</p>
      <p className="mt-1 line-clamp-2 text-[13px] text-graphite">Cannot be opened: {message}</p>
    </div>
  );
}
