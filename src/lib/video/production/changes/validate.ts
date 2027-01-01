/**
 * Strict checks on an untrusted change set before anything is applied.
 *
 * Each operation's own parameters (ids, enumerations, frame numbers) are
 * checked here against a fixed table, and unknown operations and fields are
 * refused. Whole entities an operation carries (a clip, a scene, a script
 * line) are checked in full by `admitProduction()` once applied; here they
 * only have to be objects and must not carry fields the engine owns.
 */

import { PRODUCTION_STAGES, SCENE_STATUSES } from "@/types/production";
import {
  array,
  at,
  bool,
  has,
  id,
  int,
  isPlainObject,
  Issues,
  jsonValue,
  oneOf,
  sha256,
  shape,
  text,
  timestamp,
  type Rec,
} from "../primitives";
import { LIMITS } from "../limits";
import { checkAudioEntry, checkLineEntry, checkNarrationDirectionEntry, checkSectionEntry, checkVoiceEntry } from "../shape-narration";
import { ADVANCE_POLICY_PATTERN, checkLaidTake, MAX_ADVANCE_EVIDENCE } from "../shape-storyboard";
import { pattern } from "../primitives";
import { checkTarget, MAX_SCOPE_TARGETS } from "./targets";
import type { ChangeIssue, ChangeIssueCode, ChangeSet, OpName } from "./types";

/** The most operations one change set may carry: a scene that changes length moves every clip after it in the same change set, and a video of half an hour has well over a thousand. */
export const MAX_OPS_PER_CHANGE_SET = 5_000;

type Check = (issues: Issues, value: unknown, path: string) => void;

const MAX = Number.MAX_SAFE_INTEGER;
const idC: Check = (i, v, p) => void id(i, v, p);
const idOrNull: Check = (i, v, p) => void (v === null || id(i, v, p));
const mediaIdC: Check = (i, v, p) => void sha256(i, v, p);
const mediaOrNull: Check = (i, v, p) => void (v === null || sha256(i, v, p));
const frameC: Check = (i, v, p) => void int(i, v, p, 0, MAX);
const boolC: Check = (i, v, p) => void bool(i, v, p);
const jsonC: Check = (i, v, p) => void jsonValue(i, v, p);
const textC = (max: number): Check => (i, v, p) => void text(i, v, p, max);
const enumC = (allowed: readonly string[]): Check => (i, v, p) => void oneOf(i, v, p, allowed);
const idList: Check = (i, v, p) => array(i, v, p, LIMITS.count.scenes)?.forEach((x, k) => id(i, x, at(p, k)));
const objectC: Check = (i, v, p) => {
  if (!isPlainObject(v)) i.add(p, "not_object", "expected an object");
};
const objectOrNull: Check = (i, v, p) => void (v === null || objectC(i, v, p));
const arrayC: Check = (i, v, p) => void array(i, v, p, LIMITS.count.keyframes);

/** An entity the operation creates: an object that must not carry the fields the engine sets. */
const entity = (serverOwned: readonly string[]): Check => (i, v, p) => {
  if (!isPlainObject(v)) return void i.add(p, "not_object", "expected an object");
  for (const key of serverOwned) {
    if (Object.prototype.hasOwnProperty.call(v, key)) i.add(at(p, key), "unknown_field", `"${key}" is set by the engine, not by an operation`);
  }
};

/** An automatic advance's policy and evidence; the engine adds the run and time. */
const advanceC: Check = (i, v, p) => {
  const a = shape(i, v, p, ["policy", "evidence"]);
  if (!a) return;
  pattern(i, a.policy, at(p, "policy"), ADVANCE_POLICY_PATTERN, "a policy name such as autopilot.realize@1");
  array(i, a.evidence, at(p, "evidence"), MAX_ADVANCE_EVIDENCE)?.forEach((e, k) => sha256(i, e, at(at(p, "evidence"), k)));
};

/** A realization as an operation states it: its clips and how it laid its take; the engine sets the rest. */
const realizationC: Check = (i, v, p) => {
  if (v === null) return;
  const r = shape(i, v, p, ["clipIds"], ["take"]);
  if (!r) return;
  array(i, r.clipIds, at(p, "clipIds"), LIMITS.count.realizationClips)?.forEach((x, k) => id(i, x, at(at(p, "clipIds"), k)));
  if (has(r, "take")) checkLaidTake(i, r.take, at(p, "take"));
};

/** A patch: only the listed fields may appear. Their values are validated once applied. */
const patch = (allowed: readonly string[]): Check => (i, v, p) => void shape(i, v, p, [], allowed);

const BRIEF_PATCH_FIELDS = [
  "objective",
  "audience",
  "centralMessage",
  "desiredResponse",
  "brandContext",
  "callToAction",
  "constraints",
  "visualDecisions",
  "mustInclude",
  "mustAvoid",
  "tone",
  "targetDurationMs",
] as const;

