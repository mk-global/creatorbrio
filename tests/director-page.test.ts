/** What the page says of Claude's work on a video, and the rules and the length a person gives it (#622). */
import { describe, expect, it } from "vitest";

import type { DirectorActivity, DirectorMessage, DirectorView } from "@/lib/video/director/types";
import { playbookFormOf, playbookFromForm } from "@/lib/playbook-form";
import { newRule, rulesFormOf, rulesFromForm } from "@/lib/rules-form";
import { conversationOf, directedControl, directedLine, directedStatus, spentWords, unanswered, workWords } from "@/lib/video/studio/director";
import { buildStartRequest, type StartChoices } from "@/lib/video/studio/video-start";
import { studioBudgetUsd } from "@/lib/video/studio/video-start";
import type { BrandPlaybook, DirectionRule } from "@/types/playbook";

const at = (s: number) => new Date(Date.UTC(2027, 0, 1, 12, 0, s)).toISOString();
const step = (s: number, kind: DirectorActivity["kind"], text: string): DirectorActivity => ({ at: at(s), kind, text });
const said = (s: number, from: "person" | "claude", text: string): DirectorMessage => ({ id: `m${s}`, at: at(s), from, text });
const view = (over: Partial<DirectorView> = {}): DirectorView =>
  ({ revision: 4, state: "waiting", held: null, working: false, brief: { task: "make" }, messages: [], activity: [], finished: null, spent: { usd: 1.5, allowanceUsd: 49 }, narration: null, ...over }) as DirectorView;

describe("how Claude's work on a video stands", () => {
  const status = (over: Partial<DirectorView>, task: "make" | "help" = "make") => {
    const v = view(over);
    return directedStatus({ task, state: v.state, working: v.working, finished: v.finished?.revision ?? null }, v.revision).label;
  };
  const finished = { revision: 4, summary: "It is done." } as DirectorView["finished"];

  it("is said in a few words, and a finished video that was changed since is not called ready", () => {
    expect(status({ working: true, state: "working" })).toBe("Claude is working");
    expect(status({})).toBe("Waiting for you");
    expect(status({ state: "held" })).toBe("Needs your attention");
    expect(status({ state: "stopped" })).toBe("Stopped");
    expect(status({ state: "finished", finished })).toBe("Ready to review");
    expect(status({ state: "finished", finished, revision: 5 })).toBe("Changed since it was finished");
    expect(status({}, "help")).toBe("Draft");
  });

  it("offers Continue only where it can go on without an answer", () => {
    expect(directedControl(view({ working: true }))).toBe("stop");
    expect(directedControl(view({ state: "stopped" }))).toBe("continue");
    expect(directedControl(view({ state: "held" }))).toBe("continue");
    const asks = view({ messages: [said(1, "claude", "How shall it end?")] });
    expect(directedControl(asks)).toBeNull();
    expect(directedLine(asks)).toBeNull();
    expect(directedLine(view({ state: "held", held: { code: "allowance", message: "It is used up.", until: null } }))).toBe("It is used up.");
    expect(directedLine(view({ working: true, activity: [step(1, "looked", "Reading a film"), step(2, "thought", "Hm.")] }))).toBe("Reading a film");
  });

  it("says so when it ended without a word, and lets it go on", () => {
    const silent = "Claude ended without an answer. Continue, or write to it again.";
    for (const v of [view(), view({ messages: [said(1, "claude", "Hello."), said(2, "person", "Shorter.")] }), view({ state: "finished", finished: { ...finished!, at: at(1) }, messages: [said(2, "person", "Shorter.")] })]) {
      expect([directedLine(v), directedControl(v)]).toEqual([silent, "continue"]);
      expect(unanswered({ ...v, working: true })).toBe(false);
    }
    // Finishing it after that was the answer, and a video nobody asked anything of has nothing to answer.
    expect(directedLine(view({ state: "finished", finished: { ...finished!, at: at(3) }, messages: [said(2, "person", "Shorter.")] }))).toBe("It is done.");
    expect(unanswered(view({ brief: { task: "help" } as DirectorView["brief"] }))).toBe(false);
  });

  it("puts what was said and done in order, what was done in between as one", () => {
    const entries = conversationOf({ messages: [said(3, "person", "Shorter."), said(6, "claude", "Done.")], activity: [step(1, "looked", "a"), step(2, "changed", "b"), step(4, "changed", "c")] });
    expect(entries.map((e) => (e.kind === "message" ? e.message.text : e.items.map((i) => i.text).join("+")))).toEqual(["a+b", "Shorter.", "c", "Done."]);
    expect(workWords([step(1, "looked", "a"), step(2, "changed", "b")])).toBe("2 steps, 1 change to the video");
    expect(workWords([step(1, "looked", "a")])).toBe("1 step");
  });

  it("says what was used, and what may have been charged without an answer", () => {
    expect(spentWords(view())).toEqual(["Claude: $1.50 of $49.00, counted at API prices. It runs on your Claude plan."]);
    expect(spentWords(view({ narration: { cap: 9_000, used: 1_200, uncertain: 80 } }))[1]).toBe("Narration: 1,200 of 9,000 characters, and 80 that may have been charged without an answer.");
    expect(spentWords(view({ narration: { cap: 0, used: 0, uncertain: 0 } }))[1]).toContain("no paid voice is used for this video until you allow it");
  });
});

