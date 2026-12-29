/**
 * Scenes a film shows as somebody's memory (#601). A memory is how a film
 * tells what happened before: the event is part of its story, only earlier. A
 * dream or a performance is not. The general rules for what is seen treat them
 * alike, and a fact was held back, or told with "as he remembers it", for not
 * calling a flashback a flashback. For videos made since, every model that
 * writes or judges such a fact is given the one rule here after its other
 * instructions, and only where a note it reads says the moment is a memory, so
 * no other question changes. Pure.
 */
import { TOLD_AS } from "@/lib/video/library/understanding/moment-index";

/** Raised when the rule changes: a verdict given under the one before is asked for again. */
export const REMEMBERED_VERSION = 1;

const OPENING = `How it is told: ${TOLD_AS.remembered}.`;

/** Whether a note, or a document of notes, holds a moment that is somebody's memory. */
export const isRemembered = (note: string): boolean => note.includes(OPENING);

const RULE = `This replaces what is said above for one kind of note, one that begins "${OPENING}" A film shows a memory to tell what happened earlier in its story. What such a note says is seen and said did happen then, unless the note itself, or words cited beside it, say that it was made up or is remembered wrongly.`;
const OTHERS = "Dreams, things imagined, recaps, performances and what is on a screen stay under the rule above.";

const ASKED = {
  verifier: `A claim that tells it as something that happened is judged like any other claim, and need not say that it is a memory. A claim that places it at the time somebody looks back on it, or after something it came before, is at most "partial".`,
  researcher: "Write a claim about it as a plain event of the story, and say that it happened earlier where that matters.",
  writer: `Tell it as a plain event of the story, in its own place in time. Never tell the viewer how the film shows it: no "as he remembers it", no "in a flashback".`,
  editor: "A line that tells it as something that happened is supported by it, and need not say that it is a memory. A line that places it at the time somebody looks back on it is not.",
} as const;

/** A prompt with the rule for memories after it, when any of the notes it goes with is of one; the prompt itself otherwise. */
export function withRememberedRule(prompt: string, notes: Iterable<string>, asked: keyof typeof ASKED): string {
  return [...notes].some(isRemembered) ? `${prompt}\n\n${RULE} ${ASKED[asked]} ${OTHERS}` : prompt;
}

/** The notes among what some claims' quotes are read in. */
export const notesIn = (windows: Iterable<ReadonlyArray<object | string | null> | null> | null): string[] =>
  [...(windows ?? [])].flatMap((of) => (of ?? []).flatMap((w) => (typeof w === "object" && w !== null && "note" in w ? [String(w.note)] : [])));
