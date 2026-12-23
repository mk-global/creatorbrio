/**
 * The Video Playbook's rules (#512): what a brand may store, the copy a video
 * takes, the starter and its document, the form, and that what the Brands
 * screen saves is always a brief the production store admits.
 */
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import { fillWithStarter, narrationLeft, playbookFormOf, playbookFromForm } from "@/lib/playbook-form";
import { channelUrlProblem, maxOf, mixFor, pickBrandPlaybook, PLAYBOOK_GROUPS, PLAYBOOK_LIMITS, PLAYBOOK_RULE, playbookFacts, playbookProblem, playbookSnapshot, STARTER_PLAYBOOK, withPlaybookRule } from "@/lib/video-playbook";
import { DEFAULT_SAMPLE } from "@/lib/voice-auditions";
import { admitProduction } from "@/lib/video/production/admit";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { scriptInput, scriptBudget } from "@/lib/video/autopilot/script";
import { PLAYBOOK_KEYS, type BrandPlaybook } from "@/types/playbook";

const lesson = { id: "l1", text: "Name the person before the clip.", example: "That's June.", at: "2026-12-23T10:00:00.000Z" };
const made = (playbook: Parameters<typeof newAutopilotProduction>[0]["playbook"]) =>
  newAutopilotProduction({ id: "auto-1", name: "Film", brandId: "default", instruction: "Why June lies.", format: "youtube", at: "2026-12-23T10:00:00.000Z", ...(playbook === undefined ? {} : { playbook }) } as Parameters<typeof newAutopilotProduction>[0]);

describe("what a brand may store (#512)", () => {
  it("keeps every part within its limit, trims it, and leaves empty parts out", () => {
    const picked = pickBrandPlaybook({ playbook: { audience: "  Fans\r\nof mysteries ", tone: " ", examples: "x".repeat(maxOf("examples")), mix: { dialogueSeconds: 30, breathingSeconds: 15 }, channelName: " Second Look ", channelUrl: "https://www.youtube.com/@example" } });
    expect(picked).toEqual({ ok: true, playbook: { audience: "Fans\nof mysteries", examples: "x".repeat(2000), mix: { dialogueSeconds: 30, breathingSeconds: 15 }, channelName: "Second Look", channelUrl: "https://www.youtube.com/@example" } });
    expect(pickBrandPlaybook({ name: "x" })).toEqual({ ok: true });
    expect(pickBrandPlaybook({ playbook: null })).toEqual({ ok: true, playbook: null });
    // Lessons are kept and removed one at a time, never through a form that may be out of date.
    expect(pickBrandPlaybook({ playbook: { lessons: [lesson], tone: "Dry" } })).toEqual({ ok: true, playbook: { tone: "Dry" } });
  });

  it("refuses a part that is too long, unknown or not text, a mix that leaves no narration, and a link that is not a public page", () => {
    for (const playbook of [{ tone: "x".repeat(601) }, { tone: 3 }, { apiKey: "secret" }, { audience: "a\u0000b" }, { mix: { dialogueSeconds: 280, breathingSeconds: 15 } }, { mix: { dialogueSeconds: 1.5, breathingSeconds: 0 } }, { mix: { dialogueSeconds: 30 } }, { channelName: "two\nlines" }, { channelUrl: "javascript:alert(1)" }, { channelUrl: "http://example.com" }, { channelUrl: "https://me:pw@example.com" }, "words", []]) {
      const picked = pickBrandPlaybook({ playbook });
      expect(picked.ok, JSON.stringify(playbook).slice(0, 60)).toBe(false);
      // A reason names a field, never what was typed.
      if (!picked.ok) expect(picked.error).not.toContain("secret");
    }
    expect(channelUrlProblem("https://example.com/@me")).toBeNull();
  });
});

