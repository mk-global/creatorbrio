/**
 * The Video Playbook's rules (#512): what a brand may store, the copy a video
 * takes, the starter and its document, the form, and that what the Brands
 * screen saves is always a brief the production store admits.
 */
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import { fillMixWithStarter, fillWithStarter, mixFormOf, mixFromForm, narrationLeft, picturesTotal, playbookFormOf, playbookFromForm } from "@/lib/playbook-form";
import { channelUrlProblem, maxOf, mixFor, mixProblem, picturesFor, pickBrandPlaybook, PLAYBOOK_GROUPS, PLAYBOOK_LIMITS, PLAYBOOK_PICTURES_JUDGE_RULE, PLAYBOOK_PICTURES_RULE, PLAYBOOK_RULE, playbookFacts, playbookProblem, playbookSnapshot, STARTER_PLAYBOOK, withPlaybookJudgeRule, withPlaybookRule } from "@/lib/video-playbook";
import { DEFAULT_SAMPLE } from "@/lib/voice-auditions";
import { admitProduction } from "@/lib/video/production/admit";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { scriptInput, scriptBudget } from "@/lib/video/autopilot/script";
import { GRAPHIC_KINDS, PICTURE_KEYS, PLAYBOOK_KEYS, type BrandPlaybook, type PlaybookMix } from "@/types/playbook";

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
    expect(withPlaybookRule("P", undefined, true)).toBe("P");
    expect(withPlaybookRule("P", {}, true)).toBe(`P\n${PLAYBOOK_RULE}`);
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

