"use client";

/**
 * Choose your footage (#498): the source library's collections on the left,
 * the chosen collection's films in the middle by season with what each is
 * ready for, a search for a moment in their dialogue, and Continue to story.
 * The films selected are the ones the video is made from; until the person
 * chooses, as many of a collection's films as research can read or search are
 * selected (#537).
 * Footage is added in Media Library, which this step leads to (#507).
 */
import { useEffect, useMemo } from "react";
import { ArrowRight, Library, Loader2 } from "lucide-react";

import type { CreationDraft } from "@/lib/video/studio/creation-prefs";
import { footageAdvice, openingFootage } from "@/lib/video/studio/footage-fit";
import { lengthWords } from "@/lib/video/studio/media-labels";
import type { MediaView } from "@/lib/video/studio/types";
import { cn } from "@/lib/utils";
import { CollectionFrame } from "../library/CollectionCard";
import { useUnderstanding } from "../library/useUnderstanding";
import { CreateHeader } from "./CreateHeader";
import { LibraryMediaCard } from "./LibraryMediaCard";
import { MomentSearch } from "./MomentSearch";
import { SeasonGroups } from "./SeasonGroups";
import { useFolders } from "./useFolders";
import { useLibrary } from "./useLibrary";

export const SOURCE_STEPS = ["Footage", "Story", "Generate"] as const;

