/**
 * The generation screen's stages (#498), from what the run really did: the
 * steps of the pass under way (`progress`) or, when none runs, of its latest
 * report. A stage is reached only when one of its steps is recorded; nothing
 * is estimated, and no percentage is made up. Pure, so the mapping is tested.
 */
import type { ReportStep, StepKind } from "@/lib/video/autopilot/types";
import type { AutopilotRunView } from "./types";

export type StageId = "research" | "verify" | "script" | "review" | "narrate" | "assemble" | "check" | "render" | "watch";
export type StageState = "done" | "active" | "waiting" | "failed" | "skipped";

export interface GenerationStage {
  id: StageId;
  label: string;
  state: StageState;
  /** What its steps came to, when that says something: "12 checked", "6 scenes". */
  detail: string | null;
}

const ORDER: readonly StageId[] = ["research", "verify", "script", "review", "narrate", "assemble", "check", "render", "watch"];

const STAGE_OF: Record<StepKind, StageId> = {
  research: "research",
  "verify-claim": "verify",
  outline: "script",
  script: "script",
  "revise-line": "script",
  "line-seen": "script",
  "review-story": "review",
  "rewrite-story": "review",
  "review-chapter": "review",
  "repair-chapter": "review",
  narrate: "narrate",
  "find-footage": "research",
  "search-footage": "assemble",
  "choose-footage": "assemble",
  "choose-graphics": "assemble",
  background: "assemble",
  realize: "assemble",
  layout: "assemble",
  "check-scene": "check",
  "check-narration": "check",
  render: "render",
  "check-render": "render",
  direct: "assemble",
  "watch-draft": "watch",
};

function labelOf(id: StageId, fromSource: boolean): string {
  switch (id) {
    case "research":
      return fromSource ? "Analysing the source material" : "Researching the topic";
    case "verify":
      return fromSource ? "Checking each point against the footage" : "Checking the facts";
    case "script":
      return "Writing the script";
    case "review":
      return "Reviewing the story";
    case "narrate":
      return "Creating the narration";
    case "assemble":
      return fromSource ? "Selecting footage and assembling the timeline" : "Assembling the timeline";
    case "check":
      return "Checking the cut";
    case "render":
      return "Rendering the video";
    case "watch":
      return "Watching the draft and improving it";
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function detailOf(id: StageId, steps: readonly Pick<ReportStep, "kind" | "unit" | "outcome">[]): string | null {
  const done = steps.filter((s) => s.outcome === "ran" || s.outcome === "reused");
  const units = (kind: StepKind) => new Set(done.filter((s) => s.kind === kind).map((s) => s.unit)).size;
  if (id === "verify" && units("verify-claim") > 0) return plural(units("verify-claim"), "point checked", "points checked");
  if (id === "review" && units("review-chapter") > 0) return plural(units("review-chapter"), "chapter reviewed", "chapters reviewed");
  if (id === "narrate" && units("narrate") > 0) return plural(units("narrate"), "scene narrated", "scenes narrated");
  if (id === "assemble" && units("realize") > 0) return plural(units("realize"), "scene assembled", "scenes assembled");
  return null;
}

/** How often the draft was watched so far; the stages before it run again with what each look changed. */
function watched(draft: AutopilotRunView["draft"]): string | null {
  if (!draft || draft.looks === 0) return null;
  return draft.done ? "Watched and finished" : `Watched ${draft.looks === 1 ? "once" : "twice"}; the improvements are being made`;
}

export interface StageInput {
  run: Pick<AutopilotRunView, "state" | "active" | "report" | "progress" | "draft">;
  /** Whether the run reads a source collection rather than the web. */
  fromSource: boolean;
  /** Whether the run narrates: a cap is set. */
  narrated: boolean;
}

/**
 * Each stage in pipeline order. While a pass runs, the stage of its latest
 * step is `active` and every stage before it `done`; before its first step,
 * the first stage is active. With no pass running, a stage whose steps all
 * ran or were reused is `done`, one with a failed step `failed`, and the rest
 * `waiting`, as is one whose steps were all passed over. Narration off makes its stage `skipped`.
 * A draft watched to the end stays so, whatever runs after it.
 */
export function generationStages({ run, fromSource, narrated }: StageInput): GenerationStage[] {
  const live = run.progress ?? null;
  const steps = live ? live.steps : (run.report?.steps ?? []);
  const reached = new Set(steps.map((s) => STAGE_OF[s.kind]));
  const failed = new Set(steps.filter((s) => s.outcome === "failed").map((s) => STAGE_OF[s.kind]));
  // The stage under way is the phase the pass is in; a step is reported only once it ends, so the last one is a stage behind.
  const latest = live ? (live.current ? STAGE_OF[live.current] : steps.length > 0 ? STAGE_OF[steps[steps.length - 1].kind] : ORDER[0]) : null;
  const latestIndex = latest ? ORDER.indexOf(latest) : -1;

  // Only a run that watches its draft (#584) has that stage.
  return ORDER.filter((id) => id !== "watch" || run.draft).map((id, index) => {
    const own = steps.filter((s) => STAGE_OF[s.kind] === id);
    const base = { id, label: labelOf(id, fromSource), detail: id === "watch" ? watched(run.draft) : id === "narrate" && run.draft?.standIn ? "In a stand-in voice until the draft is right" : detailOf(id, own) };
    if (id === "narrate" && !narrated) return { ...base, state: "skipped" as const, detail: "Narration is off" };
    // The watching is over for good: a pass after it looks at nothing again, which does not make it still to come.
    if (id === "watch" && run.draft?.done && !failed.has(id)) return { ...base, state: run.draft.looks > 0 ? ("done" as const) : ("skipped" as const) };
    if (live) {
      if (index < latestIndex) return { ...base, state: reached.has(id) && failed.has(id) ? ("failed" as const) : ("done" as const) };
      if (index === latestIndex) return { ...base, state: "active" as const };
      return { ...base, state: "waiting" as const };
    }
    if (failed.has(id)) return { ...base, state: "failed" as const };
    // A stage whose steps were all passed over (a render waiting on a scene, say) has not happened yet.
    if (own.some((s) => s.outcome === "ran" || s.outcome === "reused")) return { ...base, state: "done" as const };
    return { ...base, state: "waiting" as const };
  });
}

/** Whether the latest report rendered and checked a video: the draft is ready to watch. */
export function draftRendered(run: Pick<AutopilotRunView, "report">): boolean {
  const steps = run.report?.steps ?? [];
  return steps.some((s) => s.kind === "check-render" && (s.outcome === "ran" || s.outcome === "reused"));
}
