/** How far what was heard is from what was written, over the words as they are compared. */
import { comparableWords } from "@/lib/video/narration/alignment";

/** The share of the written words that differ from the heard ones: word edit distance over the written count, at most 1. */
export function wordDifference(written: string, heard: string): number {
  const a = comparableWords(written);
  const b = comparableWords(heard);
  if (a.length === 0) return b.length === 0 ? 0 : 1;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = row;
  }
  return Math.min(1, previous[b.length] / a.length);
}
