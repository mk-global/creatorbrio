/**
 * The automatic-production panel's wording (#284): it never calls a video
 * current while it is not, and never quiet while a person has to decide.
 * The report itself is rendered to HTML as the server renders it (#335).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AutopilotReport } from "@/components/studio/AutopilotReport";
import type { Finding, ReportStep } from "@/lib/video/autopilot/types";
import { autopilotStatus, editorialLineMarks, panelView, passToReload, reasonSentence, reportHeading, reportHeadline, stageLabel, stepName } from "@/lib/video/studio/autopilot-status";
import type { AutopilotRunView } from "@/lib/video/studio/types";
import type { Production } from "@/types/production";

function report(steps: Partial<ReportStep>[], findings: Partial<Finding>[] = []): NonNullable<AutopilotRunView["report"]> {
  return {
    pass: 3,
    startedAt: "2026-11-30T00:00:00.000Z",
    endedAt: "2026-11-30T00:00:01.000Z",
    trigger: "edit",
    state: "idle",
    committedChangeSets: 0,
    costUsd: 0,
    steps: steps as ReportStep[],
    findings: findings as Finding[],
  };
}

const reused = { kind: "realize", unit: "scene-1", outcome: "reused", why: "unchanged" } as const;
const ran = { kind: "render", unit: "p", outcome: "ran", why: "the plan changed" } as const;
const failed = { kind: "render", unit: "p", outcome: "failed", why: "the render failed" } as const;

describe("the panel's state", () => {
  it("says up to date only for an idle run with nothing for the person to decide", () => {
    expect(autopilotStatus({ state: "idle", active: false, report: report([reused]) })).toEqual({ label: "Up to date", tone: "neutral" });
    expect(autopilotStatus({ state: "idle", active: false, report: report([reused], [{ code: "hand_edited", severity: "info", message: "kept" }]) })).toEqual({ label: "Up to date", tone: "neutral" });
  });

  it("says that only the preview is up to date while the finished video waits for editing to stop (#556)", () => {
    const due = { state: "idle" as const, active: false, report: report([reused]), renderDue: true, reason: null };
    expect(panelView(due, "review", null, null)).toMatchObject({ status: { label: "Preview up to date" }, stage: null, line: "The finished video is made again once you stop editing." });
    expect(autopilotStatus({ ...due, active: true }).label).toBe("Working");
  });

  it("asks for a decision when an idle run's latest pass left a material finding", () => {
    const status = autopilotStatus({ state: "idle", active: false, report: report([reused], [{ code: "hand_edit_kept", severity: "material", message: "will not overwrite your edit", sceneId: "scene-2" }]) });
    // Nothing failed, so it is the brand's Warning, not an Alert (#335).
    expect(status).toEqual({ label: "Needs your decision", tone: "decision" });
  });

  it("says working, never up to date, while a pass runs or an edit's pass is due", () => {
    expect(autopilotStatus({ state: "idle", active: true, report: report([reused]) })).toEqual({ label: "Working", tone: "neutral" });
    expect(autopilotStatus({ state: "running", active: false, report: null }).label).toBe("Working");
    expect(autopilotStatus({ state: "idle", active: true, report: report([reused], [{ code: "hand_edit_kept", severity: "material", message: "kept" }]) }).label).toBe("Working");
  });

  it("says waiting, never up to date, while the video is not current", () => {
    expect(autopilotStatus({ state: "waiting", active: false, report: report([]) })).toEqual({ label: "Waiting", tone: "neutral" });
  });

  it("marks failures and budget stops for attention", () => {
    expect(autopilotStatus({ state: "failed", active: false, report: null }).tone).toBe("attention");
    expect(autopilotStatus({ state: "budget_exhausted", active: false, report: null })).toEqual({ label: "Budget reached", tone: "attention" });
    // Redo, a restored version and recovery pause too; the reason line says which.
    expect(autopilotStatus({ state: "paused_for_history", active: false, report: null }).label).toBe("Paused");
  });
});

describe("the latest pass's headline", () => {
  it("tells a pass that stopped before any step from one that found nothing to do", () => {
    expect(reportHeadline(report([]))).toBe("Pass 3: no steps run");
    expect(reportHeadline(report([reused, reused]))).toBe("Pass 3: nothing needed doing");
    expect(reportHeadline(report([reused, ran]))).toBe("Pass 3: 1 step made");
    expect(reportHeadline(report([ran, ran]))).toBe("Pass 3: 2 steps made");
  });

  it("never says nothing needed doing when a step failed", () => {
    expect(reportHeadline(report([reused, failed]))).toBe("Pass 3: 1 step failed");
    expect(reportHeadline(report([ran, failed, failed]))).toBe("Pass 3: 1 step made, 2 steps failed");
  });

  it("names the steps a finding held back instead of saying nothing needed doing", () => {
    const render = { kind: "render", unit: "p", outcome: "skipped", why: "cannot be exported" } as const;
    const cannotExport = { code: "cannot_export", severity: "material", message: "this revision cannot be exported: invalid_timeline" } as const;
    expect(reportHeadline(report([reused, render], [cannotExport]))).toBe("Pass 3: Render skipped");
    const scene2 = { kind: "realize", unit: "scene-2", outcome: "skipped", why: "title_too_long" } as const;
    const tooLong = { code: "title_too_long", severity: "material", sceneId: "scene-2", message: "the title must be 1 to 80 characters" } as const;
    expect(reportHeadline(report([reused, scene2], [tooLong]))).toBe("Pass 3: Scene 2 skipped");
    expect(reportHeadline(report([ran, scene2, render], [tooLong, cannotExport]))).toBe("Pass 3: 1 step made, Scene 2 and Render skipped");
    const many = [1, 2, 3, 4].map((n) => ({ kind: "realize", unit: `scene-${n}`, outcome: "skipped", why: "unusable_text" }) as const);
    expect(reportHeadline(report(many, many.map((s) => ({ ...tooLong, sceneId: s.unit }))))).toBe("Pass 3: Scene 1, Scene 2 and 2 more skipped");
  });

  it("does not name a step skipped because it is the person's, or one another scene's finding does not concern", () => {
    const held = { kind: "realize", unit: "scene-1", outcome: "skipped", why: "edited by hand; never regenerated" } as const;
    expect(reportHeadline(report([reused, held]))).toBe("Pass 3: nothing needed doing");
    const otherScene = { code: "title_too_long", severity: "material", sceneId: "scene-2", message: "the title must be 1 to 80 characters" } as const;
    expect(reportHeadline(report([held], [otherScene]))).toBe("Pass 3: nothing needed doing");
    const info = { code: "note", severity: "info", message: "a note" } as const;
    const background = { kind: "background", unit: "p", outcome: "skipped", why: "the background was chosen by a person; it is kept" } as const;
    expect(reportHeadline(report([background], [info]))).toBe("Pass 3: nothing needed doing");
  });

  it("names a person's scene the pass left a finding about, since the finding asks for a decision", () => {
    const kept = { kind: "realize", unit: "scene-2", outcome: "skipped", why: "edited by hand; never regenerated" } as const;
    const handEditKept = { code: "hand_edit_kept", severity: "material", sceneId: "scene-2", message: "this scene's clips were edited by hand, and its title changed since" } as const;
    expect(reportHeadline(report([reused, kept], [handEditKept]))).toBe("Pass 3: Scene 2 skipped");
    const madeByHand = { kind: "realize", unit: "scene-1", outcome: "skipped", why: "made by hand; left as it is" } as const;
    const handMadeKept = { code: "hand_made_kept", severity: "material", sceneId: "scene-1", message: "this scene was made by hand; it gets no title card from automatic production" } as const;
    expect(reportHeadline(report([reused, madeByHand], [handMadeKept]))).toBe("Pass 3: Scene 1 skipped");
  });

  it("does not name the person's background beside a finding about the whole production", () => {
    const background = { kind: "background", unit: "p", outcome: "skipped", why: "the background was chosen by a person; it is kept" } as const;
    const render = { kind: "render", unit: "p", outcome: "skipped", why: "cannot be exported" } as const;
    const cannotExport = { code: "cannot_export", severity: "material", message: "this revision cannot be exported: invalid_timeline" } as const;
    expect(reportHeadline(report([background, render], [cannotExport]))).toBe("Pass 3: Render skipped");
    const renderFailed = { code: "render_failed", severity: "material", message: "the render failed" } as const;
    expect(reportHeadline(report([background, failed], [renderFailed]))).toBe("Pass 3: 1 step failed");
    const wrongCanvas = { code: "wrong_canvas", severity: "material", message: "the video is not 1920x1080" } as const;
    expect(reportHeadline(report([background, ran], [wrongCanvas]))).toBe("Pass 3: 1 step made");
  });

  it("counts the script lines a finding is about instead of saying nothing needed doing beside \"Needs your decision\" (#345)", () => {
    const skipped = { kind: "revise-line", unit: "line-3", outcome: "skipped", why: "this line is yours; it is never rewritten" } as const;
    const changed: Partial<Finding> = { code: "claim_changed_under_edited_line", severity: "material", lineIds: ["line-3"], message: "a claim cited by a line you wrote or edited changed" };
    const held: Partial<Finding> = { code: "lines_held_from_narration", severity: "material", lineIds: ["line-1", "line-3", "line-5"], message: "3 lines cite a claim not assessed as supported" };
    // The panel and the headline agree: the state asks for a decision, so the headline does not say nothing was needed.
    expect(autopilotStatus({ state: "idle", active: false, report: report([reused, skipped], [changed]) }).label).toBe("Needs your decision");
    expect(reportHeadline(report([reused, skipped], [changed]))).toBe("Pass 3: 1 line needs your decision");
    // A line named by two findings counts once, and a held line has no step of its own.
    expect(reportHeadline(report([reused], [held]))).toBe("Pass 3: 3 lines need your decision");
    expect(reportHeadline(report([reused, skipped], [changed, held]))).toBe("Pass 3: 3 lines need your decision");
    expect(reportHeadline(report([ran, reused], [held]))).toBe("Pass 3: 1 step made, 3 lines need your decision");
    // A note about a line is not a decision.
    expect(reportHeadline(report([reused], [{ ...held, severity: "info" }]))).toBe("Pass 3: nothing needed doing");
  });
});

describe("the latest pass's headline, beside findings that name no line", () => {
  const wholeChapter: Partial<Finding> = { code: "editorial_open", severity: "material", message: "Why evenings matter, factual-accuracy: States a fact no cited claim supports. (the chapter as a whole, still open after 2 repair rounds)" };
  const title: Partial<Finding> = { code: "editorial_open", severity: "material", sceneId: "scene-1", message: "Why evenings matter, factual-accuracy: The title states a date no claim supports. (the title \"Why evenings matter\" on screen in scene 1)" };
  const theirs: Partial<Finding> = { code: "editorial_on_your_line", severity: "material", sceneId: "scene-2", message: "the title on screen, in a scene you decided, never rewritten" };
  const line: Partial<Finding> = { code: "editorial_open", severity: "material", lineIds: ["line-2"], message: "Why evenings matter, repetition: Repeats the hook." };

  it("counts a finding about a chapter as a whole, which waits for the person as a line does, instead of saying nothing needed doing beside \"Needs your decision\"", () => {
    // The panel and the headline agree: the state asks for a decision, so the headline does not say nothing was needed.
    expect(autopilotStatus({ state: "idle", active: false, report: report([reused], [wholeChapter]) }).label).toBe("Needs your decision");
    expect(reportHeadline(report([reused], [wholeChapter]))).toBe("Pass 3: 1 finding needs your decision");
    expect(reportHeadline(report([reused], [wholeChapter, wholeChapter]))).toBe("Pass 3: 2 findings need your decision");
    expect(reportHeadline(report([ran, reused], [wholeChapter]))).toBe("Pass 3: 1 step made, 1 finding needs your decision");
  });

  it("counts a finding about a title on screen, in a scene the pass did not hold back and in one the person decided", () => {
    expect(autopilotStatus({ state: "idle", active: false, report: report([reused], [title]) }).label).toBe("Needs your decision");
    expect(reportHeadline(report([reused], [title]))).toBe("Pass 3: 1 finding needs your decision");
    expect(reportHeadline(report([reused], [theirs]))).toBe("Pass 3: 1 finding needs your decision");
    expect(reportHeadline(report([reused], [wholeChapter, title, theirs]))).toBe("Pass 3: 3 findings need your decision");
  });

  it("counts lines and these findings together, each by its own wording, and keeps the wording for lines alone", () => {
    expect(reportHeadline(report([reused], [line]))).toBe("Pass 3: 1 line needs your decision");
    expect(reportHeadline(report([reused], [line, wholeChapter]))).toBe("Pass 3: 1 line and 1 other finding need your decision");
    expect(reportHeadline(report([ran], [{ ...line, lineIds: ["line-1", "line-2", "line-3"] }, wholeChapter, title]))).toBe("Pass 3: 1 step made, 3 lines and 2 other findings need your decision");
  });

  it("does not count a note, which is not a decision, or a material finding of another kind", () => {
    expect(reportHeadline(report([reused], [{ ...wholeChapter, code: "editorial_note", severity: "info" }]))).toBe("Pass 3: nothing needed doing");
    expect(reportHeadline(report([reused], [{ code: "no_narratable_claims", severity: "info", message: "the script states no facts" }]))).toBe("Pass 3: nothing needed doing");
  });
});

describe("the editorial findings the Outline marks beside a line (#356)", () => {
  /** The production's script as the Outline has it now, with these lines. */
  const production = (...lines: { id: string; text: string; claimIds: string[] }[]) => ({ script: { origin: "generated", sections: [{ id: "sec-1", role: "point", lines: lines.map((l) => ({ speaker: "narrator", ...l })) }] } }) as unknown as Pick<Production, "script">;
  const open: Partial<Finding> = { code: "editorial_open", severity: "material", lineIds: ["line-2"], message: 'Why evenings matter, repetition: Repeats the hook. ("Most of us blame a bad night", still open after 2 repair rounds; suggested: Say what changes in the evening instead.)' };
  const yours: Partial<Finding> = { code: "editorial_on_your_line", severity: "material", lineIds: ["line-2"], message: 'Why evenings matter, clarity: Two ideas in one line. ("Most of us blame a bad night", in a scene you marked final; suggested: Keep one idea.)' };

  it("are the open and on-your-line findings that name a line, by line, open first, each with its whole message", () => {
    const wholeChapter: Partial<Finding> = { code: "editorial_open", severity: "material", message: "Why evenings matter, factual-accuracy: States a fact no cited claim supports. (the chapter as a whole, still open after 2 repair rounds)" };
    const note: Partial<Finding> = { code: "editorial_note", severity: "info", lineIds: ["line-3"], message: "a minor note" };
    const held: Partial<Finding> = { code: "lines_held_from_narration", severity: "material", lineIds: ["line-1"], message: "1 line cites a claim not assessed as supported" };
    const marks = editorialLineMarks(report([reused], [yours, wholeChapter, note, held, open, { ...yours, lineIds: ["line-4", "line-5"] }]), production());
    expect([...marks.keys()].sort()).toEqual(["line-2", "line-4", "line-5"]);
    expect(marks.get("line-2")).toEqual([
      { code: "editorial_open", message: open.message, changed: false },
      { code: "editorial_on_your_line", message: yours.message, changed: false },
    ]);
    expect(marks.get("line-4")).toEqual([{ code: "editorial_on_your_line", message: yours.message, changed: false }]);
  });

  it("are none without a report", () => {
    expect(editorialLineMarks(null, production()).size).toBe(0);
    expect(editorialLineMarks(report([reused]), production()).size).toBe(0);
  });

  it("say a line changed since the pass reviewed it, by its text or its claim links, and only then", () => {
    const reviewed = { text: "Most of us blame a bad night on the coffee.", claimIds: ["claim-1"] };
    for (const finding of [open, yours]) {
      const recorded = { ...finding, lineContents: { "line-2": reviewed } };
      const changed = (line: { text: string; claimIds: string[] } | null) => editorialLineMarks(report([reused], [recorded]), production(...(line ? [{ id: "line-2", ...line }] : []))).get("line-2")![0].changed;
      expect(changed(reviewed)).toBe(false);
      // Rewritten in the Outline: new words, and the links cleared.
      expect(changed({ text: "My own words about coffee.", claimIds: [] })).toBe(true);
      expect(changed({ ...reviewed, text: "My own words about coffee." })).toBe(true);
      // Only the links changed, as an agent or an API client may: the line is the person's then too.
      expect(changed({ ...reviewed, claimIds: [] })).toBe(true);
      expect(changed({ ...reviewed, claimIds: ["claim-1", "claim-2"] })).toBe(true);
      // Deleted from the script.
      expect(changed(null)).toBe(true);
    }
  });

  it("read as current when the report did not record what the line said, as a report from before #356 did not", () => {
    const now = production({ id: "line-2", text: "Words written since.", claimIds: [] }, { id: "constructor", text: "A line with an awkward id.", claimIds: [] });
    expect(editorialLineMarks(report([reused], [open]), now).get("line-2")).toEqual([{ code: "editorial_open", message: open.message, changed: false }]);
    // What was recorded for one line says nothing about another, whatever its id.
    const other = { ...open, lineIds: ["line-2", "constructor"], lineContents: { "line-2": { text: "Words written since.", claimIds: [] } } };
    expect(editorialLineMarks(report([reused], [other]), now).get("constructor")).toEqual([{ code: "editorial_open", message: open.message, changed: false }]);
  });
});

