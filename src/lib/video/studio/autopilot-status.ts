/**
 * What the Studio's automatic-production panel says about a run (#284), from
 * the run as `GET .../autopilot` answers it. Pure, so the rule that the panel
 * never calls a video current when it is not, or quiet when a person has to
 * decide, is unit-tested.
 */
import { FOLLOWS_EDITS, type Finding, type ReportStep, type RunState } from "@/lib/video/autopilot/types";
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

/** Why a file cannot become the video's music now (#559): the plan would only be written down, and what was placed by hand taken away, with nothing to lay the new music. */
export const musicRefused = (state: RunState): string | null =>
  FOLLOWS_EDITS.has(state) ? null : "Automatic production is stopped for this video, so the music would not reach it. Press Resume above, then use the file as music again.";

export interface AutopilotStatus {
  label: string;
  /**
   * `decision` when the person has to decide and nothing failed (the brand's Warning, #335); `attention` when the run
   * failed, reached its budget or cannot be read (Alert).
   */
  tone: "neutral" | "decision" | "attention";
}

/** The panel's one-word state. A pass running or due is "Working"; an idle run whose latest pass left a material finding needs the person's decision, so it is not "Up to date". */
export function autopilotStatus(run: Pick<AutopilotRunView, "state" | "active" | "report" | "renderDue">): AutopilotStatus {
  // A pass is running or due (an edit's debounce): the video is about to change.
  if (run.active || run.state === "running") return { label: "Working", tone: "neutral" };
  if (run.state === "idle" && run.report?.findings.some((f) => f.severity === "material")) return { label: "Needs your decision", tone: "decision" };
  // The preview follows an edit at once and the finished video once editing stops (#556): until then the file there is, is of the version before.
  if (run.state === "idle" && run.renderDue) return { label: "Preview up to date", tone: "neutral" };
  return { label: STATE_LABEL[run.state], tone: run.state === "failed" || run.state === "budget_exhausted" ? "attention" : "neutral" };
}

/** Said while the finished video waits for editing to stop. */
export const RENDER_DUE = "The finished video is made again once you stop editing.";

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
  run: Pick<AutopilotRunView, "state" | "active" | "report" | "reason" | "renderDue">,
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
  // So does one whose pictures were not chosen when Resume can choose them again (#536).
  const held = run.state === "idle" && (known.label === "Needs your decision" || (run.report?.findings.some((f) => f.resumable) ?? false));
  const control: PanelControl = working ? "stop" : run.state === "paused_for_history" ? "continue" : run.state !== "idle" || held ? "resume" : null;
  return { status: known, working, stage: stageLabel(stage, known), control, controlsEnabled: true, line: message ?? (run.reason ? reasonSentence(run.reason) : known.label === "Preview up to date" ? RENDER_DUE : null) };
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
  "review-story": "Review the whole story",
  "rewrite-story": "Rewrite the story",
  "review-chapter": "Review chapter",
  "repair-chapter": "Repair chapter",
  outline: "Outline",
  narrate: "Narrate",
  "find-footage": "Find scenes",
  "choose-footage": "Choose footage",
  "choose-graphics": "Choose graphics",
  background: "Brand background",
  realize: "Scene",
  layout: "Scene order",
  "check-scene": "Check scene",
  "check-narration": "Check narration",
  render: "Render",
  "check-render": "Check video",
  direct: "Direct the cut",
  "watch-draft": "Watch the draft",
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

const OUTCOME_LABEL: Record<ReportStep["outcome"], string> = { ran: "made", reused: "reused", skipped: "skipped", failed: "failed" };

/**
 * A step's outcome and reason as the report shows them after the step's name (#368). The ledger words a made step's
 * reason as the state that made it run ("not realized yet", "changed: title"); the report says what the step did
 * instead, made for the first time or made again because its inputs changed. Only the wording shown changes: the
 * ledger's reasons are kept as recorded, and one this does not know is shown as recorded.
 */
