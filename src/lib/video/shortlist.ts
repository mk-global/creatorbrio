/**
 * What a model reads of a library that may hold hundreds of things (#615): a
 * bounded part of it, chosen in memory and without a call. Those whose words
 * answer what is asked come first, and of the rest some of every kind, because
 * what is wanted is often said in other words than the library's.
 */
const COMMON = new Set("a an and are as at be but by for from has have in into is it its of on or so that the their then this to up was what when where which while with you your".split(" "));
const wordsOf = (text: string): string[] => (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !COMMON.has(w)).map((w) => w.replace(/(ing|ed|es|s)$/, ""));

/** The share of what is read that is chosen by its words. */
const BY_WORDS = 0.6;

export interface Shortlisting<T> {
  most: number;
  /** What it says of itself. */
  says(item: T): string;
  kind(item: T): string;
  /** What counts for it before its words do; Infinity for one that is read whatever is asked. */
  worth?(item: T): number;
}

/** At most `most` of the items, in the order they came. */
export function shortlisted<T>(items: readonly T[], asked: string, { most, says, kind, worth = () => 0 }: Shortlisting<T>): T[] {
  if (items.length <= most) return [...items];
  const words = new Set(wordsOf(asked));
  const scored = items.map((item, at) => ({ item, at, score: worth(item) + [...new Set(wordsOf(says(item)))].filter((w) => words.has(w)).length }));
  const kept = scored.filter((s) => s.score === Infinity).slice(0, most);
  const best = scored.filter((s) => s.score > 0 && s.score < Infinity).sort((a, b) => b.score - a.score || a.at - b.at).slice(0, Math.max(0, Math.ceil(most * BY_WORDS) - kept.length));
  const chosen = new Set([...kept, ...best].map((s) => s.item));
  const kinds = new Map<string, T[]>();
  for (const { item } of scored) if (!chosen.has(item)) kinds.set(kind(item), [...(kinds.get(kind(item)) ?? []), item]);
  while (chosen.size < most && kinds.size > 0) {
    for (const [name, rest] of kinds) {
      chosen.add(rest.shift()!);
      if (rest.length === 0) kinds.delete(name);
      if (chosen.size >= most) break;
    }
  }
  return items.filter((i) => chosen.has(i));
}
