/**
 * How much footage one video's research can read, as the footage screen
 * estimates it before anything is sent (#498). One source research call reads
 * at most `MAX_SOURCE_RESEARCH_CHARS` of transcripts laid out with their scene
 * summaries, and the start request refuses more (`source_too_large`). The page
 * knows each film's transcript word count, not that layout, so it allows a
 * generous `CHARS_PER_WORD` for the words, their spacing and the summaries:
 * the estimate errs towards too little, and the server stays the authority.
 * Footage longer than that can still be chosen once CreatorBrio has watched
 * some of it (#537): research then searches the watched videos and reads the
 * scenes it finds. Pure, so the screen and its tests agree.
 */
import { MAX_SOURCE_RESEARCH_CHARS } from "@/lib/video/autopilot/research-limits";
import type { CreationDraft } from "./creation-prefs";
import type { CollectionUnderstandingView } from "./types";

/** Characters of the research layout per transcript word: about six for the word and its space, the rest for scene summaries and labels. */
const CHARS_PER_WORD = 8;

/** The transcript words one research call is estimated to read. */
export const RESEARCH_WORDS = Math.floor(MAX_SOURCE_RESEARCH_CHARS / CHARS_PER_WORD);

/**
 * The films a collection opens with. When they are more than one research call
 * is estimated to read, all those watched, since any number can be searched;
 * with none watched, its ready films in order, as many as are estimated to be
 * read, and always the first, so a collection whose first film is long still
 * opens with something chosen.
 */
export function defaultFootage(ready: readonly string[], wordsOf: (id: string) => number, watched: ReadonlySet<string> = new Set()): string[] {
  const searchable = ready.filter((id) => watched.has(id));
  if (searchable.length > 0 && likelyTooLong(ready, wordsOf)) return searchable;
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

/** The videos of a collection that were watched, as far as is known. */
const watchedIn = (view: CollectionUnderstandingView | null): ReadonlySet<string> => new Set((view?.media ?? []).filter((m) => m.state === "understood").map((m) => m.mediaId));

/**
 * The films the footage screen selects by itself, or null to leave the
 * selection as it is: a selection that is there, chosen by the person or come
 * back to, is never replaced, nor is one the person cleared. Which videos were
 * watched decides only among more films than one research call reads, and then
 * nothing is selected until the server knows it: until its survey after a
 * restart ends, a watched video reads as one that is not.
 */
export function openingFootage(draft: Pick<CreationDraft, "mediaIds" | "picked">, ready: readonly string[], wordsOf: (id: string) => number, view: CollectionUnderstandingView | null): string[] | null {
  if (draft.picked || draft.mediaIds.length > 0 || ready.length === 0) return null;
  if (likelyTooLong(ready, wordsOf) && !view?.ready) return null;
  return defaultFootage(ready, wordsOf, watchedIn(view));
}

/** Whether the chosen films are estimated to be more than one research call reads. */
export function likelyTooLong(chosen: readonly string[], wordsOf: (id: string) => number): boolean {
  return chosen.reduce((sum, id) => sum + wordsOf(id), 0) > RESEARCH_WORDS;
}

/** What the footage screen says about a choice longer than one research call reads; null when it needs saying nothing, or while it is not known which videos were watched. `alert` marks one the start refuses. */
export function footageAdvice(chosen: readonly string[], wordsOf: (id: string) => number, view: CollectionUnderstandingView | null): { text: string; alert: boolean } | null {
  if (!likelyTooLong(chosen, wordsOf) || !view?.ready) return null;
  const watched = watchedIn(view);
  const searchable = chosen.filter((id) => watched.has(id)).length;
  if (searchable === 0) {
    return { alert: true, text: chosen.length === 1 ? "This video is likely longer than one video's research can read, and it has not been watched yet." : "This is likely more than one video's research can read before the videos are watched: choose fewer, or come back when some are." };
  }
  if (searchable === chosen.length) return { alert: false, text: "CreatorBrio searches all of it for the scenes that fit your story." };
  return { alert: false, text: `CreatorBrio searches the ${searchable} ${searchable === 1 ? "video" : "videos"} it has watched so far for the scenes that fit your story.` };
}
