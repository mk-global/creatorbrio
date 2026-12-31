"use client";

/**
 * Thumbnails (#609): give it channels, videos, pictures or a wish, and it
 * learns what makes them work. What it learned is here to browse, search, put
 * right and prefer. Patterns are techniques, references are other people's
 * pictures, lessons are what presenters say: each has its own place and name.
 * Making thumbnails (#614) is the section's other side, and opens first.
 */
import { useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { cn } from "@/lib/utils";
import type { Answer } from "@/lib/video/thumbnails/ask";
import { membersOf, NO_FILTER } from "@/lib/video/thumbnails/search";
import type { Pattern, ThumbnailLibraryView, ThumbnailReference } from "@/lib/video/thumbnails/types";
import { SectionPage } from "../StudioNav";
import { AskBar } from "./AskBar";
import { ComparePage } from "./ComparePage";
import { LearnBox } from "./LearnBox";
import { LessonsView } from "./LessonsView";
import { PatternPage } from "./PatternPage";
import { PatternsView } from "./PatternsView";
import { ReferencePage } from "./ReferencePage";
import { ReferencesView } from "./ReferencesView";
import { SourceList } from "./SourceList";
import { ModeTabs } from "./make/ModeTabs";
import { MakePage } from "./make/MakePage";
import { ProjectPage } from "./make/ProjectPage";
import { useMaking } from "./make/useMaking";
import { useThumbnails, type Thumbnails } from "./useThumbnails";

export const VIEWS = ["patterns", "references", "lessons", "collections"] as const;
export type ThumbnailView = (typeof VIEWS)[number];
/** What of the section is open: one thing, or one of its views. */
export type ThumbnailPlace = { view: "make"; with?: string } | { project: string } | { pattern: string } | { reference: string } | { compare: string } | { view: ThumbnailView };
export type OpenThumbnail = (place: ThumbnailPlace) => void;

/** A library with what the page looks up in it again and again. */
export interface Loaded {
  thumbnails: Thumbnails;
  library: ThumbnailLibraryView;
  patterns: ReadonlyMap<string, Pattern>;
  references: ReadonlyMap<string, ThumbnailReference>;
  /** The pictures each pattern was seen in. */
  members: ReadonlyMap<string, ThumbnailReference[]>;
}

export function ThumbnailLibrary({ place, onOpen }: { place: ThumbnailPlace; onOpen: OpenThumbnail }) {
  const thumbnails = useThumbnails();
  const [filter, setFilter] = useState(NO_FILTER);
  const [answer, setAnswer] = useState<{ request: string; answer: Answer } | null>(null);
  const { library, error } = thumbnails;
  const making = useMaking();
  const loaded = useMemo((): Loaded | null => {
    if (!library) return null;
    return { thumbnails, library, patterns: new Map(library.patterns.map((p) => [p.id, p])), references: new Map(library.references.map((r) => [r.id, r])), members: membersOf(library.references) };
  }, [library, thumbnails]);

  // Making needs nothing of the library, so it does not wait for it.
  if ("project" in place)
    return (
      <ProjectPage
        key={place.project}
        id={place.project}
        cuts={making.list?.cuts ?? false}
        makes={making.list?.makes ?? false}
        references={library?.references ?? []}
        onBack={() => {
          void making.reload();
          onOpen({ view: "make" });
        }}
      />
    );
  if ("view" in place && place.view === "make" && !(place.with && !library && !error))
    return (
      <SectionPage>
        <ModeTabs mode="make" onOpen={onOpen} />
        <MakePage calls={making.calls} list={making.list} reload={making.reload} pattern={loaded?.patterns.get(place.with ?? "") ?? null} onOpen={(project) => onOpen({ project })} />
      </SectionPage>
    );

  if (!loaded)
    return (
      <SectionPage>
        <h1 className="type-title">Thumbnails</h1>
        {error ? (
          <Unread error={error} onAgain={() => void thumbnails.reload()} />
        ) : (
          <p role="status" className="mt-8 flex items-center gap-2 text-[14px] text-graphite">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Reading your library…
          </p>
        )}
      </SectionPage>
    );

  if ("pattern" in place) return <PatternPage key={place.pattern} id={place.pattern} loaded={loaded} onOpen={onOpen} />;
  if ("reference" in place) return <ReferencePage key={place.reference} id={place.reference} loaded={loaded} onOpen={onOpen} />;
  if ("compare" in place) return <ComparePage ids={place.compare.split(",")} loaded={loaded} onOpen={onOpen} />;

  const view = place.view === "make" ? "patterns" : place.view;
  const { sources, references, patterns, lessons } = loaded.library;
  const busy = sources.filter((s) => s.status !== "done");
  const live = references.filter((r) => r.verdict !== "discarded").length;
  const empty = references.length === 0 && patterns.length === 0 && lessons.length === 0;
  const tabs: Record<ThumbnailView, [string, number]> = { patterns: ["Patterns", patterns.length], references: ["References", live], lessons: ["Lessons", lessons.length], collections: ["Collections", sources.length] };
  const showSource = (sourceId: string, what: "references" | "lessons" = "references") => {
    setFilter({ ...NO_FILTER, sourceId });
    setAnswer(null);
    onOpen({ view: what });
  };
  const showLessons = (sourceId: string) => showSource(sourceId, "lessons");
  return (
    <SectionPage>
      <ModeTabs mode="library" onOpen={onOpen} />
      <p className="mt-5 max-w-[70ch] text-[15px] text-graphite">Learn what makes thumbnails worth clicking. Name a channel, a video or a wish, or give your own pictures, or a video that shows and explains thumbnails: they are studied together, and what they do becomes patterns you can use for your own.</p>
      <LearnBox thumbnails={thumbnails} small={!empty} />
      {busy.length > 0 && view !== "collections" && (
        <div className="mt-5">
          <SourceList sources={busy} thumbnails={thumbnails} onShow={showSource} onLessons={showLessons} label="Being studied" />
        </div>
      )}
      {error && <Unread error={error} onAgain={() => void thumbnails.reload()} />}
      {!empty && (
        <>
          <AskBar
            query={filter.query}
            onQuery={(query) => setFilter({ ...filter, query })}
            thumbnails={thumbnails}
            asked={answer?.request ?? null}
            onAnswer={(a) => {
              setAnswer(a);
              if (a) setFilter(NO_FILTER);
              if (!a) return;
              // Advice that was asked for may be in lessons only.
              if (a.answer.patterns.length === 0 && a.answer.lessons.length > 0) onOpen({ view: "lessons" });
              else if (view !== "patterns" && view !== "references" && view !== "lessons") onOpen({ view: "patterns" });
            }}
            note={answer?.answer.note || null}
          />
          <div role="tablist" aria-label="The library" className="mt-7 flex gap-5 overflow-x-auto border-b border-rule sm:gap-7">
            {VIEWS.map((v) => (
              <button key={v} type="button" role="tab" aria-selected={v === view} onClick={() => onOpen({ view: v })} className={cn("relative h-11 shrink-0 text-[15px]", v === view ? "font-semibold text-ink" : "font-medium text-graphite hover:text-ink")}>
                {tabs[v][0]} <span className="num font-normal text-graphite">{(v === "patterns" && answer ? answer.answer.patterns.length : v === "references" && answer ? answer.answer.references.length : v === "lessons" && answer ? answer.answer.lessons.length : tabs[v][1]).toLocaleString("en-US")}</span>
                {v === view && <span className="absolute inset-x-0 bottom-0 h-[3px] rounded-t-full bg-crop" aria-hidden />}
              </button>
            ))}
          </div>
        </>
      )}
      {!empty && (
        <div className="mt-6" role="tabpanel" aria-label={tabs[view][0]}>
          {view === "patterns" && <PatternsView loaded={loaded} query={filter.query} answer={answer?.answer ?? null} onOpen={onOpen} />}
          {view === "references" && <ReferencesView loaded={loaded} filter={filter} setFilter={setFilter} answer={answer?.answer ?? null} onOpen={onOpen} />}
          {view === "lessons" && <LessonsView loaded={loaded} filter={filter} setFilter={setFilter} answer={answer?.answer ?? null} onOpen={onOpen} />}
          {view === "collections" && <SourceList sources={sources} thumbnails={thumbnails} onShow={showSource} onLessons={showLessons} label="Collections" />}
        </div>
      )}
      {empty && busy.length === 0 && <p className="mt-9 text-[15px] text-graphite">Nothing here yet. A channel you admire is a good beginning.</p>}
    </SectionPage>
  );
}

function Unread({ error, onAgain }: { error: string; onAgain: () => void }) {
  return (
    <div role="alert" className="mt-6 flex flex-wrap items-center gap-3 rounded-[12px] bg-alert-bg px-4 py-3 text-[14px] text-ink">
      <span className="min-w-0 flex-1">Your library could not be read. {error}</span>
      <button type="button" className="btn btn-quiet btn-sm" onClick={onAgain}>
        <RefreshCw className="size-3.5" aria-hidden />
        Try again
      </button>
    </div>
  );
}
