/**
 * The one mutation funnel for Production v2 (spec 07 §6; WS1 #78, #114).
 *
 * `applyChangeSet()` takes the current production and an untrusted change set
 * and returns either the next production or why not. It is pure and atomic:
 *
 * 1. the change set is checked strictly (`validate.ts`);
 * 2. its base revision must equal the production's revision;
 * 3. agent changes must belong to the open agent run, and actor rules apply;
 * 4. every operation is applied, in order, to a private copy;
 * 5. the engine stamps the server-owned fields (revision, update time, who
 *    decided each script line's words and claims, what a person did to the
 *    plan's motion graphics);
 * 6. the guards check locked, approved and out-of-scope scenes (`scope.ts`);
 * 7. the whole result is admitted with `admitProduction()`;
 * 8. transitions and effects set on a scene that is not the actor's to change
 *    refuse it (`treatments.ts`, #626).
 *
 * Any failure discards the copy: the caller's production is never modified,
 * and nothing is published that was not admitted. `commit()` is the shared
 * last step, also used by history restores, so every state transition passes
 * through admission.
 */

import type { PictureEdit } from "@/types/picture";
import { PRODUCTION_STAGES, type Clip, type Production, type ProductionStage, type Scene } from "@/types/production";
import { admitProduction } from "../admit";
import type { InvariantContext } from "../invariants";
import { syncPlannedGraphics } from "../planned-graphics";
import { Issues, type AdmissionIssue } from "../primitives";
import { isPlanned } from "../scene-span";
import { checkPictureEdits } from "../shape-timeline";
import { applyOp, OpFailure, type ApplyState } from "./apply";
import { detachedCaptionIssues, keepAutomaticCaptions } from "./caption-ownership";
import { stampLineAuthors } from "./line-authorship";
import { canonicalJson, markDivergence, realizationDigest } from "./realization";
import { checkProtectedScenes, checkScope, PROTECTED } from "./scope";
import { namedScenes, scopeTargets, targetKey, type ScopeTarget } from "./targets";
import { keptPictures, type KeptPicture } from "./treatments";
import type { Actor, ChangeIssue, ChangeSet, ChangeSetResult, ProductionOp } from "./types";
import { validateChangeSet } from "./validate";

/** An agent run in progress: only its own change sets may be applied until it ends. */
export interface OpenRun {
  runId: string;
  /** What the run may change, or null for anything its actor may change. */
  scope: ScopeTarget[] | null;
}

export interface ApplyOptions extends InvariantContext {
  run?: OpenRun | null;
}

/** Statuses only a person may set (spec 04 §3: approval is the creator's). */
const PERSON_ONLY_STATUSES = new Set(["approved", "final", "locked", "rejected", "changes_requested"]);
/** Operations an agent may not perform: approvals, stage gates, removing media, recording realisation. */
const NOT_FOR_AGENTS = new Set<ProductionOp["op"]>(["setStage", "removeMedia", "setSceneRealization"]);

/**
 * Everything production-service (the `system` actor, #281 under #278) may
 * commit. It is an allow-list: an operation not listed here is refused.
 *
 * - Content it produces from a model proposal or by deterministic
 *   materialization: brief, research, script, storyboard and timeline edits,
 *   and adding or relabelling media it registered.
 * - The service-only operations: `setStage` and `setSceneStatus` as recorded
 *   automatic advances (they must carry `advance`), and `setSceneRealization`.
 *   The controller never translates a model proposal into these.
 *
 * Refused, among everything unlisted: renaming the production, removing
 * media, comments, markers and their resolution (which the engine would
 * attribute to the person), script approval and every person-only status.
 */
