"use client";

/**
 * One collection in Media Library (#507): its seasons and episodes with what
 * each is ready for, a search of what is said in them, and beside them the
 * indexing of its folders, where everything is kept, its scene summaries, how
 * many videos were watched, and its rights.
 */
import { useMemo, useState } from "react";
import { ChevronRight, Clapperboard, Clock, FolderPlus } from "lucide-react";

import { lengthWords, mediaLabel } from "@/lib/video/studio/media-labels";
import type { CollectionScenesView, FolderIndexView, MediaView, SourceCollectionView } from "@/lib/video/studio/types";
import { MomentSearch } from "../create/MomentSearch";
import { SeasonGroups } from "../create/SeasonGroups";
import type { MediaReadiness } from "../create/useLibrary";
import { SectionPage } from "../StudioNav";
import { EpisodeCard } from "./EpisodeCard";
import { FolderProgress, rescanRetries } from "./FolderProgress";
import { Modal } from "./Modal";
import { PlayMedia } from "./PlayMedia";
import { ScenesPanel } from "./ScenesPanel";
import { UnderstandingPanel } from "./UnderstandingPanel";
import { useUnderstanding } from "./useUnderstanding";

/** A video in the library, or the name of one its folder has still to bring in. */
type Item = { mediaId: string } | { waiting: string };

