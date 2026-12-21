"use client";

/**
 * The Video Studio home (#498): three ways to make a video, each leading to
 * its working flow, and the recent productions as thumbnails. From my library
 * makes a commentary video from footage the source library holds; From a
 * topic researches a topic on the web and narrates it over the brand's title
 * cards and captions; Blank timeline opens the editor to cut by hand.
 */
import { ArrowRight, Film, Loader2, RefreshCw, ScrollText, Scissors, type LucideIcon } from "lucide-react";

import { editedPhrase } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { ProductionCardView, UnreadableCard } from "./ProductionCardView";
import { useProductionCards, type OlderEntry } from "./useProductionCards";

export type CreationRoute = "library" | "topic" | "blank";

interface Choice {
  route: CreationRoute;
  icon: LucideIcon;
  title: string;
  body: string;
  /** What it makes, in a few words. */
  makes: string;
}

const CHOICES: readonly Choice[] = [
  {
    route: "library",
    icon: Film,
    title: "From my library",
    body: "Turn footage you imported into a commentary video: the original dialogue, narration written from its transcript, and captions.",
    makes: "Footage · dialogue · narration",
  },
  {
    route: "topic",
    icon: ScrollText,
    title: "From a topic",
    body: "Research a topic on the web, check every fact against its sources, and narrate a script over your brand's title cards and captions.",
    makes: "Research · script · narration",
  },
  {
    route: "blank",
    icon: Scissors,
    title: "Blank timeline",
    body: "Start empty and edit by hand: bring in your clips and music, cut them on the timeline, and add titles and captions.",
    makes: "Your clips · manual edit",
  },
];

function ChoiceCard({ choice, primary, onChoose }: { choice: Choice; primary: boolean; onChoose: () => void }) {
  const Icon = choice.icon;
  return (
    <button
      type="button"
      onClick={onChoose}
      aria-labelledby={`choice-${choice.route}`}
      aria-describedby={`choice-${choice.route}-body`}
      className={cn(
        "group relative flex min-h-[248px] flex-col overflow-hidden rounded-[16px] p-6 text-left transition-[box-shadow,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 motion-safe:hover:-translate-y-0.5 sm:p-7",
        primary ? "bg-ink text-sheet shadow-[0_10px_30px_-14px_var(--color-ink)]" : "bg-sheet text-ink shadow-[inset_0_0_0_1px_var(--color-rule)] hover:shadow-[inset_0_0_0_1px_var(--color-rule-strong)]"
      )}
    >
      <span className={cn("flex size-12 items-center justify-center rounded-[12px]", primary ? "bg-create text-sheet" : "bg-blush text-create")}>
        <Icon className="size-6" aria-hidden />
      </span>
      <span id={`choice-${choice.route}`} className="mt-6 block text-[24px] leading-tight font-semibold [font-stretch:82%] [font-variation-settings:'wdth'_82]">{choice.title}</span>
      <span id={`choice-${choice.route}-body`} className={cn("mt-2 block max-w-[46ch] text-[15px] leading-relaxed", primary ? "text-sheet/80" : "text-graphite")}>{choice.body}</span>
      <span className="mt-auto flex items-end justify-between gap-3 pt-6">
        <span className={cn("meta", primary ? "text-sheet/60" : "text-graphite")}>{choice.makes}</span>
        <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-full transition-transform duration-150 group-hover:translate-x-0.5", primary ? "bg-sheet text-ink" : "bg-ink text-sheet")}>
          <ArrowRight className="size-5" aria-hidden />
        </span>
      </span>
    </button>
  );
}

