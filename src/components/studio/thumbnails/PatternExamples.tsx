"use client";

/** Where a pattern was seen (#609): how those thumbnails stage it, and what they combine it with. Counted from what is stored. */
import { useState } from "react";

import { combinedWith, COMPOSITION_LABELS, waysOf } from "@/lib/video/thumbnails/search";
import type { Composition } from "@/lib/video/thumbnails/types";
import { Chip, ReferenceCard } from "./parts";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

const SHOWN = 12;

export function PatternExamples({ id, loaded, onOpen }: { id: string; loaded: Loaded; onOpen: OpenThumbnail }) {
  const [way, setWay] = useState<Composition | null>(null);
  const [all, setAll] = useState(false);
  const seen = loaded.members.get(id) ?? [];
  const ways = waysOf(seen);
  const others = combinedWith(id, seen).flatMap(({ patternId, count }) => (loaded.patterns.has(patternId) ? [{ pattern: loaded.patterns.get(patternId)!, count }] : []));
  // A way no example has any more, after one was removed, shows them all.
  const found = way && ways.some((w) => w.composition === way) ? seen.filter((r) => r.study?.composition === way) : seen;
  return (
    <section className="mt-12" aria-labelledby="seen-in">
      <h2 id="seen-in" className="type-section">
        Seen in
      </h2>
      <p className="mt-1 text-[14px] text-graphite">Other people&rsquo;s thumbnails, to learn from and never to copy.</p>
      {ways.length > 1 && (
        <div className="mt-4 flex flex-wrap items-center gap-2" role="group" aria-label="How it is staged">
          <span className="text-[13px] text-graphite">Staged as</span>
          {ways.map((w) => (
            <Chip key={w.composition} on={way === w.composition} onClick={() => setWay(way === w.composition ? null : w.composition)}>
              {COMPOSITION_LABELS[w.composition]} <span className="num opacity-70">{w.count}</span>
            </Chip>
          ))}
        </div>
      )}
      {others.length > 0 && (
        <p className="mt-4 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[14px] text-graphite">
          Combined with
          {others.slice(0, 5).map(({ pattern, count }) => (
            <span key={pattern.id}>
              <button type="button" className="text-left font-medium text-ink underline underline-offset-4" onClick={() => onOpen({ pattern: pattern.id })}>
                {pattern.name}
              </button>{" "}
              <span className="num">{count}</span>
            </span>
          ))}
        </p>
      )}
      <ul className="mt-5 grid grid-cols-2 gap-x-5 gap-y-7 md:grid-cols-3 lg:grid-cols-4">
        {found.slice(0, all ? undefined : SHOWN).map((r) => (
          <li key={r.id} className="min-w-0">
            <ReferenceCard reference={r} note={r.study?.idea} onOpen={() => onOpen({ reference: r.id })} />
          </li>
        ))}
      </ul>
      {seen.length === 0 && <p className="text-[14px] text-graphite">In no reference that is kept in the library now.</p>}
      {found.length > SHOWN && !all && (
        <button type="button" className="btn btn-quiet btn-sm mt-6" onClick={() => setAll(true)}>
          Show all {found.length}
        </button>
      )}
    </section>
  );
}
