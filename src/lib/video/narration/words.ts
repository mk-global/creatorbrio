/**
 * From a section's text to what an engine is sent, and from the engine's
 * character timings back to the section's words (#347).
 *
 * Pronunciations are applied as respellings in the text sent, so they work
 * with every engine and model and leave nothing stored at the provider. Each
 * word of the section keeps the span its spoken form occupies in the text
 * sent, so timings are reported for the script's own words, never for a
 * respelling. Positions count code points, as providers count characters.
 *
 * A word matches a pronunciation by its letters without the punctuation
 * around it and without a trailing possessive ('s or ’s, kept after the
 * respelling): exactly, or ignoring case unless the key is an acronym written
 * in capitals. A key holding whitespace, or punctuation at either end ("Dr.",
 * "U.S."; they are written "Dr" and "U.S", the word without the punctuation
 * around it, and "US" is another word that matches only "US"), can never
 * match, so it is refused where it enters (isSafePronunciationKey).
 */
import { NarrationError, type WordTiming } from "./types";

/** Punctuation around a word is kept around its respelling. */
const EDGE = /^(\p{P}*)([\s\S]*?)(\p{P}*)$/u;

export interface SpokenText {
  text: string;
  /** Per word of the original text: the word, and the code point range of its spoken form in `text`. */
  words: Array<{ word: string; start: number; end: number }>;
}

/** A key written entirely in capitals ("US", "NASA") is an acronym: it matches only as written, so "US" never respells "us". */
function isAcronym(key: string): boolean {
  return key === key.toUpperCase() && key !== key.toLowerCase();
}