describe("the copy a video takes (#512)", () => {
  it("is the brand's playbook without its channel, its own copy, admitted in the brief, and none when the brand says nothing about videos", () => {
    const brand: BrandPlaybook = { ...STARTER_PLAYBOOK, channelName: "Second Look", channelUrl: "https://example.com", lessons: [lesson] };
    const copy = playbookSnapshot(brand)!;
    expect(copy).toEqual({ ...STARTER_PLAYBOOK, lessons: [lesson] });
    copy.lessons![0].text = "changed";
    expect(brand.lessons![0].text).toBe(lesson.text);
    expect(playbookSnapshot({ channelName: "Second Look" })).toBeNull();
    expect(playbookSnapshot(undefined)).toBeNull();
    const admitted = admitProduction(made(playbookSnapshot(brand)));
    expect(admitted.ok, JSON.stringify(admitted)).toBe(true);
    expect(admitProduction(made({ ...STARTER_PLAYBOOK, voice: "x" } as never)).ok).toBe(false);
    expect(playbookProblem({ lessons: [{ ...lesson, by: "x" }] })).not.toBeNull();
  });

  it("loads a document from before it as it was, and never lets an edit write a playbook into the brief", async () => {
    const { applyChangeSet } = await import("@/lib/video/production/changes");
    const { playbook: _none, ...brief } = made(null).brief;
    expect(_none).toBeUndefined();
    const old = admitProduction({ ...made(null), schemaVersion: 6, brief });
    expect(old.ok && old.production.brief).toEqual(brief);
    const edit = (patch: Record<string, unknown>) => applyChangeSet(made(null), { id: "cs-1", baseRevision: made(null).revision, at: "2026-12-23T10:00:00.000Z", by: "user", summary: "x", ops: [{ op: "updateBrief", patch }] } as never);
    // The same edit of a field a person may write is applied, so it is the playbook that is refused.
    expect(edit({ tone: ["dry"] }).status).toBe("applied");
    const refused = edit({ playbook: STARTER_PLAYBOOK });
    expect(refused.status).toBe("rejected");
    expect(JSON.stringify(refused)).toContain("playbook");
  });

  it("reaches the script writer as part of the brief, in seconds of the video's own length, and changes nothing for a video without one", () => {
    const doc = made({ ...STARTER_PLAYBOOK, lessons: [lesson] });
    const input = scriptInput(doc, "Second Look", [], scriptBudget(doc, { wpm: 150, takes: 0 } as never));
    expect(input).toContain(STARTER_PLAYBOOK.hooks!);
    expect(input).toContain(lesson.text);
    expect(input).not.toContain(lesson.at);
    const facts = playbookFacts(doc.brief.playbook, { min: 270_000, max: 330_000 }, true)!;
    expect(facts.preferredSeconds).toEqual({ narration: 255, dialogue: 30, breathing: 15 });
    expect(mixFor(STARTER_PLAYBOOK.mix, 60)).toEqual({ narration: 51, dialogue: 6, breathing: 3 });
    const plain = made(null);
    expect(scriptInput(plain, "Second Look", [], scriptBudget(plain, { wpm: 150, takes: 0 } as never))).not.toContain("playbook");
    expect(withPlaybookRule("P", undefined)).toBe("P");
    expect(withPlaybookRule("P", {})).toBe(`P\n${PLAYBOOK_RULE}`);
  });
});

describe("the mix and a video about a topic (#515)", () => {
  it("asks only a video made from footage for the brand's seconds of dialogue", () => {
    const input = (fromCollection: boolean) => {
      const doc = newAutopilotProduction({ id: "prod-1", name: "x", at: "2026-12-23T10:00:00.000Z", format: "youtube", instruction: "Why?", playbook: STARTER_PLAYBOOK, ...(fromCollection ? { fromCollection } : {}) });
      return JSON.stringify(scriptInput(doc, "Second Look", [], scriptBudget(doc, { wpm: 150, takes: 0 } as never)));
    };
    expect(input(true)).toContain("preferredSeconds");
    expect(input(false)).not.toContain("preferredSeconds");
    expect(input(false)).toContain("playbook");
  });
});

describe("the starter and the form (#512)", () => {
  it("says what the starter document says, and the sample is the guide's audition passage", async () => {
    const plain = (s: string) => s.replace(/[*_"\u201c\u201d]/g, "").replace(/\s+/g, " ");
    const doc = plain(await readFile("docs/research/video-studio/starter-playbook.md", "utf-8"));
    for (const key of PLAYBOOK_KEYS) if (STARTER_PLAYBOOK[key]) expect(doc, key).toContain(plain(STARTER_PLAYBOOK[key]!));
    expect(doc).toContain("255 seconds of narration, 30 of dialogue and 15 of breathing room");
    const guide = plain(await readFile("docs/research/video-studio/storytelling-guide.md", "utf-8"));
    for (const line of DEFAULT_SAMPLE.split("\n")) expect(guide).toContain(plain(line.replace(/^\[\w+\] /, "")));
  });

  it("shows every part once, fills only the gaps, and gives back what is stored when nothing changed", () => {
    expect(PLAYBOOK_GROUPS.flatMap((g) => g.fields.map((f) => f.key)).sort()).toEqual([...PLAYBOOK_KEYS].sort());
    const stored: BrandPlaybook = { tone: "Deadpan", mix: { dialogueSeconds: 60, breathingSeconds: 0 }, channelName: "Second Look" };
    expect(playbookFromForm(playbookFormOf(stored), stored)).toEqual({ ok: true, playbook: stored });
    const filled = fillWithStarter(playbookFormOf(stored));
    expect(filled.text.tone).toBe("Deadpan");
    expect(filled.text.hooks).toBe(STARTER_PLAYBOOK.hooks);
    expect([filled.dialogueSeconds, filled.breathingSeconds]).toEqual(["60", "0"]);
    expect(narrationLeft(filled)).toBe(240);
    // A brand that never had one, saved with the form untouched, still has none.
    expect(playbookFromForm(playbookFormOf(undefined), undefined)).toEqual({ ok: true, playbook: undefined });
    expect(playbookFromForm(playbookFormOf(undefined), stored)).toEqual({ ok: true, playbook: {} });
    expect(playbookFromForm({ ...playbookFormOf(undefined), dialogueSeconds: "lots" }, undefined).ok).toBe(false);
    expect(PLAYBOOK_LIMITS.lessons).toBe(30);
  });
});
