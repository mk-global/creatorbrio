"use client";

/** A collection in Media Library (#507): a frame of its footage, how much it holds, and its indexing at a glance. */
import { Library } from "lucide-react";

import { thumbnailAtUs } from "@/lib/video/studio/media-labels";
import type { ProductionCard } from "@/lib/video/studio/production-cards";
import type { FolderIndexView, MediaView, SourceCollectionView } from "@/lib/video/studio/types";
import { MediaFrame, StatusPill } from "../create/ProductionCardView";
import type { MediaReadiness } from "../create/useLibrary";
import { folderStatus, ProgressBar } from "./FolderProgress";

/** The first video of a collection with a frame to show, or a plain fallback. */
export function CollectionFrame({ collection, media, icon }: { collection: SourceCollectionView; media: ReadonlyMap<string, MediaView>; icon: string }) {
  const id = collection.mediaIds.find((m) => media.get(m)?.derived?.files.some((f) => f === "poster.jpg" || f === "proxy.mp4"));
  const shown = id ? media.get(id)! : null;
  if (!shown) return <Library className={`absolute inset-0 m-auto text-sheet/50 ${icon}`} aria-hidden />;
  return <MediaFrame key={shown.mediaId} mediaId={shown.mediaId} atUs={shown.derived.files.includes("proxy.mp4") ? thumbnailAtUs(shown.facts.durationUs) : null} />;
}

/**
 * What a collection's card says of its state: a folder that needs a look
 * first (paused by itself, then running, then paused by the person), then a
 * video still being prepared, then whether everything can be used.
 */
export function collectionStatus(collection: SourceCollectionView, media: ReadonlyMap<string, MediaView>, readiness: ReadonlyMap<string, MediaReadiness>, folders: readonly FolderIndexView[]): { status: ProductionCard["status"] | null; line: string | null } {
  const ready = folders.reduce((n, f) => n + f.ready, 0);
  const total = folders.reduce((n, f) => n + f.total, 0);
  const told = folders.find((f) => f.state === "paused" && f.message) ?? folders.find((f) => f.state === "running") ?? folders.find((f) => f.state === "paused");
  if (told) {
    const status = told.message ? ({ label: "Needs attention", tone: "attention" } as const) : told.state === "running" ? ({ label: "Indexing", tone: "working" } as const) : ({ label: "Paused", tone: "neutral" } as const);
    return { status, line: `${ready} of ${total} ready${folders.some((f) => f.scenes.left > 0) ? `, ${folders.reduce((n, f) => n + f.scenes.done, 0)} summarised` : ""}. ${folderStatus(told)}` };
  }
  const singles = collection.mediaIds.filter((id) => media.get(id)?.inPlace === false).map((id) => readiness.get(id)?.state);
  // Nothing is said of what has not been read yet.
  if (singles.includes(undefined)) return { status: null, line: null };
  if (singles.includes("preparing")) return { status: { label: "Preparing", tone: "working" }, line: null };
  const failed = folders.reduce((n, f) => n + f.failed.length, 0) + singles.filter((s) => s === "failed").length;
  const scenes = { done: folders.reduce((n, f) => n + f.scenes.done, 0), left: folders.reduce((n, f) => n + f.scenes.left, 0), attention: folders.reduce((n, f) => n + f.scenes.attention, 0) };
  // A collection is ready while its scenes are still being summarised: its videos can be used.
  const said = [
    failed > 0 && (failed === 1 ? "1 video could not be indexed." : `${failed} videos could not be indexed.`),
    scenes.left > 0 && `Summarising scenes: ${scenes.done} of ${scenes.done + scenes.left + scenes.attention} videos done.`,
    scenes.attention > 0 && (scenes.attention === 1 ? "1 video could not be summarised." : `${scenes.attention} videos could not be summarised.`),
  ].filter(Boolean);
  const line = said.length > 0 ? said.join(" ") : null;
  if (ready + singles.filter((s) => s === "ready").length > 0) return { status: { label: "Ready", tone: "ready" }, line };
  return { status: failed > 0 ? { label: "Needs attention", tone: "attention" } : null, line };
}

export function CollectionCard({ collection, media, readiness, folders, onOpen }: { collection: SourceCollectionView; media: ReadonlyMap<string, MediaView>; readiness: ReadonlyMap<string, MediaReadiness>; folders: readonly FolderIndexView[]; onOpen: () => void }) {
  const { status, line } = collectionStatus(collection, media, readiness, folders);
  const indexing = folders.some((f) => f.state !== "finished");
  const videos = collection.mediaIds.length + folders.reduce((n, f) => n + f.waiting.length, 0);
  return (
    <button type="button" onClick={onOpen} aria-label={`Open ${collection.title}`} aria-describedby={`collection-${collection.id}`} className="group flex w-full min-w-0 flex-col rounded-[12px] text-left focus-visible:outline-2 focus-visible:outline-offset-4">
      <span className="paper relative block aspect-video w-full bg-ink">
        <CollectionFrame collection={collection} media={media} icon="size-8" />
        <span className="absolute inset-0 bg-ink/0 transition-colors duration-150 group-hover:bg-ink/10" aria-hidden />
      </span>
      <span className="mt-3 flex w-full min-w-0 items-start gap-2">
        <span className="line-clamp-2 min-w-0 flex-1 text-[16px] leading-snug font-semibold text-ink group-hover:underline group-hover:decoration-rule-strong group-hover:underline-offset-4">{collection.title}</span>
        {status && <StatusPill {...status} />}
      </span>
      <span id={`collection-${collection.id}`} className="block w-full">
        {status && <span className="sr-only">{status.label}. </span>}
        <span className="mt-1 block text-[13px] text-graphite">
          {videos === 0 ? "No videos yet" : videos === 1 ? "1 video" : `${videos} videos`}
          {collection.rights.use === "internal-only" && " · Internal only"}
        </span>
        {indexing && <ProgressBar ready={folders.reduce((n, f) => n + f.ready, 0)} total={folders.reduce((n, f) => n + f.total, 0)} className="mt-2" />}
        {line && <span className="mt-1.5 line-clamp-2 text-[13px] text-graphite">{line}</span>}
      </span>
    </button>
  );
}