/** A word's trailing possessive, in either apostrophe, kept after its respelling. */
const POSSESSIVE = /^([\s\S]+?)(['\u2019]s)$/iu;

function lookup(core: string, pronunciations: Readonly<Record<string, string>>): string | null {
  if (Object.hasOwn(pronunciations, core)) return pronunciations[core];
  const lower = core.toLowerCase();
  for (const [word, said] of Object.entries(pronunciations)) if (!isAcronym(word) && word.toLowerCase() === lower) return said;
  return null;
}

function respelling(core: string, pronunciations: Readonly<Record<string, string>>): string | null {
  if (core === "") return null;
  const whole = lookup(core, pronunciations);
  if (whole !== null) return whole;
  const possessive = POSSESSIVE.exec(core);
  const stem = possessive ? lookup(possessive[1], pronunciations) : null;
  return possessive && stem !== null ? `${stem}${possessive[2]}` : null;
}

/** The text to send, with each word's pronunciation applied, and where each original word ends up. */
export function spokenText(text: string, pronunciations: Readonly<Record<string, string>> = {}): SpokenText {
  const out: string[] = [];
  const words: SpokenText["words"] = [];
  let at = 0;
  let last = 0;
  for (const match of text.matchAll(/\S+/gu)) {
    const gap = [...text.slice(last, match.index)];
    out.push(...gap);
    at += gap.length;
    const [, lead, core, trail] = EDGE.exec(match[0])!;
    const said = respelling(core, pronunciations);
    const spoken = [...(said === null ? match[0] : `${lead}${said.replace(/\s+/gu, " ").trim()}${trail}`)];
    out.push(...spoken);
    words.push({ word: match[0], start: at, end: at + spoken.length });
    at += spoken.length;
    last = match.index + match[0].length;
  }
  out.push(...text.slice(last));
  return { text: out.join(""), words };
}

/** The most of a neighbouring section sent for continuity, in characters: a delivery cue needs a sentence or two, not a chapter. */
export const CONTEXT_CHARS = 1000;

const isSpace = (c: string) => /\s/u.test(c);

/**
 * The text sent for continuity: the same respellings, so the neighbouring
 * delivery matches, and at most CONTEXT_CHARS of it. The section before keeps
 * its end and the one after keeps its start, each cut at a word boundary (a
 * single word longer than the limit is cut where it falls).
 */
export function spokenContext(text: string | null, pronunciations: Readonly<Record<string, string>>, side: "previous" | "next"): string | null {
  if (text === null || text.trim() === "") return null;
  const chars = [...spokenText(text, pronunciations).text];
  if (chars.length <= CONTEXT_CHARS) return chars.join("");
  if (side === "previous") {
    let start = chars.length - CONTEXT_CHARS;
    if (!isSpace(chars[start - 1])) {
      const space = chars.findIndex((c, i) => i >= start && isSpace(c));
      if (space !== -1) start = space + 1;
    }
    return chars.slice(start).join("").trimStart();
  }
  let end = CONTEXT_CHARS;
  if (!isSpace(chars[end])) {
    const space = chars.slice(0, end).findLastIndex(isSpace);
    if (space !== -1) end = space;
  }
  return chars.slice(0, end).join("").trimEnd();
}

export interface CharacterAlignment {
  characters: string[];
  startsSeconds: number[];
  endsSeconds: number[];
}

/** How far a provider's timing may be out and still be rounding noise, in milliseconds. */
export const TIMING_TOLERANCE_MS = 50;

/** A word is spoken, and so has a duration, when it holds a letter or a digit; "-" and "..." may take no time. */
const SPOKEN_WORD = /[\p{L}\p{N}]/u;

/**
 * One timing per original word from the engine's per-character timings,
 * which must cover exactly the text sent, and fit the audio that came with
 * them. Timings are the provider's own, never repaired: they are refused when
 * a word starts before the one before it, when a word ends before it starts
 * by more than TIMING_TOLERANCE_MS, or when the last word ends after the
 * audio by more than that. Within the tolerance a word is clamped to start no
 * later than it ends and to end within the audio, which is rounding noise.
 * Timings that carry no time were never timings (an all-zero alignment): they
 * are refused when the words together span no time, or when more than half of
 * the spoken words (those holding a letter or a digit) have no duration, so a
 * genuine take, in which every word takes some time, never trips it, and
 * zero-length punctuation between words is allowed.
 */
export function wordTimings(spoken: SpokenText, alignment: CharacterAlignment, audioDurationMs: number): WordTiming[] {
  const sent = [...spoken.text];
  const { characters, startsSeconds, endsSeconds } = alignment;
  const covers = characters.length === sent.length && startsSeconds.length === sent.length && endsSeconds.length === sent.length && characters.every((c, i) => c === sent[i]);
  if (!covers) throw new NarrationError("permanent", "alignment_mismatch", "the narration's timings do not match the text it was given");
  const finite = (n: number) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  if (!startsSeconds.every(finite) || !endsSeconds.every(finite)) throw new NarrationError("permanent", "alignment_invalid", "the narration's timings are not usable");
  const invalid = (why: string) => new NarrationError("permanent", "alignment_invalid", `the narration's timings are not usable: ${why}`);
  const raw = spoken.words.map((w) => {
    let start = Infinity;
    let end = 0;
    for (let i = w.start; i < w.end; i++) {
      start = Math.min(start, startsSeconds[i]);
      end = Math.max(end, endsSeconds[i]);
    }
    return { word: w.word, startMs: Math.round(start * 1000), endMs: Math.round(end * 1000) };
  });
  let previousStart = 0;
  for (const w of raw) {
    if (w.startMs < previousStart) throw invalid("a word starts before the one before it");
    if (w.endMs < w.startMs - TIMING_TOLERANCE_MS) throw invalid("a word ends before it starts");
    previousStart = w.startMs;
  }
  if (Math.max(0, ...raw.map((w) => w.endMs)) > audioDurationMs + TIMING_TOLERANCE_MS) throw invalid("the words run past the end of the audio");
  const words = raw.map((w) => {
    const startMs = Math.min(w.startMs, audioDurationMs);
    return { word: w.word, startMs, endMs: Math.min(Math.max(w.endMs, startMs), audioDurationMs) };
  });
  const spokenWords = words.filter((w) => SPOKEN_WORD.test(w.word));
  if (spokenWords.length > 0) {
    // The words start in order, so the first one starts the span.
    if (Math.max(...words.map((w) => w.endMs)) <= words[0].startMs) throw invalid("the words span no time");
    if (spokenWords.filter((w) => w.endMs <= w.startMs).length * 2 > spokenWords.length) throw invalid("most of the spoken words have no duration");
  }
  return words;
}
