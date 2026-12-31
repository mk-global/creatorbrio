/** Taking what a video teaches into the library (#613): each lesson once, tied to the references it was explained with. */
import type { Box } from "@/lib/vision/vision";
import { all, change, newId, type StoredLesson, type StoredSource } from "../store";
import type { Showing } from "../types";
import { viewing, type Example, type Viewing } from "./viewings";

export const showingOf = (record: Viewing, e: Example, box: Box): Showing => ({ viewing: record.id, n: e.n, video: record.name, atUs: e.atUs, fromUs: e.fromUs, untilUs: e.untilUs, box, as: e.as, set: e.set, covered: e.covered, ...(e.over ? { over: e.over } : {}), says: e.says, sure: e.sure });

/** Done again it changes nothing, but for examples that have become references since. */
export async function teach(source: StoredSource): Promise<void> {
  for (const { viewing: id, lessons: wanted } of source.taught ?? []) {
    const record = await viewing(id);
    if (!record || wanted.length === 0) continue;
    const references = new Map((await all("references")).flatMap((r) => (r.shown ?? []).filter((s) => s.viewing === id).map((s) => [s.n, r.id] as const)));
    const patterns = new Set((await all("patterns")).map((p) => p.id));
    const at = new Date().toISOString();
    await change("lessons", (items) => {
      for (const l of record.lessons) {
        if (!wanted.includes(l.n) || l.dropped) continue;
        const examples = l.examples.flatMap((n) => record.examples.filter((e) => e.n === n)).map((e) => ({ what: e.what, as: e.as, atUs: e.atUs, referenceId: references.get(e.n) ?? null }));
        const there = items.find((i) => i.from.viewing === id && i.from.n === l.n);
        if (there) {
          if (!there.sources.includes(source.id)) there.sources.push(source.id);
          there.examples = examples;
          continue;
        }
        const lesson: StoredLesson = {
          id: newId("les"),
          text: l.text,
          basis: l.basis,
          ...(l.performance ? { performance: true as const } : {}),
          applies: l.applies,
          patterns: l.patterns.filter((p) => patterns.has(p)),
          ...(l.technique ? { unplaced: l.technique } : {}),
          examples,
          from: { viewing: id, n: l.n, video: record.name, videoId: record.videoId, atUs: l.atUs },
          sources: [source.id],
          addedAt: at,
        };
        items.push(lesson);
      }
    });
  }
}