describe("reasons", () => {
  it("are shown as sentences", () => {
    expect(reasonSentence("an agent run is open; automatic production waits until it ends")).toBe("An agent run is open; automatic production waits until it ends.");
    expect(reasonSentence("raise it to continue.")).toBe("Raise it to continue.");
  });
});

describe("the panel's stage words", () => {
  const status = (s: Parameters<typeof autopilotStatus>[0]) => autopilotStatus(s);
  it("says ready for review only while the run is up to date", () => {
    expect(stageLabel("review", status({ state: "idle", active: false, report: report([reused]) }))).toBe("Ready for your review");
    // A stage only moves forward, so after an edit, a stop, a failure or a reached budget the current revision has no checked video.
    for (const run of [
      { state: "idle", active: true, report: report([reused]) },
      { state: "stopped", active: false, report: report([ran]) },
      { state: "failed", active: false, report: report([ran]) },
      { state: "budget_exhausted", active: false, report: null },
      { state: "waiting", active: false, report: report([]) },
      { state: "idle", active: false, report: report([reused], [{ code: "hand_edit_kept", severity: "material", message: "kept", sceneId: "scene-2" }]) },
    ] as const) {
      expect(stageLabel("review", status(run))).toBeNull();
    }
  });

  it("names earlier stages whatever the run is doing", () => {
    expect(stageLabel("storyboard", status({ state: "running", active: true, report: null }))).toBe("Outline ready");
    expect(stageLabel("brief", status({ state: "stopped", active: false, report: null }))).toBe("Planning");
  });
});

