"use client";

/**
 * The Creative Library (#528, #608): describe an animation and have it made, or
 * learn from a video; the graphics, transitions, effects and ways of editing
 * there are, to search, organise, open and use. A request is worked on in the
 * server, so leaving the page does not stop it, and one that fails says why
 * and holds nothing else back.
 */
import { useMemo, useState } from "react";
import { ChevronRight, Clapperboard, Loader2, RefreshCw, Search, Star, Telescope } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { CATEGORIES, TECHNIQUES_A_CALL } from "@/lib/video/motion/library-types";
import { AREAS } from "@/lib/video/motion/reference-types";
import { AREA_LABELS, areaOf, CATEGORY_LABELS, collectionsOf, matching, matchingTechniques, NO_FILTER, usageSaid } from "@/lib/video/studio/motion-library";
import { cn } from "@/lib/utils";
import { SectionPage } from "../StudioNav";
import { AskBox } from "./AskBox";
import { GraphicCard } from "./GraphicCard";
import { GraphicPage } from "./GraphicPage";
import { JobList } from "./JobList";
import { LearnPage } from "./learn/LearnPage";
import { TechniqueCard, TechniqueDialog } from "./TechniqueCard";
import { ResearchPage } from "./research/ResearchPage";
import type { OpenVideo } from "./UseInVideo";
import { problemOf, useMotionLibrary, useMotionRequests, type OnLearn } from "./useMotion";

const IDEAS: { label: string; words: string }[] = [
  { label: "Introduce a character", words: "Create a cinematic character introduction with an animated photograph, a name and a short description." },
  { label: "Three events in order", words: "Create an animated timeline that reveals three events in chronological order." },
  { label: "Says and does", words: "Create a minimal animated comparison between what someone says and what they actually do." },
  { label: "A breathing pause", words: "Create a gentle breathing animation for a wellness video." },
];

interface MotionLibraryProps {
  graphicId: string | null;
  /** The video being learned from; `new` to choose one. */
  learnFrom: string | null;
  /** The moment of it that its address named. */
  learnAtUs: number | null;
  /** The animation of it to show. */
  learnAnimation: string | null;
  onLearn: OnLearn;
  /** The research that is open (#530); `new` to begin one. */
  researchId: string | null;
  onResearch: (id: string, replace?: boolean) => void;
  onOpen: (id: string | null) => void;
  onOpenVideo: OpenVideo;
}

export function MotionLibrary({ graphicId, learnFrom, learnAtUs, learnAnimation, onLearn, researchId, onResearch, onOpen, onOpenVideo }: MotionLibraryProps) {
  const library = useMotionLibrary();
  const [filter, setFilter] = useState(NO_FILTER);
  const [words, setWords] = useState("");
  const [brandId, setBrandId] = useState("");
  if (graphicId) return <GraphicPage key={graphicId} id={graphicId} library={library} onLibrary={() => onOpen(null)} onOpen={onOpen} onOpenVideo={onOpenVideo} onLearn={onLearn} />;
  if (learnFrom) return <LearnPage key={`${learnFrom} ${learnAnimation}`} id={learnFrom} atUs={learnAtUs} animationId={learnAnimation} library={library} onLibrary={() => onOpen(null)} onLearn={onLearn} onOpen={onOpen} />;
  if (researchId) return <ResearchPage key={researchId} id={researchId} library={library} onLibrary={() => onOpen(null)} onResearch={onResearch} onLearn={onLearn} onOpen={onOpen} />;
  return <Overview library={library} filter={filter} setFilter={setFilter} words={words} setWords={setWords} brandId={brandId} setBrandId={setBrandId} onOpen={onOpen} onLearn={onLearn} onResearch={onResearch} />;
}

interface OverviewProps {
  library: ReturnType<typeof useMotionLibrary>;
  filter: typeof NO_FILTER;
  setFilter: (filter: typeof NO_FILTER) => void;
  words: string;
  setWords: (words: string) => void;
  brandId: string;
  setBrandId: (id: string) => void;
  onOpen: (id: string) => void;
  onLearn: OnLearn;
  onResearch: (id: string) => void;
}

