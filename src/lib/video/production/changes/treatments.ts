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
import { canonicalJson } from "./realization";

/** What an edit is, whoever it is by and whichever clip holds its shot now: a shot that is frozen or cut is another clip. */
function lookOf(edit: PictureEdit): string {
  const look: Record<string, unknown> = { ...edit };
  delete look.by;
  if (edit.kind === "transition" ? "clip" in edit.into : "clip" in edit.over) delete look[edit.kind === "transition" ? "into" : "over"];
  return canonicalJson(look);
}

/** The edits that lie on each scene's picture, and on each clip that is in no scene, in the order they are drawn. One that is on nothing lies nowhere. */
function lying(doc: Production): { scenes: Map<string, PictureEdit[]>; loose: Map<string, PictureEdit[]> } {
  const out = { scenes: new Map<string, PictureEdit[]>(), loose: new Map<string, PictureEdit[]>() };
  const found = findEdits(doc);
  const plain = backgroundClips(doc);
  const shots = shotsOf(doc).map((s) => s.clip).filter((c) => !plain.has(c.id));
  // A transition lies on both of its shots, and an effect on every picture it is drawn on.
  const on = new Map<PictureEdit, PictureClip[]>([
    ...found.transitions.map(({ edit, into, after }): [PictureEdit, PictureClip[]] => [edit, [into.clip, ...(after ? [after.clip] : [])]]),
    ...found.effects.map(({ edit, shot, startFrame, durationFrames }): [PictureEdit, PictureClip[]] => [edit, shot ? [shot.clip] : shots.filter((c) => c.start < startFrame + durationFrames && startFrame < c.start + c.duration)]),
  ]);
  const put = (map: Map<string, PictureEdit[]>, key: string, edit: PictureEdit) => void map.set(key, [...(map.get(key) ?? []), edit]);
  for (const edit of doc.timeline.picture ?? []) {
    const clips = on.get(edit) ?? [];
    for (const id of new Set(clips.flatMap((c) => c.sceneId ?? []))) put(out.scenes, id, edit);
    for (const clip of clips) if (clip.sceneId === undefined) put(out.loose, clip.id, edit);
  }
  return out;
}

export interface KeptPicture {
  /** The scene whose picture would change, or null for a clip that is in none. */
  scene: Scene | null;
  why: string;
}

/**
 * The scenes whose transitions and effects a change makes others than they were, and that `keeps` gives a reason to
 * leave as they are. `loose` gives that reason for a clip that is in no scene.
 */
export function keptPictures(before: Production, after: Production, keeps: (scene: Scene) => string | null, loose: (clip: PictureClip) => string | null): KeptPicture[] {
  const [was, is] = [lying(before), lying(after)];
  const whole = (doc: Production) => new Map((doc.timeline.picture ?? []).map((e) => [e.id, canonicalJson({ ...e, by: null })]));
  const [stored, next] = [whole(before), whole(after)];
  const untouched = (e: PictureEdit) => stored.has(e.id) && stored.get(e.id) === next.get(e.id);
  const changed = (a: readonly PictureEdit[] = [], b: readonly PictureEdit[] = []) => {
    const [looksA, looksB] = [a.map(lookOf), b.map(lookOf)];
    // What only came or went with the cut is no change to it; what was set is.
    if (a.some((e, i) => !looksB.includes(looksA[i]) && !untouched(e)) || b.some((e, i) => !looksA.includes(looksB[i]) && !untouched(e))) return true;
    // Nor may what stays be drawn in another order.
    return looksA.filter((l) => looksB.includes(l)).join() !== looksB.filter((l) => looksA.includes(l)).join();
  };
  const scenes = (before.storyboard?.scenes ?? []).flatMap((scene): KeptPicture[] => {
    const why = changed(was.scenes.get(scene.id), is.scenes.get(scene.id)) ? keeps(scene) : null;
    return why === null ? [] : [{ scene, why }];
  });
  const clips = [...new Map([...shotsOf(before), ...shotsOf(after)].map((s) => [s.clip.id, s.clip])).values()].flatMap((clip): KeptPicture[] => {
    const why = clip.sceneId === undefined && changed(was.loose.get(clip.id), is.loose.get(clip.id)) ? loose(clip) : null;
    return why === null ? [] : [{ scene: null, why }];
  });
  return [...scenes, ...clips];
}