export const SYSTEM_OPS: ReadonlySet<ProductionOp["op"]> = new Set<ProductionOp["op"]>([
  "updateBrief",
  "addMedia",
  "relabelMedia",
  "setVoice",
  "addSource",
  "upsertClaim",
  "setClaimVerification",
  "initScript",
  "setHookOptions",
  "selectHook",
  "addScriptSection",
  "insertScriptLine",
  "editScriptLine",
  "removeScriptLine",
  "setScriptStatus",
  "setScriptChapters",
  "initStoryboard",
  "addScene",
  "editScene",
  "removeScene",
  "reorderScenes",
  "selectSlotAsset",
  "setStoryStructure",
  "addTrack",
  "removeTrack",
  "insertClip",
  "removeClip",
  "moveClip",
  "trimClip",
  "splitClip",
  "setClipKeyframes",
  "setClipFades",
  "setClipTransition",
  "setGraphicParams",
  "setClipScene",
  "setPictureEdits",
  "setStage",
  "setSceneStatus",
  "setSceneRealization",
]);

/** Operations that state an automatic advance, which only the `system` actor may send and must. */
const ADVANCING = new Set<ProductionOp["op"]>(["setStage", "setSceneStatus"]);

/** Service-only operations: the controller decides them; a model proposal is never translated into them. */
const SERVICE_ONLY = new Set<ProductionOp["op"]>(["setStage", "setSceneStatus", "setSceneRealization", "setClaimVerification"]);

/**
 * Operations only automatic production may send: a claim's verdict is the verifier's, recorded by the controller (#342).
 * A whole document made through the person's create route is held to the same rule by `automaticRecordIssues`.
 */
const SYSTEM_ONLY = new Set<ProductionOp["op"]>(["setClaimVerification"]);

/**
 * Deterministic materialization that may travel with a scene's realization
 * and status in one change set: clips, tracks and the media they use. Plan
 * content (brief, research, script, storyboard), which is what a model
 * proposal carries, never may.
 */
const MATERIALIZATION = new Set<ProductionOp["op"]>([
  "addMedia",
  "relabelMedia",
  "addTrack",
  "removeTrack",
  "insertClip",
  "removeClip",
  "moveClip",
  "trimClip",
  "splitClip",
  "setClipKeyframes",
  "setClipFades",
  "setClipTransition",
  "setGraphicParams",
  "setClipScene",
]);

/** Refuses a `system` change set that mixes service-only operations with plan content, or a stage advance with anything. */
function serviceMixIssues(ops: ProductionOp[]): ChangeIssue[] {
  if (!ops.some((op) => SERVICE_ONLY.has(op.op))) return [];
  const stage = ops.some((op) => op.op === "setStage");
  const issues: ChangeIssue[] = [];
  ops.forEach((op, i) => {
    const allowed = stage ? op.op === "setStage" : SERVICE_ONLY.has(op.op) || MATERIALIZATION.has(op.op);
    if (!allowed) {
      const why = stage ? "a stage advance is committed on its own" : "automatic production's records never travel with plan content";
      issues.push({ opIndex: i, path: `ops[${i}]`, code: "forbidden", message: why });
    }
  });
  return issues;
}

/** Stages automatic production never sets: delivery is the person's acceptance, and archiving is theirs too. */
const PERSON_ONLY_STAGES: ReadonlySet<ProductionStage> = new Set(["delivered", "archived"]);

/**
 * Why a scene is the person's to change, or null when automatic production may
 * realize it (#281): the person marked it with a person-only status, edited
 * its realized clips by hand (they no longer digest to the realization's
 * fingerprint), or put clips in it before anything realized it. Computed from
 * content, never from the stored `diverged` flag.
 */
export function heldBy(production: Production, scene: Scene): string | null {
  if (PERSON_ONLY_STATUSES.has(scene.status)) return `marked ${scene.status.replace("_", " ")} by the person`;
  if (scene.realization) return realizationDigest(production, scene.id) !== scene.realization.fingerprint ? "edited by hand" : null;
  return ownsClips(production, scene.id) ? "made by hand" : null;
}

/**
 * The scenes whose transitions and effects `by` may not make others than they are, with why (#626): a locked one is
 * nobody's, automatic production leaves every scene the person holds, and an agent one that is approved or made unless
 * its scope names it, as with its clips.
 */