describe("the panel as a whole", () => {
  const run = (over: Partial<Pick<AutopilotRunView, "state" | "active" | "report" | "reason">>) =>
    ({ state: "idle", active: false, report: report([reused]), reason: null, ...over }) as Pick<AutopilotRunView, "state" | "active" | "report" | "reason">;

  it("offers the one control that fits the run", () => {
    expect(panelView(run({ state: "running", active: true }), "storyboard", null, null).control).toBe("stop");
    expect(panelView(run({ active: true }), "review", null, null).control).toBe("stop");
    expect(panelView(run({ state: "paused_for_history" }), "review", null, null).control).toBe("continue");
    for (const state of ["stopped", "failed", "budget_exhausted", "interrupted", "waiting"] as const) expect(panelView(run({ state }), "review", null, null).control).toBe("resume");
    expect(panelView(run({}), "review", null, null)).toMatchObject({ control: null, controlsEnabled: true, stage: "Ready for your review" });
    // An idle run whose latest pass left a material finding offers Resume, which the finding's advice asks for (a voice or a key set outside the production).
    const held = run({ report: { pass: 3, committedChangeSets: 0, steps: [], findings: [{ code: "narration_no_voice", severity: "material", message: "No narration voice is chosen" }] } as never });
    expect(panelView(held, "review", null, null).control).toBe("resume");
    // An info finding is no decision: nothing to resume.
    const noted = run({ report: { pass: 3, committedChangeSets: 0, steps: [], findings: [{ code: "narration_budget_not_set", severity: "info", message: "No narration budget is set" }] } as never });
    expect(panelView(noted, "review", null, null).control).toBe(null);
    // Unless Resume is what settles it: pictures not chosen for the narration, while they can still be chosen (#536).
    const unchosen = (more: Partial<Finding>) => run({ report: { pass: 3, committedChangeSets: 0, steps: [], findings: [{ code: "footage_not_chosen", severity: "info", message: "The pictures were not chosen", ...more }] } as never });
    expect(panelView(unchosen({ resumable: true }), "review", null, null)).toMatchObject({ control: "resume", status: { label: "Up to date" } });
    expect(panelView(unchosen({}), "review", null, null).control).toBe(null);
  });

  it("shows a control's answer, else the run's reason", () => {
    expect(panelView(run({ state: "stopped", reason: "stopped by the person" }), "review", null, null).line).toBe("Stopped by the person.");
    expect(panelView(run({ state: "stopped", reason: "stopped by the person" }), "review", null, "Budget raised.").line).toBe("Budget raised.");
  });

  it("when the run cannot be read, says so, shows nothing as current and offers no control", () => {
    // A stage that is named whatever the run is doing, so leaving it out is the problem branch's decision.
    const view = panelView(run({ state: "running", active: true }), "storyboard", "the server did not answer", "Budget raised.");
    expect(view).toEqual({
      status: { label: "Not reachable", tone: "attention" },
      working: false,
      stage: null,
      control: null,
      controlsEnabled: false,
      line: "The server did not answer. Showing what the run last reported (working).",
    });
  });
});

