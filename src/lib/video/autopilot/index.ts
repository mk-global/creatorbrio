/** Automatic production (#283, under #278); see docs/architecture/video-autopilot.md. */
export { AutopilotController, autopilotController, DEFAULT_BUDGET_USD, MAX_BUDGET_USD, NOTIFY_DEBOUNCE_MS, NOTIFY_MAX_WAIT_MS, type ControlResult, type RunStatus } from "./controller";
export { ProductionService } from "./service";
export type { Budget, Finding, ReconcileReport, ReportStep, RunRecord, RunState, StepKind } from "./types";