export function CollectionPage({
  collection,
  media,
  readiness,
  scenes,
  folders,
  onLibrary,
  onAdd,
  onMakeVideo,
  onFolderChanged,
  onChanged,
  onScenesRetried,
}: {
  collection: SourceCollectionView;
  media: ReadonlyMap<string, MediaView>;
  readiness: ReadonlyMap<string, MediaReadiness>;
  scenes: CollectionScenesView | null;
  folders: readonly FolderIndexView[];
  onLibrary: () => void;
  onAdd: () => void;
  onMakeVideo: () => void;
  onFolderChanged: () => void;
  onChanged: () => void;
  onScenesRetried: () => void;
}) {
  const [playing, setPlaying] = useState<string | null>(null);
  const items = useMemo((): Item[] => [...collection.mediaIds.map((mediaId) => ({ mediaId })), ...folders.flatMap((f) => f.waiting.map((waiting) => ({ waiting })))], [collection, folders]);
  const nameOf = (item: Item) => ("waiting" in item ? item.waiting : (media.get(item.mediaId)?.originalName ?? item.mediaId));
  const isReady = (item: Item) => "mediaId" in item && readiness.get(item.mediaId)?.state === "ready";
  const ready = collection.mediaIds.filter((id) => readiness.get(id)?.state === "ready").length;
  const { understanding, reload } = useUnderstanding(collection.id, ready);
  const held = folders.some((f) => f.state === "paused" && !f.message);
  const titleById = (id: string) => titleOf(media.get(id)?.originalName ?? "");
  const lengthUs = collection.mediaIds.reduce((sum, id) => sum + (media.get(id)?.facts.durationUs ?? 0), 0);
  const copied = collection.mediaIds.filter((id) => media.has(id) && !media.get(id)!.inPlace).length;

  return (
    <SectionPage>
      <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-[13.5px] text-graphite">
        <button type="button" onClick={onLibrary} className="rounded-[4px] underline-offset-2 hover:text-ink hover:underline">
          Media Library
        </button>
        <ChevronRight className="size-3.5" aria-hidden />
        <span className="min-w-0 truncate" aria-current="page">
          {collection.title}
        </span>
      </nav>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="type-title break-words">{collection.title}</h1>
          <p className="mt-2 text-[14px] text-graphite">
            {items.length === 0 ? "No videos yet" : `${items.length === 1 ? "1 video" : `${items.length} videos`}, ${ready} ready`}
            {lengthUs > 0 && ` · ${lengthWords(lengthUs)}`}
            {collection.rights.use === "internal-only" && " · Internal only"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-quiet" disabled={ready === 0} onClick={onMakeVideo}>
            <Clapperboard className="size-4" aria-hidden />
            Make a video from it
          </button>
          <button type="button" className="btn btn-primary" onClick={onAdd}>
            <FolderPlus className="size-4" aria-hidden />
            Add footage
          </button>
        </div>
      </div>

      <div className="mt-8 grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_320px]">
        {/* First, so that on a narrow window the indexing is above a whole series and not below it. */}
        <aside aria-label="About this collection" className="grid min-w-0 grid-cols-1 items-start gap-4 md:max-xl:grid-cols-2 xl:order-last">
          {folders.map((f) => (
            <FolderProgress key={f.id} folder={f} onChanged={onFolderChanged} />
          ))}
          {scenes && <ScenesPanel key={collection.id} collectionId={collection.id} scenes={scenes} held={held} nameOf={titleById} onRetried={onScenesRetried} />}
          {understanding && <UnderstandingPanel key={`${collection.id}-understanding`} view={understanding} held={held} nameOf={titleById} onChanged={reload} />}
          <Rights collection={collection} copied={copied} />
        </aside>

        <div className="min-w-0">
          {items.length === 0 ? (
            <div className="rounded-[14px] bg-blush px-6 py-12 text-center">
              <p className="text-[17px] font-semibold text-ink">Add the first footage</p>
              <p className="mx-auto mt-2 max-w-[52ch] text-[14.5px] text-graphite">Choose the folder that holds the whole series, or one video. Each video can be used as soon as it is ready, while the others are still being indexed.</p>
              <button type="button" className="btn btn-primary mt-5" onClick={onAdd}>
                <FolderPlus className="size-4" aria-hidden />
                Add footage to {collection.title}
              </button>
            </div>
          ) : (
            <>
              {ready > 0 && (
                <div className="mb-8">
                  <MomentSearch collectionId={collection.id} media={media} />
                </div>
              )}
              <SeasonGroups items={items} nameOf={nameOf} isReady={isReady}>
                {(season) => <SeasonVideos items={season.items} folders={folders} media={media} readiness={readiness} onPlay={setPlaying} onRetried={onChanged} />}
              </SeasonGroups>
            </>
          )}
        </div>
      </div>
      {playing && (
        <Modal title={titleById(playing)} onClose={() => setPlaying(null)} width={960}>
          <PlayMedia mediaId={playing} media={media.get(playing)} readiness={readiness.get(playing)} watched={understanding?.media.some((m) => m.mediaId === playing && m.state === "understood") ?? false} />
        </Modal>
      )}
    </SectionPage>
  );
}

function titleOf(name: string): string {
  const label = mediaLabel(name);
  return label.episode && label.episode !== label.title ? `${label.episode} ${label.title}` : label.title;
}

/** A season's videos: those in the library as cards, then the names of those still waiting. */
function SeasonVideos({ items, folders, media, readiness, onPlay, onRetried }: { items: readonly Item[]; folders: readonly FolderIndexView[]; media: ReadonlyMap<string, MediaView>; readiness: ReadonlyMap<string, MediaReadiness>; onPlay: (mediaId: string) => void; onRetried: () => void }) {
  const here = items.filter((i) => "mediaId" in i);
  const waiting = items.filter((i) => "waiting" in i);
  return (
    <>
      {here.length > 0 && (
        <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-x-6 gap-y-7">
          {here.map(({ mediaId }) => (
            <EpisodeCard key={mediaId} mediaId={mediaId} media={media.get(mediaId)} readiness={readiness.get(mediaId)} withFolder={media.get(mediaId)?.inPlace === true && rescanRetries(media.get(mediaId)!.originalName, folders)} onPlay={() => onPlay(mediaId)} onRetried={onRetried} />
          ))}
        </div>
      )}
      {waiting.length > 0 && (
        <div className="mt-4 rounded-[12px] bg-sheet px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rule)]">
          <p className="flex items-center gap-2 text-[13px] font-semibold text-graphite">
            <Clock className="size-3.5" aria-hidden />
            Waiting to be indexed
          </p>
          <ul className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2 2xl:grid-cols-3">
            {waiting.map(({ waiting: name }, i) => (
              <li key={i} className="truncate text-[13.5px] text-ink" title={name}>
                {titleOf(name)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** The rights recorded with the collection, and where the videos added one by one are kept. */
function Rights({ collection, copied }: { collection: SourceCollectionView; copied: number }) {
  const { basis, licence, credits, use, note } = collection.rights;
  return (
    <section className="panel p-5 text-[14px]" aria-labelledby="rights-title">
      <h2 id="rights-title" className="text-[15px] font-semibold text-ink">
        Rights
      </h2>
      <p className="mt-1 text-graphite">
        {basis === "open-licence" ? `Open licence${licence ? `, ${licence}` : ""}. ` : basis ? "Used under a copyright exception. " : ""}
        {use === "internal-only" ? "Internal only: not for publishing." : "Videos made from it may be published."}
      </p>
      {credits && credits.length > 0 && (
        <ul className="mt-3 space-y-1 text-[13px] text-ink" aria-label="Credits">
          {credits.map((c, i) => (
            <li key={i} className="break-words">
              {c}
            </li>
          ))}
        </ul>
      )}
      {note && <p className="mt-3 text-[13px] break-words whitespace-pre-line text-graphite">{note}</p>}
      {copied > 0 && (
        <p className="mt-4 border-t border-rule pt-4 text-[13px] text-graphite">
          {copied === 1 ? "1 video was added on its own: its copy and its index are" : `${copied} videos were added one by one: their copies and index are`} in CreatorBrio&rsquo;s own library on this computer.
        </p>
      )}
    </section>
  );
}