export const SCENE_PATCH_FIELDS = [
  "title",
  "purpose",
  "scriptLineIds",
  "durationTargetMs",
  "visual",
  "audio",
  "captions",
  "transitionIn",
  "cut",
  "slots",
] as const;

const SCENE_OWNED = ["provenance", "status", "approvals", "comments", "realization", "advance"];

/**
 * The operations that bring a narration direction in (a voice, a script line's
 * delivery, a scene's voice direction) hold its pronunciations to the entry
 * rule (#342). Admission of the result keeps the looser stored rule, so a
 * document written before it, and any edit that leaves its pronunciations
 * alone, still goes through.
 */
const voiceC: Check = (i, v, p) => {
  objectOrNull(i, v, p);
  checkVoiceEntry(i, v, p);
};
const deliveryC: Check = (i, v, p) => {
  objectOrNull(i, v, p);
  checkNarrationDirectionEntry(i, v, p);
};
/** A script line's authorship stamp is the engine's (#380): an operation never supplies it. */
const LINE_OWNED = ["author"];
const sectionC: Check = (i, v, p) => {
  objectC(i, v, p);
  checkSectionEntry(i, v, p);
  if (isPlainObject(v) && Array.isArray(v.lines)) v.lines.forEach((line, n) => isPlainObject(line) && entity(LINE_OWNED)(i, line, at(at(p, "lines"), n)));
};
const lineC: Check = (i, v, p) => {
  objectC(i, v, p);
  checkLineEntry(i, v, p);
  if (isPlainObject(v)) entity(LINE_OWNED)(i, v, p);
};
const newSceneC: Check = (i, v, p) => {
  entity(SCENE_OWNED)(i, v, p);
  if (isPlainObject(v)) checkAudioEntry(i, v.audio, at(p, "audio"));
};
const scenePatchC: Check = (i, v, p) => {
  patch(SCENE_PATCH_FIELDS)(i, v, p);
  if (isPlainObject(v)) checkAudioEntry(i, v.audio, at(p, "audio"));
};

/** Parameters of every operation: required and optional fields with their checks. */
const OPS: Record<OpName, { required: Record<string, Check>; optional?: Record<string, Check> }> = {
  renameProduction: { required: { name: textC(LIMITS.text.name) } },
  setStage: { required: { stage: enumC(PRODUCTION_STAGES) }, optional: { advance: advanceC } },
  updateBrief: { required: { patch: patch(BRIEF_PATCH_FIELDS) } },
  addMedia: { required: { media: objectC } },
  relabelMedia: { required: { mediaId: mediaIdC, label: textC(LIMITS.text.label) } },
  removeMedia: { required: { mediaId: mediaIdC } },
  setVoice: { required: { voice: voiceC } },
  addSource: { required: { source: objectC } },
  // A claim's verification is the engine's to keep or clear, and only setClaimVerification records one.
  upsertClaim: { required: { claim: entity(["verification"]) } },
  setClaimVerification: { required: { claimId: idC, verification: objectOrNull } },
  initScript: { required: { origin: enumC(["written", "generated", "transcribed"]) } },
  setHookOptions: { required: { options: arrayC } },
  selectHook: { required: { hookId: idOrNull } },
  addScriptSection: { required: { section: sectionC, afterSectionId: idOrNull } },
  insertScriptLine: { required: { sectionId: idC, afterLineId: idOrNull, line: lineC } },
  editScriptLine: {
    required: { lineId: idC },
    optional: { text: textC(LIMITS.text.line), claimIds: idList, delivery: deliveryC, estimatedMs: (i, v, p) => void (v === null || int(i, v, p, 1, MAX)) },
  },
  removeScriptLine: { required: { lineId: idC } },
  setScriptStatus: { required: { status: enumC(["draft", "approved"]) } },
  setScriptChapters: { required: { chapters: arrayC } },
  initStoryboard: { required: { storyboardId: idC } },
  addScene: { required: { scene: newSceneC, afterSceneId: idOrNull } },
  editScene: { required: { sceneId: idC, patch: scenePatchC } },
  removeScene: { required: { sceneId: idC } },
  reorderScenes: { required: { sceneIds: idList } },
  setSceneStatus: { required: { sceneId: idC, status: enumC(SCENE_STATUSES) }, optional: { advance: advanceC } },
  setSceneRealization: { required: { sceneId: idC, realization: realizationC } },
  selectSlotAsset: { required: { sceneId: idC, slotId: idC, assetId: mediaOrNull } },
  setStoryStructure: { required: { structure: objectOrNull } },
  addTrack: { required: { track: objectC, index: frameC } },
  removeTrack: { required: { trackId: idC } },
  insertClip: { required: { trackId: idC, clip: entity(["provenance"]) }, optional: { theirs: (i, v, p) => void (v === true || i.add(p, "invalid_value", "is true or left out")) } },
  removeClip: { required: { clipId: idC, ripple: boolC } },
  moveClip: { required: { clipId: idC, start: frameC }, optional: { trackId: idC } },
  trimClip: { required: { clipId: idC, edge: enumC(["in", "out"]), toFrame: frameC } },
  splitClip: { required: { clipId: idC, atFrame: frameC, newClipId: idC } },
  setClipKeyframes: { required: { clipId: idC, property: enumC(["framing", "gainDb"]), keyframes: arrayC } },
  setClipFades: { required: { clipId: idC, fadeInFrames: frameC, fadeOutFrames: frameC } },
  setClipTransition: { required: { clipId: idC, transition: objectOrNull } },
  setGraphicParams: { required: { clipId: idC, params: jsonC } },
  setClipScene: { required: { clipId: idC, sceneId: idOrNull } },
  keepCaptionWords: { required: { clipId: idC } },
  setPictureEdits: { required: { edits: arrayC } },
  addMarker: { required: { marker: entity(["by"]) } },
  removeMarker: { required: { markerId: idC } },
  addComment: { required: { comment: entity(["by", "at", "revision", "resolution"]) } },
  resolveComment: { required: { commentId: idC }, optional: { note: textC(LIMITS.text.note) } },
};

