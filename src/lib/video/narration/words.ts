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

/** The key a word's letters match: exactly, else ignoring case unless the key is an acronym; null when none does. */
function lookup(core: string, pronunciations: Readonly<Record<string, string>>): string | null {
  if (Object.hasOwn(pronunciations, core)) return core;
  const lower = core.toLowerCase();
  for (const word of Object.keys(pronunciations)) if (!isAcronym(word) && word.toLowerCase() === lower) return word;
  return null;
}

/** The key a word's respelling comes from, its whole letters first and then without a trailing possessive, and the possessive kept. */
function respellingKey(core: string, pronunciations: Readonly<Record<string, string>>): { key: string; possessive: string } | null {
  if (core === "") return null;
  const whole = lookup(core, pronunciations);
  if (whole !== null) return { key: whole, possessive: "" };
  const possessive = POSSESSIVE.exec(core);
  const stem = possessive ? lookup(possessive[1], pronunciations) : null;
  return possessive && stem !== null ? { key: stem, possessive: possessive[2] } : null;
}

function respelling(core: string, pronunciations: Readonly<Record<string, string>>): string | null {
  const found = respellingKey(core, pronunciations);
  return found === null ? null : `${pronunciations[found.key]}${found.possessive}`;
}

/**
 * The pronunciations a text uses (#348): the entries respelling applies to
 * at least one of its words, by exactly the rule above, kept in the order the
 * given entries have, so respelling the text with only these gives the same
 * text to send as respelling it with all of them. A narration's fingerprint
 * names only these, so a pronunciation fix changes only what a text that says
 * the word depends on.
 */
export function pronunciationsUsed(text: string, pronunciations: Readonly<Record<string, string>> = {}): Record<string, string> {
  const keys = new Set<string>();
  for (const match of text.matchAll(/\S+/gu)) {
    const found = respellingKey(EDGE.exec(match[0])![2], pronunciations);
    if (found !== null) keys.add(found.key);
  }
  const used: Record<string, string> = {};
  for (const [word, said] of Object.entries(pronunciations)) if (keys.has(word)) used[word] = said;
  return used;
}

/**
 * A section's text and its pronunciations in Unicode NFC (#348), the form an
 * engine sends and automatic production fingerprints: a provider that
 * normalizes the text it is given then returns timings for exactly the
 * characters it was sent, so a take already paid for is never refused as not
 * matching its text.
 */
export function normalizedText(text: string, pronunciations: Readonly<Record<string, string>> = {}): { text: string; pronunciations: Record<string, string> } {
  const normalized: Record<string, string> = {};
  for (const [word, said] of Object.entries(pronunciations)) normalized[word.normalize("NFC")] = said.normalize("NFC");
  return { text: text.normalize("NFC"), pronunciations: normalized };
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
 * delivery matches, and at most `limit` characters of it. The section before keeps
 * its end and the one after keeps its start, each cut at a word boundary (a
 * single word longer than the limit is cut where it falls).
 */
export function spokenContext(text: string | null, pronunciations: Readonly<Record<string, string>>, side: "previous" | "next", limit = CONTEXT_CHARS): string | null {
  if (text === null || text.trim() === "") return null;
  const chars = [...spokenText(text, pronunciations).text];
  if (chars.length <= limit) return chars.join("");
  if (side === "previous") {
    let start = chars.length - limit;
    if (!isSpace(chars[start - 1])) {
      const space = chars.findIndex((c, i) => i >= start && isSpace(c));
      if (space !== -1) start = space + 1;
    }
    return chars.slice(start).join("").trimStart();
  }
  let end = limit;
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

/** Punctuation that makes no sound. The marks read aloud ("5%", "R&D", "and/or") are speech, as letters, digits and symbols are. */
const SILENT_MARK = /^(?![%&@#*/\\‰])\p{P}$/u;

/**
 * One timing per original word from the engine's per-character timings,
 * which must cover exactly the text sent, and fit the audio that came with
 * them. Timings are the provider's own, never repaired: they are refused when
 * a word starts before the one before it, when a word ends before it starts
 * by more than TIMING_TOLERANCE_MS, or when speech ends after the audio by
 * more than that. Within the tolerance a word is clamped to start no later
 * than it ends and to end within the audio, which is rounding noise. Speech
 * ends with the last character that makes a sound: eleven_v4 can time a
 * closing full stop in the 80 ms after the audio has ended (#389), and a mark
 * nobody hears is no sign that the audio was cut short, so it is only clamped.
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
  let speechEnd = 0;
  for (const w of spoken.words) for (let i = w.start; i < w.end; i++) if (!SILENT_MARK.test(sent[i])) speechEnd = Math.max(speechEnd, endsSeconds[i]);
  const overrunMs = Math.round(speechEnd * 1000) - audioDurationMs;
  if (overrunMs > TIMING_TOLERANCE_MS) throw invalid(`the words run past the end of the audio by ${overrunMs} ms (the audio is ${audioDurationMs} ms long)`);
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
