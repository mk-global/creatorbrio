"use client";

/** Productions as cards, or why there are none to show: Overview's recent ones and all of My Videos (#498, #507). */
import { Loader2, RefreshCw } from "lucide-react";

import { ProductionCardView, UnreadableCard } from "./ProductionCardView";
import type { Cards } from "./useProductionCards";

export function ProductionGrid({ cards, onOpen, onReload, empty }: { cards: Cards; onOpen: (id: string) => void; onReload: () => void; empty: string }) {
  if (cards.status === "loading") {
    return (
      <p className="mt-6 flex items-center gap-2 text-[14px] text-graphite">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Reading your videos…
      </p>
    );
  }
  if (cards.status === "error") {
    return (
      <div role="alert" className="mt-6 flex flex-wrap items-center gap-3 rounded-[12px] bg-alert-bg px-4 py-3 text-[14px] text-ink">
        <span className="min-w-0 flex-1">{cards.message}</span>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onReload}>
          <RefreshCw className="size-3.5" aria-hidden />
          Try again
        </button>
      </div>
    );
  }
  if (cards.entries.length === 0) return <p className="mt-6 rounded-[12px] bg-sheet px-5 py-8 text-center text-[15px] text-graphite shadow-[inset_0_0_0_1px_var(--color-rule)]">{empty}</p>;
  return (
    <ul className="mt-6 grid gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {cards.entries.map((entry) => (
        <li key={entry.kind === "card" ? entry.card.id : entry.id} className="min-w-0">
          {entry.kind === "card" ? <ProductionCardView card={entry.card} onOpen={onOpen} /> : <UnreadableCard name={entry.name} message={entry.message} />}
        </li>
      ))}
    </ul>
  );
}