export const OP_NAMES = Object.keys(OPS) as OpName[];

const CODE_FOR: Record<string, ChangeIssueCode> = { limit_exceeded: "limit_exceeded" };

/** Converts validation issues found with the shared primitives into change-set issues. */
function convert(issues: Issues, opIndex: number | null, fallback: ChangeIssueCode): ChangeIssue[] {
  return issues.list.map((i) => ({ opIndex, path: i.path, code: CODE_FOR[i.code] ?? fallback, message: i.message }));
}

/**
 * Checks a change set's envelope and every operation's parameters. Returns the
 * typed change set, or every problem found.
 */
export function validateChangeSet(input: unknown): { ok: true; changeSet: ChangeSet } | { ok: false; issues: ChangeIssue[] } {
  const envelope = new Issues();
  const o = shape(envelope, input, "", ["id", "baseRevision", "at", "by", "summary", "ops"], ["runId", "scope"]);
  if (!o) return { ok: false, issues: convert(envelope, null, "invalid_change_set") };
  id(envelope, o.id, "id");
  int(envelope, o.baseRevision, "baseRevision", 0, MAX);
  timestamp(envelope, o.at, "at");
  oneOf(envelope, o.by, "by", ["user", "agent", "system"]);
  if (o.runId !== undefined) id(envelope, o.runId, "runId");
  text(envelope, o.summary, "summary", LIMITS.text.reason);
  if (o.scope !== undefined) {
    const s = shape(envelope, o.scope, "scope", [], ["sceneIds", "targets"]);
    if (s) {
      if (s.sceneIds !== undefined) idList(envelope, s.sceneIds, "scope.sceneIds");
      if (s.targets !== undefined) array(envelope, s.targets, "scope.targets", MAX_SCOPE_TARGETS)?.forEach((t, i) => checkTarget(envelope, t, at("scope.targets", i)));
      const count = (Array.isArray(s.sceneIds) ? s.sceneIds.length : 0) + (Array.isArray(s.targets) ? s.targets.length : 0);
      if (count === 0) envelope.add("scope", "invalid_value", "a scope names at least one target");
    }
  }
  const ops = array(envelope, o.ops, "ops", MAX_OPS_PER_CHANGE_SET);
  if (ops && ops.length === 0) envelope.add("ops", "invalid_value", "a change set needs at least one operation");
  const issues = convert(envelope, null, "invalid_change_set");

  ops?.forEach((op, index) => issues.push(...validateOp(op, index)));
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, changeSet: o as unknown as ChangeSet };
}

function validateOp(op: unknown, index: number): ChangeIssue[] {
  const path = at("ops", index);
  if (!isPlainObject(op) || typeof op.op !== "string" || !Object.prototype.hasOwnProperty.call(OPS, op.op)) {
    return [{ opIndex: index, path, code: "unknown_op", message: "not an operation this engine supports" }];
  }
  const spec = OPS[op.op as OpName];
  const issues = new Issues();
  const required = Object.keys(spec.required);
  const optional = Object.keys(spec.optional ?? {});
  shape(issues, op, path, ["op", ...required], optional);
  const rec = op as Rec;
  for (const [field, check] of Object.entries(spec.required)) {
    if (Object.prototype.hasOwnProperty.call(rec, field)) check(issues, rec[field], at(path, field));
  }
  for (const [field, check] of Object.entries(spec.optional ?? {})) {
    if (rec[field] !== undefined) check(issues, rec[field], at(path, field));
  }
  return convert(issues, index, "invalid_op");
}
