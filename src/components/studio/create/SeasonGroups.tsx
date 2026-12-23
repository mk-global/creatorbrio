"use client";

/**
 * A collection's videos in seasons (#507), for Media Library and for choosing
 * footage: a season to show when there are several, each with how many of its
 * episodes are ready. The caller draws a season's videos.
 */
import { useState, type ReactNode } from "react";

import { bySeason, type Season } from "@/lib/video/studio/seasons";
import { cn } from "@/lib/utils";

export function SeasonGroups<T>({ items, nameOf, isReady, children }: { items: readonly T[]; nameOf: (item: T) => string; isReady: (item: T) => boolean; children: (season: Season<T>) => ReactNode }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const seasons = bySeason(items, nameOf);
  // A season chosen in another state of the collection may be gone; then all are shown.
  const only = seasons.some((s) => s.key === chosen) ? chosen : null;
  const shown = only === null ? seasons : seasons.filter((s) => s.key === only);
  return (
    <>
      {seasons.length > 1 && (
        <div role="group" aria-label="Season" className="flex flex-wrap gap-1.5">
          {[{ key: null, title: "All" }, ...seasons].map((s) => (
            <button key={s.key ?? "all"} type="button" aria-pressed={only === s.key} onClick={() => setChosen(s.key)} className={cn("btn btn-sm", only === s.key ? "btn-primary" : "btn-quiet")}>
              {s.title}
            </button>
          ))}
        </div>
      )}
      {shown.map((s) => {
        const ready = s.items.filter(isReady).length;
        return (
          <section key={s.key} aria-labelledby={`season-${s.key}`} className="mt-7 first:mt-0">
            <h2 id={`season-${s.key}`} className="flex flex-wrap items-baseline gap-x-3 text-[17px] font-semibold text-ink">
              {s.title}
              <span className="text-[13px] font-normal text-graphite">
                {s.items.length === 1 ? "1 video" : `${s.items.length} videos`}
                {ready < s.items.length && `, ${ready} ready`}
              </span>
            </h2>
            {children(s)}
          </section>
        );
      })}
    </>
  );
}
