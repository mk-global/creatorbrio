/**
 * Operation appliers. Each one edits a private draft copy of the production;
 * the engine discards the draft if any operation fails or the result is not
 * admitted, so an applier may fail half-way without consequence.
 *
 * Appliers resolve their targets and refuse what cannot be done (a missing
 * scene, a split outside a clip, a locked scene). Whether the result is a
 * valid production is decided once, by `admitProduction()`, not here.
 */

import type {
  AudioClip,
  AutomaticAdvance,
  Claim,
  Clip,
  Keyframe,
  Production,
  Provenance,
  Rect,
  Scene,
  SceneStatus,
  ScriptLine,
  ScriptSection,
  StillClip,
  Track,
  VideoClip,
} from "@/types/production";
import type { PictureEdit } from "@/types/picture";
import { editsOn, followSplit, followTrim } from "@/lib/video/picture/follow";
import { isPlainObject } from "../primitives";
import { canonicalJson } from "./realization";
import { splitFraming, stretchFraming } from "../framing";
import { framesToSourceSpanUs } from "../time";
import { captionTexts } from "../caption-source";
import { claimBasis, sameClaimContent } from "../claims";
import type { Actor, AdvanceRequest, ChangeIssueCode, ChangeSet, ProductionOp } from "./types";

export class OpFailure extends Error {
  constructor(
    readonly code: ChangeIssueCode,
    readonly path: string,
    message: string
  ) {
    super(message);
  }
}

const fail = (code: ChangeIssueCode, path: string, message: string): never => {
  throw new OpFailure(code, path, message);
};

/**
 * The transitions and effects a person made that a new list would change or take away (#615): one of theirs stays only
 * exactly as it was, whoever the list says it is by. Automatic production may do neither.
 * `setPictureEdits` stamps each edit it makes or changes with the change set's actor, so what automatic production's
 * director put there is `system`, not theirs, and stays its own to take away.
 */
export function personsEditsLost(stored: readonly PictureEdit[], next: readonly PictureEdit[]): PictureEdit[] {
  return stored.filter((was) => was.by !== "system" && !next.some((edit) => isPlainObject(edit) && edit.id === was.id && canonicalJson({ ...edit, by: was.by }) === canonicalJson(was)));
}

/** Scene lifecycle (spec 04 §3). Editing a scene's plan returns it to `proposed`. */
export const SCENE_TRANSITIONS: Record<SceneStatus, readonly SceneStatus[]> = {
  proposed: ["approved", "changes_requested", "rejected"],
  changes_requested: ["proposed"],
  rejected: [],
  approved: ["producing"],
  producing: ["realized", "blocked"],
  blocked: ["producing"],
  realized: ["final", "changes_requested"],
  final: ["changes_requested", "locked"],
  locked: [],
};

/**
 * Autopilot scene transitions (#281, under #278): production-service moves a
 * scene through production under a recorded policy, never through the
 * person-only `approved`. A scene whose realization is diverged (hand-edited)
 * never moves to `producing`, from any status, so a hand-edited realization is
 * never regenerated over.
 */
export const AUTOPILOT_TRANSITIONS: Partial<Record<SceneStatus, readonly SceneStatus[]>> = {
  proposed: ["producing"],
  producing: ["realized", "blocked"],
  realized: ["producing"],
  blocked: ["producing"],
};