describe("rules as a person types them", () => {
  it("may be in any writing, and say what is wrong with one that holds what nobody sees", () => {
    const typed = (text: string) => rulesFromForm([{ ...newRule([]), text }]);
    for (const text of ["Keep the \u{1F468}\u200D\u{1F469}\u200D\u{1F467} in frame", "\u0645\u06CC\u200C\u0631\u0648\u0645"]) expect(typed(text)).toMatchObject({ ok: true, rules: [{ text }] });
    expect(typed("Keep\u200Bit")).toMatchObject({ ok: false, error: expect.stringContaining("cannot be seen") });
  });

  const rules: DirectionRule[] = [
    { id: "voice", text: "The narrator carries the story.", strength: "must", measure: { what: "narration_of_speech", min: 85, max: 90 } },
    { id: "calm", text: "Leave room to breathe.", strength: "prefer" },
  ];

  it("come back as they were stored, and an empty row is no rule", () => {
    const form = rulesFormOf(rules);
    expect(rulesFromForm([...form, newRule(form)])).toEqual({ ok: true, rules });
    expect(newRule([{ ...newRule([]), id: "rule-2" }]).id).not.toBe("rule-2");
  });

  it("say what is wrong with a figure", () => {
    const [form] = rulesFormOf(rules);
    expect(rulesFromForm([{ ...form, min: "95" }])).toMatchObject({ ok: false, error: expect.stringContaining("rule 1") });
    expect(rulesFromForm([{ ...form, min: "", max: "" }])).toMatchObject({ ok: false });
    expect(rulesFromForm([{ ...form, min: "a lot" }])).toMatchObject({ ok: false });
  });

  it("stay with the brand when its form is saved", () => {
    const stored = { tone: "Dry.", rules } as BrandPlaybook;
    expect(playbookFromForm(playbookFormOf(stored), stored)).toMatchObject({ ok: true, playbook: { tone: "Dry.", rules } });
  });
});

describe("a length left to Claude", () => {
  const choices = { direction: { kind: "topic", presetId: "explainer", direction: "Why tides are late.", additional: "" }, title: "", format: "youtube", seconds: 600, brandId: null, localVoice: null, budgetUsd: "", narration: false, voiceAvailable: false, narrationCharacters: "", source: null } as StartChoices;

  it("is sent as no length at all, with the allowance of the longest video it may become", () => {
    const open = buildStartRequest({ ...choices, open: true });
    expect(open.ok && "durationSeconds" in open.request).toBe(false);
    expect(open).toMatchObject({ ok: true, request: { budgetUsd: studioBudgetUsd(1_800) } });
    expect(buildStartRequest(choices)).toMatchObject({ ok: true, request: { durationSeconds: 600, budgetUsd: studioBudgetUsd(600) } });
  });
});
