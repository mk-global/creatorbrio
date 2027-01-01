/**
 * Puts a transition or an effect in a video (#615), the same way whoever asks
 * for it: one transition stands on a cut, and one effect of a kind on the
 * same film. Pure, for the page too.
 */
import type { EffectEdit, PictureEdit } from "@/types/picture";
import type { Production } from "@/types/production";
import { placeTransition } from "./place";
import { besideCut, findEdits, shotsOf } from "./resolve";

type Doc = Pick<Production, "timeline" | "storyboard" | "format">;

/** The edits with `edit` among them, in place of `replaces` or of what lies there already; or why it cannot lie there. */
export function layEdit(doc: Doc, edits: readonly PictureEdit[], edit: PictureEdit, replaces?: string): { ok: true; edits: PictureEdit[] } | { ok: false; why: string } {
  const alone = findEdits(doc, [edit]);
  if (alone.idle.length > 0) return { ok: false, why: alone.idle[0].why };
  const [t] = alone.transitions;
  let same: (e: PictureEdit) => boolean;
  if (t) {
    const frames = Math.max(1, Math.round((t.edit.seconds ?? t.edit.recipe.seconds) * doc.format.fps));
    if (!placeTransition(t.edit.recipe, frames, { out: t.after ? t.after.clip.duration : null, in: t.into.clip.duration }, { out: Infinity, in: Infinity }, besideCut(shotsOf(doc), t))) return { ok: false, why: "the shots on either side are too short" };
    same = (e) => e.kind === "transition" && findEdits(doc, [e]).transitions[0]?.into.clip.id === t.into.clip.id;
  } else {
    const over = JSON.stringify((edit as EffectEdit).over);
    same = (e) => e.kind === "effect" && JSON.stringify(e.over) === over && e.from?.id === edit.from?.id;
  }
  const at = edits.findIndex((e) => e.id === (replaces ?? edit.id));
  const rest = edits.filter((e, i) => i !== at && !same(e));
  // What is put in the place of another keeps its place in the order they are laid over one another.
  const before = at < 0 ? rest.length : edits.slice(0, at).filter((e) => rest.includes(e)).length;
  return { ok: true, edits: [...rest.slice(0, before), edit, ...rest.slice(before)] };
}
