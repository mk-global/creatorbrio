/**
 * The films the footage screen opens with, and what it says of a choice
 * (#622). Claude reads and searches as much of the footage as it needs, so any
 * number of films can be chosen: all that are ready are, until the person
 * chooses. Pure, so the screen and its tests agree.
 */
import type { CreationDraft } from "./creation-prefs";
import type { CollectionUnderstandingView } from "./types";

/** The films the screen selects by itself, or null to leave the selection as it is: one that is there, or that the person cleared, is never replaced. */
export function openingFootage(draft: Pick<CreationDraft, "mediaIds" | "picked">, ready: readonly string[]): string[] | null {
  return draft.picked || draft.mediaIds.length > 0 || ready.length === 0 ? null : [...ready];
}

/** What is known of the chosen films beside their words; null when there is nothing to say, or while it is not known which were watched. */
export function footageKnown(chosen: readonly string[], view: CollectionUnderstandingView | null): string | null {
  if (!view?.ready) return null;
  const watched = new Set(view.media.filter((m) => m.state === "understood").map((m) => m.mediaId));
  const left = chosen.filter((id) => !watched.has(id)).length;
  if (left === 0) return null;
  const rest = "Claude can read what is said in them and look at their pictures.";
  if (left === chosen.length) return chosen.length === 1 ? "CreatorBrio has not watched it yet. Claude can read what is said in it and look at its pictures." : `CreatorBrio has not watched them yet. ${rest}`;
  return `CreatorBrio has not watched ${left} of them yet. ${rest}`;
}