export function picturesKept(production: Production, doc: Production, next: readonly PictureEdit[], by: Actor, named: ReadonlySet<string> | null = null): KeptPicture[] {
  // Whose a scene is was decided before this change set began.
  const before = new Map((production.storyboard?.scenes ?? []).map((s) => [s.id, s]));
  return keptPictures(
    doc,
    next,
    ({ id }) => {
      const scene = before.get(id);
      if (!scene) return null;
      if (scene.status === "locked") return "is locked";
      if (by === "system") {
        const held = heldBy(production, scene);
        return held && `was ${held}`;
      }
      return by === "agent" && PROTECTED.includes(scene.status) && !named?.has(id) ? `is ${scene.status}, and the change does not name it in its scope` : null;
    },
    (clip) => (by === "system" && clip.provenance.by === "user" ? "was placed by the person" : null)
  );
}

/** A refusal of `picturesKept` in words. */
export const keptPictureWhy = ({ scene, why }: KeptPicture): string => `${scene ? `the scene "${scene.title}"` : "a shot outside the scenes"} ${why}, so the transitions and effects on it stay as they are`;

function ownsClips(production: Production, sceneId: string): boolean {
  return production.timeline.tracks.some((t) => (t.clips as Clip[]).some((c) => c.sceneId === sceneId));
}

/**
 * What `system` may do depends on the production it acts on (#281):
 * - it only moves the stage forward, and never to a person-only stage;
 * - it never records, replaces or clears the realization of a held scene
 *   (`heldBy`), nor moves one to another status.
 */
function systemStateIssues(production: Production, ops: ProductionOp[]): ChangeIssue[] {
  const issues: ChangeIssue[] = [];
  const scenes = new Map((production.storyboard?.scenes ?? []).map((s) => [s.id, s]));
  ops.forEach((op, i) => {
    if (op.op === "setStage") {
      if (PERSON_ONLY_STAGES.has(op.stage)) {
        issues.push({ opIndex: i, path: `ops[${i}].stage`, code: "forbidden", message: `only a person can mark a production ${op.stage}` });
      } else if (PRODUCTION_STAGES.indexOf(op.stage) <= PRODUCTION_STAGES.indexOf(production.stage)) {
        issues.push({ opIndex: i, path: `ops[${i}].stage`, code: "forbidden", message: `automatic production only moves the stage forward, not from ${production.stage} to ${op.stage}` });
      }
    }
    const scene = op.op === "setSceneRealization" || op.op === "setSceneStatus" ? scenes.get(op.sceneId) : undefined;
    const held = scene ? heldBy(production, scene) : null;
    if (held) issues.push({ opIndex: i, path: `ops[${i}].sceneId`, code: "forbidden", message: `this scene was ${held}; automatic production never regenerates or advances it` });
  });
  return issues;
}

/**
 * After a `system` change set applied, every held scene is exactly what it
 * was, whatever operations got there: the scene itself (plan, status,
 * approvals, realization; only its provenance stamp may differ) and its clips,
 * apart from the whole scene moving unchanged in time (the clip digest is
 * scene-relative, so a uniform shift leaves it equal).
 */
function heldClipIssues(production: Production, draft: Production): ChangeIssue[] {
  const issues: ChangeIssue[] = [];
  const after = new Map((draft.storyboard?.scenes ?? []).map((s) => [s.id, s]));
  for (const scene of production.storyboard?.scenes ?? []) {
    const held = heldBy(production, scene);
    if (!held) continue;
    const now = after.get(scene.id);
    if (!now || sceneContent(now) !== sceneContent(scene)) {
      issues.push({ opIndex: null, path: `storyboard.scenes.${scene.id}`, code: "forbidden", message: `this scene was ${held}; automatic production never changes, removes or replaces it` });
    } else if (realizationDigest(production, scene.id) !== realizationDigest(draft, scene.id)) {
      issues.push({ opIndex: null, path: `storyboard.scenes.${scene.id}`, code: "forbidden", message: `this scene was ${held}; automatic production never changes its clips` });
    } else if (plannedContent(production, scene.id) !== plannedContent(draft, scene.id)) {
      issues.push({ opIndex: null, path: `storyboard.scenes.${scene.id}`, code: "forbidden", message: `this scene was ${held}; automatic production never changes its graphics` });
    }
  }
  return issues;
}

