/**
 * Typed scope targets (#280, under #278): what a scoped change set or agent
 * run may change. Scope used to name scenes only (`scope.sceneIds`); a target
 * can also name one claim, script section or line, asset slot, music cue or
 * package field, so a targeted correction can be guarded whatever it touches.
 *
 * `scope.ts` turns targets into footprints and refuses any change outside
 * them. A list of scene ids is still accepted everywhere a scope is, and is
 * read as scene targets.
 */

import { array, at, id, isPlainObject, Issues, oneOf, shape } from "../primitives";
import { LIMITS } from "../limits";

/** Package fields a target may name. Deliverables carry only a label today; #276 adds package copy. */
export const PACKAGE_FIELDS = ["label"] as const;

export type ScopeTarget =
  | { kind: "scene"; sceneId: string }
  | { kind: "claim"; claimId: string }
  | { kind: "script-section"; sectionId: string }
  | { kind: "script-line"; lineId: string }
  | { kind: "asset-slot"; sceneId: string; slotId: string }
  | { kind: "music-cue"; sceneId: string }
  | { kind: "package-field"; deliverableId: string; field: (typeof PACKAGE_FIELDS)[number] };

export const TARGET_KINDS = ["scene", "claim", "script-section", "script-line", "asset-slot", "music-cue", "package-field"] as const;

/** The most targets one scope may name, the same bound scene lists always had. */
export const MAX_SCOPE_TARGETS = LIMITS.count.scenes;

const FIELDS: Record<ScopeTarget["kind"], readonly string[]> = {
  scene: ["sceneId"],
  claim: ["claimId"],
  "script-section": ["sectionId"],
  "script-line": ["lineId"],
  "asset-slot": ["sceneId", "slotId"],
  "music-cue": ["sceneId"],
  "package-field": ["deliverableId", "field"],
};

/** Checks one target strictly: a known kind with exactly its own fields. */
export function checkTarget(issues: Issues, value: unknown, path: string): value is ScopeTarget {
  if (!isPlainObject(value)) {
    issues.add(path, "not_object", "expected a target object");
    return false;
  }
  if (!oneOf(issues, value.kind, at(path, "kind"), TARGET_KINDS)) return false;
  const kind = value.kind as ScopeTarget["kind"];
  const o = shape(issues, value, path, ["kind", ...FIELDS[kind]]);
  if (!o) return false;
  let ok = true;
  for (const field of FIELDS[kind]) {
    if (field === "field") ok = oneOf(issues, o.field, at(path, "field"), PACKAGE_FIELDS) && ok;
    else ok = id(issues, o[field], at(path, field)) && ok;
  }
  return ok;
}

/** Checks a list of targets, or of scene ids (the older form), and returns them as targets. */
export function checkTargetList(issues: Issues, value: unknown, path: string): ScopeTarget[] | null {
  const list = array(issues, value, path, MAX_SCOPE_TARGETS);
  if (!list) return null;
  const targets: ScopeTarget[] = [];
  list.forEach((item, i) => {
    if (typeof item === "string") {
      if (id(issues, item, at(path, i))) targets.push({ kind: "scene", sceneId: item });
    } else if (checkTarget(issues, item, at(path, i))) {
      targets.push(item);
    }
  });
  return issues.empty ? targets : null;
}

/** A stable key for comparing targets. */
export function targetKey(t: ScopeTarget): string {
  switch (t.kind) {
    case "scene":
      return `scene:${t.sceneId}`;
    case "claim":
      return `claim:${t.claimId}`;
    case "script-section":
      return `script-section:${t.sectionId}`;
    case "script-line":
      return `script-line:${t.lineId}`;
    case "asset-slot":
      return `asset-slot:${t.sceneId}:${t.slotId}`;
    case "music-cue":
      return `music-cue:${t.sceneId}`;
    case "package-field":
      return `package-field:${t.deliverableId}:${t.field}`;
  }
}

/** A change set's scope as targets: its `targets`, plus its `sceneIds` read as scene targets. */
export function scopeTargets(scope: { sceneIds?: string[]; targets?: ScopeTarget[] } | undefined): ScopeTarget[] | null {
  if (!scope) return null;
  return [...(scope.sceneIds ?? []).map((sceneId): ScopeTarget => ({ kind: "scene", sceneId })), ...(scope.targets ?? [])];
}

/** Scenes a scope names, for the protected-scene guard: scene targets and the scene of a slot or music cue. */
export function namedScenes(targets: readonly ScopeTarget[]): Set<string> {
  const scenes = new Set<string>();
  for (const t of targets) if (t.kind === "scene" || t.kind === "asset-slot" || t.kind === "music-cue") scenes.add(t.sceneId);
  return scenes;
}
