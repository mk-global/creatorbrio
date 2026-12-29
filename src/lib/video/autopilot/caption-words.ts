/**
 * What is shown of a line of the film when its transcript misheard it (#603):
 * the words over the picture and in the subtitle files, never the place in the
 * film the line is anchored to nor anything a claim quotes. A correction is
 * another spelling of the same sounds in the same place, so it is told from an
 * anchor that names other words since its transcript was made again (#544).
 * Pure.
 */
import { comparableWords, NUMBER_WORDS } from "@/lib/video/narration/alignment";
import { spokenWords, type TakeWord } from "@/lib/video/production/narration";

/** The most of the letters of the words corrected that may differ: "for a while" and "far away" are the same sounds heard twice, "for a while" and "on Sunday" are not. */
const MOST_DIFFERENT = 0.55;
/** The most words in a row a correction replaces, as heard: more is another sentence. */
const MOST_WORDS = 6;

/** How far one text is from another, by letters inserted, taken out or exchanged, over the longer one's length. */
function apart(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = row;
  }
  return previous[b.length] / Math.max(1, a.length, b.length);
}

/** How many words two texts share at their beginning, and then at their end. */
function shared(a: readonly string[], b: readonly string[]): { first: number; last: number } {
  let first = 0;
  while (first < a.length && first < b.length && a[first] === b[first]) first++;
  let last = 0;
  while (last < a.length - first && last < b.length - first && a[a.length - 1 - last] === b[b.length - 1 - last]) last++;
  return { first, last };
}

/** Whether `shown` can be what was said where the transcript has `heard`: it begins or ends alike, and what differs sounds nearly the same. */
export function captionFits(heard: string, shown: string): boolean {
  const [a, b] = [comparableWords(heard), comparableWords(shown)];
  if (a.length === 0 || b.length === 0) return false;
  const { first, last } = shared(a, b);
  const [was, is] = [a.slice(first, a.length - last), b.slice(first, b.length - last)];
  if (was.length === 0 && is.length === 0) return true;
  // Words of another place, as when the places in a transcript moved by one, share neither their beginning nor their end.
  if (first + last === 0 || was.length > MOST_WORDS || is.length > MOST_WORDS) return false;
  return apart(was.join(""), is.join("")) <= MOST_DIFFERENT;
}

/** What says that something is not so, as `comparableWords` writes it. */
const NOT_SO = /^(?:no|not|never|nobody|nothing|nowhere|none|nor|neither|without|cannot|(?:do|does|did|is|are|was|were|has|have|had|ca|could|wo|would|should|must|might|need|ai)nt)$/;

/**
 * Whether a correction would say the opposite of what was heard, or another number (#603): a few letters apart, and
 * another statement. No ear settles that, so only the film's own subtitles may.
 */
export function changesMeaning(heard: string, shown: string): boolean {
  const [a, b] = [comparableWords(heard), comparableWords(shown)];
  const denied = (words: string[]) => words.filter((w) => NOT_SO.test(w)).length;
  const numbers = (words: string[]) => words.filter((w) => /\p{N}/u.test(w) || NUMBER_WORDS.has(w)).join(" ");
  return denied(a) !== denied(b) || numbers(a) !== numbers(b);
}

/** The words shown for a line, at the times the ones heard there are said: those that were corrected share the time of what they stand for. */
export function shownWords(heard: readonly TakeWord[], shown: string): TakeWord[] {
  const words = spokenWords(shown);
  if (heard.length === 0 || words.length === 0) return [...heard];
  const key = (text: string) => comparableWords(text).join("");
  const { first, last } = shared(heard.map((w) => key(w.text)), words.map(key));
  const was = heard.slice(first, heard.length - last);
  const is = words.slice(first, words.length - last);
  const from = was[0]?.startUs ?? heard[first]?.startUs ?? heard[heard.length - 1].endUs;
  const to = was[was.length - 1]?.endUs ?? from;
  const letters = Math.max(1, is.join("").length);
  let at = 0;
  return [
    ...words.slice(0, first).map((text, i) => ({ ...heard[i], text })),
    ...is.map((text): TakeWord => {
      const startUs = Math.round(from + ((to - from) * at) / letters);
      at += text.length;
      return { text, startUs, endUs: Math.round(from + ((to - from) * at) / letters) };
    }),
    ...words.slice(words.length - last).map((text, i) => ({ ...heard[heard.length - last + i], text })),
  ];
}
