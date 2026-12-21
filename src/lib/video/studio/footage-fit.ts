/**
 * How much footage one video's research can read, as the footage screen
 * estimates it before anything is sent (#498). One source research call reads
 * at most `MAX_SOURCE_RESEARCH_CHARS` of transcripts laid out with their scene
 * summaries, and the start request refuses more (`source_too_large`). The page
 * knows each film's transcript word count, not that layout, so it allows a
 * generous `CHARS_PER_WORD` for the words, their spacing and the summaries:
 * the estimate errs towards too little, and the server stays the authority.
 * Pure, so the screen and its tests agree.
 */
import { MAX_SOURCE_RESEARCH_CHARS } from "@/lib/video/autopilot/research-limits";

/** Characters of the research layout per transcript word: about six for the word and its space, the rest for scene summaries and labels. */
const CHARS_PER_WORD = 8;

/** The transcript words one research call is estimated to read. */
export const RESEARCH_WORDS = Math.floor(MAX_SOURCE_RESEARCH_CHARS / CHARS_PER_WORD);

/**
 * The films a collection opens with: its ready films in order, as many as one
 * research call is estimated to read, and always the first, so a collection
 * whose first film is long still opens with something chosen.
 */
export function defaultFootage(ready: readonly string[], wordsOf: (id: string) => number): string[] {
  const chosen: string[] = [];
  let words = 0;
  for (const id of ready) {
    const next = words + wordsOf(id);
    if (chosen.length > 0 && next > RESEARCH_WORDS) break;
    chosen.push(id);
    words = next;
  }
  return chosen;
}

/** Whether the chosen films are estimated to be more than one research call reads. */
export function likelyTooLong(chosen: readonly string[], wordsOf: (id: string) => number): boolean {
  return chosen.reduce((sum, id) => sum + wordsOf(id), 0) > RESEARCH_WORDS;
}