export interface ApplyState {
  draft: Production;
  changeSet: ChangeSet;
  /** The revision the draft will have once admitted. */
  revision: number;
  /** Scenes whose realization this change set recorded; the engine stamps their fingerprints. */
  realized?: Set<string>;
  /** Clips of a person's that an agent took out, to be laid again in the same change set. */
  taken?: Map<string, Clip>;
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * Whether moving a clip makes it the mover's. Automatic production takes only its own, and an agent (#622) never a
 * person's: making room for other work is not making the clip.
 */
const takesOver = (state: ApplyState, clip: Clip): boolean => {
  const { by } = state.changeSet;
  return by === "user" || (by === "agent" ? clip.provenance.by !== "user" : clip.provenance.by === "system");
};

function stamp(state: ApplyState): Provenance {
  return { by: state.changeSet.by, changeSetId: state.changeSet.id };
}

const commenter = (by: Actor): "user" | "agent" => (by === "agent" ? "agent" : "user");

/** The stored advance: what the change set states, plus its run and time. The engine has checked the actor and run. */
function advanceRecord(state: ApplyState, advance: AdvanceRequest): AutomaticAdvance {
  return { policy: advance.policy, runId: state.changeSet.runId!, at: state.changeSet.at, evidence: [...advance.evidence] };
}

// ---------------------------------------------------------------------------
// Finders

function findClip(doc: Production, clipId: string, path: string) {
  for (const track of doc.timeline.tracks) {
    const index = (track.clips as Clip[]).findIndex((c) => c.id === clipId);
    if (index >= 0) return { track, index, clip: (track.clips as Clip[])[index] };
  }
  return fail("not_found", path, "no clip with this id");
}

function findTrack(doc: Production, trackId: string, path: string): Track {
  return doc.timeline.tracks.find((t) => t.id === trackId) ?? fail("not_found", path, "no track with this id");
}

function storyboard(doc: Production, path: string) {
  return doc.storyboard ?? fail("not_found", path, "this production has no storyboard yet");
}

function findScene(doc: Production, sceneId: string, path: string): Scene {
  return storyboard(doc, path).scenes.find((s) => s.id === sceneId) ?? fail("not_found", path, "no scene with this id");
}

function script(doc: Production, path: string) {
  return doc.script ?? fail("not_found", path, "this production has no script yet");
}

function findLine(doc: Production, lineId: string, path: string): { section: ScriptSection; index: number; line: ScriptLine } {
  for (const section of script(doc, path).sections) {
    const index = section.lines.findIndex((l) => l.id === lineId);
    if (index >= 0) return { section, index, line: section.lines[index] };
  }
  return fail("not_found", path, "no script line with this id");
}

/** Index to insert after an item with `afterId`, or at the start for null. */
function insertionIndex<T extends { id: string }>(items: T[], afterId: string | null, path: string): number {
  if (afterId === null) return 0;
  const index = items.findIndex((i) => i.id === afterId);
  if (index < 0) fail("not_found", path, "no item with this id to insert after");
  return index + 1;
}

/** Keeps a track's clips in timeline order, so stored order is deterministic. */
function sortClips(track: Track): void {
  (track.clips as Clip[]).sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
}

function rebaseKeyframes<T>(frames: Keyframe<T>[] | undefined, offset: number, duration: number): Keyframe<T>[] | undefined {
  if (!frames) return undefined;
  return frames.filter((k) => k.frame - offset >= 0 && k.frame - offset <= duration).map((k) => ({ ...k, frame: k.frame - offset }));
}

/** Clamps fades and transitions after a clip's length changes, so a trim never invents an invalid clip. */
function fitToDuration(clip: Clip): void {
  const d = clip.duration;
  const fit = (holder: { fadeInFrames?: number; fadeOutFrames?: number }) => {
    if (holder.fadeInFrames !== undefined) holder.fadeInFrames = Math.min(holder.fadeInFrames, d);
    if (holder.fadeOutFrames !== undefined) holder.fadeOutFrames = Math.min(holder.fadeOutFrames, d - (holder.fadeInFrames ?? 0));
  };
  if (clip.kind === "audio") fit(clip);
  if (clip.kind === "video" && clip.audio) fit(clip.audio);
  if (clip.kind !== "audio" && clip.transitionIn) clip.transitionIn.durationFrames = Math.min(clip.transitionIn.durationFrames, d);
}

function rebaseClipKeyframes(clip: Clip, offset: number): void {
  if (clip.kind === "video") {
    const framing = rebaseKeyframes<Rect>(clip.framing, offset, clip.duration);
    if (framing) clip.framing = framing;
  }
  if (clip.kind === "audio") clip.gainDb = rebaseKeyframes(clip.gainDb, offset, clip.duration) ?? [];
  if (clip.kind === "video" && clip.audio) clip.audio.gainDb = rebaseKeyframes(clip.audio.gainDb, offset, clip.duration) ?? [];
}

// ---------------------------------------------------------------------------
// Appliers

export function applyOp(state: ApplyState, op: ProductionOp, path: string): void {
  const doc = state.draft;
  switch (op.op) {
    case "renameProduction":
      doc.name = op.name;
      return;
    case "setStage":
      doc.stage = op.stage;
      if (op.advance) doc.stageAdvance = advanceRecord(state, op.advance);
      else delete doc.stageAdvance;
      return;
    case "updateBrief": {
      const brief = doc.brief as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(op.patch)) {
        if (value === null) delete brief[key];
        else brief[key] = copy(value);
      }
      doc.brief.updatedAt = state.changeSet.at;
      return;
    }
    case "addMedia":
      if (doc.media.some((m) => m.mediaId === op.media.mediaId)) fail("invalid_op", path, "this media is already listed");
      doc.media.push(copy(op.media));
      return;
    case "relabelMedia": {
      const media = doc.media.find((m) => m.mediaId === op.mediaId) ?? fail("not_found", path, "no media with this id");
      media.label = op.label;
      return;
    }
    case "removeMedia": {
      const index = doc.media.findIndex((m) => m.mediaId === op.mediaId);
      if (index < 0) fail("not_found", path, "no media with this id");
      doc.media.splice(index, 1);
      return;
    }
    case "setVoice":
      doc.voice = copy(op.voice);
      return;
    case "addSource":
      doc.research ??= { questions: [], sources: [], claims: [], status: "draft" };
      doc.research.sources.push(copy(op.source));
      return;
    case "upsertClaim": {
      const research = doc.research ?? fail("not_found", path, "this production has no research dossier yet");
      const index = research.claims.findIndex((c) => c.id === op.claim.id);
      const next: Claim = copy(op.claim);
      if (index >= 0) {
        // A verification describes the content it judged: it stays only while that content is unchanged (#342).
        const kept = research.claims[index].verification;
        if (kept && sameClaimContent(research.claims[index], next)) next.verification = kept;
        research.claims[index] = next;
      } else research.claims.push(next);
      return;
    }
    case "setClaimVerification": {
      const claim = doc.research?.claims.find((c) => c.id === op.claimId) ?? fail("not_found", `${path}.claimId`, "no claim with this id");
      if (op.verification === null) {
        delete claim.verification;
        return;
      }
      // Only a verdict on the claim as it is now may be recorded.
      if (op.verification.basis !== claimBasis(doc, claim)) {
        fail("invalid_op", `${path}.verification.basis`, "this verification was made for other content than the claim holds now");
      }
      claim.verification = copy(op.verification);
      return;
    }
    case "initScript":
      if (doc.script) fail("invalid_op", path, "this production already has a script");
      doc.script = { origin: op.origin, hookOptions: [], selectedHookId: null, sections: [], status: "draft" };
      return;
    case "setHookOptions": {
      const s = script(doc, path);
      s.hookOptions = copy(op.options);
      if (s.selectedHookId !== null && !s.hookOptions.some((h) => h.id === s.selectedHookId)) s.selectedHookId = null;
      return;
    }
    case "selectHook":
      script(doc, path).selectedHookId = op.hookId;
      return;
    case "addScriptSection": {
      const s = script(doc, path);
      s.sections.splice(insertionIndex(s.sections, op.afterSectionId, `${path}.afterSectionId`), 0, copy(op.section));
      return;
    }
    case "insertScriptLine": {
      const section = script(doc, path).sections.find((x) => x.id === op.sectionId) ?? fail("not_found", `${path}.sectionId`, "no script section with this id");
      section.lines.splice(insertionIndex(section.lines, op.afterLineId, `${path}.afterLineId`), 0, copy(op.line));
      return;
    }
    case "editScriptLine": {
      const { line } = findLine(doc, op.lineId, `${path}.lineId`);
      if (op.text !== undefined) line.text = op.text;
      if (op.claimIds !== undefined) line.claimIds = [...op.claimIds];
      if (op.delivery === null) delete line.delivery;
      else if (op.delivery !== undefined) line.delivery = copy(op.delivery);
      if (op.estimatedMs === null) delete line.estimatedMs;
      else if (op.estimatedMs !== undefined) line.estimatedMs = op.estimatedMs;
      return;
    }
    case "removeScriptLine": {
      const { section, index } = findLine(doc, op.lineId, `${path}.lineId`);
      section.lines.splice(index, 1);
      return;
    }
    case "setScriptChapters": {
      const s = script(doc, path);
      if (op.chapters.length === 0) delete s.chapters;
      else s.chapters = copy(op.chapters);
      return;
    }
    case "setScriptStatus":
      script(doc, path).status = op.status;
      return;
    case "initStoryboard":
      if (doc.storyboard) fail("invalid_op", path, "this production already has a storyboard");
      doc.storyboard = { id: op.storyboardId, scenes: [], structure: null, status: "draft" };
      return;
    case "addScene": {
      const board = storyboard(doc, path);
      const scene: Scene = { ...copy(op.scene), status: "proposed", approvals: [], comments: [], provenance: stamp(state) };
      board.scenes.splice(insertionIndex(board.scenes, op.afterSceneId, `${path}.afterSceneId`), 0, scene);
      return;
    }
    case "editScene": {
      const scene = findScene(doc, op.sceneId, `${path}.sceneId`);
      if (scene.status === "locked" || scene.status === "rejected") fail("forbidden", `${path}.sceneId`, `a ${scene.status} scene cannot be edited`);
      const target = scene as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(op.patch)) {
        if (value === null) delete target[key];
        else target[key] = copy(value);
      }
      // Editing the plan withdraws any approval of it (spec 04 §3), and any automatic advance.
      scene.status = "proposed";
      delete scene.advance;
      scene.provenance = stamp(state);
      return;
    }
    case "removeScene": {
      const board = storyboard(doc, path);
      const index = board.scenes.findIndex((s) => s.id === op.sceneId);
      if (index < 0) fail("not_found", `${path}.sceneId`, "no scene with this id");
      if (board.scenes[index].status === "locked") fail("forbidden", `${path}.sceneId`, "a locked scene cannot be removed");
      board.scenes.splice(index, 1);
      return;
    }
    case "reorderScenes": {
      const board = storyboard(doc, path);
      const current = board.scenes.map((s) => s.id);
      if (op.sceneIds.length !== current.length || [...op.sceneIds].sort().join("\n") !== [...current].sort().join("\n")) {
        fail("invalid_op", `${path}.sceneIds`, "the new order must list every scene exactly once");
      }
      const byId = new Map(board.scenes.map((s) => [s.id, s]));
      board.scenes = op.sceneIds.map((id) => byId.get(id)!);
      return;
    }
    case "setSceneStatus": {
      const scene = findScene(doc, op.sceneId, `${path}.sceneId`);
      if (op.advance) {
        if (!(AUTOPILOT_TRANSITIONS[scene.status] ?? []).includes(op.status)) {
          fail("invalid_transition", `${path}.status`, `automatic production cannot move a ${scene.status} scene to ${op.status}`);
        }
        // Whatever the scene's status: after a hand edit and a plan edit the scene is `proposed` with a diverged realization.
        if (op.status === "producing" && scene.realization?.diverged) {
          fail("forbidden", `${path}.status`, "this scene's realization was edited by hand; automatic production never regenerates over it");
        }
        scene.status = op.status;
        scene.advance = advanceRecord(state, op.advance);
        return;
      }
      if (!SCENE_TRANSITIONS[scene.status].includes(op.status)) {
        fail("invalid_transition", `${path}.status`, `a ${scene.status} scene cannot become ${op.status}`);
      }
      scene.status = op.status;
      delete scene.advance;
      if (op.status === "approved" || op.status === "final") {
        scene.approvals.push({ by: "user", at: state.changeSet.at, revision: state.revision, scope: op.status === "approved" ? "plan" : "realization" });
      }
      return;
    }
    case "setSceneRealization": {
      const scene = findScene(doc, op.sceneId, `${path}.sceneId`);
      if (op.realization === null) delete scene.realization;
      else {
        // The fingerprint is stamped from the scene's clips once every operation has applied (engine.ts).
        const { clipIds, take } = op.realization;
        scene.realization = { clipIds: [...clipIds], materializedAtRevision: state.revision, fingerprint: "", diverged: false, ...(take ? { take: copy(take) } : {}) };
        (state.realized ??= new Set()).add(scene.id);
      }
      return;
    }
    case "selectSlotAsset": {
      const scene = findScene(doc, op.sceneId, `${path}.sceneId`);
      const slot = scene.slots.find((s) => s.id === op.slotId) ?? fail("not_found", `${path}.slotId`, "no slot with this id in the scene");
      slot.selectedAssetId = op.assetId;
      scene.provenance = stamp(state);
      return;
    }
    case "setStoryStructure":
      storyboard(doc, path).structure = copy(op.structure);
      return;
    case "addTrack": {
      if (op.index > doc.timeline.tracks.length) fail("invalid_op", `${path}.index`, "past the end of the track list");
      const track = copy(op.track);
      if (!Array.isArray(track.clips) || track.clips.length > 0) fail("invalid_op", `${path}.track.clips`, "add a track empty, then insert its clips");
      doc.timeline.tracks.splice(op.index, 0, track);
      return;
    }
    case "removeTrack": {
      const track = findTrack(doc, op.trackId, `${path}.trackId`);
      if (track.clips.length > 0) fail("invalid_op", `${path}.trackId`, "remove or move a track's clips before removing the track");
      doc.timeline.tracks.splice(doc.timeline.tracks.indexOf(track), 1);
      return;
    }
    case "insertClip": {
      const track = findTrack(doc, op.trackId, `${path}.trackId`);
      const was = op.theirs ? state.taken?.get(op.clip.id) : undefined;
      if (op.theirs) {
        const same = was && was.kind === op.clip.kind && was.sceneId === op.clip.sceneId && (was.kind !== "graphics" || op.clip.kind !== "graphics" || was.capability.id === op.clip.capability.id);
        if (!same) fail("forbidden", `${path}.theirs`, "only a clip of the person's that this change set took out can be laid again as theirs");
        state.taken!.delete(op.clip.id);
      }
      (track.clips as Clip[]).push({ ...copy(op.clip), provenance: was ? { ...was.provenance } : stamp(state) } as Clip);
      sortClips(track);
      return;
    }
    case "removeClip": {
      const { track, index, clip } = findClip(doc, op.clipId, `${path}.clipId`);
      (track.clips as Clip[]).splice(index, 1);
      if (state.changeSet.by === "agent" && clip.provenance.by === "user") (state.taken ??= new Map()).set(clip.id, clip);
      if (op.ripple) {
        const end = clip.start + clip.duration;
        for (const other of track.clips as Clip[]) {
          if (other.start < end) continue;
          other.start -= clip.duration;
          // A clip a ripple moves is stamped as a move stamps it, so what follows a moved clip (a take's captions) follows it too (#366).
          if (takesOver(state, other)) other.provenance = stamp(state);
        }
      }
      return;
    }
    case "moveClip": {
      const found = findClip(doc, op.clipId, `${path}.clipId`);
      const clip = found.clip;
      clip.start = op.start;
      // Automatic production moves whole scenes to keep them contiguous; that never makes a person's or an agent's clip its own (#345).
      if (takesOver(state, clip)) clip.provenance = stamp(state);
      if (op.trackId !== undefined && op.trackId !== found.track.id) {
        const target = findTrack(doc, op.trackId, `${path}.trackId`);
        (found.track.clips as Clip[]).splice(found.index, 1);
        (target.clips as Clip[]).push(clip);
        sortClips(target);
      } else {
        sortClips(found.track);
      }
      return;
    }
    case "trimClip":
      trim(state, op, path);
      return;
    case "splitClip":
      split(state, op, path);
      return;
    case "setClipKeyframes": {
      const { clip } = findClip(doc, op.clipId, `${path}.clipId`);
      if (op.property === "framing") {
        if (clip.kind !== "video" && clip.kind !== "still") fail("invalid_op", `${path}.property`, "only video and still clips have framing");
        (clip as VideoClip | StillClip).framing = copy(op.keyframes as Keyframe<Rect>[]);
      } else if (clip.kind === "audio") {
        clip.gainDb = copy(op.keyframes as Keyframe<number>[]);
      } else if (clip.kind === "video") {
        clip.audio = { ...(clip.audio ?? {}), gainDb: copy(op.keyframes as Keyframe<number>[]) };
      } else {
        fail("invalid_op", `${path}.property`, "only audio and video clips have gain");
      }
      clip.provenance = stamp(state);
      return;
    }
    case "setClipFades": {
      const { clip } = findClip(doc, op.clipId, `${path}.clipId`);
      const holder: { fadeInFrames?: number; fadeOutFrames?: number } =
        clip.kind === "audio" ? clip : clip.kind === "video" ? (clip.audio ??= { gainDb: [] }) : fail("invalid_op", `${path}.clipId`, "only audio and video clips have fades");
      if (op.fadeInFrames === 0) delete holder.fadeInFrames;
      else holder.fadeInFrames = op.fadeInFrames;
      if (op.fadeOutFrames === 0) delete holder.fadeOutFrames;
      else holder.fadeOutFrames = op.fadeOutFrames;
      clip.provenance = stamp(state);
      return;
    }
    case "setClipTransition": {
      const { clip } = findClip(doc, op.clipId, `${path}.clipId`);
      if (clip.kind === "audio") fail("invalid_op", `${path}.clipId`, "audio clips use fades, not transitions");
      const visual = clip as Exclude<Clip, AudioClip>;
      if (op.transition === null) delete visual.transitionIn;
      else visual.transitionIn = copy(op.transition);
      clip.provenance = stamp(state);
      return;
    }
    case "setGraphicParams": {
      const { clip } = findClip(doc, op.clipId, `${path}.clipId`);
      if (clip.kind !== "graphics") fail("invalid_op", `${path}.clipId`, "only graphics clips have capability parameters");
      if (clip.kind === "graphics") clip.capability.params = copy(op.params);
      clip.provenance = stamp(state);
      return;
    }
    case "setClipScene": {
      const { clip } = findClip(doc, op.clipId, `${path}.clipId`);
      if (op.sceneId === null) delete clip.sceneId;
      else clip.sceneId = op.sceneId;
      clip.provenance = stamp(state);
      return;
    }
    case "keepCaptionWords": {
      // Whose words a caption holds is its stamp: this one is the person's from now on, with the words it has.
      const { clip } = findClip(doc, op.clipId, `${path}.clipId`);
      if (clip.kind !== "graphics" || captionTexts(clip) === null) fail("invalid_op", `${path}.clipId`, "only a captions clip holds words to keep");
      // What a locked scene's caption shows never changes, and keeping its words would show them instead of the script.
      if (doc.storyboard?.scenes.find((s) => s.id === clip.sceneId)?.status === "locked") fail("forbidden", `${path}.clipId`, "a locked scene's caption cannot change");
      clip.provenance = stamp(state);
      return;
    }
    case "setPictureEdits": {
      const stored = new Map((doc.timeline.picture ?? []).map((e) => [e.id, e]));
      const { by } = state.changeSet;
      const edits = op.edits.map((edit) => {
        const was = isPlainObject(edit) ? stored.get(edit.id) : undefined;
        return was && canonicalJson({ ...edit, by: was.by }) === canonicalJson(was) ? was : { ...copy(edit), by };
      });
      if (by === "system" && personsEditsLost([...stored.values()], op.edits).length > 0) fail("forbidden", `${path}.edits`, "automatic production does not change a transition or effect that is a person's");
      if (edits.length > 0) doc.timeline.picture = edits;
      else delete doc.timeline.picture;
      return;
    }
    case "addMarker":
      doc.timeline.markers.push({ ...copy(op.marker), by: commenter(state.changeSet.by) });
      return;
    case "removeMarker": {
      const index = doc.timeline.markers.findIndex((m) => m.id === op.markerId);
      if (index < 0) fail("not_found", `${path}.markerId`, "no marker with this id");
      doc.timeline.markers.splice(index, 1);
      return;
    }
    case "addComment": {
      const comment = { ...copy(op.comment), by: commenter(state.changeSet.by), at: state.changeSet.at, revision: state.revision };
      doc.review.comments.push(comment);
      const target = comment.target;
      if ((target.kind === "scene" || target.kind === "scene-element") && doc.storyboard) {
        doc.storyboard.scenes.find((s) => s.id === target.sceneId)?.comments.push(comment.id);
      }
      return;
    }
    case "resolveComment": {
      const comment = doc.review.comments.find((c) => c.id === op.commentId) ?? fail("not_found", `${path}.commentId`, "no comment with this id");
      if (comment.resolution) fail("invalid_op", `${path}.commentId`, "this comment is already resolved");
      comment.resolution = {
        by: commenter(state.changeSet.by),
        at: state.changeSet.at,
        changeSetId: state.changeSet.id,
        ...(op.note !== undefined ? { note: op.note } : {}),
      };
      return;
    }
  }
}

