/**
 * What a held frame does to the transitions and effects of its shot (#615):
 * the still has the look its moment had, and returning to motion puts the
 * look together again. The edits are told before the clips change, naming the
 * clips that will be there; the engine then keeps them on what is cut.
 */
import type { EffectEdit, PictureEdit } from "@/types/picture";
import type { Clip, Production, VideoClip } from "@/types/production";
import { editsOn, recipeJoined, recipePart } from "@/lib/video/picture/follow";
import { anchorOf, sameLook } from "@/lib/video/picture/resolve";
import type { ProductionOp } from "./types";

const set = (edits: PictureEdit[]): ProductionOp[] => [{ op: "setPictureEdits", edits }];
const isEffect = (e: PictureEdit): e is EffectEdit => e.kind === "effect";

/** Where a hold is put: `cut` frames into its clip, which goes on after it or not. */
export function looksOnHold(production: Production, clip: VideoClip, holdId: string, cut: number, resumes: boolean): ProductionOp[] {
  const on = editsOn(production, clip.id);
  if (on.size === 0) return [];
  const { fps } = production.format;
  let made = 0;
  const hold = { clipId: holdId, ...(clip.sceneId !== undefined ? { sceneId: clip.sceneId } : {}) };
  const edits = production.timeline.picture!.flatMap((e): PictureEdit[] => {
    if (!on.has(e.id)) return [e];
    // The hold is the first that is seen of a shot held from its beginning.
    if (!isEffect(e)) return [cut === 0 ? { ...e, into: { clip: hold } } : e];
    const over = e.over as { from?: number; seconds?: number };
    if (cut === 0 && !resumes) return [{ ...e, over: { ...over, clip: hold } }];
    const from = Math.round((over.from ?? 0) * fps);
    const to = Math.min(clip.duration, over.seconds === undefined ? clip.duration : from + Math.round(over.seconds * fps));
    if (cut < from || cut >= to) return [e];
    const t = (cut - from) / Math.max(1, to - from - 1);
    const held: EffectEdit = { ...e, id: `look-${holdId.slice(-50)}-${++made}`, over: { clip: hold }, recipe: { ...recipePart(e.recipe, t, t), comes: cut === 0 ? e.recipe.comes : 0, leaves: resumes ? 0 : e.recipe.leaves } };
    // It neither goes nor comes again beside the hold.
    return [{ ...e, recipe: { ...e.recipe, ...(cut === 0 ? { comes: 0 } : {}), ...(resumes ? {} : { leaves: 0 }) } }, held];
  });
  return set(edits);
}

/** Where a hold goes: its motion before it, after it, or both, which are then one clip again (`joins`). */
export function looksWithoutHold(production: Production, hold: Clip, before: VideoClip | null, after: VideoClip | null, joins: boolean): ProductionOp[] {
  const all = production.timeline.picture ?? [];
  const [onHold, onBefore, onAfter] = [hold, before, after].map((c) => (c ? editsOn(production, c.id) : new Set<string>()));
  if (onHold.size === 0 && !(joins && onAfter.size > 0)) return [];
  const like = (on: ReadonlySet<string>, e: EffectEdit) => all.find((o): o is EffectEdit => on.has(o.id) && isEffect(o) && sameLook(o, e));
  const edits = all.flatMap((e): PictureEdit[] => {
    if (onHold.has(e.id)) return !isEffect(e) && after && !joins ? [{ ...e, into: { clip: anchorOf(after) } }] : [];
    if (!isEffect(e)) return [e];
    if (joins && onAfter.has(e.id)) return like(onBefore, e) ? [] : [e];
    const held = like(onHold, e);
    const rest = joins ? like(onAfter, e) : undefined;
    if (onBefore.has(e.id) && rest) return [{ ...e, recipe: recipeJoined(e.recipe, rest.recipe, before!.duration / (before!.duration + after!.duration)) }];
    if (onBefore.has(e.id) && held && !after) return [{ ...e, recipe: { ...e.recipe, leaves: held.recipe.leaves } }];
    if (onAfter.has(e.id) && held && !joins) return [{ ...e, recipe: { ...e.recipe, comes: held.recipe.comes } }];
    return [e];
  });
  return set(edits);
}
