"use client";

/**
 * The Video Studio's Overview (#498, #507): three ways to make a video, each
 * leading to its working flow, and the recent productions as thumbnails. From my library
 * makes a commentary video from footage the source library holds; From a
 * topic researches a topic on the web and narrates it over the brand's title
 * cards and captions; Blank timeline opens the editor to cut by hand.
 */
import { ArrowRight } from "lucide-react";

import { cn } from "@/lib/utils";
import { SectionPage } from "../StudioNav";
import { CHOICES, type Choice, type CreationRoute } from "./choices";
import { ProductionGrid } from "./ProductionGrid";
import { useProductionCards } from "./useProductionCards";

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

/** Two full rows at the widest; every other production is in My Videos. */
const RECENT = 8;

export function StudioHome({ onCreate, onOpen, onViewAll }: { onCreate: (route: CreationRoute) => void; onOpen: (id: string) => void; onViewAll: () => void }) {
  const { cards, reload } = useProductionCards(RECENT);
  return (
    <SectionPage>
      <h1 className="type-title">Video Studio</h1>
      <p className="mt-2 text-[17px] text-graphite">What are we making today?</p>

      <section aria-label="Make a video" className="mt-8 grid gap-4 md:grid-cols-3 lg:gap-6">
        {CHOICES.map((choice, i) => (
          <ChoiceCard key={choice.route} choice={choice} primary={i === 0} onChoose={() => onCreate(choice.route)} />
        ))}
      </section>

      <section aria-labelledby="recent-videos" aria-busy={cards.status === "loading"} className="mt-14">
        <div className="flex items-center justify-between gap-4">
          <h2 id="recent-videos" className="type-section">
            Recent videos
          </h2>
          {cards.status === "ready" && cards.total > 0 && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onViewAll} aria-label="View all videos">
              View all{cards.total > cards.entries.length && ` ${cards.total}`}
              <ArrowRight className="size-4" aria-hidden />
            </button>
          )}
        </div>
        <ProductionGrid cards={cards} onOpen={onOpen} onReload={reload} empty="Your videos will appear here. Choose one of the three ways above to make your first." />
      </section>
    </SectionPage>
  );
}