describe("reloading the editor after a pass", () => {
  const withPass = (pass: number, committedChangeSets: number) => ({ report: { ...report([ran]), pass, committedChangeSets } });

  it("reloads on the first read when the latest pass committed changes", () => {
    expect(passToReload(undefined, withPass(1, 3))).toEqual({ mark: "1:3", reload: true });
  });

  it("does not reload for a pass already seen, one that committed nothing, or no pass", () => {
    expect(passToReload("1:3", withPass(1, 3))).toEqual({ mark: "1:3", reload: false });
    expect(passToReload("1:3", withPass(2, 0))).toEqual({ mark: "2:0", reload: false });
    expect(passToReload(undefined, { report: null })).toEqual({ mark: null, reload: false });
  });

  it("reloads for a new pass that committed changes", () => {
    expect(passToReload("1:3", withPass(2, 1))).toEqual({ mark: "2:1", reload: true });
  });

  it("reloads when passes were skipped over since the last read, since an unseen one may have committed", () => {
    expect(passToReload("1:3", withPass(3, 0))).toEqual({ mark: "3:0", reload: true });
    // The first read: passes before the latest went by unseen since the editor loaded.
    expect(passToReload(undefined, withPass(2, 0))).toEqual({ mark: "2:0", reload: true });
    expect(passToReload(undefined, withPass(1, 0))).toEqual({ mark: "1:0", reload: false });
    // No pass at the last read, and the latest is not the first: an earlier one went unseen.
    expect(passToReload(null, withPass(2, 0))).toEqual({ mark: "2:0", reload: true });
    expect(passToReload(null, withPass(1, 0))).toEqual({ mark: "1:0", reload: false });
  });
});

