"use client";

/**
 * Media Library (#507): the footage videos are made from, managed on its own.
 * Its collections as cards, one collection on its own page (`?collection=`),
 * and the two ways to bring footage in. Indexing runs in the server, so
 * leaving the page does not stop it.
 */
import { useMemo, useState } from "react";
import { FolderPlus, Library, Loader2, Plus, RefreshCw } from "lucide-react";

import type { MediaView } from "@/lib/video/studio/types";
import { useFolders } from "../create/useFolders";
import { useLibrary } from "../create/useLibrary";
import { SectionPage } from "../StudioNav";
import { AddFootage } from "./AddFootage";
import { CollectionCard } from "./CollectionCard";
import { CollectionPage } from "./CollectionPage";
import { NewCollection } from "./NewCollection";

export function MediaLibrary({ collectionId, onOpen, onMakeVideo, onNotAdded, added, onAddedAway }: { collectionId: string | null; onOpen: (collectionId: string | null) => void; onMakeVideo: (collectionId: string) => void; onNotAdded: (message: string) => void; added: number; onAddedAway: () => void }) {
  const { collections, media, readiness, scenes, reload, reloadScenes } = useLibrary(collectionId, { singles: true, added });
  const folders = useFolders(reload, added);
  const [asked, setDialog] = useState<{ kind: "new" | "add"; on: string | null } | null>(null);
  // A dialog belongs to the page it was opened on: going Back closes it instead of pointing it at another collection.
  if (asked && asked.on !== collectionId) setDialog(null);
  const dialog = asked?.on === collectionId ? asked.kind : null;
  // A collection just made or added to is on its way, not missing, until the list is read again.
  const [arriving, setArriving] = useState<string | null>(null);
  // Newest first: the collection made last is the one a person is most likely working on.
  const list = useMemo(() => (collections.status === "ready" ? [...collections.value].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.title.localeCompare(b.title)) : []), [collections]);
  const mediaMap = useMemo(() => (media.status === "ready" ? media.value : new Map<string, MediaView>()), [media]);
  // Both lists are needed: without the media a video has no name to show.
  const reading = collections.status === "error" || media.status === "error" ? "error" : collections.status === "loading" || media.status === "loading" ? "loading" : "ready";
  const open = collectionId === null ? null : (list.find((c) => c.id === collectionId) ?? null);

  const changed = () => {
    reload();
    folders.refresh();
  };
  const arrive = (id: string) => {
    setDialog(null);
    setArriving(id);
    changed();
    if (id !== collectionId) onOpen(id);
  };
  const dialogs = (
    <>
      {dialog === "new" && <NewCollection collections={list} onClose={() => setDialog(null)} onCreated={arrive} onAddedAway={onAddedAway} />}
      {dialog === "add" && <AddFootage collections={list} into={open?.id ?? null} onClose={() => setDialog(null)} onChanged={changed} onAddedAway={onAddedAway} onAdded={arrive} onNotAdded={onNotAdded} />}
    </>
  );

  if (open && reading === "ready") {
    return (
      <>
        <CollectionPage
          key={open.id}
          collection={open}
          media={mediaMap}
          readiness={readiness}
          scenes={scenes}
          folders={folders.list.filter((f) => f.collectionId === open.id)}
          onLibrary={() => onOpen(null)}
          onAdd={() => setDialog({ kind: "add", on: collectionId })}
          onMakeVideo={() => onMakeVideo(open.id)}
          onFolderChanged={folders.refresh}
          onChanged={reload}
          onScenesRetried={reloadScenes}
        />
        {dialogs}
      </>
    );
  }

  if (collectionId !== null && reading !== "error" && (collectionId === arriving || reading === "loading")) {
    return (
      <SectionPage>
        <p role="status" className="flex items-center gap-2 text-[14px] text-graphite">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Opening the collection…
        </p>
      </SectionPage>
    );
  }

  return (
    <SectionPage>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="type-title">Media Library</h1>
          <p className="mt-2 text-[15px] text-graphite">The series, films and clips your videos are made from.</p>
        </div>
        {reading === "ready" && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: "new", on: collectionId })}>
              <Plus className="size-4" aria-hidden />
              New collection
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: "add", on: collectionId })}>
              <FolderPlus className="size-4" aria-hidden />
              Add footage
            </button>
          </div>
        )}
      </div>

      {reading === "loading" && (
        <p className="mt-8 flex items-center gap-2 text-[14px] text-graphite">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Reading your collections…
        </p>
      )}
      {reading === "error" && (
        <div role="alert" className="mt-8 flex flex-wrap items-center gap-3 rounded-[12px] bg-alert-bg px-4 py-3 text-[14px] text-ink">
          <span className="min-w-0 flex-1">Your library could not be read.</span>
          <button type="button" className="btn btn-quiet btn-sm" onClick={reload}>
            <RefreshCw className="size-3.5" aria-hidden />
            Try again
          </button>
        </div>
      )}
      {reading === "ready" && collectionId !== null && <p className="mt-8 rounded-[12px] bg-sheet px-4 py-3 text-[14px] text-graphite shadow-[inset_0_0_0_1px_var(--color-rule)]">That collection is not in your library.</p>}
      {reading === "ready" && list.length === 0 && (
        <div className="mt-8 rounded-[14px] bg-blush px-6 py-14 text-center">
          <Library className="mx-auto size-8 text-create" aria-hidden />
          <p className="mt-4 text-[17px] font-semibold text-ink">Your library is empty</p>
          <p className="mx-auto mt-2 max-w-[56ch] text-[14.5px] text-graphite">
            Add a folder that holds a series or films, on this computer or an external drive. CreatorBrio transcribes every video and finds its shots, and sends what is said and still pictures to Claude through Claude Code to summarise the scenes and understand what happens, so you can search what is said and make videos from it. You can pause the watching in a collection. The originals are never changed.
          </p>
        </div>
      )}
      {reading === "ready" && list.length > 0 && (
        <ul className="mt-8 grid gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-label="Collections">
          {list.map((c) => (
            <li key={c.id} className="min-w-0">
              <CollectionCard collection={c} media={mediaMap} readiness={readiness} folders={folders.list.filter((f) => f.collectionId === c.id)} onOpen={() => onOpen(c.id)} />
            </li>
          ))}
        </ul>
      )}
      {dialogs}
    </SectionPage>
  );
}
