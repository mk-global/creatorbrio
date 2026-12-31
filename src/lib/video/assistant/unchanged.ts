/**
 * Whether what a change would replace is still what it was when the change was thought of (#556): between a request and
 * its yes, or a review and the press that makes one of its ideas, a person may have written or set the same thing
 * themselves, and nothing is put over newer work.
 */
import type { Clip, Production, Scene } from "@/types/production";
import type { Change, Refs } from "./changes";
import { handMusic } from "@/lib/video/studio/media-placement";
import { findShot, shotsOf } from "@/lib/video/picture/resolve";
import { linesOf } from "./draft";

const of = <T extends { lineId?: string }>(list: readonly T[] | undefined, lineId: string): T[] => (list ?? []).filter((x) => x.lineId === lineId);

/** What a scene's voice is set to apart from the rest of the video, so that a setting of the whole video is no change to it. */
const ownVoice = (scenes: readonly Scene[], scene: Scene): number => {
  const level = scene.cut?.voiceDb ?? 0;
  return scenes.every((s) => (s.cut?.voiceDb ?? 0) === level) ? 0 : level;
};

/** Everything put into a scene, as removing it would lose it. */
const wholeScene = (doc: Production, scene: Scene): unknown => {
  const lines = linesOf(doc.script?.sections ?? []);
  const { cut } = scene;
  return [
    scene.title,
    scene.scriptLineIds.map((id) => [lines.get(id)?.text, lines.get(id)?.delivery ?? null]),
    [cut?.moment ?? null, cut?.room ?? null, cut?.pauses ?? [], cut?.footage ?? [], cut?.filmSound ?? null, ownVoice(doc.storyboard!.scenes, scene)],
    scene.visual.pictures ?? [],
  ];
};

/** What a change is about, as the plan has it now; null when that is gone. */
export function replacedBy(doc: Production, change: Change, refs: Refs): string | null {
  const scenes = doc.storyboard?.scenes ?? [];
  const direction = doc.storyboard?.structure?.direction;
  if (change.do === "remove_clip") {
    const clip = doc.timeline.tracks.flatMap((t): Clip[] => t.clips).find((c) => c.id === refs.clips.get(change.clip));
    // Where it is and who moved it last is not what it is.
    return clip ? JSON.stringify({ ...clip, start: undefined, provenance: undefined }) : null;
  }
  if (change.do === "graphic") {
    const entry = doc.storyboard?.structure?.graphics?.find((g) => g.id === refs.graphics?.get(change.graphic) && !g.removed);
    return entry ? JSON.stringify(entry) : null;
  }
  if (change.do === "adjust" || change.do === "remove_treatment") {
    const edit = doc.timeline.picture?.find((e) => e.id === refs.treatments?.get(change.treatment));
    return edit ? JSON.stringify(edit) : null;
  }
  if (change.do === "transition" || change.do === "effect") {
    const [label, edits] = [change.do === "transition" ? change.into : change.over, doc.timeline.picture ?? []];
    const anchor = refs.shots?.get(label);
    const scene = refs.scenes.get(label);
    if (anchor ? !findShot(shotsOf(doc), anchor) : label !== "all" && !scenes.some((s) => s.id === scene)) return null;
    return JSON.stringify(edits.filter((e) => (e.kind === "transition" ? change.do === "transition" && ("scene" in e.into ? e.into.scene === scene : e.into.clip.clipId === anchor?.clipId) : change.do === "effect" && "clip" in e.over && e.over.clip.clipId === anchor?.clipId)));
  }
  if (change.do === "ending") return JSON.stringify(direction?.ending ?? null);
  if (change.do === "episode_labels") return JSON.stringify(direction?.episodes ?? false);
  if (change.do === "music") return JSON.stringify([doc.storyboard?.structure?.music ?? null, handMusic(doc).map((c) => ({ ...c, start: undefined, provenance: undefined }))]);
  if ("line" in change) {
    const line = linesOf(doc.script?.sections ?? []).get(refs.lines.get(change.line) ?? "");
    const scene = line && scenes.find((s) => s.scriptLineIds.includes(line.id));
    if (!line || !scene) return null;
    const picture = [of(scene.cut?.footage, line.id), of(scene.visual.pictures, line.id)];
    const pause = of(scene.cut?.pauses, line.id);
    const own = { pause, tone: line.delivery ?? null, rewrite: line.delivery ?? null, footage: picture, card: picture, plain_picture: picture, remove_line: [picture, pause, line.delivery ?? null], add_line: null, caption_words: line.spoken ?? null, add_graphic: [doc.storyboard?.structure?.graphics?.filter((g) => g.fromLineId === line.id && !g.removed) ?? [], doc.storyboard?.structure?.wishes?.filter((w) => w.fromLineId === line.id) ?? []] }[change.do];
    return JSON.stringify([line.text, own]);
  }
  const scene = scenes.find((s) => s.id === (change.scene === null ? null : refs.scenes.get(change.scene)));
  if (change.scene !== null && !scene) return null;
  const each = <T>(value: (s: Scene) => T) => JSON.stringify(scene ? value(scene) : Object.fromEntries(scenes.map((s) => [s.id, value(s)])));
  switch (change.do) {
    case "remove_scene":
      return JSON.stringify(wholeScene(doc, scene!));
    case "title":
      return scene!.title;
    case "room":
      return JSON.stringify(scene!.cut?.room ?? null);
    case "film_sound":
      return JSON.stringify((scene ? scene.cut?.filmSound : direction?.filmSound) ?? null);
    case "voice":
      return each((s) => s.cut?.voiceDb ?? 0);
    case "captions":
      return each((s) => s.captions.hidden === true);
    default:
      return "";
  }
}

/** Whether a scene to be moved stands between the same scenes as then, and so does the place it goes to; scenes added or removed since are left out. */
function placeKept(doc: Production, change: Extract<Change, { do: "move_scene" }>, refs: Refs): boolean {
  const then = [...refs.scenes.values()];
  const now = (doc.storyboard?.scenes ?? []).map((s) => s.id).filter((id) => then.includes(id));
  const still = then.filter((id) => now.includes(id));
  const id = refs.scenes.get(change.scene);
  const after = change.after === null ? null : refs.scenes.get(change.after);
  const around = (order: readonly string[]) => {
    const at = order.indexOf(id ?? "");
    return [order[at - 1], order[at + 1], order[after === null ? 0 : order.indexOf(after ?? "") + 1]].join();
  };
  return around(then.length === now.length ? then : still) === around(now);
}

/** Whether what a change is about is still as it `was`. */
export function unchanged(doc: Production, change: Change, refs: Refs, was: string | null): boolean {
  const now = replacedBy(doc, change, refs);
  if (change.do === "move_scene" && now !== null && !placeKept(doc, change, refs)) return false;
  if (now === was || now === null || was === null) return now === was;
  if ((change.do !== "voice" && change.do !== "captions") || change.scene !== null) return false;
  // A setting of the whole video is about the scenes there were, not about one that came or went.
  const [before, after] = [was, now].map((text) => JSON.parse(text) as Record<string, unknown>);
  return Object.keys(before).every((id) => !(id in after) || before[id] === after[id]);
}