/** The plan's motion graphics in a scene, which its digest leaves out (#531), but for when they start. */
function plannedContent(doc: Production, sceneId: string): string {
  const clips = doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === sceneId && isPlanned(c)).map((c) => ({ track: t.id, clip: { ...c, start: undefined, provenance: undefined } })));
  return canonicalJson(clips.sort((a, b) => (a.clip.id < b.clip.id ? -1 : 1)));
}

/** A scene's content for the held-scene comparison: everything but stamps the engine itself rewrites. */
function sceneContent(scene: Scene): string {
  const { provenance: _provenance, ...rest } = scene;
  void _provenance;
  return canonicalJson(rest.realization ? { ...rest, realization: { ...rest.realization, diverged: undefined } } : rest);
}

/**
 * A clip automatic production made is the person's to delete (#513): the scene
 * that listed it lists it no longer. Its fingerprint stays, so the scene is
 * one edited by hand and is never realized over. A realization recorded in the
 * same change set is judged as it was sent.
 */
function unlistRemovedClips(draft: Production, recorded: Iterable<string>): void {
  const judged = new Set(recorded);
  const clips = new Set(draft.timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => c.id)));
  for (const scene of draft.storyboard?.scenes ?? []) {
    if (scene.realization && !judged.has(scene.id)) scene.realization.clipIds = scene.realization.clipIds.filter((id) => clips.has(id));
  }
}

function actorIssues(ops: ProductionOp[], by: Actor): ChangeIssue[] {
  const issues: ChangeIssue[] = [];
  ops.forEach((op, i) => {
    const path = `ops[${i}]`;
    if (by === "agent" && NOT_FOR_AGENTS.has(op.op)) {
      issues.push({ opIndex: i, path, code: "forbidden", message: `${op.op} is reserved for the person editing or the system` });
    }
    if (by !== "system" && SYSTEM_ONLY.has(op.op)) {
      issues.push({ opIndex: i, path, code: "forbidden", message: `${op.op} is recorded only by automatic production` });
    }
    if (by === "system" && !SYSTEM_OPS.has(op.op)) {
      issues.push({ opIndex: i, path, code: "forbidden", message: `automatic production may not ${op.op}` });
    }
    const advance = (op as { advance?: unknown }).advance;
    if (by !== "system" && advance !== undefined) {
      issues.push({ opIndex: i, path: `${path}.advance`, code: "forbidden", message: "only automatic production records an automatic advance" });
    }
    if (by === "system" && ADVANCING.has(op.op) && advance === undefined) {
      issues.push({ opIndex: i, path, code: "forbidden", message: `automatic production must record ${op.op} as an automatic advance` });
    }
    if (by !== "user" && op.op === "setSceneStatus" && PERSON_ONLY_STATUSES.has(op.status)) {
      issues.push({ opIndex: i, path: `${path}.status`, code: "forbidden", message: `only a person can mark a scene ${op.status}` });
    }
    if (by !== "user" && op.op === "setScriptStatus" && op.status === "approved") {
      issues.push({ opIndex: i, path: `${path}.status`, code: "forbidden", message: "only a person can approve the script" });
    }
    // Saying that a caption's words are one's own is a person's statement about what they typed (#357), never an agent's or automatic production's.
    if (by !== "user" && op.op === "keepCaptionWords") {
      issues.push({ opIndex: i, path, code: "forbidden", message: "only a person can keep a caption's words as their own" });
    }
    // A claim marked as the person's own assertion (with no passage cited) is narrated as theirs and never verified (#345), so only a
    // person can make one: an agent or automatic production cannot launder a claim of its own into one.
    if (by !== "user" && op.op === "upsertClaim" && op.claim?.status === "user-asserted") {
      issues.push({ opIndex: i, path: `${path}.claim.status`, code: "forbidden", message: "only a person can mark a claim as their own assertion" });
    }
  });
  if (by === "system") issues.push(...serviceMixIssues(ops));
  return issues;
}

