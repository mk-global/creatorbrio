/**
 * What the Studio's automatic-production panel says about a run (#284), from
 * the run as `GET .../autopilot` answers it. Pure, so the rule that the panel
 * never calls a video current when it is not, or quiet when a person has to
 * decide, is unit-tested.
 */
import type { Finding, ReportStep, RunState } from "@/lib/video/autopilot/types";
import type { Production } from "@/types/production";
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
  /**
   * `decision` when the person has to decide and nothing failed (the brand's Warning, #335); `attention` when the run
   * failed, reached its budget or cannot be read (Alert).
   */
  tone: "neutral" | "decision" | "attention";
}

/** The panel's one-word state. A pass running or due is "Working"; an idle run whose latest pass left a material finding needs the person's decision, so it is not "Up to date". */
export function autopilotStatus(run: Pick<AutopilotRunView, "state" | "active" | "report">): AutopilotStatus {
  // A pass is running or due (an edit's debounce): the video is about to change.
  if (run.active || run.state === "running") return { label: "Working", tone: "neutral" };
  if (run.state === "idle" && run.report?.findings.some((f) => f.severity === "material")) return { label: "Needs your decision", tone: "decision" };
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
  // An idle run held by a material finding offers Resume too: the finding may ask for a change outside the production (a voice, a key) that no edit reports.
  const held = run.state === "idle" && known.label === "Needs your decision";
  const control: PanelControl = working ? "stop" : run.state === "paused_for_history" ? "continue" : run.state !== "idle" || held ? "resume" : null;
  return { status: known, working, stage: stageLabel(stage, known), control, controlsEnabled: true, line: message ?? (run.reason ? reasonSentence(run.reason) : null) };
}

/**
 * Whether the editor must reload after reading the run: when the run reports a
 * pass the page has not seen that committed changes, the first read included,
 * since a pass may have ended between the editor's first load and that read.
 * Only the latest pass is reported, so when passes were skipped over since the
 * last read (a pass that committed, then a retry that committed nothing), an
 * unseen pass may have committed: the editor reloads then too, and on the
 * first read whenever the latest pass is not the first.
 * `seen` is the mark of the last pass seen, undefined before the first read.
 */
export function passToReload(seen: string | null | undefined, run: Pick<AutopilotRunView, "report">): { mark: string | null; reload: boolean } {
  if (!run.report) return { mark: null, reload: false };
  const mark = `${run.report.pass}:${run.report.committedChangeSets}`;
  if (mark === seen) return { mark, reload: false };
  // The first read has seen no pass: any before the latest may have committed after the editor loaded.
  const lastSeenPass = seen === undefined || seen === null ? 0 : Number(seen.split(":")[0]);
  const skippedOver = run.report.pass > lastSeenPass + 1;
  return { mark, reload: run.report.committedChangeSets > 0 || skippedOver };
}

const STEP_LABEL: Record<string, string> = {
  research: "Research",
  "verify-claim": "Check claim",
  script: "Script",
  "revise-line": "Revise line",
  "review-chapter": "Review chapter",
  "repair-chapter": "Repair chapter",
  outline: "Outline",
  narrate: "Narrate",
  background: "Brand background",
  realize: "Scene",
  layout: "Scene order",
  "check-scene": "Check scene",
  "check-narration": "Check narration",
  render: "Render",
  "check-render": "Check video",
};

/** Steps whose unit is one scene; the others are the whole production's. */
const SCENE_STEPS: ReadonlySet<string> = new Set(["realize", "check-scene"]);
/**
 * The steps of the whole production a blocker can hold back: the render, when
 * the revision cannot be exported. The background is skipped only when it is
 * the person's, so a finding never explains it.
 */
const HELD_PRODUCTION_STEPS: ReadonlySet<string> = new Set(["render"]);
/**
 * The material findings that name no line and no step of the pass, and still wait for the person: the editorial review's
 * about a chapter as a whole or a title on screen (open, or in what the person decided), a stored repair that could
 * not be applied, and narration's (#348): every material `narration_*` finding (a video made silent, a take that does
 * not say its lines) and a scene the person holds left silent. Counted by the headline as the lines a finding names are.
 */