describe("the latest pass's headline, beside narration findings (#348)", () => {
  it("counts a material narration finding as a decision, as the panel does, and never says nothing needed doing", () => {
    const narrate = { kind: "narrate", unit: "p", outcome: "skipped", why: "the silent version is made" } as const;
    const notSetUp: Partial<Finding> = { code: "narration_engine_not_set_up", severity: "material", message: "No narration engine is set up, so the video is silent" };
    const mismatch: Partial<Finding> = { code: "narration_mismatch", severity: "material", sceneId: "scene-2", message: "the narration may not say what this scene's lines say" };
    const heldSilent: Partial<Finding> = { code: "held_scene_not_narrated", severity: "material", sceneId: "scene-1", message: "this scene was marked final by the person, so automatic production does not narrate it" };
    expect(autopilotStatus({ state: "idle", active: false, report: report([reused, narrate], [notSetUp]) }).label).toBe("Needs your decision");
    expect(reportHeadline(report([reused, narrate], [notSetUp]))).toBe("Pass 3: 1 finding needs your decision");
    expect(reportHeadline(report([reused], [mismatch, heldSilent]))).toBe("Pass 3: 2 findings need your decision");
    // A note about narration is not a decision.
    expect(reportHeadline(report([reused], [{ code: "narration_budget_not_set", severity: "info", message: "No narration budget is set" }]))).toBe("Pass 3: nothing needed doing");
  });

  it("names the narration steps in plain words", () => {
    expect(stepName({ kind: "narrate", unit: "scene-2" })).toBe("Narrate 2");
    expect(stepName({ kind: "check-narration", unit: "scene-3" })).toBe("Check narration 3");
  });
});

describe("the report after a pass that left none (#335)", () => {
  const view = (over: Partial<Pick<AutopilotRunView, "state" | "active" | "passes" | "report">>) =>
    ({ state: "idle", active: false, passes: 3, report: report([reused]), ...over }) as Pick<AutopilotRunView, "state" | "active" | "passes" | "report">;

  it("names the report shown as the last pass to finish when the run is interrupted, and says the next pass is not listed", () => {
    // The real run's case: a pass the budget stopped, then one the server stopped after it had made the outline and scenes.
    const budgetStopped = { ...report([]), pass: 1, state: "budget_exhausted" as const };
    const interrupted = view({ state: "interrupted", passes: 1, report: budgetStopped });
    expect(reportHeading(interrupted)).toEqual({
      headline: "Pass 1, the last to finish: no steps run",
      note: "Pass 2 did not finish, or never started; nothing it did is listed here.",
    });
    // The run view looks the same when that pass never began (a Resume marked the run as running, then the server stopped
    // first or another process held the run's lease), so the note is true either way.
    expect(reportHeading(interrupted).note).toMatch(/did not finish, or never started/);
  });

  it("names it as the last reported when a later pass ended without writing its report", () => {
    expect(reportHeading(view({ passes: 4 }))).toEqual({ headline: "Pass 3, the last reported: nothing needed doing", note: "Pass 4 left no report, so its steps are not listed here." });
    // An interrupted run after an earlier pass's report went missing: the counted pass without a report is named, not the next.
    expect(reportHeading(view({ state: "interrupted", passes: 4 })).note).toBe("Pass 4 left no report, so its steps are not listed here.");
  });

  it("says nothing more when the report is the latest pass's, or while a pass works and the report is plainly the one before it", () => {
    expect(reportHeading(view({}))).toEqual({ headline: "Pass 3: nothing needed doing", note: null });
    expect(reportHeading(view({ state: "stopped" }))).toEqual({ headline: "Pass 3: nothing needed doing", note: null });
    expect(reportHeading(view({ state: "running", active: true }))).toEqual({ headline: "Pass 3: nothing needed doing", note: null });
    expect(reportHeading(view({ active: true }))).toEqual({ headline: "Pass 3: nothing needed doing", note: null });
  });

  it("says the first pass is starting only while it is", () => {
    expect(reportHeading(view({ state: "running", active: true, passes: 0, report: null }))).toEqual({ headline: "The first pass is starting.", note: null });
    expect(reportHeading(view({ state: "interrupted", passes: 0, report: null }))).toEqual({ headline: "No pass has finished yet.", note: "Pass 1 did not finish, or never started; nothing it did is listed here." });
    // A run that failed or was stopped before its first pass ran.
    expect(reportHeading(view({ state: "failed", passes: 0, report: null }))).toEqual({ headline: "No pass has finished yet.", note: null });
  });

  it("never says no pass has finished when one did and its report is missing", () => {
    // The first pass ended (the run counted it) but its report was never written: the server stopped between the two.
    expect(reportHeading(view({ passes: 1, report: null }))).toEqual({ headline: "No pass report to show yet.", note: "Pass 1 left no report, so its steps are not listed here." });
    expect(reportHeading(view({ state: "interrupted", passes: 1, report: null }))).toEqual({ headline: "No pass report to show yet.", note: "Pass 1 left no report, so its steps are not listed here." });
    // And a later pass working meanwhile is not the first.
    expect(reportHeading(view({ state: "running", active: true, passes: 1, report: null }))).toEqual({ headline: "No pass report to show yet.", note: null });
  });
});