/**
 * What only automatic production does with the plan's motion graphics (#531): it says which clips are theirs, and such a
 * clip stays whole and in its scene, because half of one, or one elsewhere, would no longer be held to what its lines say.
 * Nor may the structure that holds the list be taken away, because what the person changed or deleted would go with it.
 */
function plannedIssues(production: Production, ops: ProductionOp[]): ChangeIssue[] {
  const planned = new Set(production.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter(isPlanned).map((c) => c.id)));
  const structured = production.storyboard?.structure?.graphics?.length ? ops.findLastIndex((op) => op.op === "setStoryStructure") : -1;
  return ops.flatMap((op, i): ChangeIssue[] => {
    const refuse = (path: string, message: string): ChangeIssue[] => [{ opIndex: i, path: `ops[${i}].${path}`, code: "forbidden", message }];
    if (op.op === "setStoryStructure" && i === structured && op.structure === null) return refuse("structure", "the story structure holds the video's motion graphics and cannot be taken away");
    if (op.op === "insertClip" && isPlanned(op.clip)) return refuse("clip.plannedAt", "only automatic production places a graphic from the plan");
    if (op.op === "splitClip" && planned.has(op.clipId)) return refuse("clipId", "a graphic automatic production placed cannot be split");
    if (op.op === "setClipScene" && planned.has(op.clipId)) return refuse("clipId", "a graphic automatic production placed stays in its scene");
    return [];
  });
}

/**
 * Stamps the server-owned fields on a candidate and admits it. The only way a
 * new production state is produced.
 */
export function commit(
  candidate: Production,
  from: Production,
  at: string,
  context: InvariantContext
): { ok: true; production: Production } | { ok: false; issues: AdmissionIssue[] } {
  const next = { ...candidate, revision: from.revision + 1, updatedAt: at };
  const admitted = admitProduction(next, context);
  if (!admitted.ok) return { ok: false, issues: admitted.issues };
  // `diverged` is a pure function of content, so restores and undo keep it consistent (#281).
  markDivergence(admitted.production);
  return { ok: true, production: admitted.production };
}

