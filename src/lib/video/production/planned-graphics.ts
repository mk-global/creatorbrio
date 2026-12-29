/**
 * The motion graphics of the plan (#531): whether one may be shown now, and
 * what a person's edit of its clip changes in the plan.
 *
 * A graphic is an entry in the plan (`StoryStructure.graphics`) and a clip
 * every pass lays out again from it. Its words were checked against the lines
 * it is about and the claims they cite as they were then (`basis`). So it is
 * shown only while those say the same, or, once a person gave it other words,
 * while its lines may still be narrated.
 */
import { createHash } from "node:crypto";

import { contentOf, keepValues } from "@/lib/video/motion/design";
import type { MotionGraphic } from "@/lib/video/motion/types";
import type { Clip, GraphicsClip, PlannedGraphic, Production, ScriptLine } from "@/types/production";
import { canonicalJson } from "./changes/realization";
import { claimBasis, lineNarratable } from "./claims";
import { isPlanned, sceneSpan } from "./scene-span";

/** The lines from `fromLineId` to `toLineId` of the scene that says the first; null when they are no longer a run of one scene. */
function spanLines(doc: Pick<Production, "script" | "storyboard">, fromLineId: string, toLineId: string): ScriptLine[] | null {
  const ids = doc.storyboard?.scenes.find((s) => s.scriptLineIds.includes(fromLineId))?.scriptLineIds ?? [];
  const [from, to] = [ids.indexOf(fromLineId), ids.indexOf(toLineId)];
  if (from < 0 || to < from) return null;
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const span = ids.slice(from, to + 1).map((id) => lines.get(id));
  return span.every((l) => l !== undefined) ? span : null;
}

/** What a run of lines and the claims they cite say, as one digest; null when the lines are gone. */
export function graphicBasis(doc: Pick<Production, "script" | "storyboard" | "research">, fromLineId: string, toLineId: string): string | null {
  const span = spanLines(doc, fromLineId, toLineId);
  if (!span) return null;
  const claims = new Map((doc.research?.claims ?? []).map((c) => [c.id, c]));
  const said = span.map((line) => ({
    text: line.text,
    claims: line.claimIds.map((id) => {
      const claim = claims.get(id);
      return claim ? claimBasis(doc, claim) : null;
    }),
  }));
  return createHash("sha256").update(canonicalJson(said)).digest("hex");
}

/**
 * Whether a graphic still says what `entry` was chosen with, however it looks,
 * moves and wherever it is. In another version of its design, which the person
 * can take from the library, that is what the design still has a place for:
 * what it leaves out or adds is not words the person gave it.
 */
export function sameWords(entry: Pick<PlannedGraphic, "graphic">, { design, values }: Pick<MotionGraphic, "design" | "values">): boolean {
  const chosen = contentOf(entry.graphic.design, entry.graphic.values ?? {});
  const now = contentOf(design, values ?? {});
  if (canonicalJson(design) === canonicalJson(entry.graphic.design)) return canonicalJson(now) === canonicalJson(chosen);
  const kept = keepValues(design, Object.fromEntries(Object.entries(chosen).filter(([, value]) => value !== null)), now);
  return Object.entries(kept).every(([id, value]) => canonicalJson(value) === canonicalJson(now[id]));
}

export type GraphicShown = { shown: true } | { shown: false; why: string };

/** Whether a graphic in the plan may be shown, saying what `graphic` does. `ok` are the claims that may be narrated now. */
export function entryShown(doc: Pick<Production, "script" | "storyboard" | "research">, entry: PlannedGraphic, graphic: Pick<MotionGraphic, "design" | "values">, ok: ReadonlySet<string>): GraphicShown {
  const span = spanLines(doc, entry.fromLineId, entry.toLineId);
  if (!span) return { shown: false, why: "a line it is about is no longer in its scene" };
  if (!span.every((l) => lineNarratable(doc, l.claimIds, ok))) return { shown: false, why: "a line it is about is held from narration" };
  if (graphicBasis(doc, entry.fromLineId, entry.toLineId) !== entry.basis && sameWords(entry, graphic)) return { shown: false, why: "the lines it is about, or what they rest on, changed since it was made" };
  return { shown: true };
}