/** Trims one edge of a clip to a timeline frame, moving its source point by the same span. */
function trim(state: ApplyState, op: Extract<ProductionOp, { op: "trimClip" }>, path: string): void {
  const { track, clip } = findClip(state.draft, op.clipId, `${path}.clipId`);
  const fps = state.draft.format.fps;
  const end = clip.start + clip.duration;
  const before = clip.duration;
  const treated = editsOn(state.draft, clip.id);
  const speed = clip.kind === "video" || clip.kind === "audio" ? clip.speed ?? 1 : 1;
  if (op.edge === "in") {
    if (op.toFrame >= end) fail("invalid_op", `${path}.toFrame`, "the new start must be before the clip's end");
    const delta = op.toFrame - clip.start;
    if (clip.kind === "video" || clip.kind === "audio") {
      const inUs = clip.source.inUs + framesToSourceSpanUs(delta, fps, speed);
      if (inUs < 0) fail("invalid_op", `${path}.toFrame`, "the trim reaches before the start of the source");
      clip.source.inUs = inUs;
    }
    clip.start = op.toFrame;
    clip.duration -= delta;
    rebaseClipKeyframes(clip, delta);
  } else {
    if (op.toFrame <= clip.start) fail("invalid_op", `${path}.toFrame`, "the new end must be after the clip's start");
    clip.duration = op.toFrame - clip.start;
    if (clip.kind === "video" || clip.kind === "audio") {
      clip.source.outUs = clip.source.inUs + framesToSourceSpanUs(clip.duration, fps, speed);
    }
    rebaseClipKeyframes(clip, 0);
  }
  // A still has no source time to lose: its motion plays over whatever length it is given (#513).
  if (clip.kind === "still" && clip.framing) clip.framing = stretchFraming(clip.framing, before, clip.duration);
  if (clip.kind === "video" || clip.kind === "still") followTrim(state.draft, treated, clip, op.edge === "in" ? before - clip.duration : 0);
  fitToDuration(clip);
  clip.provenance = stamp(state);
  sortClips(track);
}

