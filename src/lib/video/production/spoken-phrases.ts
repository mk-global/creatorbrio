/**
 * How spoken words are broken into captions (#554, #602), as somebody follows
 * speech: whole thoughts a viewer can read at a glance, broken where the
 * sentence breathes. Two people are never in one caption, a question's answer
 * waits until it is said, "Dr." ends no sentence, and one word of a longer
 * sentence is not left alone on screen. Pure.
 */
import { textLength } from "@/lib/video/capabilities/params";

/** The longest phrase, in characters, and the length a phrase of a longer sentence aims for. */
const PHRASE_LIMIT = 60;
const AIM = 42;
/** A phrase shorter than this, when it is not a whole sentence, is a stray. */
const STRAY_CHARS = 14;
/** The longest two short sentences may be together, and the longest silence between them, in seconds, for them to share a caption. */
const TOGETHER_CHARS = 44;
const TOGETHER_SECONDS = 0.7;

/** Words that lead into what follows, so a phrase does not end on one. */
const LEADS = new Set("a an the of to in on at by for from with and or but nor so as if that than which who whose when while because into onto over under about his her its their my your our is are was were be been has have had will would can could should may might must not no i he she it they we you there".split(" "));
/** Words that open the next part of a sentence, so a phrase may end before one. */
const OPENS = new Set("about after and around as at because before but by during for from if in into like on or over since so than that through to until when where which while who with without".split(" "));
const PAUSE = /[,;:–—-]["'”’)\]]*$/u;

/** "He's", "they'll": a pronoun with its verb leads on as the verb alone does. */
const LEADS_SHORT = /^(i|he|she|it|we|you|they|that|there|who)['’](s|m|re|ll|d|ve)$/;
const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}'’]/gu, "");

/** The cost of ending a phrase between two words: a breath is free, before a new part of the sentence is cheap, inside one is dear, and after a word that leads on dearer. */
function breakCost(word: string, next: string): number {
  if (PAUSE.test(word)) return 0;
  if (LEADS.has(bare(word)) || LEADS_SHORT.test(bare(word))) return 500;
  return OPENS.has(bare(next)) ? 60 : 300;
}

/** One sentence's words as phrases, by the cheapest way to break it. */
function breakSentence<W extends { text: string }>(words: readonly W[]): W[][] {
  const text = (from: number, to: number) => textLength(words.slice(from, to).map((w) => w.text).join(" "));
  if (text(0, words.length) <= PHRASE_LIMIT) return [[...words]];
  const best: Array<{ cost: number; from: number }> = [{ cost: 0, from: 0 }];
  for (let to = 1; to <= words.length; to++) {
    best[to] = { cost: Number.POSITIVE_INFINITY, from: to - 1 };
    for (let from = to - 1; from >= 0; from--) {
      const length = text(from, to);
      // A word longer than a phrase is a phrase of its own.
      if (length > PHRASE_LIMIT && from < to - 1) break;
      const cost = best[from].cost + (length - AIM) ** 2 / 4 + (length < STRAY_CHARS || to - from < 2 ? 2_000 : 0) + (to < words.length ? breakCost(words[to - 1].text, words[to].text) : 0);
      if (cost < best[to].cost) best[to] = { cost, from };
    }
  }
  const phrases: W[][] = [];
  for (let to = words.length; to > 0; to = best[to].from) phrases.unshift(words.slice(best[to].from, to));
  return phrases;
}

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
const isTitle = (word: string): boolean => TITLE.test(word);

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
