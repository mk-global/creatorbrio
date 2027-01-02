/**
 * When a take says its words, as its own sound has it (#600). A voice that
 * gives no word times has them guessed by speech recognition, which folds a
 * sentence's silence into one of its words and can be half a second out; one
 * that gives them can still stamp a word after it has begun. The silences are
 * measured, so each sentence end is given one of them, in order, and the words
 * on both sides are moved to its edges. Captions, pictures and cuts then all
 * agree with what is heard. Pure over the words and the quiet stretches.
 */
import type { TakeWord } from "@/lib/video/production/narration";

export interface Quiet {
  startUs: number;
  endUs: number;
}

/** The shortest quiet between two sentences, in microseconds: the closure before a hard consonant is shorter, and is inside a word. */
export const LEAST_SILENCE_US = 120_000;

/** How far a sentence can be timed from the silence before it, in microseconds. */
const FARTHEST_US = 900_000;

/** What a silence is worth: more the longer it is, up to where any sentence end could have it, and less the further its sentence was timed from it. */
const LONG_ENOUGH_US = 500_000;

const LENGTH_WORTH_US = 100_000;

const DISTANCE_WORTH_US = 250_000;

/** How near a short quiet's edges must be to the words on both sides, in microseconds. */
const SAME_GAP_US = 20_000;

/** The least a word is given when others are moved up against it, in microseconds. */
const LEAST_WORD_US = 60_000;

/** A take's sound can end a step or two of the measurement before its file does, in microseconds. */
const END_SLACK_US = 20_000;

/** The silence a take opens on, and the one it closes on. */
const opensOn = (q: Quiet) => q.startUs === 0;

const closesOn = (q: Quiet, durationUs: number) => q.endUs >= durationUs - END_SLACK_US;

const SENTENCE_END = /[.?!…]["'”’)\]]*$/u;

const TITLE = /^(?:Dr|Mr|Mrs|Ms|St|Prof)\.$/;

const endsSentence = (text: string) => SENTENCE_END.test(text) && !TITLE.test(text);

/**
 * The silence before each word that begins a sentence, or one of `also`, by the word's index; a word whose sentence end
 * has none that can be told is absent. In order: no two share one, and none is given to an earlier word than another's.
 * The silences a take opens and closes on are between no two words, however near a short sentence is timed to them.
 */
export function silencesBefore({ words, durationUs }: { words: readonly TakeWord[]; durationUs: number }, quiet: readonly Quiet[], also: readonly number[] = []): Map<number, Quiet> {
  const begins = [...new Set([...words.flatMap((w, i) => (i > 0 && endsSentence(words[i - 1].text) ? [i] : [])), ...also])].filter((i) => i > 0 && i < words.length).sort((a, b) => a - b);
  const inside = quiet.filter((q) => !opensOn(q) && !closesOn(q, durationUs));
  const silences = inside.filter((q) => q.endUs - q.startUs >= LEAST_SILENCE_US);
  const worth = (index: number, q: Quiet): number => {
    const { startUs } = words[index];
    // A silence over before the last word of the sentence is even timed is an earlier one's.
    if (q.endUs <= words[index - 1].startUs) return -Infinity;
    const away = Math.max(0, q.startUs - startUs, startUs - q.endUs);
    return away > FARTHEST_US ? -Infinity : Math.min(q.endUs - q.startUs, LONG_ENOUGH_US) / LENGTH_WORTH_US - away / DISTANCE_WORTH_US;
  };
  // The best way to give the first sentences the first silences: worth[i][j] for i sentences and j silences.
  const best = begins.map(() => new Float64Array(silences.length + 1));
  const row = (i: number) => (i < 0 ? new Float64Array(silences.length + 1) : best[i]);
  begins.forEach((index, i) => {
    for (let j = 1; j <= silences.length; j++) best[i][j] = Math.max(row(i - 1)[j], best[i][j - 1], row(i - 1)[j - 1] + worth(index, silences[j - 1]));
  });
  const found = new Map<number, Quiet>();
  for (let i = begins.length - 1, j = silences.length; i >= 0 && j > 0; ) {
    if (best[i][j] === row(i - 1)[j]) i--;
    else if (best[i][j] === best[i][j - 1]) j--;
    else found.set(begins[i--], silences[--j]);
  }
  // Where none is that long, a shorter one counts only where the voice's own times name the very same gap: then it is no closure inside a word.
  for (const i of also) {
    if (i <= 0 || i >= words.length || found.has(i)) continue;
    const same = inside.find((q) => Math.abs(q.startUs - words[i - 1].endUs) <= SAME_GAP_US && Math.abs(q.endUs - words[i].startUs) <= SAME_GAP_US);
    if (same) found.set(i, same);
  }
  return found;
}

/** A take's words at the times its sound says them: every sentence between the silences around it, as long as it lasts. Words in the middle of one keep the times they had, as far as they fit. */
export function heardTimes(words: readonly TakeWord[], quiet: readonly Quiet[], durationUs: number): TakeWord[] {
  if (words.length === 0) return [];
  const out = words.map((w) => ({ ...w }));
  const silences = silencesBefore({ words, durationUs }, quiet);
  const [opening, closing] = [quiet.find(opensOn), quiet.findLast((q) => closesOn(q, durationUs))];
  const starts = [0, ...[...silences.keys()].sort((a, b) => a - b)];
  starts.forEach((first, n) => {
    const last = (starts[n + 1] ?? words.length) - 1;
    const from = first === 0 ? Math.max(opening && opening.endUs < words[0].endUs + FARTHEST_US ? opening.endUs : 0, 0) : silences.get(first)!.endUs;
    const measured = last === words.length - 1 ? (closing && closing.startUs > 0 ? closing.startUs : null) : silences.get(last + 1)!.startUs;
    const to = Math.max(measured ?? Math.min(durationUs, words[last].endUs), from);
    const least = Math.min(LEAST_WORD_US, Math.floor((to - from) / (last - first + 1)));
    // A sentence begins where its silence ends; the first one no earlier than it was timed, when nothing shows it did, with room for all its words.
    out[first].startUs = first === 0 && !opening ? Math.min(words[0].startUs, to - least * (last - first + 1)) : from;
    for (let i = first + 1; i <= last; i++) out[i].startUs = Math.max(out[i].startUs, out[i - 1].startUs + least);
    for (let i = last; i > first; i--) out[i].startUs = Math.min(out[i].startUs, to - least * (last - i + 1));
    for (let i = last - 1; i > first; i--) out[i].startUs = Math.min(out[i].startUs, out[i + 1].startUs);
    // A word over before the time it is now given lasts to the next one.
    for (let i = first; i < last; i++) out[i].endUs = out[i].endUs > out[i].startUs ? Math.min(out[i].endUs, out[i + 1].startUs) : out[i + 1].startUs;
    out[last].endUs = to;
  });
  return out;
}
