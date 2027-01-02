/**
 * Guards that keep a change to what it claims to change (spec 04 §3, §7).
 *
 * They compare the production before and after a change set rather than
 * trusting each operation, so no combination of operations can slip past them.
 *
 * - A locked scene's content never changes.
 * - An agent, or automatic production (the `system` actor, #281), changes a
 *   scene that is approved, producing, realized or final only when the change
 *   set names that scene in its scope.
 * - A change set with a scope changes nothing outside its targets' footprint
 *   (`targets.ts`). A scene's footprint is its scene record, the clips it owns
 *   and the script lines only it uses; a claim, script section or line is that
 *   entity; an asset slot or music cue is that part of its scene; a package
 *   field is that field of its deliverable. The one exception is a single
 *   ripple: clips of other scenes that start after some point may all shift by
 *   the same number of frames, which is what shortening or lengthening a
 *   targeted scene does downstream. A clip of no scene that goes on
 *   from one that stays, such as the next piece of music, or would be moved
 *   into it, stays too (#559). Media may be added, but no listed media
 *   may change or disappear. The plan's motion graphics are the engine's to
 *   keep for a person or an agent (`syncPlannedGraphics`, #531), so what their
 *   clips change there is not outside anything.
 */

import type { ClipAnchor, PictureEdit } from "@/types/picture";
import { findShot, shotsOf } from "@/lib/video/picture/resolve";
import type { Clip, Production, Scene, SceneStatus, ScriptLine } from "@/types/production";
import { captionIsTheirs } from "../caption-source";
import type { ScopeTarget } from "./targets";
import type { Actor, ChangeIssue } from "./types";

export const PROTECTED: readonly SceneStatus[] = ["approved", "producing", "realized", "final"];

function allClips(doc: Production): Clip[] {
  return doc.timeline.tracks.flatMap((t) => t.clips as Clip[]);
}

function allLines(doc: Production): ScriptLine[] {
  return doc.script?.sections.flatMap((s) => s.lines) ?? [];
}

/**
 * Everything that makes up one scene's content: the scene record (without its
 * review comments), the clips it owns (without their start frame, which a
 * ripple may move, or their provenance, which records who last changed them:
 * a ripple restamps what a person moves, and leaves the stamp of what a person
 * made when an agent moves it (#622) and of what either made when `system`
 * does, and none of that is content, except whether a caption's words are theirs, which decides what it
 * shows, #357) and the script lines it uses.
 */