describe("what is on screen (#514)", () => {
  const mix = (pictures: unknown) => ({ dialogueSeconds: 30, breathingSeconds: 15, pictures });
  const shares = { dialogue: 10, moving: 25, stills: 30, graphics: 20, other: 15 };

  it("is five whole percents that make 100, or left out", () => {
    expect(mixProblem({ dialogueSeconds: 30, breathingSeconds: 15 })).toBeNull();
    expect(mixProblem(mix(shares))).toBeNull();
    expect(mixProblem(mix({ dialogue: 0, moving: 0, stills: 100, graphics: 0, other: 0 }))).toBeNull();
    expect(mixProblem(mix({ ...shares, other: 10 }))).toContain("95%");
    const four = { dialogue: 10, moving: 25, stills: 30, graphics: 35 };
    for (const bad of [null, [], "x", {}, four, { ...four, music: 15 }, { ...shares, music: 0 }, { ...shares, stills: 30.5, other: 14.5 }, { ...shares, stills: -10, other: 55 }, { ...shares, stills: "30" }, { dialogue: 101, moving: 0, stills: 0, graphics: 0, other: -1 }]) {
      expect(mixProblem(mix(bad)), JSON.stringify(bad)).toContain("whole percents");
      expect(pickBrandPlaybook({ playbook: { mix: mix(bad) } }).ok).toBe(false);
    }
  });

  it("reaches the script writer in percents and seconds of this video, changes with the target, and is asked for only from footage", () => {
    const input = (playbookMix: PlaybookMix, fromCollection = true) => {
      const doc = newAutopilotProduction({ id: "prod-1", name: "x", at: "2026-12-24T10:00:00.000Z", format: "youtube", durationSeconds: 300, instruction: "Why?", playbook: { mix: playbookMix }, ...(fromCollection ? { fromCollection } : {}) });
      return scriptInput(doc, "Second Look", [], scriptBudget(doc, { wpm: 150, takes: 0 } as never));
    };
    const starter = input(STARTER_PLAYBOOK.mix);
    expect(starter).toContain("preferredPictures");
    expect(input({ ...STARTER_PLAYBOOK.mix, pictures: { ...shares, stills: 40, moving: 15 } })).not.toBe(starter);
    expect(input({ ...STARTER_PLAYBOOK.mix, dialogueSeconds: 90 })).not.toBe(starter);
    expect(input({ dialogueSeconds: 30, breathingSeconds: 15 })).not.toContain("preferredPictures");
    expect(input(STARTER_PLAYBOOK.mix, false)).not.toContain("preferredPictures");
    expect(playbookFacts({ mix: STARTER_PLAYBOOK.mix }, { min: 270_000, max: 330_000 }, true)!.preferredPictures).toEqual({ dialogue: { percent: 10, seconds: 30 }, moving: { percent: 25, seconds: 75 }, stills: { percent: 30, seconds: 90 }, graphics: { percent: 20, seconds: 60 }, other: { percent: 15, seconds: 45 } });
    // Rounded seconds still make the whole video, and a share of none is none of it.
    for (const seconds of [15, 47, 61, 187]) expect(PICTURE_KEYS.reduce((sum, k) => sum + picturesFor(shares, seconds)[k].seconds, 0)).toBe(seconds);
    expect(picturesFor({ ...shares, graphics: 0, other: 35 }, 47).graphics).toEqual({ percent: 0, seconds: 0 });
  });

  it("adds its rule only for a playbook that has it, for the writer and for a judge", () => {
    const playbook = { mix: STARTER_PLAYBOOK.mix };
    expect(withPlaybookRule("P", playbook, true)).toBe(`P\n${PLAYBOOK_RULE}\n${PLAYBOOK_PICTURES_RULE}`);
    expect(withPlaybookJudgeRule("P", playbook, true)).toContain(PLAYBOOK_PICTURES_JUDGE_RULE);
    for (const wrap of [withPlaybookRule, withPlaybookJudgeRule]) expect(wrap("P", { mix: { dialogueSeconds: 30, breathingSeconds: 15 } }, true)).not.toContain("preferredPictures");
    // A video about a topic is given no shares, so it is told nothing about them.
    for (const wrap of [withPlaybookRule, withPlaybookJudgeRule]) expect(wrap("P", playbook, false)).not.toContain("preferredPictures");
  });

  it("is typed as five percents: a gap counts as none, the total is told, and seconds are never made up", () => {
    const form = mixFormOf({ dialogueSeconds: 60, breathingSeconds: 0 });
    expect(mixFromForm(form)).toEqual({ ok: true, mix: { dialogueSeconds: 60, breathingSeconds: 0 } });
    expect(mixFromForm(mixFormOf(undefined))).toEqual({ ok: true, mix: undefined });
    const typed = (pictures: Record<string, string>) => ({ ...form, pictures: { ...form.pictures, ...pictures } });
    expect(mixFromForm(typed({ dialogue: "40", stills: "60" }))).toEqual({ ok: true, mix: { dialogueSeconds: 60, breathingSeconds: 0, pictures: { dialogue: 40, moving: 0, stills: 60, graphics: 0, other: 0 } } });
    expect([picturesTotal(typed({ dialogue: "40" })), picturesTotal(typed({ dialogue: "40", stills: "70" })), picturesTotal(typed({ stills: "half" })), picturesTotal(typed({ stills: "101" }))]).toEqual([40, 110, null, null]);
    expect(mixFromForm(typed({ dialogue: "40" }))).toMatchObject({ ok: false, error: expect.stringContaining("40%") });
    expect(mixFromForm(typed({ stills: "half" }))).toMatchObject({ ok: false, error: expect.stringContaining("whole percent") });
    expect(mixFromForm({ ...mixFormOf(STARTER_PLAYBOOK.mix), dialogueSeconds: "", breathingSeconds: "" })).toMatchObject({ ok: false, error: expect.stringContaining("seconds") });
    // The starting values fill what is empty and leave the creator's own seconds.
    expect(mixFromForm(fillMixWithStarter(form))).toEqual({ ok: true, mix: { dialogueSeconds: 60, breathingSeconds: 0, pictures: STARTER_PLAYBOOK.mix.pictures } });
    const kept = typed({ stills: "100" });
    expect(fillMixWithStarter(kept)).toEqual(kept);
  });
});