export function LibraryScreen({ added, draft, onChange, onBack, onContinue, onManage }: { added: number; draft: CreationDraft; onChange: (next: CreationDraft) => void; onBack: () => void; onContinue: () => void; onManage: (collectionId: string | null) => void }) {
  const { collections, media, readiness, reload } = useLibrary(draft.collectionId, { added });
  const folders = useFolders(reload, added);
  // Newest first: the collection a person imported last is the one they are most likely making a video from.
  const list = useMemo(() => (collections.status === "ready" ? [...collections.value].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.title.localeCompare(b.title)) : []), [collections]);
  const chosen = list.find((c) => c.id === draft.collectionId) ?? null;
  const mediaMap = useMemo(() => (media.status === "ready" ? media.value : new Map<string, MediaView>()), [media]);

  // With nothing chosen yet, open the first collection that has films.
  useEffect(() => {
    if (draft.collectionId === null && list.length > 0) onChange({ ...draft, collectionId: (list.find((c) => c.mediaIds.length > 0) ?? list[0]).id, mediaIds: [], picked: false });
  }, [draft, list, onChange]);

  // Opening a collection selects its ready videos, as many as one video's research reads or searches, until the person chooses or clears them.
  const ready = chosen ? chosen.mediaIds.filter((id) => readiness.get(id)?.state === "ready") : [];
  const selected = chosen ? draft.mediaIds.filter((id) => chosen.mediaIds.includes(id) && readiness.get(id)?.state === "ready") : [];
  const wordsOf = (id: string) => readiness.get(id)?.words ?? 0;
  const { understanding } = useUnderstanding(chosen?.id ?? null, ready.length);
  const advice = footageAdvice(selected, wordsOf, understanding);
  const opening = chosen ? openingFootage(draft, ready, wordsOf, understanding) : null;
  useEffect(() => {
    if (opening) onChange({ ...draft, mediaIds: opening });
    // Only when the collection's readiness, or what was watched of it, arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen?.id, opening?.join(",")]);

  const toggle = (id: string) => onChange({ ...draft, picked: true, mediaIds: selected.includes(id) ? selected.filter((m) => m !== id) : chosen!.mediaIds.filter((m) => m === id || selected.includes(m)) });
  const indexing = folders.list.filter((f) => f.collectionId === chosen?.id && f.state !== "finished");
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
          {(collections.status === "error" || media.status === "error") && (
            <div role="alert" className="mt-3 px-2 text-[14px] text-alert">
              <p>The source library could not be read.</p>
              <button type="button" className="btn btn-quiet btn-sm mt-2" onClick={reload}>
                Try again
              </button>
            </div>
          )}
          <ul className="mt-2 space-y-1">
            {list.map((c) => {
              const active = c.id === draft.collectionId;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    // Clicking the collection already open keeps its chosen films; another collection starts from its own default films (#502).
                    onClick={() => active || onChange({ ...draft, collectionId: c.id, mediaIds: [], picked: false })}
                    aria-current={active ? "true" : undefined}
                    className={cn("flex w-full items-center gap-3 rounded-[10px] p-2 text-left hover:bg-ground", active && "bg-ground shadow-[inset_0_0_0_1px_var(--color-rule-strong)]")}
                  >
                    <span className="paper relative aspect-video w-[72px] shrink-0 bg-ink">
                      <CollectionFrame collection={c} media={mediaMap} icon="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-semibold text-ink">{c.title}</span>
                      <span className="block text-[12.5px] text-graphite">
                        {c.mediaIds.length === 0 ? "No videos yet" : c.mediaIds.length === 1 ? "1 video" : `${c.mediaIds.length} videos`}
                        {c.rights.use === "internal-only" && " · Internal only"}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {collections.status === "ready" && list.length === 0 && <p className="mt-3 px-2 text-[14px] text-graphite">No collections yet.</p>}
        </aside>

        <main className="min-h-0 overflow-y-auto">
          {collections.status === "ready" && list.length === 0 && (
            <div className="mx-auto max-w-[560px] px-6 py-20 text-center">
              <Library className="mx-auto size-8 text-create" aria-hidden />
              <h1 className="type-section mt-4">Your library is empty</h1>
              <p className="mt-2 text-[15px] text-graphite">Add a series or a film in Media Library, then come back to make a video from it.</p>
              <button type="button" className="btn btn-primary mt-6" onClick={() => onManage(null)}>
                Open Media Library
              </button>
            </div>
          )}
          {chosen && (
            <div className="mx-auto w-full max-w-[1320px] px-4 py-8 sm:px-8 xl:px-12">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="min-w-0">
                  <h1 className="type-title">{chosen.title}</h1>
                  <p className="mt-2 text-[14px] text-graphite">
                    {chosen.rights.use === "internal-only" ? "Internal only: for review, not for publishing." : "Cleared for publishing under the rights recorded for this collection."}
                  </p>
                </div>
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => onManage(chosen.id)}>
                  <Library className="size-4" aria-hidden />
                  Manage library
                </button>
              </div>
              {indexing.length > 0 && (
                <p className="mt-4 text-[14px] text-graphite" role="status">
                  {indexing.reduce((n, f) => n + f.ready, 0)} of {indexing.reduce((n, f) => n + f.total, 0)} videos are ready.{" "}
                  {indexing.some((f) => f.state === "running") ? "The others can be chosen here as each one is indexed." : "Indexing is paused; go on with it in Media Library."}
                </p>
              )}

              {/* Above the films: below a whole series it would be out of reach (#505). */}
              {ready.length > 0 && (
                <div className="mt-6">
                  <MomentSearch key={chosen.id} collectionId={chosen.id} media={mediaMap} />
                </div>
              )}

              <div className="mt-8">
                {chosen.mediaIds.length === 0 ? (
                  <p className="text-[15px] text-graphite">This collection has no videos yet. Add footage to it in Media Library.</p>
                ) : media.status === "ready" && (
                  <SeasonGroups key={chosen.id} items={chosen.mediaIds} nameOf={(id) => mediaMap.get(id)?.originalName ?? id} isReady={(id) => readiness.get(id)?.state === "ready"}>
                    {(season) => (
                      <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-x-8 gap-y-8">
                        {season.items.map((id) => (
                          <LibraryMediaCard key={id} mediaId={id} media={mediaMap.get(id)} readiness={readiness.get(id)} selected={selected.includes(id)} onToggle={() => toggle(id)} />
                        ))}
                      </div>
                    )}
                  </SeasonGroups>
                )}
              </div>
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
              <span className="font-semibold text-ink">{selected.length === 1 ? "1 video" : `${selected.length} videos`}</span> selected
              {footageUs > 0 && <> · {lengthWords(footageUs)} of footage</>}
              {advice && <span className={cn("block", advice.alert && "text-alert")}>{advice.text}</span>}
            </>
          )}
        </p>
        {selected.length > 1 && (
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => onChange({ ...draft, mediaIds: [], picked: true })}>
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