/** Splits a clip at a timeline frame into two clips that together cover the same source. */
function split(state: ApplyState, op: Extract<ProductionOp, { op: "splitClip" }>, path: string): void {
  const { track, clip } = findClip(state.draft, op.clipId, `${path}.clipId`);
  const end = clip.start + clip.duration;
  if (op.atFrame <= clip.start || op.atFrame >= end) fail("invalid_op", `${path}.atFrame`, "the split must fall strictly inside the clip");
  const left = clip;
  const right = copy(clip) as Clip;
  const leftDuration = op.atFrame - clip.start;
  const treated = editsOn(state.draft, clip.id);

  right.id = op.newClipId;
  right.start = op.atFrame;
  right.duration = end - op.atFrame;
  left.duration = leftDuration;

  if ((left.kind === "video" || left.kind === "audio") && (right.kind === "video" || right.kind === "audio")) {
    const splitUs = left.source.inUs + framesToSourceSpanUs(leftDuration, state.draft.format.fps, left.speed ?? 1);
    left.source.outUs = splitUs;
    right.source.inUs = splitUs;
  }
  // The left part keeps the entrance, the right part the exit.
  if (right.kind !== "audio") delete right.transitionIn;
  if (left.kind === "audio") delete left.fadeOutFrames;
  if (right.kind === "audio") delete right.fadeInFrames;
  if (left.kind === "video" && left.audio) delete left.audio.fadeOutFrames;
  if (right.kind === "video" && right.audio) delete right.audio.fadeInFrames;
  if ((right.kind === "video" || right.kind === "still") && right.effects) {
    right.effects = right.effects.map((e, k) => ({ ...e, id: `${op.newClipId}-fx${k}` }));
  }

  rebaseClipKeyframes(left, 0);
  rebaseClipKeyframes(right, leftDuration);
  if (left.kind === "still" && right.kind === "still" && left.framing) {
    const halves = splitFraming(left.framing, leftDuration);
    left.framing = halves.left;
    right.framing = halves.right;
  }
  fitToDuration(left);
  fitToDuration(right);
  if ((left.kind === "video" || left.kind === "still") && (right.kind === "video" || right.kind === "still")) followSplit(state.draft, treated, left, right);
  left.provenance = stamp(state);
  right.provenance = stamp(state);
  (track.clips as Clip[]).push(right);
  sortClips(track);
}
