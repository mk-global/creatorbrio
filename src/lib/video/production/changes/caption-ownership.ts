/**
 * Who a captions clip stays attributed to (#345, under #274).
 *
 * A clip automatic production made (stamped `system`) holds the script's
 * words, and the compiler shows the script's current words in it
 * (`captionShown`). A change that only times, trims, splits or places such a
 * clip writes no words, so it must not make the clip the person's: every
 * `apply` operation on a clip stamps the actor, and a person's trim, move,
 * split or re-timing would otherwise turn the clip into one that shows its
 * stored words for good, including a line since held, rewritten or deleted.
 * `keepAutomaticCaptions`, run once after every operation of a change set has
 * applied (like the realization fingerprint), gives such a clip back the stamp
 * it had.
 *
 * A clip keeps its `system` stamp only when all of these hold:
 * - it was stamped `system` before the change set (a clip a split made counts
 *   as the clip it was split from, through any number of splits in the change
 *   set), so no clip a person or an agent made is ever turned into an
 *   automatic one;
 * - its scene and capability are the same, so the script it is shown from is;
 * - its cue texts, in order, are the same, or the change set trimmed or split
 *   it and what is left is an unchanged run of them (a trim or a split cuts
 *   cues away without writing any);
 * - no operation of the change set inserted it, or the clip it was split
 *   from: a clip made again is a new one. Removing a clip alone makes nothing
 *   new, so a change set that splits a clip and removes the original keeps the
 *   surviving half automatic, as two change sets do (#357);
 * - the change set did not say its words are the person's (`keepCaptionWords`,
 *   naming it or the clip it was split from, #357).
 *
 * Any other change to its words stamps it with the actor, as before. A change
 * set made by `system` stamps the clips it changes with `system` already.
 *
 * `detachedCaptionIssues` is the other half: a captions clip that still holds
 * the script's words cannot be moved out of its scene (to no scene or to
 * another), because the compiler would no longer show the script in it, and a
 * line held or deleted since could stay in a render. Writing its own words
 * first, keeping the words it holds as theirs (`keepCaptionWords`), or
 * removing it, is how a person makes a caption their own.
 */
import type { Clip, GraphicsClip, Production } from "@/types/production";
import { captionTexts } from "../caption-source";
import type { Actor, ChangeIssue, ProductionOp } from "./types";

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((text, i) => text === b[i]);

/** Whether `part` is a run of consecutive entries of `whole`. */
function inside(whole: readonly string[], part: readonly string[]): boolean {
  for (let from = 0; from + part.length <= whole.length; from++) if (same(whole.slice(from, from + part.length), part)) return true;
  return false;
}

/**
 * What a change set did to the clips it names: the clip each split half came
 * from (`origin`, followed through any number of splits in the change set, so
 * a half of a half is traced to the clip that was there before), the clips it
 * inserted (`remade`, so an id removed and inserted again is caught, and so
 * are its halves), those it trimmed or split (`cut`) and those whose words it
 * made the actor's (`kept`).
 */
function lineage(ops: readonly ProductionOp[]) {
  const from = new Map<string, string>();
  const remade = new Set<string>();
  const cut = new Set<string>();
  const kept = new Set<string>();
  for (const op of ops) {
    if (op.op === "splitClip") {
      from.set(op.newClipId, op.clipId);
      cut.add(op.clipId);
      cut.add(op.newClipId);
    } else if (op.op === "insertClip") remade.add(op.clip.id);
    else if (op.op === "trimClip") cut.add(op.clipId);
    else if (op.op === "keepCaptionWords") kept.add(op.clipId);
  }
  const origin = (id: string) => {
    let root = id;
    // A split names a new id, never one in use, so the chain ends; the bound only guards a malformed change set.
    for (let steps = 0; from.has(root) && steps <= ops.length; steps++) root = from.get(root)!;
    return root;
  };
  // A clip made again, or one whose words the actor kept, is not automatic production's, nor is a half split from it.
  const theirs = (id: string, source: string) => remade.has(id) || remade.has(source) || kept.has(id) || kept.has(source);
  return { origin, cut, theirs };
}

/** The captions clips that were stamped `system` before a change set. */
function automatic(before: Production): Map<string, GraphicsClip> {
  const found = new Map<string, GraphicsClip>();
  for (const track of before.timeline.tracks) {
    for (const clip of track.clips as Clip[]) if (clip.kind === "graphics" && clip.provenance.by === "system") found.set(clip.id, clip);
  }
  return found;
}

/** Restores, in `draft`, the `system` stamp of every captions clip the change set only timed, trimmed, split or placed. */
export function keepAutomaticCaptions(before: Production, draft: Production, ops: readonly ProductionOp[], by: Actor): void {
  if (by === "system") return;
  const was = automatic(before);
  if (was.size === 0) return;
  const { origin, cut, theirs } = lineage(ops);
  for (const track of draft.timeline.tracks) {
    for (const clip of track.clips as Clip[]) {
      const source = origin(clip.id);
      const earlier = was.get(source);
      if (!earlier || theirs(clip.id, source) || clip.kind !== "graphics" || clip.provenance.by === "system") continue;
      if (clip.sceneId === undefined || clip.sceneId !== earlier.sceneId) continue;
      if (clip.capability.id !== earlier.capability.id || clip.capability.version !== earlier.capability.version) continue;
      const texts = captionTexts(clip);
      const wasTexts = captionTexts(earlier);
      if (!texts || !wasTexts) continue;
      if (same(texts, wasTexts) || (cut.has(clip.id) && inside(wasTexts, texts))) clip.provenance = { ...earlier.provenance };
    }
  }
}

/** Refuses moving a captions clip that was stamped `system` before the change set, and still holds the script's words, out of its scene. */
export function detachedCaptionIssues(before: Production, draft: Production, ops: readonly ProductionOp[], by: Actor): ChangeIssue[] {
  if (by === "system" || !before.script) return [];
  const was = automatic(before);
  if (was.size === 0) return [];
  const { origin, theirs } = lineage(ops);
  const issues: ChangeIssue[] = [];
  for (const track of draft.timeline.tracks) {
    for (const clip of track.clips as Clip[]) {
      const source = origin(clip.id);
      // A clip removed and inserted again, whatever scene it is inserted in, is a new clip, not the one that was there; one whose words the actor kept is theirs.
      const earlier = theirs(clip.id, source) ? undefined : was.get(source);
      if (!earlier || earlier.sceneId === undefined || clip.kind !== "graphics" || clip.sceneId === earlier.sceneId) continue;
      const texts = captionTexts(clip);
      const wasTexts = captionTexts(earlier);
      if (!texts || !wasTexts || !inside(wasTexts, texts)) continue;
      issues.push({
        opIndex: null,
        path: `timeline.clips.${clip.id}.sceneId`,
        code: "forbidden",
        message: "an automatic caption belongs to its scene's script: write its words first, keep the words it holds as yours, or remove the clip, before moving it out of the scene",
      });
    }
  }
  return issues;
}