export function stepOutcome(step: Pick<ReportStep, "outcome" | "why">): string {
  const label = OUTCOME_LABEL[step.outcome] ?? step.outcome;
  if (step.outcome !== "ran") return `${label}: ${step.why}`;
  const first = /^(?:not|no) \w+ yet(?:; (.+))?$/.exec(step.why);
  if (first) return `made for the first time${first[1] ? `; ${first[1]}` : ""}`;
  const inputs = /^changed: (.+)$/.exec(step.why);
  if (inputs) {
    const names = inputs[1].split(", ");
    return `made again: ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`} changed`;
  }
  // Said only when the step had run before: a chapter's review whose inputs changed, a claim checked against other words.
  if (/^its .+ changed$|changed since it was verified$/.test(step.why)) return `made again: ${step.why}`;
  if (step.why === "the plan changed or no video yet") return "made: a new video, since the plan changed or there was none";
  // Recorded on a scene's first check as on a later one.
  if (step.why === "scene or check changed") return "made: the scene checked as it is now";
  // A revision may keep the line's words, changing only its claim links, when every claim it cites can still be narrated.
  if (step.why === "a claim this line cites changed") return "made: the line brought up to date with a changed claim it cites";
  // The video's check checks a video; it makes none. Its reason is recorded for a video checked again too (after a
  // check that could not measure, or a newer validator), so it names no new video.
  if (step.why === "a new video") return "made: the video checked as it is now";
  // A run that only corrects also says what each correction did (#580).
  const round = /^round (\d+ of \d+): (\d+ material findings?)(?:; (.+))?$/.exec(step.why);
  if (round) return `made: repair round ${round[1]}, for ${round[2]}${round[3] ? `; ${round[3]}` : ""}`;
  return `made: ${step.why}`;
}

/**
 * Notes that only repeat a decision about the same scene (#368): a scene whose clips were edited by hand is kept as the
 * person left it, which the decision about that scene already says.
 */
const REPEATS_DECISION: Readonly<Record<string, ReadonlySet<string>>> = { hand_edited: new Set(["hand_edit_kept", "hand_made_kept"]) };

/** The pass's findings as the report lists them: the decisions, then the notes, none repeating a decision. */
export function reportFindings(report: AutopilotRunView["report"]): { decisions: Finding[]; notes: Finding[] } {
  const findings = report?.findings ?? [];
  const decisions = findings.filter((f) => f.severity === "material");
  const repeats = (f: Finding) => f.sceneId !== undefined && decisions.some((d) => d.sceneId === f.sceneId && REPEATS_DECISION[f.code]?.has(d.code));
  return { decisions, notes: findings.filter((f) => f.severity !== "material" && !repeats(f)) };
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
export function reportHeadline(report: NonNullable<AutopilotRunView["report"]>, production?: Pick<Production, "script">): string {
  return `Pass ${report.pass}: ${passSummary(report, production)}`;
}

/**
 * `production`, the production as the editor shows it, tells an editorial finding whose line changed since the review
 * judged it (#368): the person rewrote it, or it is gone, so it asks nothing more of them, and the line is said to have
 * changed instead of needing their decision, as its mark in the Outline says. A line another material finding still
 * names needs their decision all the same. Without it, every finding is taken as current.
 */
function passSummary(report: NonNullable<AutopilotRunView["report"]>, production?: Pick<Production, "script">): string {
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
  const now = production ? scriptLines(production) : null;
  const stale = (f: Finding, id: string) => now !== null && isEditorialLine(f.code) && lineChanged(f, id, now);
  const named = new Set(material.flatMap((f) => lineIdsOf(f).filter((id) => !stale(f, id))));
  const lines = named.size;
  const changedLines = new Set(material.flatMap((f) => lineIdsOf(f).filter((id) => stale(f, id) && !named.has(id)))).size;
  const others = material.filter((f) => isDecision(f.code) && lineIdsOf(f).length === 0).length;
  const asks = [...(lines > 0 ? [`${lines} ${lines === 1 ? "line" : "lines"}`] : []), ...(others > 0 ? [`${others}${lines > 0 ? " other" : ""} ${others === 1 ? "finding" : "findings"}`] : [])];
  const parts = [
    ...(ran > 0 ? [`${count(ran)} made`] : []),
    ...(heldBack.length > 0 ? [`${listed([...new Set(heldBack.map(stepName))])} skipped`] : []),
    ...(failed > 0 ? [`${count(failed)} failed`] : []),
    ...(asks.length > 0 ? [`${asks.join(" and ")} ${lines + others === 1 ? "needs" : "need"} your decision`] : []),
    ...(changedLines > 0 ? [`${changedLines} ${changedLines === 1 ? "line changed since it was" : "lines changed since they were"} reviewed`] : []),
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
export function reportHeading(run: Pick<AutopilotRunView, "state" | "active" | "passes" | "report">, production?: Pick<Production, "script">): ReportHeading {
  const missing = unreportedPass(run);
  const note = missing && (missing.unfinished ? `Pass ${missing.pass} did not finish, or never started; nothing it did is listed here.` : `Pass ${missing.pass} left no report, so its steps are not listed here.`);
  if (!run.report) {
    // A pass the run counted ended, so "no pass has finished" would contradict the note naming its missing report.
    const headline = run.passes > 0 ? "No pass report to show yet." : run.active || run.state === "running" ? "The first pass is starting." : "No pass has finished yet.";
    return { headline, note };
  }
  if (!missing) return { headline: reportHeadline(run.report, production), note: null };
  return { headline: `Pass ${run.report.pass}, ${missing.unfinished ? "the last to finish" : "the last reported"}: ${passSummary(run.report, production)}`, note };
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
 * recorded nothing for the line (a report from before #356), or whose record of it is malformed (#368), is taken as
 * current.
 */
export function editorialLineMarks(report: AutopilotRunView["report"], production: Pick<Production, "script">): Map<string, EditorialLineMark[]> {
  const lines = scriptLines(production);
  const out = new Map<string, EditorialLineMark[]>();
  for (const f of report?.findings ?? []) {
    if (!isEditorialLine(f.code)) continue;
    for (const id of lineIdsOf(f)) out.set(id, [...(out.get(id) ?? []), { code: f.code, message: f.message, changed: lineChanged(f, id, lines) }]);
  }
  for (const marks of out.values()) marks.sort((a, b) => Number(a.code !== "editorial_open") - Number(b.code !== "editorial_open"));
  return out;
}

/** The lines a finding names. The server always writes a list of ids; anything else, from a damaged or hand-edited report, names none (#368). */
function lineIdsOf(f: Finding): string[] {
  const ids: unknown = f.lineIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

const isEditorialLine = (code: string): code is EditorialLineMark["code"] => code === "editorial_open" || code === "editorial_on_your_line";

function scriptLines(production: Pick<Production, "script">): Map<string, { text: string; claimIds: string[] }> {
  return new Map((production.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
}

/**
 * What a finding recorded a line said when it was reviewed (#356), or undefined when it recorded nothing for it. The
 * server always records text and claim links; an entry without them is from a damaged or hand-edited report and is
 * taken as no record (#368), so it never throws while the panel draws.
 */
function recordedLine(f: Finding, id: string): { text: string; claimIds: string[] } | undefined {
  const contents: unknown = f.lineContents;
  if (typeof contents !== "object" || contents === null || Array.isArray(contents) || !Object.hasOwn(contents, id)) return undefined;
  const was = (contents as Record<string, unknown>)[id] as { text?: unknown; claimIds?: unknown } | null;
  if (typeof was !== "object" || was === null || typeof was.text !== "string" || !Array.isArray(was.claimIds)) return undefined;
  return { text: was.text, claimIds: was.claimIds as string[] };
}

/** Whether the line is no longer what the finding recorded (its text or claim links differ, or it is gone). */
function lineChanged(f: Finding, id: string, lines: ReadonlyMap<string, { text: string; claimIds: string[] }>): boolean {
  const was = recordedLine(f, id);
  if (!was) return false;
  const now = lines.get(id);
  return !now || now.text !== was.text || now.claimIds.length !== was.claimIds.length || now.claimIds.some((c, i) => c !== was.claimIds[i]);
}

/** The server words reasons as clauses; the panel shows them as sentences. */
export function reasonSentence(reason: string): string {
  return reason.charAt(0).toUpperCase() + reason.slice(1) + (/[.!?]$/.test(reason) ? "" : ".");
}
