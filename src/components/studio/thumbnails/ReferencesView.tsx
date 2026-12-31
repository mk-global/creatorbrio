"use client";

/** The references (#609): other people's pictures, filtered by what they are like, and chosen to compare. */
import { useState } from "react";
import { Columns3 } from "lucide-react";

import type { Answer } from "@/lib/video/thumbnails/ask";
import { COMPOSITION_LABELS, FIELD_LABELS, matching, NO_FILTER, PEOPLE, TEXT_AMOUNTS, type Filter } from "@/lib/video/thumbnails/search";
import { COMPOSITIONS, FIELDS, type Composition, type Field, type ThumbnailReference } from "@/lib/video/thumbnails/types";
import { Chip, Choice, ReferenceCard } from "./parts";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

const TEXT = { none: "No text", few: "Up to 3 words", many: "More words" };
const PEOPLE_LABELS = { none: "Nobody", one: "One person", several: "Several people" };
const PAGE = 60;
export const COMPARED = 4;

export function ReferencesView({ loaded, filter, setFilter, answer, onOpen }: { loaded: Loaded; filter: Filter; setFilter: (filter: Filter) => void; answer: Answer | null; onOpen: OpenThumbnail }) {
  const { library, patterns, references } = loaded;
  const [shown, setShown] = useState(PAGE);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const set = (change: Partial<Filter>) => {
    setFilter({ ...filter, ...change });
    setShown(PAGE);
  };
  const toggle = <K extends "text" | "people">(key: K, value: Filter[K]) => set({ [key]: filter[key] === value ? null : value } as Partial<Filter>);
  const notes = new Map(answer?.references.map((a) => [a.id, a.why]));
  const found: ThumbnailReference[] = answer ? answer.references.flatMap(({ id }) => references.get(id) ?? []) : matching(library.references, patterns, filter);
  const channels = [...new Set(library.references.flatMap((r) => r.channel ?? []))].sort((a, b) => a.localeCompare(b, "en"));
  const fields = FIELDS.filter((f) => library.references.some((r) => r.study?.field === f));
  const filtered = Object.entries(filter).some(([k, v]) => NO_FILTER[k as keyof Filter] !== v);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {!answer && (
          <>
            {TEXT_AMOUNTS.map((t) => (
              <Chip key={t} on={filter.text === t} onClick={() => toggle("text", t)}>
                {TEXT[t]}
              </Chip>
            ))}
            <span className="mx-1 h-5 w-px bg-rule" aria-hidden />
            {PEOPLE.map((p) => (
              <Chip key={p} on={filter.people === p} onClick={() => toggle("people", p)}>
                {PEOPLE_LABELS[p]}
              </Chip>
            ))}
          </>
        )}
        <button type="button" className="btn btn-quiet btn-sm ml-auto" aria-pressed={chosen !== null} onClick={() => setChosen(chosen ? null : [])}>
          <Columns3 className="size-4" aria-hidden />
          {chosen ? "Stop choosing" : "Compare"}
        </button>
      </div>
      {!answer && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Choice label="Composition" value={filter.composition ?? ""} onChange={(v) => set({ composition: (v || null) as Composition | null })} options={COMPOSITIONS.map((c) => [c, COMPOSITION_LABELS[c]])} all="Any composition" />
          {fields.length > 1 && <Choice label="Subject" value={filter.field ?? ""} onChange={(v) => set({ field: (v || null) as Field | null })} options={fields.map((f) => [f, FIELD_LABELS[f]])} all="Any subject" />}
          {library.sources.length > 1 && <Choice label="Collection" value={filter.sourceId ?? ""} onChange={(v) => set({ sourceId: v || null })} options={library.sources.map((s) => [s.id, s.name])} all="Every collection" />}
          {channels.length > 1 && <Choice label="Channel" value={filter.channel ?? ""} onChange={(v) => set({ channel: v || null })} options={channels.map((c) => [c, c])} all="Every channel" />}
          <Choice label="Which ones" value={filter.show} onChange={(v) => set({ show: v as Filter["show"] })} options={[["all", "All but discarded"], ["kept", "Kept"], ["discarded", "Discarded"]]} />
          {filtered && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => set(NO_FILTER)}>
              Clear
            </button>
          )}
        </div>
      )}
      {chosen && (
        <div className="sticky top-2 z-10 mt-4 flex flex-wrap items-center gap-3 rounded-[12px] bg-ink px-4 py-2.5 text-[14px] text-sheet">
          <span className="mr-auto" role="status">
            {chosen.length === 0 ? `Choose 2 to ${COMPARED} references.` : `${chosen.length} chosen${chosen.length === COMPARED ? ", which is the most" : ""}`}
          </span>
          <button type="button" className="btn btn-quiet btn-sm" disabled={chosen.length < 2} onClick={() => onOpen({ compare: chosen.join(",") })}>
            Compare them
          </button>
        </div>
      )}
      <p className="mt-5 text-[13px] text-graphite">{found.length === 0 ? "" : `${found.length.toLocaleString("en-US")} ${found.length === 1 ? "picture" : "pictures"}. Published thumbnails belong to their channels: learn from them, never reuse them.`}</p>
      {found.length === 0 && <p className="text-[15px] text-graphite">{answer ? "No reference of the library fits." : filter.query ? "No reference has these words. Choose Ask to look for the meaning." : "No reference matches."}</p>}
      <ul className="mt-4 grid grid-cols-2 gap-x-5 gap-y-7 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5" aria-label="References">
        {found.slice(0, shown).map((r) => (
          <li key={r.id} className="min-w-0">
            <ReferenceCard
              reference={r}
              note={notes.get(r.id)}
              onOpen={() => onOpen({ reference: r.id })}
              choosing={chosen !== null}
              chosen={chosen?.includes(r.id)}
              onChoose={() => setChosen((c) => (c!.includes(r.id) ? c!.filter((id) => id !== r.id) : c!.length < COMPARED ? [...c!, r.id] : c))}
            />
          </li>
        ))}
      </ul>
      {found.length > shown && (
        <button type="button" className="btn btn-quiet mx-auto mt-8 flex" onClick={() => setShown(shown + PAGE)}>
          Show more
        </button>
      )}
    </>
  );
}