const DECISION_FINDINGS: ReadonlySet<string> = new Set(["editorial_open", "editorial_on_your_line", "stored_repair_invalid", "held_scene_not_narrated"]);
const isDecision = (code: string) => DECISION_FINDINGS.has(code) || code.startsWith("narration_");

/** A step as the panel names it: "Scene 2", "Render". */
export function stepName(step: Pick<ReportStep, "kind" | "unit">): string {
  const label = STEP_LABEL[step.kind] ?? step.kind;
  return step.unit.startsWith("scene-") ? `${label} ${step.unit.slice("scene-".length)}` : label;
}

function listed(names: string[]): string {
  if (names.length > 3) return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The latest pass in a few words. A pass that stopped before any step did not
 * find that nothing needed doing, and neither did one where a step failed or
 * where a step was held back: skipped while a material finding of the pass
 * names its scene (a title that cannot fit), or the render while one names no
 * scene (a revision that cannot be exported). A step that is the person's is
 * skipped on every pass and named only when the pass left a finding about it,
 * which asks the person to decide: a scene whose inputs changed since it was
 * realized, or one automatic production never realized. A background they
 * chose, or a scene of theirs with no finding, was rightly left alone. A script
 * line a material finding names (held from narration, or a claim changed under
 * a line that is theirs) is counted, since it too waits for the person, and so
 * is a material finding that names no line but asks for a decision: the
 * editorial review's about a chapter as a whole or a title on screen.
 */
export function reportHeadline(report: NonNullable<AutopilotRunView["report"]>): string {
  return `Pass ${report.pass}: ${passSummary(report)}`;
}

function passSummary(report: NonNullable<AutopilotRunView["report"]>): string {
  if (report.steps.length === 0) return "no steps run";
  const count = (n: number) => `${n} ${n === 1 ? "step" : "steps"}`;
  const ran = report.steps.filter((s) => s.outcome === "ran").length;
  const failed = report.steps.filter((s) => s.outcome === "failed").length;
  const material = report.findings.filter((f) => f.severity === "material");
  const heldBack = report.steps.filter(
    (s) =>
      s.outcome === "skipped" &&
      material.some((f) =>
        SCENE_STEPS.has(s.kind) ? f.sceneId === s.unit : HELD_PRODUCTION_STEPS.has(s.kind) && !f.sceneId
      )
  );
  const lines = new Set(material.flatMap((f) => f.lineIds ?? [])).size;
  const others = material.filter((f) => isDecision(f.code) && (f.lineIds ?? []).length === 0).length;
  const asks = [...(lines > 0 ? [`${lines} ${lines === 1 ? "line" : "lines"}`] : []), ...(others > 0 ? [`${others}${lines > 0 ? " other" : ""} ${others === 1 ? "finding" : "findings"}`] : [])];
  const parts = [
    ...(ran > 0 ? [`${count(ran)} made`] : []),
    ...(heldBack.length > 0 ? [`${listed([...new Set(heldBack.map(stepName))])} skipped`] : []),
    ...(failed > 0 ? [`${count(failed)} failed`] : []),
    ...(asks.length > 0 ? [`${asks.join(" and ")} ${lines + others === 1 ? "needs" : "need"} your decision`] : []),
  ];
  return parts.length > 0 ? parts.join(", ") : "nothing needed doing";
}

/**
 * The pass the run has no report of (#335): the next one when the run reads as
 * interrupted, or one the run counted whose report was never written. An
 * interrupted run's record says `running` with no pass in this process, which
 * is a pass the server stopped in the middle of, or one a Resume marked as
 * running that never began (the server stopped first, or another process held
 * the run's lease). A pass adds to the run's count only as it ends, so the report
 * shown is then an earlier pass's. Only the run view is read: the steps an
 * unfinished pass recorded stay in the step ledger, which its route does not
 * read. Null while a pass works, when the report is plainly the one before it.
 */
function unreportedPass(run: Pick<AutopilotRunView, "state" | "active" | "passes" | "report">): { pass: number; unfinished: boolean } | null {
  if (run.active || run.state === "running") return null;
  if (run.passes > (run.report?.pass ?? 0)) return { pass: run.passes, unfinished: false };
  return run.state === "interrupted" ? { pass: run.passes + 1, unfinished: true } : null;
}

export interface ReportHeading {
  /** The report's headline; an earlier pass's says so. */
  headline: string;
  /** Which pass is not listed and why, when the report shown is not the latest pass's. */
  note: string | null;
}

/** The report's heading, which never presents an earlier pass's report as the latest (#335). */
export function reportHeading(run: Pick<AutopilotRunView, "state" | "active" | "passes" | "report">): ReportHeading {
  const missing = unreportedPass(run);
  const note = missing && (missing.unfinished ? `Pass ${missing.pass} did not finish, or never started; nothing it did is listed here.` : `Pass ${missing.pass} left no report, so its steps are not listed here.`);
  if (!run.report) {
    // A pass the run counted ended, so "no pass has finished" would contradict the note naming its missing report.
    const headline = run.passes > 0 ? "No pass report to show yet." : run.active || run.state === "running" ? "The first pass is starting." : "No pass has finished yet.";
    return { headline, note };
  }
  if (!missing) return { headline: reportHeadline(run.report), note: null };
  return { headline: `Pass ${run.report.pass}, ${missing.unfinished ? "the last to finish" : "the last reported"}: ${passSummary(run.report)}`, note };
}

/** An editorial finding about a line, as the Outline shows it beside the line (#356). */
export interface EditorialLineMark {
  /** `editorial_open` holds the video from review; `editorial_on_your_line` is on a line that is the person's, never rewritten. */
  code: "editorial_open" | "editorial_on_your_line";
  message: string;
  /** The line's text or claim links are no longer what the review judged, so the finding is about words it no longer has. */
  changed: boolean;
}

/**
 * The latest pass's material editorial findings about a line, by each line they name (#356), open ones first: what the
 * Outline marks beside the line. They come from the report, unlike the held marks: the editorial review is a pass's
 * judgement of the lines, not a rule of the document. A finding records what each line it names said when it was
 * reviewed (`lineContents`), so a line whose text or claim links differ from that in `production` now, or that is gone,
 * is `changed`: the finding is about words it no longer has until the next pass reports on it again. A finding that
 * recorded nothing for the line (a report from before #356) is taken as current.
 */
export function editorialLineMarks(report: AutopilotRunView["report"], production: Pick<Production, "script">): Map<string, EditorialLineMark[]> {
  const lines = new Map((production.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const changed = (f: Finding, id: string) => {
    const was = f.lineContents && Object.hasOwn(f.lineContents, id) ? f.lineContents[id] : undefined;
    if (!was) return false;
    const now = lines.get(id);
    return !now || now.text !== was.text || now.claimIds.length !== was.claimIds.length || now.claimIds.some((c, i) => c !== was.claimIds[i]);
  };
  const out = new Map<string, EditorialLineMark[]>();
  for (const f of report?.findings ?? []) {
    if (f.code !== "editorial_open" && f.code !== "editorial_on_your_line") continue;
    for (const id of f.lineIds ?? []) out.set(id, [...(out.get(id) ?? []), { code: f.code, message: f.message, changed: changed(f, id) }]);
  }
  for (const marks of out.values()) marks.sort((a, b) => Number(a.code !== "editorial_open") - Number(b.code !== "editorial_open"));
  return out;
}

/** The server words reasons as clauses; the panel shows them as sentences. */
export function reasonSentence(reason: string): string {
  return reason.charAt(0).toUpperCase() + reason.slice(1) + (/[.!?]$/.test(reason) ? "" : ".");
}
