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
 *    decided each script line's words and claims);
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
import type { Production } from "@/types/production";
import { admitProduction } from "../admit";
import type { InvariantContext } from "../invariants";
import type { AdmissionIssue } from "../primitives";
import { applyOp, OpFailure, type ApplyState } from "./apply";
import { stampLineAuthors } from "./line-authorship";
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
/** Operations an agent may not perform: stage gates and removing media. */
const NOT_FOR_AGENTS = new Set<ProductionOp["op"]>(["setStage", "removeMedia"]);

/**
 * The scenes whose transitions and effects `by` may not make others than they are in `production`, and would with `next`
 * on the timeline of `doc`, with why (#626): a locked one is nobody's, and an agent leaves one that is approved or made
 * unless its scope names it, as with its clips.
 */
export function picturesKept(production: Production, doc: Production, next: readonly PictureEdit[], by: Actor, named: ReadonlySet<string> | null = null): KeptPicture[] {
  return keptPictures(
    production,
    { ...doc, timeline: { ...doc.timeline, picture: [...next] } },
    (scene) => {
      if (scene.status === "locked") return "is locked";
      return by === "agent" && PROTECTED.includes(scene.status) && !named?.has(scene.id) ? `is ${scene.status}, and the change does not name it in its scope` : null;
    }
  );
}

/** A refusal of `picturesKept` in words. */
export const keptPictureWhy = ({ scene, why }: KeptPicture): string => `the scene "${scene.title}" ${why}, so the transitions and effects on it stay as they are`;

function actorIssues(ops: ProductionOp[], by: Actor): ChangeIssue[] {
  const issues: ChangeIssue[] = [];
  ops.forEach((op, i) => {
    const path = `ops[${i}]`;
    if (by === "agent" && NOT_FOR_AGENTS.has(op.op)) {
      issues.push({ opIndex: i, path, code: "forbidden", message: `${op.op} is reserved for the person editing` });
    }
    if (by !== "user" && op.op === "setSceneStatus" && PERSON_ONLY_STATUSES.has(op.status)) {
      issues.push({ opIndex: i, path: `${path}.status`, code: "forbidden", message: `only a person can mark a scene ${op.status}` });
    }
    if (by !== "user" && op.op === "setScriptStatus" && op.status === "approved") {
      issues.push({ opIndex: i, path: `${path}.status`, code: "forbidden", message: "only a person can approve the script" });
    }
    // A claim marked as the person's own assertion is theirs to make: an agent cannot launder one of its own into one (#345).
    if (by !== "user" && op.op === "upsertClaim" && op.claim?.status === "user-asserted") {
      issues.push({ opIndex: i, path: `${path}.claim.status`, code: "forbidden", message: "only a person can mark a claim as their own assertion" });
    }
  });
  return issues;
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
  if (cs.by === "agent" && cs.runId === undefined) {
    return { status: "rejected", stage: "change_set", issues: [{ opIndex: null, path: "runId", code: "forbidden", message: "agent changes must belong to an open run" }] };
  }

  const actor = actorIssues(cs.ops, cs.by);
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
  for (let i = 0; i < cs.ops.length; i++) {
    try {
      applyOp(state, cs.ops[i], `ops[${i}]`);
    } catch (error) {
      if (!(error instanceof OpFailure)) throw error;
      return { status: "rejected", stage: "operations", issues: [{ opIndex: i, path: error.path, code: error.code, message: error.message }] };
    }
  }

  // The engine owns who decided each script line's words and claims (#380).
  stampLineAuthors(production, state.draft, { by: cs.by, changeSetId: cs.id });

  const guard = [
    ...checkProtectedScenes(production, state.draft, cs.by, named),
    ...(scope ? checkScope(production, state.draft, scope) : []),
  ];
  if (guard.length > 0) return { status: "rejected", stage: "scope", issues: guard };

  const committed = commit(state.draft, production, cs.at, options);
  if (!committed.ok) return { status: "rejected", stage: "admission", issues: committed.issues };
  // Last, on two videos known to be well formed. Only setting the list can change what lies on a scene; whatever else moves or cuts a shot takes its treatments along.
  const treating = cs.ops.findIndex((op) => op.op === "setPictureEdits");
  if (treating >= 0) {
    const kept = picturesKept(production, committed.production, committed.production.timeline.picture ?? [], cs.by, named);
    if (kept.length > 0) return { status: "rejected", stage: "scope", issues: kept.map((k) => ({ opIndex: treating, path: `ops[${treating}].edits`, code: cs.by === "agent" && k.scene.status !== "locked" ? "out_of_scope" : "forbidden", message: keptPictureWhy(k) })) };
  }
  return { status: "applied", production: committed.production, changeSetId: cs.id, fromRevision: production.revision, revision: committed.production.revision };
}
