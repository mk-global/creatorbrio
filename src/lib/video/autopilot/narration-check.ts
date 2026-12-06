/**
 * The narration check (#348, under #274): each placed take is transcribed
 * again with the operator's whisper.cpp and the words heard are compared with
 * the words its scene says. A check this environment cannot run (no
 * whisper-cli, no model, no FFmpeg to resample the take) is reported as not
 * run, never as passed.
 * A take is reported only when more than MAX_WORD_DIFFERENCE of its words
 * differ, since recognition hears numerals and names differently.
 */
import { comparableWords } from "@/lib/video/narration/alignment";

// The whisper.cpp runner and the word comparison live with the narration engines, which time a local engine's words with them (#349).
export { comparableWords } from "@/lib/video/narration/alignment";
export { WHISPER_MODEL_ENV, whisperTranscriber, type Readiness, type Transcriber } from "@/lib/video/narration/whisper";

export const NARRATION_CHECK = { id: "creatorbrio.narration-check", version: "1" } as const;
/** The share of the scene's words that may differ from what is heard before the check reports the take. */
export const MAX_WORD_DIFFERENCE = 0.2;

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