describe("the report in the panel (#335)", () => {
  const decoded = (html: string) =>
    html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
  const runView = (over: Partial<AutopilotRunView>): AutopilotRunView => ({
    state: "idle",
    reason: null,
    active: false,
    passes: 3,
    budget: { capUsd: 5, spentUsd: 0, uncertainUsd: 0, narrationCharacters: 0, narrationUncertainCharacters: 0, narrationCapCharacters: null, otherPaidUsd: 0, estimate: true },
    report: report([reused]),
    ...over,
  });
  // Eleven steps, as three scenes make: the decision used to come after all of them.
  const steps = [1, 2, 3].flatMap((n) => [
    { kind: "realize", unit: `scene-${n}`, outcome: "reused", why: "unchanged" },
    { kind: "check-scene", unit: `scene-${n}`, outcome: "reused", why: "unchanged" },
    { kind: "narrate", unit: `scene-${n}`, outcome: "skipped", why: "no narration budget" },
  ]).concat([
    { kind: "render", unit: "p", outcome: "reused", why: "unchanged" },
    { kind: "check-render", unit: "p", outcome: "reused", why: "unchanged" },
  ]) as ReportStep[];
  const noVoice = { code: "narration_no_voice", severity: "material", message: "No narration voice is chosen, so the video is silent. Set this video's brand's voice on the Brands screen (Edit brand, then Narration voice), then press Resume" } as const;
  const handEdit = { code: "hand_edit_kept", severity: "material", sceneId: "scene-2", message: "this scene's clips were edited by hand, and its title changed since; automatic production will not overwrite your edit" } as const;
  const note = { code: "narration_budget_not_set", severity: "info", message: "No narration budget is set" } as const;

  it("lists every finding that asks for a decision, whole, before the steps, and notes after them", () => {
    const text = decoded(renderToStaticMarkup(createElement(AutopilotReport, { run: runView({ report: report(steps, [note, noVoice, handEdit]) }), brandId: "default" })));
    expect(text).toContain(noVoice.message);
    expect(text).toContain(`Scene 2: ${handEdit.message}`);
    const firstStep = text.indexOf("Scene 1 reused");
    expect(firstStep).toBeGreaterThan(-1);
    expect(text.indexOf(noVoice.message)).toBeLessThan(firstStep);
    expect(text.indexOf(handEdit.message)).toBeLessThan(firstStep);
    expect(text.indexOf(note.message)).toBeGreaterThan(text.indexOf("Check video reused"));
  });

  it("names an earlier pass's report as such after an interruption", () => {
    const text = decoded(renderToStaticMarkup(createElement(AutopilotReport, { run: runView({ state: "interrupted", passes: 1, report: { ...report([]), pass: 1 } }), brandId: "default" })));
    expect(text).toContain("Pass 1, the last to finish: no steps run");
    expect(text).toContain("Pass 2 did not finish, or never started; nothing it did is listed here.");
  });

  // #366's controls belong to decisions: the person chooses between paying for a take again and changing what it asks for, or sets a voice.
  const takeFailed = { code: "narration_take_failed", severity: "material", sceneId: "scene-2", retryCharacters: 1234, message: "this scene's narration failed (download_failed) after the narration engine charged 1234 characters for it" } as const;
  const panel = (over: Partial<AutopilotRunView>) =>
    renderToStaticMarkup(createElement(AutopilotReport, { run: runView({ report: report(steps, [note, noVoice, takeFailed]), ...over }), brandId: "brand one", retry: { busy: false, send: () => undefined } }));
  const decisionList = (html: string) => /<ul aria-label="Needs your decision"[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? "";

  it("keeps the voice link and Try once more with the decisions, in the Warning tone, before the steps (#366)", () => {
    const html = panel({ state: "failed" });
    const decisions = decisionList(html);
    expect(decisions).toMatch(/<a [^>]*href="\/brands\/brand%20one#voice"[^>]*>Set the brand(&#x27;|')s voice<\/a>/);
    expect(decisions).toContain("Try once more and resume");
    expect(decisions).toContain("About 1,234 characters for this scene, charged again");
    expect(html).toMatch(/<ul aria-label="Needs your decision" class="[^"]*border-warning\/40 bg-warning-surface/);
    const text = decoded(html);
    expect(text.indexOf("Try once more and resume")).toBeLessThan(text.indexOf("Scene 1 reused"));
    expect(text.indexOf("Set the brand's voice")).toBeLessThan(text.indexOf("Scene 1 reused"));
    // A note offers neither.
    expect(decoded(/<h3[^>]*>Notes<\/h3>([\s\S]*)$/.exec(html)![1])).not.toMatch(/Try once more|Set the brand/);
  });

  it("does not let Try once more be pressed on a report that is not the latest pass's (#335, #366)", () => {
    const pressable = (over: Partial<AutopilotRunView>) => /<button(?![^>]* disabled="")[^>]*>Try once more and resume<\/button>/.test(panel(over));
    expect(pressable({ state: "failed" })).toBe(true);
    expect(pressable({ state: "idle" })).toBe(true);
    // While a pass works, as #366 had it.
    expect(pressable({ state: "running", active: true })).toBe(false);
    // After an interrupted pass, or a pass that left no report: the request the finding names may no longer be the scene's.
    expect(pressable({ state: "interrupted" })).toBe(false);
    expect(pressable({ state: "failed", passes: 4 })).toBe(false);
    // Shown all the same, saying why: Resume reports the finding again with the scene's current request.
    for (const over of [{ state: "interrupted" as const }, { state: "failed" as const, passes: 4 }]) {
      const text = decoded(panel(over));
      expect(text).toContain("Press Resume first: this report is an earlier pass's, so this scene's request and its characters may have changed since.");
      expect(text).not.toContain("About 1,234 characters for this scene");
    }
    // While a pass works the button is disabled and states what it would spend, as #366 had it.
    expect(decoded(panel({ state: "running", active: true }))).toContain("About 1,234 characters for this scene, charged again");
  });
});

describe("the report's steps, notes and headline as the person reads them (#368)", () => {
  const decoded = (html: string) =>
    html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
  /** The text of each list item, as it reads. */
  const items = (html: string) => [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => decoded(m[1]).trim());
  const runView = (report: AutopilotRunView["report"]): AutopilotRunView => ({
    state: "idle",
    reason: null,
    active: false,
    passes: 3,
    budget: { capUsd: 5, spentUsd: 0, uncertainUsd: 0, narrationCharacters: 0, narrationUncertainCharacters: 0, narrationCapCharacters: null, otherPaidUsd: 0, estimate: true },
    report,
  });
  const rendered = (r: AutopilotRunView["report"], production?: Pick<Production, "script">) =>
    renderToStaticMarkup(createElement(AutopilotReport, { run: runView(r), brandId: "default", ...(production ? { production } : {}) } as Parameters<typeof AutopilotReport>[0]));

  it("says what a made step did, never the state before it (the ledger's reasons are unchanged)", () => {
    const steps = [
      { kind: "realize", unit: "scene-2", outcome: "ran", why: "not realized yet" },
      { kind: "verify-claim", unit: "claim-1", outcome: "ran", why: "not verified yet" },
      { kind: "review-chapter", unit: "chapter-1", outcome: "ran", why: "not reviewed yet" },
      { kind: "narrate", unit: "scene-4", outcome: "ran", why: "not narrated yet" },
      { kind: "research", unit: "p", outcome: "ran", why: "no research yet" },
      { kind: "outline", unit: "p", outcome: "ran", why: "no outline yet" },
      { kind: "background", unit: "p", outcome: "ran", why: "no background yet" },
      { kind: "script", unit: "p", outcome: "ran", why: "no script yet; no claim may be narrated, so it states no facts" },
      { kind: "realize", unit: "scene-3", outcome: "ran", why: "changed: durationMs, title" },
      { kind: "narrate", unit: "scene-1", outcome: "ran", why: "changed: lines" },
      { kind: "review-chapter", unit: "chapter-2", outcome: "ran", why: "its chapter and title changed" },
      { kind: "verify-claim", unit: "claim-2", outcome: "ran", why: "the claim changed since it was verified" },
      { kind: "render", unit: "p", outcome: "ran", why: "the plan changed or no video yet" },
      { kind: "check-scene", unit: "scene-2", outcome: "ran", why: "scene or check changed" },
      { kind: "revise-line", unit: "line-3", outcome: "ran", why: "a claim this line cites changed" },
      { kind: "repair-chapter", unit: "chapter-1", outcome: "ran", why: "round 1 of 2: 1 material finding" },
      { kind: "repair-chapter", unit: "chapter-2", outcome: "ran", why: "round 2 of 2: 3 material findings" },
      // In a run that only corrects, the reason goes on with what the corrections did (#580).
      { kind: "repair-chapter", unit: "chapter-3", outcome: "ran", why: "round 1 of 2: 1 material finding; 1 line reworded (words: 26 to 9), 3 parts of the answer left out, asking for more than a correction may do" },
      // The video's check checked a video, it made none; the same reason is recorded when a video is checked again.
      { kind: "check-render", unit: "p", outcome: "ran", why: "a new video" },
      // Reasons that already say what was done, and other outcomes, read as the ledger has them.
      { kind: "layout", unit: "p", outcome: "ran", why: "moved scene-2" },
      { kind: "realize", unit: "scene-1", outcome: "reused", why: "unchanged" },
      { kind: "realize", unit: "scene-5", outcome: "skipped", why: "edited by hand; never regenerated" },
      { kind: "render", unit: "p", outcome: "failed", why: "failed" },
    ] as ReportStep[];
    const lines = items(rendered(report(steps)));
    expect(lines).toEqual([
      "Scene 2 made for the first time",
      "Check claim made for the first time",
      "Review chapter made for the first time",
      "Narrate 4 made for the first time",
      "Research made for the first time",
      "Outline made for the first time",
      "Brand background made for the first time",
      "Script made for the first time; no claim may be narrated, so it states no facts",
      "Scene 3 made again: durationMs and title changed",
      "Narrate 1 made again: lines changed",
      "Review chapter made again: its chapter and title changed",
      "Check claim made again: the claim changed since it was verified",
      "Render made: a new video, since the plan changed or there was none",
      "Check scene 2 made: the scene checked as it is now",
      // A revision may keep the line's words when every claim it cites can still be narrated, changing only its links.
      "Revise line made: the line brought up to date with a changed claim it cites",
      "Repair chapter made: repair round 1 of 2, for 1 material finding",
      "Repair chapter made: repair round 2 of 2, for 3 material findings",
      "Repair chapter made: repair round 1 of 2, for 1 material finding; 1 line reworded (words: 26 to 9), 3 parts of the answer left out, asking for more than a correction may do",
      "Check video made: the video checked as it is now",
      "Scene order made: moved scene-2",
      "Scene 1 reused: unchanged",
      "Scene 5 skipped: edited by hand; never regenerated",
      "Render failed: failed",
    ]);
    // The report is read, never rewritten.
    expect(steps[0].why).toBe("not realized yet");
  });

  it("does not repeat a scene's decision as a note, and keeps every other note", () => {
    const handEditKept = { code: "hand_edit_kept", severity: "material", sceneId: "scene-2", message: "this scene's clips were edited by hand, and its title changed since; automatic production will not overwrite your edit" } as const;
    const handMadeKept = { code: "hand_made_kept", severity: "material", sceneId: "scene-4", message: "this scene was made by hand; automatic production leaves it as it is, so its changed inputs are not applied" } as const;
    const handEdited = (sceneId: string) => ({ code: "hand_edited", severity: "info", sceneId, message: "the scene's clips were edited by hand; automatic production leaves them as they are" }) as const;
    const editorialNote = { code: "editorial_note", severity: "info", sceneId: "scene-2", message: "Why evenings matter, clarity: a long line (suggested: split it)" } as const;
    const html = rendered(report([{ kind: "realize", unit: "scene-2", outcome: "skipped", why: "edited by hand; never regenerated" }], [handEditKept, handEdited("scene-2"), handMadeKept, handEdited("scene-4"), handEdited("scene-3"), editorialNote]));
    const notes = decoded(/<h3[^>]*>Notes<\/h3>([\s\S]*)$/.exec(html)![1]);
    // Scene 3 has no decision, so its note stays; a scene's other notes stay beside its decision.
    expect(notes.match(/the scene's clips were edited by hand/g)).toHaveLength(1);
    expect(items(/<h3[^>]*>Notes<\/h3>([\s\S]*)$/.exec(html)![1])).toEqual([`Scene 3: ${handEdited("scene-3").message}`, `Scene 2: ${editorialNote.message}`]);
    // The decisions themselves are all there.
    expect(decoded(html)).toContain(handEditKept.message);
    expect(decoded(html)).toContain(handMadeKept.message);
  });

  /** The production's script as the Outline has it now. */
  const production = (...lines: { id: string; text: string; claimIds: string[] }[]) => ({ script: { origin: "generated", sections: [{ id: "sec-1", role: "point", lines: lines.map((l) => ({ speaker: "narrator", ...l })) }] } }) as unknown as Pick<Production, "script">;
  const reviewed = { text: "Most of us blame a bad night on the coffee.", claimIds: ["claim-1"] };
  const open: Partial<Finding> = { code: "editorial_open", severity: "material", lineIds: ["line-2"], lineContents: { "line-2": reviewed }, message: "Why evenings matter, repetition: Repeats the hook." };

  it("counts an editorial finding as needing a decision only while its line is as the review judged it", () => {
    const now = production({ id: "line-2", ...reviewed });
    const rewritten = production({ id: "line-2", text: "My own words about coffee.", claimIds: [] });
    expect(reportHeadline(report([reused], [open]), now)).toBe("Pass 3: 1 line needs your decision");
    // The person rewrote the line since: the finding is about words it no longer has, as its mark in the Outline says.
    expect(reportHeadline(report([reused], [open]), rewritten)).toBe("Pass 3: 1 line changed since it was reviewed");
    expect(reportHeadline(report([reused], [open]), production())).toBe("Pass 3: 1 line changed since it was reviewed");
    const two = { ...open, lineIds: ["line-2", "line-3"], lineContents: { "line-2": reviewed, "line-3": { text: "A second line.", claimIds: [] } } };
    const both = production({ id: "line-2", text: "My own words.", claimIds: [] }, { id: "line-3", text: "A second line.", claimIds: [] });
    expect(reportHeadline(report([ran], [two]), both)).toBe("Pass 3: 1 step made, 1 line needs your decision, 1 line changed since it was reviewed");
    expect(reportHeadline(report([reused], [two]), production())).toBe("Pass 3: 2 lines changed since they were reviewed");
    // A line another, standing finding still names waits for the person whatever the editorial finding recorded.
    const held: Partial<Finding> = { code: "lines_held_from_narration", severity: "material", lineIds: ["line-2"], message: "1 line cites a claim not assessed as supported" };
    expect(reportHeadline(report([reused], [open, held]), rewritten)).toBe("Pass 3: 1 line needs your decision");
    // The heading, and so the panel, reads the same.
    expect(reportHeading({ state: "stopped", active: false, passes: 3, report: report([reused], [open]) }, rewritten).headline).toBe("Pass 3: 1 line changed since it was reviewed");
    expect(decoded(rendered(report([reused], [open]), rewritten))).toContain("Pass 3: 1 line changed since it was reviewed");
  });

  it("treats a damaged report's record of a line as no record, and never throws on it", () => {
    const now = production({ id: "line-2", text: "Words written since.", claimIds: [] });
    // The first is the case that threw: the words match, and the links were never recorded.
    const damaged: unknown[] = [{ text: "Words written since." }, { text: "Most of us blame a bad night." }, { claimIds: ["claim-1"] }, null, "words", { text: 4, claimIds: [] }, { text: "x", claimIds: "claim-1" }];
    for (const entry of damaged) {
      const finding = { ...open, lineContents: { "line-2": entry } } as unknown as Partial<Finding>;
      expect(editorialLineMarks(report([reused], [finding]), now).get("line-2"), JSON.stringify(entry)).toEqual([{ code: "editorial_open", message: open.message, changed: false }]);
      expect(reportHeadline(report([reused], [finding]), now)).toBe("Pass 3: 1 line needs your decision");
    }
    // Line ids that are not a list name no line, and nothing reading the report throws on them.
    for (const lineIds of ["line-2", { 0: "line-2" }, 2, null]) {
      const finding = { ...open, lineIds } as unknown as Partial<Finding>;
      const r = report([{ kind: "realize", unit: "scene-2", outcome: "skipped", why: "edited by hand; never regenerated" }], [finding, { ...finding, code: "hand_edit_kept", sceneId: "scene-2" }]);
      expect(reportHeadline(r, now), JSON.stringify(lineIds)).toBe("Pass 3: Scene 2 skipped, 1 finding needs your decision");
      expect(reportHeadline(r), JSON.stringify(lineIds)).toBe("Pass 3: Scene 2 skipped, 1 finding needs your decision");
      expect(editorialLineMarks(r, now).size, JSON.stringify(lineIds)).toBe(0);
      expect(() => renderToStaticMarkup(createElement(AutopilotReport, { run: { ...runView(r), state: "stopped" }, brandId: "default", production: now } as Parameters<typeof AutopilotReport>[0]))).not.toThrow();
    }
    for (const lineContents of [null, "line-2", ["line-2"]]) {
      const finding = { ...open, lineContents } as unknown as Partial<Finding>;
      expect(editorialLineMarks(report([reused], [finding]), now).get("line-2")![0].changed, JSON.stringify(lineContents)).toBe(false);
    }
  });
});