export function StudioHome({ onCreate, onOpen }: { onCreate: (route: CreationRoute) => void; onOpen: (id: string) => void }) {
  const { cards, reload } = useProductionCards();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[1480px] px-4 pt-8 pb-14 sm:px-6 md:px-10 md:pt-10 xl:px-14">
        <h1 className="type-title">Video Studio</h1>
        <p className="mt-2 text-[17px] text-graphite">What are we making today?</p>

        <section aria-label="Make a video" className="mt-8 grid gap-4 md:grid-cols-3 lg:gap-6">
          {CHOICES.map((choice, i) => (
            <ChoiceCard key={choice.route} choice={choice} primary={i === 0} onChoose={() => onCreate(choice.route)} />
          ))}
        </section>

        <section aria-labelledby="recent-videos" aria-busy={cards.status === "loading"} className="mt-14">
          <div className="flex items-end justify-between gap-4">
            <h2 id="recent-videos" className="type-section">
              Recent videos
            </h2>
            {cards.status === "ready" && cards.older.length > 0 && (
              <a href="#older-videos" className="text-[13px] text-graphite underline-offset-2 hover:text-ink hover:underline">
                The {cards.entries.length} most recent of {cards.entries.length + cards.older.length}
              </a>
            )}
          </div>
          {cards.status === "loading" && (
            <p className="mt-6 flex items-center gap-2 text-[14px] text-graphite">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              Reading your videos…
            </p>
          )}
          {cards.status === "error" && (
            <div role="alert" className="mt-6 flex flex-wrap items-center gap-3 rounded-[12px] bg-alert-bg px-4 py-3 text-[14px] text-ink">
              <span className="min-w-0 flex-1">{cards.message}</span>
              <button type="button" className="btn btn-quiet btn-sm" onClick={reload}>
                <RefreshCw className="size-3.5" aria-hidden />
                Try again
              </button>
            </div>
          )}
          {cards.status === "ready" && cards.entries.length === 0 && (
            <p className="mt-6 rounded-[12px] bg-sheet px-5 py-8 text-center text-[15px] text-graphite shadow-[inset_0_0_0_1px_var(--color-rule)]">
              Your videos will appear here. Choose one of the three ways above to make your first.
            </p>
          )}
          {cards.status === "ready" && cards.entries.length > 0 && (
            <ul className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-x-6 gap-y-8">
              {cards.entries.map((entry) => (
                <li key={entry.kind === "card" ? entry.card.id : entry.id} className="min-w-0">
                  {entry.kind === "card" ? <ProductionCardView card={entry.card} onOpen={onOpen} /> : <UnreadableCard name={entry.name} message={entry.message} />}
                </li>
              ))}
            </ul>
          )}
        </section>
        {cards.status === "ready" && cards.older.length > 0 && <OlderVideos entries={cards.older} onOpen={onOpen} />}
      </div>
    </div>
  );
}

/** Every production past the recent ones, by name and last change, so none is out of reach. */
function OlderVideos({ entries, onOpen }: { entries: readonly OlderEntry[]; onOpen: (id: string) => void }) {
  return (
    <section aria-labelledby="older-videos" className="mt-14">
      <h2 id="older-videos" className="type-section">
        Older videos
      </h2>
      <ul className="mt-4 divide-y divide-rule overflow-hidden rounded-[12px] bg-sheet shadow-[inset_0_0_0_1px_var(--color-rule)]">
        {entries.map((e) => (
          <li key={e.id}>
            {e.problem === null ? (
              <button type="button" onClick={() => onOpen(e.id)} aria-label={`Open ${e.name}`} className="flex w-full items-center justify-between gap-4 px-5 py-3 text-left hover:bg-ground focus-visible:outline-2 focus-visible:-outline-offset-2">
                <span className="min-w-0 truncate text-[15px] font-medium text-ink" title={e.name}>
                  {e.name}
                </span>
                {e.updatedAt && <span className="meta shrink-0 text-graphite">Edited {editedPhrase(e.updatedAt)}</span>}
              </button>
            ) : (
              <p className="flex items-center justify-between gap-4 px-5 py-3">
                <span className="min-w-0 truncate text-[15px] text-graphite">{e.name}</span>
                <span className="shrink-0 text-[13px] text-alert">Cannot be opened: {e.problem}</span>
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
