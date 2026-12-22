"use client";

/**
 * Choose your footage (#498): the source library's collections on the left,
 * the chosen collection's films in the middle with what each is ready for,
 * a search for a moment in their dialogue, and Continue to story. The films
 * selected are the ones the video is made from; all of a collection's ready
 * films are selected when it is opened.
 */
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, FolderPlus, Library, Loader2 } from "lucide-react";

import type { CreationDraft } from "@/lib/video/studio/creation-prefs";
import { defaultFootage, likelyTooLong } from "@/lib/video/studio/footage-fit";
import { lengthWords, thumbnailAtUs } from "@/lib/video/studio/media-labels";
import { cn } from "@/lib/utils";
import { CreateHeader } from "./CreateHeader";
import { FolderProgress } from "./FolderProgress";
import { LibraryImport } from "./LibraryImport";
import { LibraryMediaCard } from "./LibraryMediaCard";
import { MomentSearch } from "./MomentSearch";
import { useFolders } from "./useFolders";
import { useLibrary } from "./useLibrary";
import { MediaFrame } from "./ProductionCardView";

export const SOURCE_STEPS = ["Footage", "Story", "Generate"] as const;

export function LibraryScreen({ draft, onChange, onBack, onContinue }: { draft: CreationDraft; onChange: (next: CreationDraft) => void; onBack: () => void; onContinue: () => void }) {
  const { collections, media, readiness, reload } = useLibrary(draft.collectionId);
  const folders = useFolders(reload);
  const [importing, setImporting] = useState(false);
  // Newest first: the collection a person imported last is the one they are most likely making a video from.
  const list = useMemo(() => (collections.status === "ready" ? [...collections.value].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.title.localeCompare(b.title)) : []), [collections]);
  const chosen = list.find((c) => c.id === draft.collectionId) ?? null;
  const mediaMap = useMemo(() => (media.status === "ready" ? media.value : new Map()), [media]);

  // With nothing chosen yet, open the first collection that has films.
  useEffect(() => {
    if (draft.collectionId === null && list.length > 0) onChange({ ...draft, collectionId: (list.find((c) => c.mediaIds.length > 0) ?? list[0]).id, mediaIds: [] });
  }, [draft, list, onChange]);

  // Opening a collection selects its ready films, once, when none of its films is selected: as many as one video's research reads.
  const ready = chosen ? chosen.mediaIds.filter((id) => readiness.get(id)?.state === "ready") : [];
  const selected = chosen ? draft.mediaIds.filter((id) => chosen.mediaIds.includes(id) && readiness.get(id)?.state === "ready") : [];
  const wordsOf = (id: string) => readiness.get(id)?.words ?? 0;
  const tooLong = likelyTooLong(selected, wordsOf);
  useEffect(() => {
    if (chosen && draft.mediaIds.length === 0 && ready.length > 0) onChange({ ...draft, mediaIds: defaultFootage(ready, wordsOf) });
    // Only when the collection's readiness first arrives; a person's own deselection is kept.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen?.id, ready.join(",")]);

  const toggle = (id: string) => onChange({ ...draft, mediaIds: selected.includes(id) ? selected.filter((m) => m !== id) : chosen!.mediaIds.filter((m) => m === id || selected.includes(m)) });
  const footageUs = selected.reduce((sum, id) => {
    const facts = mediaMap.get(id)?.facts;
    return sum + (facts && "durationUs" in facts && typeof facts.durationUs === "number" ? facts.durationUs : 0);
  }, 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CreateHeader steps={SOURCE_STEPS} current={0} onBack={onBack} backLabel="Video Studio" />
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[288px_minmax(0,1fr)]">
        <aside aria-labelledby="collections-title" className="min-h-0 overflow-y-auto border-b border-rule bg-sheet p-4 lg:border-r lg:border-b-0">
          <h2 id="collections-title" className="px-2 text-[13px] font-semibold text-graphite">
            Your collections
          </h2>
          {collections.status === "loading" && (
            <p className="mt-3 flex items-center gap-2 px-2 text-[14px] text-graphite">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              Reading…
            </p>
          )}
          {collections.status === "error" && <p className="mt-3 px-2 text-[14px] text-alert">The source library could not be read.</p>}
          <ul className="mt-2 space-y-1">
            {list.map((c) => {
              const active = c.id === draft.collectionId;
              const poster = c.mediaIds.find((id) => mediaMap.get(id)?.derived?.files.some((f: string) => f === "poster.jpg" || f === "proxy.mp4"));
              const posterMedia = poster ? mediaMap.get(poster) : undefined;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    // Clicking the collection already open keeps its chosen films; another collection starts from its own default films (#502).
                    onClick={() => active || onChange({ ...draft, collectionId: c.id, mediaIds: [] })}
                    aria-current={active ? "true" : undefined}
                    className={cn("flex w-full items-center gap-3 rounded-[10px] p-2 text-left hover:bg-ground", active && "bg-ground shadow-[inset_0_0_0_1px_var(--color-rule-strong)]")}
                  >
                    <span className="paper relative aspect-video w-[72px] shrink-0 bg-ink">
                      {poster ? (
                        <MediaFrame mediaId={poster} atUs={posterMedia?.derived?.files.includes("proxy.mp4") ? thumbnailAtUs(posterMedia.facts && "durationUs" in posterMedia.facts ? (posterMedia.facts.durationUs as number | null) : null) : null} />
                      ) : (
                        <Library className="absolute inset-0 m-auto size-4 text-sheet/50" aria-hidden />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-semibold text-ink">{c.title}</span>
                      <span className="block text-[12.5px] text-graphite">
                        {c.mediaIds.length === 0 ? "No films yet" : c.mediaIds.length === 1 ? "1 film" : `${c.mediaIds.length} films`}
                        {c.rights.use === "internal-only" && " · Internal only"}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {collections.status === "ready" && list.length === 0 && (
            <p className="mt-3 px-2 text-[14px] text-graphite">No collections yet. A collection is created once, with the rights its footage is used under.</p>
          )}
        </aside>

        <main className="min-h-0 overflow-y-auto">
          {chosen && (
            <div className="mx-auto w-full max-w-[1320px] px-4 py-8 sm:px-8 xl:px-12">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="min-w-0">
                  <h1 className="type-title">{chosen.title}</h1>
                  <p className="mt-2 text-[14px] text-graphite">
                    {chosen.rights.use === "internal-only" ? "Internal only: for review, not for publishing." : "Cleared for publishing under the rights recorded for this collection."}
                  </p>
                </div>
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => setImporting((v) => !v)} aria-expanded={importing}>
                  <FolderPlus className="size-4" aria-hidden />
                  Add footage
                </button>
              </div>
              {importing && (
                <div className="mt-6">
                  <LibraryImport collection={chosen} onDone={reload} onFolder={folders.refresh} onClose={() => setImporting(false)} />
                </div>
              )}
              {folders.list
                .filter((f) => f.collectionId === chosen.id)
                .map((f) => (
                  <FolderProgress key={f.id} folder={f} onChanged={folders.refresh} />
                ))}

              {/* Above the films: below a whole series it would be out of reach (#505). */}
              {ready.length > 0 && (
                <div className="mt-6">
                  <MomentSearch key={chosen.id} collectionId={chosen.id} media={mediaMap} />
                </div>
              )}

              <h2 className="mt-8 text-[13px] font-semibold text-graphite">Films and episodes</h2>
              {chosen.mediaIds.length === 0 ? (
                <p className="mt-3 text-[15px] text-graphite">This collection has no films yet. Add footage to start.</p>
              ) : (
                <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-x-8 gap-y-8">
                  {chosen.mediaIds.map((id) => (
                    <LibraryMediaCard key={id} mediaId={id} media={mediaMap.get(id)} readiness={readiness.get(id)} selected={selected.includes(id)} onToggle={() => toggle(id)} />
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center gap-4 border-t border-rule bg-sheet px-4 py-3 sm:px-8">
        <p className="min-w-0 flex-1 text-[14px] text-graphite" aria-live="polite">
          {selected.length === 0 ? (
            "Select the footage the video is made from."
          ) : (
            <>
              <span className="font-semibold text-ink">{selected.length === 1 ? "1 film" : `${selected.length} films`}</span> selected
              {footageUs > 0 && <> · {lengthWords(footageUs)} of footage</>}
              {tooLong && <span className="block text-alert">{selected.length === 1 ? "This film is likely longer than one video's research can read." : "This is likely more than one video's research can read: choose fewer films."}</span>}
            </>
          )}
        </p>
        {selected.length > 1 && (
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => onChange({ ...draft, mediaIds: [] })}>
            Clear selection
          </button>
        )}
        <button type="button" className="btn btn-primary" disabled={!chosen || selected.length === 0} onClick={onContinue}>
          Continue to story
          <ArrowRight className="size-4" aria-hidden />
        </button>
      </footer>
    </div>
  );
}
