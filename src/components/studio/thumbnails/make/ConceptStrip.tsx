"use client";

/** The concepts of a project beside each other (#614). */
import { Loader2, Plus } from "lucide-react";

import { cn } from "@/lib/utils";
import type { Design } from "@/lib/video/thumbnails/make/design";
import type { Concept } from "@/lib/video/thumbnails/make/project";
import { DesignView } from "./DesignView";

/** The chosen one is in sight, without moving the page. */
const bring = (li: HTMLLIElement | null) => {
  const [strip, at] = [li?.parentElement, li?.offsetLeft ?? 0];
  if (strip && li && (at < strip.scrollLeft || at + li.offsetWidth > strip.scrollLeft + strip.clientWidth)) strip.scrollTo({ left: at - 40, behavior: "smooth" });
};

export function ConceptStrip({ concepts, designOf, chosen, onChoose, onMore, working }: { concepts: readonly Concept[]; designOf: (c: Concept) => Design | null; chosen: string | null; onChoose: (id: string) => void; onMore: () => void; working: boolean }) {
  return (
    <ul className="relative flex gap-3 overflow-x-auto px-1 py-2" aria-label="Concepts">
      {concepts.map((c, i) => {
        const design = designOf(c);
        const on = c.id === chosen;
        return (
          <li key={c.id} ref={on ? bring : undefined} className="w-[184px] shrink-0">
            <button type="button" aria-pressed={on} onClick={() => onChoose(c.id)} className="block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-4">
              <span className={cn("paper block bg-hover", on && "outline-3 outline-offset-2 outline-create")}>{design ? <DesignView design={design} small /> : <Unmade concept={c} working={working} />}</span>
              <span className={cn("mt-2 block truncate text-[13px]", on ? "font-semibold text-ink" : "text-graphite")}>
                {i + 1}. {c.name}
              </span>
            </button>
          </li>
        );
      })}
      <li className="w-[184px] shrink-0">
        <button type="button" onClick={onMore} disabled={working} className="grid aspect-video w-full place-items-center rounded-[var(--radius-paper)] border border-dashed border-rule-strong text-[13px] font-medium text-graphite hover:border-ink hover:text-ink disabled:opacity-50">
          <span className="flex flex-col items-center gap-1">
            <Plus className="size-5" aria-hidden />
            More ideas
          </span>
        </button>
      </li>
    </ul>
  );
}

/** Nothing is on the project and nothing is being made for it: both ways on are offered. */
export function NoConcepts({ onMake, onEmpty, busy }: { onMake: () => void; onEmpty: () => void; busy: boolean }) {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <p className="text-[15px] text-graphite">There is no thumbnail here yet.</p>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onMake}>
        <Plus className="size-4" aria-hidden />
        Make concepts
      </button>
      <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={onEmpty}>
        An empty picture
      </button>
    </div>
  );
}

export function Unmade({ concept, working, large }: { concept: Concept; working: boolean; large?: boolean }) {
  return (
    <span className={cn("flex aspect-video flex-col items-center justify-center gap-2 p-3 text-center text-graphite", large ? "text-[15px]" : "text-[12px]")}>
      {working && <Loader2 className="size-5 animate-spin" aria-hidden />}
      {concept.problem ?? (working ? (concept.state === "planned" ? "Collecting its pictures" : "Being designed") : "Not designed yet")}
    </span>
  );
}
