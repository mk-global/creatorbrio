/**
 * Captions as somebody follows speech (#602), for the videos whose captions
 * say who speaks (`voice`, `captions.ts`): two people are never in one
 * caption, a question's answer waits until it is said, "Dr." ends no
 * sentence, and one word of a longer sentence is not left alone on screen.
 * Pure, and shared by realization and the compiler as `captionPhrases` is,
 * which goes on phrasing every video made before.
 */
import { textLength } from "@/lib/video/capabilities/params";
import { breakSentence, PHRASE_LIMIT, TOGETHER_CHARS, TOGETHER_SECONDS } from "./caption-phrases";

/** A word, and whose turn it is said in, when that is known. */
interface Spoken {
  text: string;
  turn?: string;
}

const END = /[.!?…]["'”’)\]]*$/u;
const ASKED = /\?["'”’)\]]*$/u;
/** A title before a name: its full stop never ends a sentence. */
const TITLE = /^["'“‘([]*(?:dr|mr|mrs|ms|mx|st|prof|lt|sgt|capt|cmdr|col|gen|rev|fr|hon|mt)\.$/i;
const GOES_ON = /^["'“‘([]*\p{Ll}/u;

/** Whether a word is a title whose name comes next. */
export const isTitle = (word: string): boolean => TITLE.test(word);

/** A sentence with a silence this long in it is read in parts, in seconds: what follows a pause is not read before it. */
const PAUSED_SECONDS = 0.7;
/** Up to this long a silence is no reason to leave one word alone. After a longer one the word is what was waited for. */
const HELD_BACK_SECONDS = 1.5;

/** A list cut wherever `at` says there is an end between two of its neighbours. */
function cutWhere<W>(words: readonly W[], at: (before: W, after: W) => boolean): W[][] {
  const parts: W[][] = [];
  for (const w of words) {
    const last = parts.at(-1);
    if (last && !at(last[last.length - 1], w)) last.push(w);
    else parts.push([w]);
  }
  return parts;
}

const lengthOf = (words: readonly Spoken[]) => textLength(words.map((w) => w.text).join(" "));

/** A sentence in the parts its silences make, a word that would stand alone put back with the part nearest to it. */
function inParts<W extends Spoken>(sentence: readonly W[], breath: (before: W, after: W) => number): W[][] {
  const parts = cutWhere(sentence, (a, b) => breath(a, b) > PAUSED_SECONDS);
  const gap = (i: number) => (i < 1 || i >= parts.length ? Infinity : breath(parts[i - 1][parts[i - 1].length - 1], parts[i][0]));
  for (let i = 0; i < parts.length && parts.length > 1; i++) {
    if (parts[i].length > 1) continue;
    // `to`: the later of the two parts that become one.
    const to = [i, i + 1].filter((k) => gap(k) <= HELD_BACK_SECONDS && lengthOf([...parts[k - 1], ...parts[k]]) <= PHRASE_LIMIT).sort((a, b) => gap(a) - gap(b))[0];
    if (to === undefined) continue;
    parts.splice(to - 1, 2, [...parts[to - 1], ...parts[to]]);
    i = Math.max(-1, to - 2);
  }
  return parts;
}

/** The phrases of what is said, in order; `breath` is the silence between two words, in seconds. */
export function spokenPhrases<W extends Spoken>(words: readonly W[], breath: (before: W, after: W) => number): W[][] {
  const phrases: W[][] = [];
  for (const sentence of cutWhere(words, (a, b) => a.turn !== b.turn || (END.test(a.text) && !isTitle(a.text) && !GOES_ON.test(b.text)))) {
    const last = phrases.at(-1);
    const before = last?.[last.length - 1];
    const together = last && before && Math.min(last.length, sentence.length) <= 2 && before.turn === sentence[0].turn && !ASKED.test(before.text) && breath(before, sentence[0]) <= TOGETHER_SECONDS && lengthOf([...last, ...sentence]) <= TOGETHER_CHARS;
    if (together) last.push(...sentence);
    else phrases.push(...inParts(sentence, breath).flatMap((part) => breakSentence(part)));
  }
  return phrases;
}