/** Whether the clip of a graphic from the plan may be shown now: the one rule for it, which preview, render and export follow. */
export function graphicShown(doc: Pick<Production, "script" | "storyboard" | "research">, clip: GraphicsClip, ok: ReadonlySet<string>): GraphicShown {
  const entry = doc.storyboard?.structure?.graphics?.find((g) => g.id === clip.id);
  if (!entry) return { shown: false, why: "it is no longer in the video's plan" };
  // A scene edited by hand keeps its clips when its lines move to another.
  const scene = doc.storyboard!.scenes.find((s) => s.scriptLineIds.includes(entry.fromLineId));
  if (scene && scene.id !== clip.sceneId) return { shown: false, why: "the lines it is about are in another scene now" };
  return entryShown(doc, entry, clip.capability.params as unknown as MotionGraphic, ok);
}

const plannedClips = (doc: Production): Map<string, GraphicsClip> => new Map(doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c): c is GraphicsClip => isPlanned(c)).map((c) => [c.id, c])));

/**
 * Keeps the plan's graphics what automatic production chose and what a person
 * then did to their clips, in place, after a change set that is not its own:
 * whatever the change set says of them is not taken, and what it did to a clip
 * is written down, so the next pass lays the graphic out as the person left
 * it. The documents are compared, not the operations, so no way of editing a
 * clip is missed, and one undo takes back the clip and the plan together.
 */
export function syncPlannedGraphics(before: Production, after: Production): void {
  const structure = after.storyboard?.structure;
  if (!structure) return;
  const planned = before.storyboard?.structure?.graphics;
  if (!planned) {
    delete structure.graphics;
    return;
  }
  const [was, now] = [plannedClips(before), plannedClips(after)];
  const scenes = new Set(after.storyboard!.scenes.map((s) => s.id));
  structure.graphics = planned.map((stored) => {
    const entry = structuredClone(stored);
    const clip = was.get(entry.id);
    if (!clip || !scenes.has(clip.sceneId!)) return entry;
    const edited = now.get(entry.id);
    if (!edited) return { ...entry, removed: true };
    const changed = { ...entry.changed };
    if (canonicalJson(edited.capability.params) !== canonicalJson(clip.capability.params)) {
      const graphic = structuredClone(edited.capability.params) as unknown as MotionGraphic;
      // Where a pass moved it clear of the captions is not the person's, so the next one may move it elsewhere. Where they put it is, also where it was designed.
      if (canonicalJson(graphic.place) === canonicalJson((clip.capability.params as unknown as MotionGraphic).place)) graphic.place = (entry.changed?.graphic ?? entry.graphic).place;
      else changed.placed = true;
      if (canonicalJson(graphic) === canonicalJson(entry.graphic)) delete changed.graphic;
      else changed.graphic = graphic;
    }
    // Moved within its scene, not along with it, and not left behind by it. A pass may have begun it early or cut it
    // short to fit, so moving it or changing its length keeps both when it begins and how long it is.
    const [from, to] = [sceneSpan(before, clip.sceneId!), sceneSpan(after, clip.sceneId!)];
    const moved = to && edited.start !== clip.start && edited.start - to.start !== clip.start - (from ?? to).start;
    if (moved || edited.duration !== clip.duration) {
      changed.duration = edited.duration;
      if (to) changed.offset = edited.start - to.start - edited.plannedAt!;
      if (changed.offset === 0) delete changed.offset;
    }
    const { changed: _was, ...rest } = entry;
    void _was;
    return Object.keys(changed).length > 0 ? { ...rest, changed } : rest;
  });
}