function Overview({ library, filter, setFilter, words, setWords, brandId, setBrandId, onOpen, onLearn, onResearch }: OverviewProps) {
  const { brands } = useApp();
  const { ask, again, cancel, dismiss } = useMotionRequests(library);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { graphics, techniques, jobs } = library;
  const [opened, setOpened] = useState<string | null>(null);
  const described = useMemo(() => matchingTechniques(techniques, filter), [techniques, filter]);
  const shownTechnique = techniques.find((t) => t.id === opened) ?? null;
  const total = (graphics?.length ?? 0) + techniques.length;
  const used = library.usage && usageSaid(library.usage);
  const found = useMemo(() => matching(graphics ?? [], filter), [graphics, filter]);
  const collections = useMemo(() => collectionsOf(graphics ?? []), [graphics]);
  // The kinds are those of motion graphics; a transition and an effect have a part of the library of their own.
  const kinds = CATEGORIES.filter((c) => c !== "transition" && c !== "effect" && graphics?.some((g) => g.category === c));
  const brandNames = new Map(brands.map((b) => [b.id, b.name]));

  const create = async () => {
    setSending(true);
    setError(null);
    try {
      await ask({ kind: "create", instruction: words, brandId: brandId || null });
      setWords("");
    } catch (e) {
      setError(problemOf(e));
    } finally {
      setSending(false);
    }
  };

  const unread = techniques.filter((t) => !t.works).length;
  const calls = Math.ceil(unread / TECHNIQUES_A_CALL);

  return (
    <SectionPage>
      <h1 className="type-title">Creative Library</h1>
      <p className="mt-2 text-[15px] text-graphite">Motion graphics, transitions, visual effects and editing techniques for your videos. Describe a graphic, or learn from a video you admire, and use it again with other content.</p>

      <div className="panel mt-7 p-5 sm:p-6">
        <AskBox big label="What should it show, and how should it feel?" placeholder="A cinematic introduction of a character, with an animated photograph, a name and a short description." value={words} onChange={setWords} onSend={() => void create()} sending={sending} error={error} action="Create it">
          <label className="flex items-center gap-2 text-[14px] text-graphite">
            Look
            <select value={brandId} onChange={(e) => setBrandId(e.target.value)} className="h-9 max-w-[220px] rounded-[8px] bg-sheet px-2.5 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-field)]">
              <option value="">The designer&rsquo;s choice</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        </AskBox>
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-rule pt-4">
          <span className="text-[13px] text-graphite">Try</span>
          {IDEAS.map((idea) => (
            <button key={idea.label} type="button" title={idea.words} className="h-8 rounded-full bg-ground px-3 text-[13px] font-medium text-ink hover:bg-hover" onClick={() => setWords(idea.words)}>
              {idea.label}
            </button>
          ))}
        </div>
      </div>
      <button type="button" className="panel mt-3 flex w-full items-center gap-4 px-5 py-4 text-left hover:bg-hover sm:px-6" onClick={() => onLearn("new")}>
        <Clapperboard className="size-5 shrink-0 text-create" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold text-ink">Learn from a video</span>
          <span className="mt-0.5 block text-[14px] text-graphite">Choose a video, here or on YouTube, whose craft you like. CreatorBrio learns the most useful techniques in it, or what you ask for, and turns them into original templates and techniques.</span>
        </span>
        <ChevronRight className="size-5 shrink-0 text-graphite" aria-hidden />
      </button>
      <button type="button" className="panel mt-3 flex w-full items-center gap-4 px-5 py-4 text-left hover:bg-hover sm:px-6" onClick={() => onResearch("new")}>
        <Telescope className="size-5 shrink-0 text-create" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold text-ink">Research a subject</span>
          <span className="mt-0.5 block text-[14px] text-graphite">Say what your videos are about. CreatorBrio finds successful channels, sees which graphics they use, and adds original ones to your library for you to keep or discard.</span>
        </span>
        <ChevronRight className="size-5 shrink-0 text-graphite" aria-hidden />
      </button>

      <div className="mt-5">
        <JobList
          jobs={jobs.filter((j) => j.status === "running" || j.status === "failed")}
          onCancel={cancel}
          onDismiss={dismiss}
          onAgain={again}
          onOpen={onOpen}
          onOpenVideo={(id) => onLearn(id)}
          onOpenResearch={onResearch}
        />
      </div>

      <div className="mt-9 flex flex-wrap items-center gap-2">
        <h2 className="type-section mr-auto">Your library</h2>
        <div className="relative w-full sm:w-[240px]">
          <label htmlFor="motion-search" className="sr-only">
            Search your library
          </label>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-graphite" aria-hidden />
          <input id="motion-search" value={filter.query} onChange={(e) => setFilter({ ...filter, query: e.target.value })} placeholder="Search" className="field !h-9 !pl-9 !text-[14px]" />
        </div>
        {brands.length > 1 && (
          <Choice label="Brand" value={filter.brandId ?? ""} onChange={(v) => setFilter({ ...filter, brandId: v || null })} options={brands.map((b) => [b.id, b.name])} all="All brands" />
        )}
        {collections.length > 0 && <Choice label="Collection" value={filter.collection ?? ""} onChange={(v) => setFilter({ ...filter, collection: v || null })} options={collections.map((c) => [c, c])} all="All collections" />}
      </div>
      <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Part of the library">
        <Chip on={!filter.area && !filter.favourites} onClick={() => setFilter({ ...filter, area: null, category: null, favourites: false })}>
          Everything
        </Chip>
        {AREAS.map((a) => (
          <Chip key={a} on={filter.area === a} onClick={() => setFilter({ ...filter, area: filter.area === a ? null : a, category: null })}>
            {AREA_LABELS[a]} {(graphics ?? []).filter((g) => areaOf(g) === a).length + techniques.filter((t) => t.area === a).length}
          </Chip>
        ))}
        {(graphics?.some((g) => g.favourite) || techniques.some((t) => t.favourite)) && (
          <Chip on={filter.favourites} onClick={() => setFilter({ ...filter, favourites: !filter.favourites })}>
            <Star className="size-3.5" aria-hidden />
            Favourites
          </Chip>
        )}
      </div>
      {(filter.area === null || filter.area === "graphic") && kinds.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1" role="group" aria-label="Kind of motion graphic">
          {kinds.map((c) => (
            <button key={c} type="button" aria-pressed={filter.category === c} onClick={() => setFilter({ ...filter, category: filter.category === c ? null : c })} className={cn("h-7 text-[13px]", filter.category === c ? "font-semibold text-ink underline underline-offset-4" : "text-graphite hover:text-ink")}>
              {CATEGORY_LABELS[c]}
            </button>
          ))}
        </div>
      )}

      {library.error && (
        <div role="alert" className="mt-6 flex flex-wrap items-center gap-3 rounded-[12px] bg-alert-bg px-4 py-3 text-[14px] text-ink">
          <span className="min-w-0 flex-1">Your graphics could not be read. {library.error}</span>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => void library.reload()}>
            <RefreshCw className="size-3.5" aria-hidden />
            Try again
          </button>
        </div>
      )}
      {library.unreadable > 0 && <p className="mt-6 rounded-[12px] bg-early-bg px-4 py-3 text-[14px] text-ink">{library.unreadable === 1 ? "One graphic" : `${library.unreadable} graphics`} could not be read and {library.unreadable === 1 ? "is" : "are"} not shown. The rest are not affected.</p>}
      {!graphics && !library.error && (
        <p role="status" className="mt-8 flex items-center gap-2 text-[14px] text-graphite">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Reading your graphics…
        </p>
      )}
      {graphics && found.length + described.length === 0 && (
        <p className="mt-8 text-[15px] text-graphite">
          {total === 0 ? "Nothing here yet. Describe your first graphic above." : filter.query || filter.category || filter.favourites || filter.brandId || filter.collection ? "Nothing in your library matches." : "Nothing of this kind yet. Learn from a video to add some."}{" "}
          {total > 0 && (
            <button type="button" className="font-medium text-ink underline underline-offset-4" onClick={() => setFilter(NO_FILTER)}>
              Show all
            </button>
          )}
        </p>
      )}
      {found.length > 0 && described.length > 0 && <h3 className="mt-7 text-[15px] font-semibold text-ink">Templates, ready to use</h3>}
      <ul className={cn("grid gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4", found.length > 0 && described.length > 0 ? "mt-4" : "mt-7")} aria-label="Graphics">
        {found.map((g) => (
          <li key={g.id} className="min-w-0">
            <GraphicCard graphic={g} brandName={g.brandId ? brandNames.get(g.brandId) : null} action="Open" onOpen={() => onOpen(g.id)} />
          </li>
        ))}
      </ul>
      {described.length > 0 && (
        <section aria-labelledby="described" className={found.length > 0 ? "mt-12" : "mt-7"}>
          <h3 id="described" className="text-[15px] font-semibold text-ink">
            Techniques for your footage and your cut
          </h3>
          <p className="mt-1 max-w-[80ch] text-[14px] text-graphite">How they work, when to use them and what can be set. They treat the footage itself or are ways of cutting; each says what the editor can do with it.</p>
          {techniques.some((t) => !t.works) && !jobs.some((j) => j.kind === "techniques" && j.status === "running") && (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
              <button type="button" className="btn btn-quiet btn-sm" aria-describedby="techniques-sent" onClick={() => void ask({ kind: "techniques", instruction: "" })}>
                Find out which can be used in your videos
              </button>
              <p id="techniques-sent" className="text-[13px] text-graphite">
                Sends only what is written here about {unread === 1 ? "one technique" : `${unread} techniques`} to Claude, on your subscription: about {calls === 1 ? "one call" : `${calls} calls`}, and no more than twice that.
              </p>
            </div>
          )}
          <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {described.map((t) => (
              <li key={t.id} className="min-w-0">
                <TechniqueCard technique={t} onOpen={() => setOpened(t.id)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {shownTechnique && <TechniqueDialog technique={shownTechnique} onClose={() => setOpened(null)} onChanged={library.reload} onLearn={onLearn} />}
      {used && <p className="mt-10 text-[13px] text-graphite">{used}</p>}
    </SectionPage>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn("inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium", on ? "bg-ink text-sheet" : "bg-sheet text-ink shadow-[inset_0_0_0_1px_var(--color-rule)] hover:shadow-[inset_0_0_0_1px_var(--color-rule-strong)]")}>
      {children}
    </button>
  );
}

function Choice({ label, value, onChange, options, all }: { label: string; value: string; onChange: (value: string) => void; options: [string, string][]; all: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="h-9 max-w-[200px] rounded-[8px] bg-sheet px-2.5 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-field)]">
      <option value="">{all}</option>
      {options.map(([id, name]) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </select>
  );
}
