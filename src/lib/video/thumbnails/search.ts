/** Looking through the Thumbnail Library at once, without a model (#609). Pure, for the page and the server. */
import { terms } from "@/lib/video/library/understanding/moment-index";
import type { Composition, Field, Pattern, ThumbnailReference } from "./types";

export const FIELD_LABELS: Record<Field, string> = { film_tv: "Film and series", explainer: "Explainers", science: "Science", business: "Business", history: "History", technology: "Technology", psychology: "Psychology", wellness: "Wellness", news: "News", sport: "Sport", gaming: "Gaming", food: "Food", travel: "Travel", lifestyle: "Lifestyle", other: "Other" };
export const COMPOSITION_LABELS: Record<Composition, string> = { subject_left: "Subject on the left", subject_right: "Subject on the right", subject_centre: "Subject in the centre", split: "Split in two", several: "Several subjects", full_scene: "A whole scene", object_alone: "One object alone", words_only: "Words only" };
export const TEXT_AMOUNTS = ["none", "few", "many"] as const;
export type TextAmount = (typeof TEXT_AMOUNTS)[number];
/** Up to three words are read in the moment a thumbnail gets. */
export const textAmount = (words: number): TextAmount => (words === 0 ? "none" : words <= 3 ? "few" : "many");
export const PEOPLE = ["none", "one", "several"] as const;
export type PeopleCount = (typeof PEOPLE)[number];

export interface Filter {
  query: string;
  text: TextAmount | null;
  people: PeopleCount | null;
  field: Field | null;
  composition: Composition | null;
  sourceId: string | null;
  channel: string | null;
  show: "all" | "kept" | "discarded";
}
export const NO_FILTER: Filter = { query: "", text: null, people: null, field: null, composition: null, sourceId: null, channel: null, show: "all" };

/** Everything a reference can be found by, in words. */
export function wordsOf(r: ThumbnailReference, patterns: ReadonlyMap<string, Pattern>): string {
  const s = r.study;
  const its = r.patterns.flatMap((id) => patterns.get(id) ?? []);
  return [r.title, r.channel, r.name, r.note, ...(s ? [s.idea, s.promise, s.draws, s.title?.how, s.feeling, FIELD_LABELS[s.field], COMPOSITION_LABELS[s.composition], s.text.role === "none" ? "no text" : s.text.role] : []), ...its.flatMap((p) => [p.name, p.family])].filter(Boolean).join(" ");
}
export const patternWordsOf = (p: Pattern): string => [p.name, p.family, p.what, p.why, p.make, p.title, ...p.fits.map((f) => FIELD_LABELS[f])].join(" ");

/** The items whose words share the most telling words with the query, best first; all of them, as they stand, without one. */
export function ranked<T>(items: readonly T[], words: (item: T) => string, query: string): T[] {
  const asked = [...new Set(terms(query))];
  if (asked.length === 0) return query.trim() === "" ? [...items] : [];
  const texts = items.map((i) => new Set(terms(words(i))));
  // The beginning of a word finds it, so a search answers while it is typed.
  const has = (set: ReadonlySet<string>, term: string) => set.has(term) || (term.length >= 3 && [...set].some((w) => w.startsWith(term)));
  const found = texts.map((set) => asked.map((term) => has(set, term)));
  const weight = asked.map((_, t) => Math.log(1 + items.length / (1 + found.filter((f) => f[t]).length)));
  return items
    .map((item, i) => ({ item, score: found[i].reduce((sum, hit, t) => sum + (hit ? weight[t] : 0), 0), hits: found[i].filter(Boolean).length }))
    .filter(({ hits }) => hits >= Math.max(1, Math.ceil(asked.length / 2)))
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}

export function matching(references: readonly ThumbnailReference[], patterns: ReadonlyMap<string, Pattern>, f: Filter): ThumbnailReference[] {
  const kept = references.filter(
    (r) =>
      (f.show === "discarded" ? r.verdict === "discarded" : r.verdict !== "discarded" && (f.show === "all" || r.verdict === "kept")) &&
      (!f.sourceId || r.sources.includes(f.sourceId)) &&
      (!f.channel || r.channel === f.channel) &&
      (!f.text || (r.study !== null && textAmount(r.study.text.words) === f.text)) &&
      (!f.people || (r.study !== null && (r.study.people === 0 ? "none" : r.study.people === 1 ? "one" : "several") === f.people)) &&
      (!f.field || r.study?.field === f.field) &&
      (!f.composition || r.study?.composition === f.composition)
  );
  return ranked(kept, (r) => wordsOf(r, patterns), f.query);
}

/** How the examples of a pattern are composed, the commonest first. */
export function waysOf(seen: readonly ThumbnailReference[]): { composition: Composition; count: number }[] {
  const counts = new Map<Composition, number>();
  for (const { study } of seen) if (study) counts.set(study.composition, (counts.get(study.composition) ?? 0) + 1);
  return [...counts].map(([composition, count]) => ({ composition, count })).sort((a, b) => b.count - a.count);
}

/** The patterns that stand beside this one in at least two of its examples, the most frequent first. */
export function combinedWith(id: string, seen: readonly ThumbnailReference[]): { patternId: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const r of seen) for (const other of r.patterns) if (other !== id) counts.set(other, (counts.get(other) ?? 0) + 1);
  return [...counts].map(([patternId, count]) => ({ patternId, count })).filter(({ count }) => count > 1).sort((a, b) => b.count - a.count);
}

/** Whether a picture says something about how thumbnails are made: no frame of a video, because nobody made it as one, and nothing of which that is still uncertain. */
export const isEvidence = (r: Pick<ThumbnailReference, "kind" | "shown">): boolean => r.kind !== "frame" && !(r.kind === "shown" && r.shown?.every((s) => !s.sure));

/** The examples of each pattern: every picture once, none that was discarded, and only what is evidence; the kept ones first. */
export function membersOf(references: readonly ThumbnailReference[]): Map<string, ThumbnailReference[]> {
  const members = new Map<string, ThumbnailReference[]>();
  const examples = references.filter((r) => !r.sameAs && r.verdict !== "discarded" && isEvidence(r)).sort((a, b) => Number(b.verdict === "kept") - Number(a.verdict === "kept"));
  for (const r of examples) for (const p of r.patterns) members.set(p, [...(members.get(p) ?? []), r]);
  return members;
}
