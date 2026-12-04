/**
 * From a section's text to what an engine is sent, and from the engine's
 * character timings back to the section's words (#347).
 *
 * Pronunciations are applied as respellings in the text sent, so they work
 * with every engine and model and leave nothing stored at the provider. Each
 * word of the section keeps the span its spoken form occupies in the text
 * sent, so timings are reported for the script's own words, never for a
 * respelling. Positions count code points, as providers count characters.
 */
import { NarrationError, type WordTiming } from "./types";

/** Punctuation around a word is kept around its respelling. */
const EDGE = /^(\p{P}*)([\s\S]*?)(\p{P}*)$/u;

export interface SpokenText {
  text: string;
  /** Per word of the original text: the word, and the code point range of its spoken form in `text`. */
  words: Array<{ word: string; start: number; end: number }>;
}

function respelling(core: string, pronunciations: Readonly<Record<string, string>>): string | null {
  if (core === "") return null;
  if (Object.hasOwn(pronunciations, core)) return pronunciations[core];
  const lower = core.toLowerCase();
  for (const [word, said] of Object.entries(pronunciations)) if (word.toLowerCase() === lower) return said;
  return null;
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

/** The text sent for continuity: the same respellings, so the neighbouring delivery matches. */
export function spokenContext(text: string | null, pronunciations: Readonly<Record<string, string>> = {}): string | null {
  return text === null || text.trim() === "" ? null : spokenText(text, pronunciations).text;
}

export interface CharacterAlignment {
  characters: string[];
  startsSeconds: number[];
  endsSeconds: number[];
}

/**
 * One timing per original word from the engine's per-character timings,
 * which must cover exactly the text sent. Timings never go backwards: a word
 * starts no earlier than the one before it, and ends no earlier than it starts.
 */
export function wordTimings(spoken: SpokenText, alignment: CharacterAlignment): WordTiming[] {
  const sent = [...spoken.text];
  const { characters, startsSeconds, endsSeconds } = alignment;
  const covers = characters.length === sent.length && startsSeconds.length === sent.length && endsSeconds.length === sent.length && characters.every((c, i) => c === sent[i]);
  if (!covers) throw new NarrationError("permanent", "alignment_mismatch", "the narration's timings do not match the text it was given");
  const finite = (n: number) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  if (!startsSeconds.every(finite) || !endsSeconds.every(finite)) throw new NarrationError("permanent", "alignment_invalid", "the narration's timings are not usable");
  const out: WordTiming[] = [];
  let floor = 0;
  for (const w of spoken.words) {
    let start = Infinity;
    let end = 0;
    for (let i = w.start; i < w.end; i++) {
      start = Math.min(start, startsSeconds[i]);
      end = Math.max(end, endsSeconds[i]);
    }
    const startMs = Math.max(floor, Math.round(start * 1000));
    const endMs = Math.max(startMs, Math.round(end * 1000));
    out.push({ word: w.word, startMs, endMs });
    floor = startMs;
  }
  return out;
}
