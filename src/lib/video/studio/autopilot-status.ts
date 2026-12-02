/**
 * What the Studio's automatic-production panel says about a run (#284), from
 * the run as `GET .../autopilot` answers it. Pure, so the rule that the panel
 * never calls a video current when it is not, or quiet when a person has to
 * decide, is unit-tested.
 */
import type { RunState } from "@/lib/video/autopilot/types";
import type { AutopilotRunView } from "./types";

const STATE_LABEL: Record<RunState, string> = {
  running: "Working",
  idle: "Up to date",
  waiting: "Waiting",
  paused_for_history: "Paused",
  stopped: "Stopped",
  budget_exhausted: "Budget reached",
  interrupted: "Interrupted",
  failed: "Needs attention",
};

export interface AutopilotStatus {
  label: string;
  /** `attention` when the person has something to do or decide. */
  tone: "neutral" | "attention";
}

/** The panel's one-word state. A pass running or due is "Working"; an idle run whose latest pass left a material finding needs the person's decision, so it is not "Up to date". */
export function autopilotStatus(run: Pick<AutopilotRunView, "state" | "active" | "report">): AutopilotStatus {
  // A pass is running or due (an edit's debounce): the video is about to change.
  if (run.active || run.state === "running") return { label: "Working", tone: "neutral" };
  if (run.state === "idle" && run.report?.findings.some((f) => f.severity === "material")) return { label: "Needs your decision", tone: "attention" };
  return { label: STATE_LABEL[run.state], tone: run.state === "failed" || run.state === "budget_exhausted" ? "attention" : "neutral" };
}

const STAGE_LABEL: Record<string, string> = { brief: "Planning", storyboard: "Outline ready", assembly: "Assembled", review: "Ready for your review" };

/**
 * The production's stage in words. A stage only moves forward, so "Ready for
 * your review" is said only while the run is up to date: after a later edit,
 * a stop or a failure the current revision has no checked video yet.
 */
export function stageLabel(stage: string, status: AutopilotStatus): string | null {
  if (stage === "review" && status.label !== "Up to date") return null;
  return STAGE_LABEL[stage] ?? stage;
}

/** The one control the panel offers. */
export type PanelControl = "stop" | "continue" | "resume" | null;

export interface PanelView {
  status: AutopilotStatus;
  working: boolean;
  stage: string | null;
  control: PanelControl;
  /** False while the run cannot be read: a control would act on a state the panel no longer knows. */
  controlsEnabled: boolean;
  /** The status line: why the run is as it is, a control's answer, or why it cannot be read. */
  line: string | null;
}

/**
 * Everything the panel decides from the run as last read. `problem` is set
 * when the latest read failed after a good one: the run is then only the last
 * known state, so nothing is shown as current and no control is offered.
 * `message` is a control's answer that still matches the run.
 */
export function panelView(
  run: Pick<AutopilotRunView, "state" | "active" | "report" | "reason">,
  stage: string,
  problem: string | null,
  message: string | null
): PanelView {
  const known = autopilotStatus(run);
  if (problem !== null) {
    return {
      status: { label: "Not reachable", tone: "attention" },
      working: false,
      stage: null,
      control: null,
      controlsEnabled: false,
      line: `${reasonSentence(problem)} Showing what the run last reported (${known.label.toLowerCase()}).`,
    };
  }
  const working = run.active || run.state === "running";
  const control: PanelControl = working ? "stop" : run.state === "paused_for_history" ? "continue" : run.state !== "idle" ? "resume" : null;
  return { status: known, working, stage: stageLabel(stage, known), control, controlsEnabled: true, line: message ?? (run.reason ? reasonSentence(run.reason) : null) };
}

/**
 * Whether the editor must reload after reading the run: when the run reports a
 * pass the page has not seen that committed changes, the first read included,
 * since a pass may have ended between the editor's first load and that read.
 * Only the latest pass is reported, so when passes were skipped over since the
 * last read (a pass that committed, then a retry that committed nothing), an
 * unseen pass may have committed: the editor reloads then too.
 * `seen` is the mark of the last pass seen, undefined before the first read.
 */
export function passToReload(seen: string | null | undefined, run: Pick<AutopilotRunView, "report">): { mark: string | null; reload: boolean } {
  if (!run.report) return { mark: null, reload: false };
  const mark = `${run.report.pass}:${run.report.committedChangeSets}`;
  if (mark === seen) return { mark, reload: false };
  const lastSeenPass = seen === undefined ? null : seen === null ? 0 : Number(seen.split(":")[0]);
  const skippedOver = lastSeenPass !== null && run.report.pass > lastSeenPass + 1;
  return { mark, reload: run.report.committedChangeSets > 0 || skippedOver };
}

/**
 * The latest pass in a few words. A pass that stopped before any step did not
 * find that nothing needed doing, and neither did one where a step failed.
 */
export function reportHeadline(report: NonNullable<AutopilotRunView["report"]>): string {
  if (report.steps.length === 0) return `Pass ${report.pass}: no steps run`;
  const count = (n: number) => `${n} ${n === 1 ? "step" : "steps"}`;
  const ran = report.steps.filter((s) => s.outcome === "ran").length;
  const failed = report.steps.filter((s) => s.outcome === "failed").length;
  if (failed > 0) return `Pass ${report.pass}: ${ran > 0 ? `${count(ran)} made, ` : ""}${count(failed)} failed`;
  return `Pass ${report.pass}: ${ran === 0 ? "nothing needed doing" : `${count(ran)} made`}`;
}

/** The server words reasons as clauses; the panel shows them as sentences. */
export function reasonSentence(reason: string): string {
  return reason.charAt(0).toUpperCase() + reason.slice(1) + (/[.!?]$/.test(reason) ? "" : ".");
}