function footprint(doc: Production, sceneId: string): string | null {
  const scene = doc.storyboard?.scenes.find((s) => s.id === sceneId);
  if (!scene) return null;
  const sceneContent: Partial<Scene> = { ...scene };
  delete sceneContent.comments;
  const clips = allClips(doc)
    .filter((c) => c.sceneId === sceneId)
    .map((c) => ({ ...c, start: undefined, provenance: undefined, theirs: captionIsTheirs(c) || undefined }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const lines = allLines(doc).filter((l) => scene.scriptLineIds.includes(l.id));
  return JSON.stringify({ scene: sceneContent, clips, lines });
}

/** The scenes there were before whose content is another after. */
export const changedSceneIds = (before: Production, after: Production): string[] => (before.storyboard?.scenes ?? []).filter((s) => footprint(before, s.id) !== footprint(after, s.id)).map((s) => s.id);

/**
 * `named` is the set of scenes the change's scope names (scene targets, and the
 * scene of an asset slot or music cue), or null when the change has no scope.
 */
export function checkProtectedScenes(before: Production, after: Production, by: Actor, named: Set<string> | null): ChangeIssue[] {
  const issues: ChangeIssue[] = [];
  before.storyboard?.scenes.forEach((scene, i) => {
    const changed = footprint(before, scene.id) !== footprint(after, scene.id);
    if (!changed) return;
    const path = `storyboard.scenes[${i}]`;
    if (scene.status === "locked") {
      issues.push({ opIndex: null, path, code: "forbidden", message: "a locked scene cannot change" });
    } else if (by !== "user" && PROTECTED.includes(scene.status) && !named?.has(scene.id)) {
      const who = by === "agent" ? "an agent" : "automatic production";
      issues.push({ opIndex: null, path, code: "out_of_scope", message: `${who} may change this ${scene.status} scene only when the change names it in its scope` });
    }
  });
  return issues;
}

/**
 * The production as seen from outside the targets. Clip starts are held aside
 * for the ripple check, and clip provenance is left out because a ripple move
 * stamps it without changing what the clip shows, all but whether a caption's
 * words are theirs (#357), which decides what a caption in a scene shows. A
 * caption with no scene shows its own words whoever's they are, so for it
 * that is left out too, and only a change to what it shows counts (#372). A
 * scene named only by a slot or music-cue target is edited through its plan,
 * which stamps its provenance and may return it to `proposed`: its provenance
 * and status are left out here, and `checkScope` allows its status only to
 * stay or become `proposed`. Every other scene outside the targets is
 * compared whole.
 */
function outside(doc: Production, targets: readonly ScopeTarget[]) {
  const of = <K extends ScopeTarget["kind"]>(kind: K) => targets.filter((t): t is Extract<ScopeTarget, { kind: K }> => t.kind === kind);
  const scenes = new Set(of("scene").map((t) => t.sceneId));
  const claims = new Set(of("claim").map((t) => t.claimId));
  const sections = new Set(of("script-section").map((t) => t.sectionId));
  const lines = new Set(of("script-line").map((t) => t.lineId));
  const slots = new Set(of("asset-slot").map((t) => `${t.sceneId}\n${t.slotId}`));
  const cues = new Set(of("music-cue").map((t) => t.sceneId));
  const fields = new Set(of("package-field").map((t) => `${t.deliverableId}\n${t.field}`));

  /** A transition into a scene of the scope, or an effect on nothing but such scenes, is part of it (#615). */
  const shots = doc.timeline.picture ? shotsOf(doc) : [];
  // The scene its shot is in now, whatever scene the edit names.
  const sceneOf = (anchor: ClipAnchor) => {
    const shot = findShot(shots, anchor);
    return shot ? shot.clip.sceneId : anchor.sceneId;
  };
  const touches = (e: PictureEdit) => {
    const about = e.kind === "transition" ? ("scene" in e.into ? e.into.scene : sceneOf(e.into.clip)) : "clip" in e.over ? sceneOf(e.over.clip) : "scenes" in e.over && e.over.scenes.from === e.over.scenes.to ? e.over.scenes.from : undefined;
    return about !== undefined && scenes.has(about);
  };
  const inScope = (s: { sceneId?: string }) => s.sceneId !== undefined && scenes.has(s.sceneId);
  const scopeScenes = doc.storyboard?.scenes.filter((s) => scenes.has(s.id)) ?? [];
  const otherScenes = doc.storyboard?.scenes.filter((s) => !scenes.has(s.id)) ?? [];
  const usedOutside = new Set(otherScenes.flatMap((s) => s.scriptLineIds));
  const exclusive = new Set(scopeScenes.flatMap((s) => s.scriptLineIds).filter((id) => !usedOutside.has(id)));
  const starts = new Map<string, number>();

  // A slot or music cue is edited as part of its scene's plan, which returns the scene to `proposed` (spec 04 §3).
  const planTouched = new Set([...of("asset-slot").map((t) => t.sceneId), ...cues]);
  const sceneView = (scene: Scene) => {
    const view: Partial<Scene> = { ...scene };
    if (planTouched.has(scene.id)) {
      view.status = undefined;
      view.provenance = undefined;
    }
    if (cues.has(scene.id)) view.audio = { ...scene.audio, musicCue: undefined };
    view.slots = scene.slots.map((slot) => (slots.has(`${scene.id}\n${slot.id}`) ? { id: slot.id, targeted: true } : slot)) as Scene["slots"];
    return view;
  };

  const view = {
    ...doc,
    revision: undefined,
    updatedAt: undefined,
    media: undefined,
    research: doc.research && { ...doc.research, claims: doc.research.claims.filter((c) => !claims.has(c.id)) },
    storyboard: doc.storyboard && { ...doc.storyboard, structure: doc.storyboard.structure && { ...doc.storyboard.structure, graphics: undefined }, scenes: otherScenes.map(sceneView) },
    script: doc.script && {
      ...doc.script,
      sections: doc.script.sections
        .filter((s) => !sections.has(s.id))
        .map((s) => ({ ...s, lines: s.lines.filter((l) => !exclusive.has(l.id) && !lines.has(l.id)) })),
    },
    timeline: {
      ...doc.timeline,
      picture: (doc.timeline.picture ?? []).filter((e) => !touches(e)),
      tracks: doc.timeline.tracks.map((t) => ({
        ...t,
        clips: (t.clips as Clip[])
          .filter((c) => !inScope(c))
          .map((c) => {
            starts.set(c.id, c.start);
            return { ...c, start: undefined, provenance: undefined, theirs: (c.sceneId !== undefined && captionIsTheirs(c)) || undefined };
          })
          .sort((a, b) => (a.id < b.id ? -1 : 1)),
      })),
    },
    review: {
      comments: doc.review.comments.filter(
        (c) => !((c.target.kind === "scene" || c.target.kind === "scene-element") && scenes.has(c.target.sceneId))
      ),
    },
    deliverables: doc.deliverables.map((d) => (fields.has(`${d.id}\nlabel`) ? { ...d, label: undefined } : d)),
  };
  return { view: JSON.stringify(view), starts, planTouched };
}

/** Whether a piece of music goes on from one of its track that stays, or would run into it if it moved by `delta` (#559). Anything else moves with the film. */
function staysBeside(doc: Production, clipId: string, delta: number, stays: (clipId: string) => boolean): boolean {
  const clips = doc.timeline.tracks.filter((t) => t.kind === "audio" && t.role === "music").map((t) => t.clips as Clip[]).find((all) => all.some((c) => c.id === clipId)) ?? [];
  const clip = clips.find((c) => c.id === clipId);
  if (!clip || clip.sceneId !== undefined) return false;
  return clips.some((c) => c.start < clip.start && stays(c.id) && (c.start + c.duration === clip.start || c.start + c.duration > clip.start + delta));
}

export function checkScope(before: Production, after: Production, targets: readonly ScopeTarget[]): ChangeIssue[] {
  const issues: ChangeIssue[] = [];
  const a = outside(before, targets);
  const b = outside(after, targets);
  if (a.view !== b.view) {
    issues.push({ opIndex: null, path: "", code: "out_of_scope", message: "the change alters content outside the targets in its scope" });
  }

  // A slot or music-cue target grants no lifecycle authority over its scene: its status may only stay, or return to `proposed`.
  for (const sceneId of a.planTouched) {
    const was = before.storyboard?.scenes.find((s) => s.id === sceneId)?.status;
    const now = after.storyboard?.scenes.find((s) => s.id === sceneId)?.status;
    if (was !== undefined && now !== undefined && now !== was && now !== "proposed") {
      issues.push({ opIndex: null, path: "storyboard", code: "out_of_scope", message: `a slot or music-cue target cannot move its scene to ${now}` });
    }
  }

  // A single ripple: sorted by their original start, unchanged clips come first, then clips that all moved by one delta.
  const moved = [...a.starts.entries()]
    .filter(([id]) => b.starts.has(id))
    .sort((x, y) => x[1] - y[1])
    .map(([id, start]) => ({ id, d: b.starts.get(id)! - start }));
  let delta = 0;
  for (const { id, d } of moved) {
    if (d === delta || (d === 0 && staysBeside(before, id, delta, (other) => a.starts.has(other) && a.starts.get(other) === b.starts.get(other)))) continue;
    if (delta === 0 && d !== 0) {
      delta = d;
      continue;
    }
    issues.push({ opIndex: null, path: "timeline", code: "out_of_scope", message: "clips outside the scope moved by more than one uniform ripple" });
    break;
  }

  const afterMedia = new Map(after.media.map((m) => [m.mediaId, JSON.stringify(m)]));
  before.media.forEach((m, i) => {
    if (afterMedia.get(m.mediaId) !== JSON.stringify(m)) {
      issues.push({ opIndex: null, path: `media[${i}]`, code: "out_of_scope", message: "a scoped change may add media but not change or remove it" });
    }
  });
  return issues;
}
