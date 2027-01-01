"use client";

/** Every version a concept had (#614); going back to one loses none. */
import { cn } from "@/lib/utils";
import type { Concept, Version } from "@/lib/video/thumbnails/make/project";
import { DesignView } from "./DesignView";

const BY: Record<Version["by"], string> = { made: "Made", asked: "You asked", hand: "By hand" };
const SHOWN = 40;

export function HistoryPanel({ concept, onGo }: { concept: Concept; onGo: (versionId: string) => void }) {
  return (
    <div>
      <h2 className="text-[15px] font-semibold text-ink">Versions</h2>
      <p className="mt-1 text-[13px] text-graphite">Choose one to go back to it. The others stay here.</p>
      <ol className="mt-3 space-y-2">
        {[...concept.versions]
          .reverse()
          .slice(0, SHOWN)
          .map((v) => {
            const on = v.id === concept.current;
            return (
              <li key={v.id}>
                <button type="button" aria-current={on || undefined} onClick={() => !on && onGo(v.id)} className={cn("flex w-full items-center gap-3 rounded-[10px] p-1.5 text-left", on ? "bg-hover" : "hover:bg-hover")}>
                  <span className={cn("block w-[104px] shrink-0 overflow-hidden rounded-[6px]", on && "outline-2 outline-offset-1 outline-create")}>
                    <DesignView design={v.design} small />
                  </span>
                  <span className="min-w-0 text-[13px]">
                    <span className="line-clamp-2 text-ink">{v.said}</span>
                    <span className="block text-[12.5px] text-graphite">
                      {on ? "Shown now" : BY[v.by]}, {new Date(v.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
      </ol>
    </div>
  );
}
