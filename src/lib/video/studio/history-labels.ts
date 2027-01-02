/**
 * What the Studio's Undo and Redo buttons offer (#150): the step each would
 * apply, named by the change set's summary, and whether it can run now. The
 * top of each stack is its last element, as the history keeps them.
 *
 * A kept run is one step. The engine names it by its run id, which means
 * nothing to a person, so it is shown as automatic production's work, Claude's (#622) or an
 * agent's, by the run id's kind (#284).
 */
import { isServiceRunId } from "@/lib/video/autopilot/run-ids";
import { isDirectorRun } from "@/lib/video/director/run-ids";
import { isGoingBack } from "@/lib/video/production/changes/kept-labels";
import type { HistoryStepView, ProductionView } from "./types";

export interface HistoryAction {
  /** The step's label, e.g. "Add title"; null when the stack is empty. */
  label: string | null;
  enabled: boolean;
  /** "Undo Add title", "Nothing to undo", or the same while another command runs. */
  title: string;
}

/** What a person reads for a step. */
export function stepLabel(step: Pick<HistoryStepView, "label" | "runId">): string {
  if (isGoingBack(step)) return "Going back to the video before the improvements";
  if (step.runId === null) return step.label;
  if (isDirectorRun(step.runId)) return "Claude's change";
  return isServiceRunId(step.runId) ? "Automatic production" : "Agent run";
}

function action(verb: "Undo" | "Redo", steps: ProductionView["history"]["undo"], busy: boolean): HistoryAction {
  const top = steps.length > 0 ? steps[steps.length - 1] : null;
  if (!top) return { label: null, enabled: false, title: `Nothing to ${verb.toLowerCase()}` };
  const label = stepLabel(top);
  const title = `${verb} ${label}`;
  return { label, enabled: !busy, title: busy ? `${title} (wait for the current change to finish)` : title };
}

export function historyActions(view: ProductionView, busy: boolean): { undo: HistoryAction; redo: HistoryAction } {
  return { undo: action("Undo", view.history.undo, busy), redo: action("Redo", view.history.redo, busy) };
}
