/**
 * How the words of a narrated scene are broken into captions (#554): whole
 * thoughts a viewer can read at a glance, broken where the sentence breathes,
 * never leaving a word or two alone on screen. Pure: realization and the
 * compiler both use it, so a scene compiles exactly as it was made.
 */
import { textLength } from "@/lib/video/capabilities/params";

/** The longest phrase, in characters, and the length a phrase of a longer sentence aims for. */
export const PHRASE_LIMIT = 60;
const AIM = 42;
/** A phrase shorter than this, when it is not a whole sentence, is a stray. */
const STRAY_CHARS = 14;
/** The longest two short sentences may be together, and the longest silence between them, in seconds, for them to share a caption. */
export const TOGETHER_CHARS = 44;
export const TOGETHER_SECONDS = 0.7;
const SHORT_WORDS = 2;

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
export function breakSentence<W extends { text: string }>(words: readonly W[]): W[][] {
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

/**
 * The phrases of what is said, from its sentences in order. Two sentences
 * share a caption only when one of them is a word or two said in one breath
 * with the other: `breath` gives the silence between two words, in seconds.
 */
export function captionPhrases<W extends { text: string }>(sentences: ReadonlyArray<readonly W[]>, breath: (before: W, after: W) => number): W[][] {
  const phrases: W[][] = [];
  for (const sentence of sentences) {
    const last = phrases.at(-1);
    const first = sentence[0];
    const together = last && first && Math.min(last.length, sentence.length) <= SHORT_WORDS && textLength([...last, ...sentence].map((w) => w.text).join(" ")) <= TOGETHER_CHARS;
    if (last && together && breath(last[last.length - 1], first) <= TOGETHER_SECONDS) last.push(...sentence);
    else phrases.push(...breakSentence(sentence));
  }
  return phrases;
}
