"use client";

/** The patterns, the most often seen first (#609). One seen in a single picture is an idea, and stands apart from what several share. */
import { useState } from "react";

import type { Answer } from "@/lib/video/thumbnails/ask";
import { FIELD_LABELS, patternWordsOf, ranked } from "@/lib/video/thumbnails/search";
import { FIELDS, type Field, type Pattern } from "@/lib/video/thumbnails/types";
import { Chip, Choice } from "./parts";
import { PatternCard } from "./PatternCard";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

export function PatternsView({ loaded, query, answer, onOpen }: { loaded: Loaded; query: string; answer: Answer | null; onOpen: OpenThumbnail }) {
  const { library, members, patterns } = loaded;
  const [field, setField] = useState<Field | "">("");
  const [preferred, setPreferred] = useState(false);
  const [family, setFamily] = useState("");
  const seen = (p: Pattern) => members.get(p.id)?.length ?? 0;
  const grid = (list: readonly Pattern[], notes?: ReadonlyMap<string, string>) => (
    <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {list.map((p) => (
        <li key={p.id} className="min-w-0">
          <PatternCard pattern={p} members={members.get(p.id) ?? []} note={notes?.get(p.id)} onOpen={() => onOpen({ pattern: p.id })} />
        </li>
      ))}
    </ul>
  );
  if (answer) {
    const list = answer.patterns.flatMap(({ id }) => patterns.get(id) ?? []);
    return list.length > 0 ? grid(list, new Map(answer.patterns.map((a) => [a.id, a.why]))) : <p className="text-[15px] text-graphite">No pattern of the library fits. See the references it found.</p>;
  }
  const found = ranked(library.patterns, patternWordsOf, query).filter((p) => (!field || p.fits.includes(field)) && (!preferred || p.preference === "preferred") && (!family || p.family === family));
  const shared = found.filter((p) => seen(p) > 1 || p.preference === "preferred").sort((a, b) => (query ? 0 : seen(b) - seen(a)));
  const ideas = found.filter((p) => !shared.includes(p));
  const every = [...new Set(library.patterns.map((p) => p.family))].sort((a, b) => a.localeCompare(b, "en"));
  const fields = FIELDS.filter((f) => library.patterns.some((p) => p.fits.includes(f)));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {every.length > 1 && <Choice label="Family" value={family} onChange={setFamily} options={every.map((f) => [f, f])} all="Every family" />}
        {fields.length > 1 && <Choice label="Made for" value={field} onChange={(v) => setField(v as Field | "")} options={fields.map((f) => [f, FIELD_LABELS[f]])} all="For any subject" />}
        {library.patterns.some((p) => p.preference === "preferred") && (
          <Chip on={preferred} onClick={() => setPreferred(!preferred)}>
            Preferred
          </Chip>
        )}
      </div>
      {found.length === 0 && <p className="mt-7 text-[15px] text-graphite">{library.patterns.length === 0 ? "No patterns yet. They appear when the first collection is studied." : query ? "No pattern has these words. Choose Ask to look for the meaning." : "No pattern matches."}</p>}
      {shared.length > 0 && <div className="mt-6">{grid(shared)}</div>}
      {ideas.length > 0 && (
        <section className="mt-12" aria-labelledby="single-ideas">
          <h2 id="single-ideas" className="type-section">
            Single ideas
          </h2>
          <p className="mt-1 max-w-[70ch] text-[14px] text-graphite">Seen in one thumbnail so far. When another uses the same technique, it becomes a pattern.</p>
          <div className="mt-4">{grid(ideas)}</div>
        </section>
      )}
    </>
  );
}
