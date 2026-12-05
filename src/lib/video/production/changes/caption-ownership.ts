/**
 * Who a captions clip stays attributed to (#345, under #274).
 *
 * A clip automatic production made (stamped `system`) holds the script's
 * words, and the compiler shows the script's current words in it
 * (`captionOverride`). A change that only times or places such a clip writes
 * no words, so it must not make the clip the person's: every `apply` operation
 * on a clip stamps the actor, and a person's trim, move or re-timing would
 * otherwise turn the clip into one that shows its stored words for good,
 * including a line since held, rewritten or deleted. This step, run once after
 * every operation of a change set has applied (like the realization
 * fingerprint), gives such a clip back the stamp it had.
 *
 * A clip keeps its `system` stamp only when all of these hold:
 * - it was stamped `system` before the change set, so no clip a person or an
 *   agent made is ever turned into an automatic one;
 * - its scene and capability are the same, so the script it is shown from is;
 * - its cue texts, in order, are the same, or the change set trimmed it and
 *   what is left is an unchanged run of them (a trim cuts cues away without
 *   writing any);
 * - no operation of the change set split, inserted or removed it: a split
 *   makes two clips from one clip's words, and a clip made again is a new one.
 *
 * Any other change to its words stamps it with the actor, as before. A change
 * set made by `system` stamps the clips it changes with `system` already.
 */
import type { Clip, GraphicsClip, Production } from "@/types/production";
import { captionTexts } from "../caption-source";
import type { Actor, ProductionOp } from "./types";

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((text, i) => text === b[i]);

/** Whether `part` is a run of consecutive entries of `whole`. */
function inside(whole: readonly string[], part: readonly string[]): boolean {
  for (let from = 0; from + part.length <= whole.length; from++) if (same(whole.slice(from, from + part.length), part)) return true;
  return false;
}

/** Restores, in `draft`, the `system` stamp of every captions clip the change set only timed or placed. */
export function keepAutomaticCaptions(before: Production, draft: Production, ops: readonly ProductionOp[], by: Actor): void {
  if (by === "system") return;
  const remade = new Set<string>();
  const trimmed = new Set<string>();
  for (const op of ops) {
    if (op.op === "splitClip") {
      remade.add(op.clipId);
      remade.add(op.newClipId);
    } else if (op.op === "insertClip") remade.add(op.clip.id);
    else if (op.op === "removeClip") remade.add(op.clipId);
    else if (op.op === "trimClip") trimmed.add(op.clipId);
  }
  const was = new Map<string, GraphicsClip>();
  for (const track of before.timeline.tracks) {
    for (const clip of track.clips as Clip[]) if (clip.kind === "graphics" && clip.provenance.by === "system") was.set(clip.id, clip);
  }
  if (was.size === 0) return;
  for (const track of draft.timeline.tracks) {
    for (const clip of track.clips as Clip[]) {
      const earlier = was.get(clip.id);
      if (!earlier || remade.has(clip.id) || clip.kind !== "graphics" || clip.provenance.by === "system") continue;
      if (clip.sceneId === undefined || clip.sceneId !== earlier.sceneId) continue;
      if (clip.capability.id !== earlier.capability.id || clip.capability.version !== earlier.capability.version) continue;
      const texts = captionTexts(clip);
      const wasTexts = captionTexts(earlier);
      if (!texts || !wasTexts) continue;
      if (same(texts, wasTexts) || (trimmed.has(clip.id) && inside(wasTexts, texts))) clip.provenance = { ...earlier.provenance };
    }
  }
}
