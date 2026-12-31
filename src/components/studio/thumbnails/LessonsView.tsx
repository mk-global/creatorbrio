"use client";

/** What videos about thumbnails taught (#613): opinions and observations, each with where it comes from. */
import { useState } from "react";

import type { Answer } from "@/lib/video/thumbnails/ask";
import { lessonWords } from "@/lib/video/thumbnails/lessons";
import { ranked, type Filter } from "@/lib/video/thumbnails/search";
import { LessonCard } from "./LessonCard";
import { Choice } from "./parts";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

const PAGE = 30;

export function LessonsView({ loaded, filter, setFilter, answer, onOpen }: { loaded: Loaded; filter: Filter; setFilter: (filter: Filter) => void; answer: Answer | null; onOpen: OpenThumbnail }) {
  const { lessons, sources } = loaded.library;
  const [most, setMost] = useState(PAGE);
  const notes = new Map(answer?.lessons.map((a) => [a.id, a.why]));
  const of = lessons.filter((l) => !filter.sourceId || l.sources.includes(filter.sourceId));
  const found = answer ? answer.lessons.flatMap(({ id }) => lessons.find((l) => l.id === id) ?? []) : ranked(of, lessonWords, filter.query);
  const taught = sources.filter((s) => s.id === filter.sourceId || lessons.some((l) => l.sources.includes(s.id)));
  return (
    <>
      {!answer && (taught.length > 1 || filter.sourceId) && <Choice label="Collection" value={filter.sourceId ?? ""} onChange={(v) => setFilter({ ...filter, sourceId: v || null })} options={taught.map((s) => [s.id, s.wish ? `${s.name}: ${s.wish}` : s.name])} all="Every collection" />}
      <p className="mt-3 max-w-[70ch] text-[14px] text-graphite">
        {lessons.length === 0 ? "None yet. Give a video that teaches how thumbnails are made: what it explains is kept here, with the examples it shows." : found.length === 0 ? "No lesson fits." : "What presenters say is their opinion, and two of them may contradict each other: each says when it holds, as far as it was said."}
      </p>
      <div className="mt-4 grid items-start gap-4 lg:grid-cols-2">
        {found.slice(0, most).map((l) => (
          <LessonCard key={l.id} lesson={l} note={notes.get(l.id)} loaded={loaded} onOpen={onOpen} />
        ))}
      </div>
      {found.length > most && (
        <button type="button" className="btn btn-quiet mx-auto mt-8 flex" onClick={() => setMost(most + PAGE)}>
          Show more
        </button>
      )}
    </>
  );
}
