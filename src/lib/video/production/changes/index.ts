/**
 * The Production v2 change-set engine (WS1 #114): typed operations, one
 * atomic admission funnel, revision checks, in-memory history and agent runs.
 * Pure: no file system, network or model access.
 */

export { changedSceneIds } from "./scope";
export { applyChangeSet, commit, heldBy, keptPictureWhy, picturesKept, SYSTEM_OPS } from "./engine";
export { automaticRecordIssues } from "./automatic-records";
export { canonicalJson, markDivergence, realizationDigest } from "./realization";
export type { ApplyOptions, OpenRun } from "./engine";
export { applyToHistory, AUTO_LABEL_PREFIX, beginRun, createHistory, endRun, labelRevision, MAX_HISTORY_STEPS, MAX_LABELS, redo, removeLabels, restoreLabel, undo } from "./history";
export { checkTarget, checkTargetList, namedScenes, PACKAGE_FIELDS, scopeTargets, TARGET_KINDS, targetKey } from "./targets";
export type { ScopeTarget } from "./targets";
export { isGoingBack, keptLabel } from "./kept-labels";
export type { ActiveRun, HistoryOutcome, HistoryResult, HistoryStep, ProductionHistory } from "./history";
export { MAX_OPS_PER_CHANGE_SET, OP_NAMES, SCENE_PATCH_FIELDS, validateChangeSet } from "./validate";
export { AUTOPILOT_TRANSITIONS, personsEditsLost, SCENE_TRANSITIONS } from "./apply";
export type * from "./types";
