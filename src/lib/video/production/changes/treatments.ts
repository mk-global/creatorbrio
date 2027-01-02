/**
 * Keeps transitions and effects off scenes that are not the actor's to change
 * (#626). A treatment is no part of a clip or of its scene's record, so the
 * guards that compare those (`scope.ts`, `engine.ts`) never see one. What
 * lies on each scene's picture is compared here, in the video before a change
 * and after the whole of it: an edit nobody touched refuses nothing, wherever
 * a cut that moved has brought it.
 */
import { backgroundClips, findEdits, shotsOf, type PictureClip } from "@/lib/video/picture/resolve";
import type { PictureEdit } from "@/types/picture";
import type { Production, Scene } from "@/types/production";
import { canonicalJson } from "../canonical-json";

/** What an edit is, whoever it is by and whichever clip holds its shot now: a shot that is frozen or cut is another clip. */
function lookOf(edit: PictureEdit): string {
  const look: Record<string, unknown> = { ...edit };
  delete look.by;
  if (edit.kind === "transition" ? "clip" in edit.into : "clip" in edit.over) delete look[edit.kind === "transition" ? "into" : "over"];
  return canonicalJson(look);
}

/** An edit as it lies on one scene: what it is, and where on the clips there. */
interface Lying {
  edit: PictureEdit;
  as: string;
}

/** The edits that lie on each scene's picture, in the order they are drawn. One that is on nothing lies nowhere. */
function lying(doc: Production): Map<string, Lying[]> {
  const out = new Map<string, Lying[]>();
  const found = findEdits(doc);
  const plain = backgroundClips(doc);
  const shots = shotsOf(doc).map((s) => s.clip).filter((c) => !plain.has(c.id));
  /** Where it lies on a clip, counted from the clip itself, so that a scene that only moves in the video is the same. */
  type Place = { clip: PictureClip; at: string };
  const on = new Map<PictureEdit, Place[]>([
    // A transition lies on both of its shots, and an effect on every picture it is drawn on.
    ...found.transitions.map(({ edit, into, after }): [PictureEdit, Place[]] => [edit, [{ clip: into.clip, at: "in" }, ...(after ? [{ clip: after.clip, at: "out" }] : [])]]),
    ...found.effects.map(({ edit, shot, startFrame, durationFrames }): [PictureEdit, Place[]] => [
      edit,
      shot ? [{ clip: shot.clip, at: `${startFrame - shot.clip.start}+${durationFrames}` }] : shots.filter((c) => c.start < startFrame + durationFrames && startFrame < c.start + c.duration).map((clip) => ({ clip, at: "" })),
    ]),
  ]);
  const put = (key: string, edit: PictureEdit, places: Place[]) =>
    void out.set(key, [...(out.get(key) ?? []), { edit, as: [lookOf(edit), ...places.map(({ clip, at }) => `${clip.id}:${at}`).sort()].join("\n") }]);
  for (const edit of doc.timeline.picture ?? []) {
    const places = on.get(edit) ?? [];
    for (const id of new Set(places.flatMap((p) => p.clip.sceneId ?? []))) put(id, edit, places.filter((p) => p.clip.sceneId === id));
  }
  return out;
}

export interface KeptPicture {
  /** The scene whose picture would change. */
  scene: Scene;
  why: string;
}

/**
 * The scenes whose transitions and effects a change makes others than they were, and that `keeps` gives a reason to
 * leave as they are. What lies on a clip outside every scene is anybody's to change.
 */
export function keptPictures(before: Production, after: Production, keeps: (scene: Scene) => string | null): KeptPicture[] {
  const [was, is] = [lying(before), lying(after)];
  const whole = (doc: Production) => new Map((doc.timeline.picture ?? []).map((e) => [e.id, canonicalJson({ ...e, by: null })]));
  const [stored, next] = [whole(before), whole(after)];
  const untouched = (e: PictureEdit) => stored.has(e.id) && stored.get(e.id) === next.get(e.id);
  const changed = (a: readonly Lying[] = [], b: readonly Lying[] = []) => {
    const [there, here] = [a, b].map((list) => new Set(list.map((l) => l.as)));
    // What only came or went with the cut is no change to it; what was set is.
    if (a.some((l) => !here.has(l.as) && !untouched(l.edit)) || b.some((l) => !there.has(l.as) && !untouched(l.edit))) return true;
    // Nor may what stays be drawn in another order.
    return a.filter((l) => here.has(l.as)).map((l) => l.as).join() !== b.filter((l) => there.has(l.as)).map((l) => l.as).join();
  };
  return (before.storyboard?.scenes ?? []).flatMap((scene): KeptPicture[] => {
    const why = changed(was.get(scene.id), is.get(scene.id)) ? keeps(scene) : null;
    return why === null ? [] : [{ scene, why }];
  });
}