export function applyChangeSet(production: Production, input: unknown, options: ApplyOptions = {}): ChangeSetResult {
  const valid = validateChangeSet(input);
  if (!valid.ok) return { status: "rejected", stage: "change_set", issues: valid.issues };
  const cs: ChangeSet = valid.changeSet;

  const conflict = (reason: "stale_revision" | "run_in_progress" | "no_open_run", message: string): ChangeSetResult => ({
    status: "conflict",
    reason,
    expectedRevision: cs.baseRevision,
    actualRevision: production.revision,
    message,
  });
  if (cs.baseRevision !== production.revision) {
    return conflict("stale_revision", `the change was made against revision ${cs.baseRevision}, but the production is at revision ${production.revision}`);
  }
  const run = options.run ?? null;
  if (run && cs.runId !== run.runId) return conflict("run_in_progress", "an agent run is in progress; only its own changes are accepted until it ends");
  if (!run && cs.runId !== undefined) return conflict("no_open_run", "this change names an agent run that is not open");
  if ((cs.by === "agent" || cs.by === "system") && cs.runId === undefined) {
    return { status: "rejected", stage: "change_set", issues: [{ opIndex: null, path: "runId", code: "forbidden", message: `${cs.by === "agent" ? "agent" : "automatic"} changes must belong to an open run` }] };
  }

  const actor = [...actorIssues(cs.ops, cs.by), ...(cs.by === "system" ? systemStateIssues(production, cs.ops) : plannedIssues(production, cs.ops))];
  if (actor.length > 0) return { status: "rejected", stage: "operations", issues: actor };

  let scope: ScopeTarget[] | null = scopeTargets(cs.scope);
  if (run?.scope) {
    const runScope = new Set(run.scope.map(targetKey));
    if (scope && scope.some((t) => !runScope.has(targetKey(t)))) {
      return { status: "rejected", stage: "scope", issues: [{ opIndex: null, path: "scope", code: "out_of_scope", message: "a change may narrow its run's scope, not widen it" }] };
    }
    scope ??= run.scope;
  }

  const state: ApplyState = { draft: JSON.parse(JSON.stringify(production)) as Production, changeSet: cs, revision: production.revision + 1 };
  const named = scope && namedScenes(scope);
  /** Around each operation that sets the transitions and effects, the video it was made on and the list it left. */
  const treated: Array<{ at: number; shown: Production; next: PictureEdit[] }> = [];
  for (let i = 0; i < cs.ops.length; i++) {
    const op = cs.ops[i];
    const shown = op.op === "setPictureEdits" ? structuredClone(state.draft) : null;
    try {
      applyOp(state, op, `ops[${i}]`);
    } catch (error) {
      if (!(error instanceof OpFailure)) throw error;
      return { status: "rejected", stage: "operations", issues: [{ opIndex: i, path: error.path, code: error.code, message: error.message }] };
    }
    if (shown && op.op === "setPictureEdits") treated.push({ at: i, shown, next: structuredClone(state.draft.timeline.picture ?? []) });
  }

  // The engine owns who decided each script line's words and claims (#380).
  stampLineAuthors(production, state.draft, { by: cs.by, changeSetId: cs.id });

  // A captions clip that still holds the script's words stays in its scene, and one that writes no words stays automatic production's (#345).
  const detached = detachedCaptionIssues(production, state.draft, cs.ops, cs.by);
  if (detached.length > 0) return { status: "rejected", stage: "operations", issues: detached };
  keepAutomaticCaptions(production, state.draft, cs.ops, cs.by);

  // The engine owns a realization's fingerprint: the scene's clips once every operation has applied and every caption has its author (#357).
  for (const sceneId of state.realized ?? []) {
    const scene = state.draft.storyboard?.scenes.find((s) => s.id === sceneId);
    if (scene?.realization) scene.realization.fingerprint = realizationDigest(state.draft, sceneId);
  }

  if (cs.by !== "system") {
    unlistRemovedClips(state.draft, state.realized ?? []);
    syncPlannedGraphics(production, state.draft);
  }

  const guard = [
    ...(cs.by === "system" ? heldClipIssues(production, state.draft) : []),
    ...checkProtectedScenes(production, state.draft, cs.by, named),
    ...(scope ? checkScope(production, state.draft, scope) : []),
  ];
  if (guard.length > 0) return { status: "rejected", stage: "scope", issues: guard };

  const committed = commit(state.draft, production, cs.at, options);
  if (!committed.ok) return { status: "rejected", stage: "admission", issues: committed.issues };
  // Compared around that operation alone, because what moves or cuts a shot takes its treatments along, which is no change to them; and only once all is known to be well formed.
  for (const { at, shown, next } of treated) {
    const issues = new Issues();
    checkPictureEdits(issues, next, `ops[${at}].edits`);
    if (issues.list.length > 0) return { status: "rejected", stage: "admission", issues: issues.list };
    const kept = picturesKept(production, shown, next, cs.by, named);
    if (kept.length > 0) return { status: "rejected", stage: "scope", issues: kept.map((k) => ({ opIndex: at, path: `ops[${at}].edits`, code: cs.by === "agent" && k.scene?.status !== "locked" ? "out_of_scope" : "forbidden", message: keptPictureWhy(k) })) };
  }
  return { status: "applied", production: committed.production, changeSetId: cs.id, fromRevision: production.revision, revision: committed.production.revision };
}