describe("how its motion graphics are (#531)", () => {
  const graphics = { energy: "calm", pace: "slower", size: "larger", kinds: { quote: "never", list: "allowed" } } as const;

  it("is an energy, a pace, a size and kinds, each of them or none, by the same rules for a brand and for a video", () => {
    for (const some of [graphics, { energy: "high" }, { energy: "any" }, { pace: "as-designed" }, { size: "smaller" }, { kinds: { title: "never" } }] as const) {
      expect(pickBrandPlaybook({ playbook: { graphics: some } })).toEqual({ ok: true, playbook: { graphics: some } });
      expect(admitProduction(made({ graphics: some })).ok).toBe(true);
    }
    for (const [bad, said] of [[null, "are left out"], ["fast", "are left out"], [[], "are left out"], [{}, "are left out"], [{ colour: "red" }, "are left out"], [{ pace: "fast" }, "pace is slower, as-designed or faster"], [{ pace: "" }, "pace is"], [{ energy: 3 }, "energy is calm, medium, high or any"], [{ size: "huge" }, "size is"], [{ kinds: {} }, "never or allowed"], [{ kinds: ["quote"] }, "never or allowed"], [{ kinds: { quote: true } }, "never or allowed"], [{ kinds: { memes: "never" } }, "never or allowed"], [{ kinds: { transition: "never" } }, "never or allowed"]] as const) {
      expect(playbookProblem({ graphics: bad }), JSON.stringify(bad)).toContain(said);
      expect(pickBrandPlaybook({ playbook: { graphics: bad } }).ok).toBe(false);
      expect(admitProduction(made({ graphics: bad } as never)).ok).toBe(false);
    }
  });

  it("is copied into the video, and told to nobody who writes or judges its script", () => {
    const brand: BrandPlaybook = { tone: "Dry", graphics: structuredClone(graphics) as BrandPlaybook["graphics"] };
    const copy = playbookSnapshot(brand)!;
    brand.graphics!.kinds!.quote = "allowed";
    expect(copy).toEqual({ tone: "Dry", graphics });
    expect(playbookFacts(copy, { min: 270_000, max: 330_000 }, true)).toEqual({ tone: "Dry" });
    const written = (playbook: BrandPlaybook) => {
      const doc = made(playbook);
      return scriptInput(doc, "Second Look", [], scriptBudget(doc, { wpm: 150, takes: 0 } as never));
    };
    expect(written(copy)).toBe(written({ tone: "Dry" }));
  });

  it("is filled in as chosen, and changed by nothing else on the form", () => {
    const stored: BrandPlaybook = { tone: "Dry", graphics };
    const form = playbookFormOf(stored);
    expect(playbookFromForm(form, stored)).toEqual({ ok: true, playbook: stored });
    expect(playbookFromForm(fillWithStarter(form), stored)).toMatchObject({ playbook: { graphics } });
    expect(playbookFromForm({ ...form, graphics: {} }, stored)).toEqual({ ok: true, playbook: { tone: "Dry" } });
    expect(playbookFromForm({ ...playbookFormOf(undefined), graphics: { pace: "faster" } }, undefined)).toEqual({ ok: true, playbook: { graphics: { pace: "faster" } } });
    expect(GRAPHIC_KINDS).not.toContain("transition");
  });
});

describe("the starter and the form (#512)", () => {
  it("says what the starter document says, and the sample is the guide's audition passage", async () => {
    const plain = (s: string) => s.replace(/[*_"\u201c\u201d]/g, "").replace(/\s+/g, " ");
    const doc = plain(await readFile("docs/research/video-studio/starter-playbook.md", "utf-8"));
    for (const key of PLAYBOOK_KEYS) if (STARTER_PLAYBOOK[key]) expect(doc, key).toContain(plain(STARTER_PLAYBOOK[key]!));
    expect(doc).toContain("255 seconds of narration, 30 of dialogue and 15 of breathing room");
    const { dialogue, moving, stills, graphics, other } = STARTER_PLAYBOOK.mix.pictures!;
    expect(doc).toContain(`${dialogue}% the film with its own words, ${moving}% the film moving with the sound off, ${stills}% still frames of the film, ${graphics}% original cards and drawings, ${other}% other original or licensed pictures`);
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
