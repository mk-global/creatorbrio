/**
 * Keeps transitions and effects off scenes that are not the actor's to change
 * (#626). A treatment is no part of a clip or of its scene's record, so the
 * guards that compare those (`scope.ts`, `engine.ts`) never see one. What
 * lies on each scene's picture is compared here, before and after the list is
 * set: an edit that stays as it was refuses nothing, wherever it lies.
 */
import { backgroundClips, findEdits, shotsOf, type PictureClip } from "@/lib/video/picture/resolve";
import type { PictureEdit } from "@/types/picture";
import type { Production, Scene } from "@/types/production";
import { canonicalJson } from "./realization";

/** What lies on a scene's picture, or on a clip that is in no scene, in the order it is drawn. */
interface Lying {
  scenes: Map<string, string[]>;
  loose: Map<string, { clip: PictureClip; edits: string[] }>;
}

/** A transition lies on both of its shots, and an effect on every picture it is drawn on. One that is on nothing now lies nowhere. */
function lying(doc: Production, edits: readonly PictureEdit[]): Lying {
  const out: Lying = { scenes: new Map(), loose: new Map() };
  const found = findEdits(doc, edits);
  const plain = backgroundClips(doc);
  const shots = shotsOf(doc).map((s) => s.clip).filter((c) => !plain.has(c.id));
  const on = new Map<PictureEdit, PictureClip[]>([
    ...found.transitions.map(({ edit, into, after }): [PictureEdit, PictureClip[]] => [edit, [into.clip, ...(after ? [after.clip] : [])]]),
    ...found.effects.map(({ edit, shot, startFrame, durationFrames }): [PictureEdit, PictureClip[]] => [edit, shot ? [shot.clip] : shots.filter((c) => c.start < startFrame + durationFrames && startFrame < c.start + c.duration)]),
  ]);
  for (const edit of edits) {
    const clips = on.get(edit) ?? [];
    const said = canonicalJson(edit);
    for (const id of new Set(clips.flatMap((c) => c.sceneId ?? []))) out.scenes.set(id, [...(out.scenes.get(id) ?? []), said]);
    for (const clip of clips) if (clip.sceneId === undefined) out.loose.set(clip.id, { clip, edits: [...(out.loose.get(clip.id)?.edits ?? []), said] });
  }
  return out;
}

export interface KeptPicture {
  /** The scene whose picture would change, or null for a clip that is in none. */
  scene: Scene | null;
  why: string;
}

/**
 * The scenes whose transitions and effects would be others with `next` in
 * place of the video's, and that `keeps` gives a reason to leave as they are.
 * `loose` gives that reason for a clip that is in no scene.
 */
export function keptPictures(doc: Production, next: readonly PictureEdit[], keeps: (scene: Scene) => string | null, loose: (clip: PictureClip) => string | null = () => null): KeptPicture[] {
  const [before, after] = [lying(doc, doc.timeline.picture ?? []), lying(doc, next)];
  const same = (a: readonly string[] = [], b: readonly string[] = []) => a.length === b.length && a.every((x, i) => x === b[i]);
  const scenes = (doc.storyboard?.scenes ?? []).flatMap((scene): KeptPicture[] => {
    const why = same(before.scenes.get(scene.id), after.scenes.get(scene.id)) ? null : keeps(scene);
    return why === null ? [] : [{ scene, why }];
  });
  const clips = [...new Map([...before.loose, ...after.loose]).values()].flatMap(({ clip }): KeptPicture[] => {
    const why = same(before.loose.get(clip.id)?.edits, after.loose.get(clip.id)?.edits) ? null : loose(clip);
    return why === null ? [] : [{ scene: null, why }];
  });
  return [...scenes, ...clips];
}
