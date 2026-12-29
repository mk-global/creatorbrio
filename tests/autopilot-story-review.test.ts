import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// The story of a video made from footage (#515): the writer plans a question, beats and an ending and may open on the
// footage; one editor reads the whole draft before it is committed; a weak draft is rewritten once, and what is left is
// advice. The library is the synthetic fixture, the model the stand-in CLI, the narration engine the stand-in.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { storyPlanFrom, storyPlanProblem } from "@/lib/story-plan";
import { digest, fingerprint, sha256 } from "@/lib/video/autopilot/fingerprint";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { ProductionService } from "@/lib/video/autopilot/service";
import { STORY_EDITOR_SYSTEM_PROMPT, STORY_REWRITE_SYSTEM_PROMPT, storyEditorPrompt, storyReviewSchema } from "@/lib/video/autopilot/story-review";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { VideoPlaybook } from "@/types/playbook";
import type { Production, ScriptLine } from "@/types/production";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const DAWN = "The signal came back at dawn.";
const DOOR = "Open the door, Theo.";
const AGAIN = "If we open it, we can’t close it again.";
const LAST = "Then we don’t close it.";

const observation = (text: string, quote: string) => ({ text, sensitive: false, evidence: [{ document: "D1", quote }] });
const RESEARCH = {
  claims: [observation("Someone asks Theo to open the door.", DOOR), observation("Someone warns that an opened door cannot be closed again.", AGAIN), observation("Someone decides not to close it.", LAST), observation("Someone says the signal came back at dawn.", DAWN)],
};

const says = (role: string, lines: Array<[text: string, claims?: string[], tone?: string]>) => ({ kind: "narrator", role, lines: lines.map(([text, claims, tone]) => ({ text, claims: claims ?? [], tone: tone ?? null })) });
const plays = (role: string, ...lines: Array<[claim: string, quotation: string]>) => ({ kind: "dialogue", role, lines: lines.map(([claim, quotation]) => ({ claim, quotation })) });

const PLAN = {
  question: "Why open a door you were just told you can never close?",
  angle: "The warning is what decides it, not the signal.",
  beats: [
    { beat: "A warning that sounds like a reason to stop.", link: "opening" },
    { beat: "The signal had come back that same morning.", link: "discovery" },
    { beat: "The answer takes the warning and agrees with it.", link: "contrast" },
  ],
  ending: "They never meant to close it.",
  pictures: [{ kind: "still", shows: "The hand on the door as the warning lands." }],
};
/** Opens on the footage's contradiction, joins every part to the last, and answers its opening. */
const STRONG = {
  story: PLAN,
  hooks: [
    { text: "The warning, in the footage's own words", technique: "contrast", rationale: "The warning is the strongest line and raises the question by itself." },
    { text: "Twenty-one days of silence end before breakfast.", technique: "story", rationale: "Sets the scene, but gives no reason to choose." },
  ],
  chapters: [
    {
      title: "The warning",
      sections: [
        plays("hook", ["C2", AGAIN]),
        says("context", [["That is about as clear as a warning gets, and it still does not work.", [], "dry"], ["To see why, go back a few hours, to the thing nobody in that room expected to hear again.", [], "curious"], ["At dawn, somebody says, the signal came back, and it had been quiet for so long that they had stopped listening for it.", ["C4"]]]),
      ],
    },
    {
      title: "The answer",
      sections: [
        says("point", [["So this was never really about a door, and once you notice that, the whole conversation sounds different.", []], ["One of them hears a danger, and the other one hears the first good news in weeks, and they are both listening to the very same sentence.", []]]),
        plays("point", ["C3", LAST]),
        says("summary", [["Look at what that does, because it does not argue with the warning at all, it just accepts the price and keeps walking.", ["C3"], "reflective"], ["They did not miss the part about never closing it, that was the part they wanted.", ["C3"]]]),
      ],
    },
  ],
};
/** Each part is fine alone. It opens on nothing, plays a line for no reason, says it again, and keeps its reveal for last without answering anything. */
const WEAK = {
  story: { ...PLAN, question: "What is this film about?" },
  hooks: [{ text: "Doors have always meant many things to many people.", technique: "question", rationale: "A broad start." }],
  chapters: [
    {
      title: "Doors",
      sections: [
        says("hook", [["Doors have always meant many things to many people, and films have often used them.", []], ["In this one there is a door too, and in this video we are going to look at it closely together.", []]]),
        plays("point", ["C1", DOOR]),
        says("context", [["Someone asks Theo to open the door, which tells us that the door is closed at this point.", ["C1"]], ["Perhaps that is about fear, perhaps it is about hope, or perhaps it is about both of them at once.", []]]),
      ],
    },
    {
      title: "Signals",
      sections: [
        says("point", [["There is also a signal in this film, and signals are interesting for a number of different reasons.", []], ["Someone says that it came back at dawn, which is a time of day that people often find meaningful.", ["C4"]]]),
        says("summary", [["Also, at the very end, somebody decides not to close it, so there are many things to think about here.", ["C3"]], ["Thank you for watching, and let us know what you think about doors.", []]]),
      ],
    },
  ],
};
const finding = (line: string | null, item: string, severity: "material" | "minor", problem: string, fix = "Change it.") => ({ line, item, severity, problem, fix });
const WEAK_FINDINGS = {
  findings: [
    finding("L1", "opening", "material", "The opening would fit any film with a door.", "Open on the warning."),
    finding("L6", "connection", "material", "The signal arrives with no link to the door.", "Join it to the door as the reason to open it."),
    finding("L3", "quotes", "material", "The line shows nothing the narrator does not say again.", "Cut it."),
    finding(null, "ending", "material", "The ending answers no question.", "Answer why they opened it."),
  ],
};

let ws: AutopilotWorkspace;
let service: ProductionService;
let engine: StandInNarrationEngine;
let calls: ModelCall[];
/** The provider refuses every call to the story editor. */
let editorDown = false;

const PLAYBOOK: VideoPlaybook = { personality: "A sharp friend who notices things.", avoid: "Never thank the viewer.", mix: { dialogueSeconds: 30, breathingSeconds: 15 }, lessons: [{ id: "l1", text: "Name the person before the clip.", at: AT }] };

async function create(playbook?: VideoPlaybook) {
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "Why they open the door", fromCollection: true, ...(playbook ? { playbook } : {}) }));
  if (created.status !== "applied") throw new Error(created.status);
}
const answer = (role: string, value: unknown, nth?: number) => writeFile(path.join(ws.fakeDir, `output-${role}${nth ? `.${nth}` : ""}.json`), JSON.stringify(value));

beforeEach(async () => {
  calls = [];
  editorDown = false;
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  engine = new StandInNarrationEngine({ plan: "creator" });
  await answer("researcher", RESEARCH);
  await answer("director", STRONG);
  await registerMedia(ws.workdir, [{ mediaId: FIXTURE_MEDIA.clip, kind: "video", durationUs: 24_000_000 }]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
async function pass() {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(8, AT, 100_000);
    run.pipeline = "narrated";
    run.source = { collectionId: COLLECTION };
  }
  const real = new ModelRuntime(DEFAULT_ROUTES);
  const runtime = Object.assign(Object.create(null), {
    route: real.route.bind(real),
    call: (call: ModelCall) => {
      // The review and the rewrite come before any narration is bought.
      if (call.systemPrompt.startsWith("You are the story editor") || call.systemPrompt.startsWith(STORY_REWRITE_SYSTEM_PROMPT)) expect(engine.requests).toHaveLength(0);
      calls.push(call);
      if (editorDown && call.systemPrompt.startsWith("You are the story editor")) return Promise.resolve({ status: "failed", message: "the provider is overloaded", costUsd: 0, model: "stand-in" });
      return real.call(call);
    },
  }) as ModelRuntime;
  const deps: PassDeps = {
    service, ledger: l, runtime,
    brand: { ...BRAND, narration: { engine: "elevenlabs", voiceId: "voice-1", model: "eleven_v4" } },
    signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [],
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: true, identity: "stand-in" }), transcribe: async () => "" } },
    library: createSourceLibrary(fixtureSnapshot()),
  };
  return new Pass(deps, run, ID, "test").execute();
}
async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}
const lines = (d: Production): ScriptLine[] => d.script!.sections.flatMap((s) => s.lines);
const roles = async () => (await readFile(path.join(ws.fakeDir, "roles"), "utf8")).split("\n").filter((r) => r === "director" || r === "editor");
const notes = (report: { findings: Array<{ code: string; severity: string; message: string; lineIds?: string[] }> }) => report.findings.filter((f) => f.code.startsWith("story_"));
async function personChange(ops: unknown[]) {
  const d = await doc();
  const result = await ws.store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: d.revision, at: AT, by: "user", summary: "Edit", ops } as never);
  expect(result.status, JSON.stringify(result)).toBe("applied");
}

describe("the story of a video made from footage", () => {
  it("keeps a strong draft as written: opened on the footage for a reason, with its plan and tones, after one review and no rewrite", { timeout: 120_000 }, async () => {
    await create();
    const { report, run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(await roles()).toEqual(["director", "editor"]);
    const d = await doc();
    const [first, second] = lines(d);
    // The opening is the footage's own warning, at the words and the time it is said, and it is what is recorded as chosen.
    expect(first).toMatchObject({ speaker: "on-camera", text: AGAIN, spoken: { mediaId: FIXTURE_MEDIA.clip } });
    expect(d.script!.hookOptions[0]).toMatchObject({ id: d.script!.selectedHookId, text: AGAIN, rationale: STRONG.hooks[0].rationale });
    expect(d.storyboard!.structure).toMatchObject({ hookSceneId: "scene-1", plan: PLAN });
    // The tone directs the voice and is in no word of the line.
    expect(second.delivery).toEqual({ rate: 1, tone: "dry" });
    expect(second.text).toBe((STRONG.chapters[0].sections[1].lines[0] as { text: string }).text);
    expect(engine.requests[0].direction.tones?.[0]).toMatchObject({ tone: "dry" });
    expect(engine.requests.every((r) => !r.text.includes("dry") && !r.text.includes(AGAIN))).toBe(true);
    expect(notes(report)).toEqual([]);
    expect(report.steps.find((s) => s.kind === "script")!.why).toMatch(/about \d+ seconds, \d+ of them the footage's own words/);
    const editor = calls.find((c) => c.role === "critic.editorial" && c.systemPrompt === STORY_EDITOR_SYSTEM_PROMPT)!;
    expect(editor.input).toContain("At about 0 seconds, the footage plays, quoting C2:");
    expect(editor.input).toContain("sounding dry");
  });

  it("rewrites a weak draft once before any narration, and keeps what is still open as advice that asks for nothing", { timeout: 120_000 }, async () => {
    await answer("director", WEAK, 1);
    await answer("editor", WEAK_FINDINGS, 1);
    await answer("editor", { findings: [finding("L2", "delivery", "material", "This could be shorter."), finding(null, "promise", "minor", "The stakes could come sooner.")] }, 2);
    await create();
    const { report, run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    // A second material finding buys no second rewrite.
    expect(await roles()).toEqual(["director", "editor", "director", "editor"]);
    const rewrite = calls.filter((c) => c.role === "director.script")[1];
    expect(rewrite.systemPrompt).toBe(STORY_REWRITE_SYSTEM_PROMPT);
    for (const f of WEAK_FINDINGS.findings) expect(rewrite.input).toContain(f.problem);
    // Before: a remark about doors, and a quotation said again. After: the warning, and no quotation without a job.
    const said = lines(await doc()).map((l) => l.text);
    expect(said[0]).toBe(AGAIN);
    expect(said).not.toContain(DOOR);
    expect(said.at(-1)).toContain("that was the part they wanted");
    expect(notes(report)).toEqual([
      // What would lose a viewer and was not put right is said as that, never as one more remark (#585).
      { code: "story_open", severity: "info", lineIds: [lines(await doc())[1].id], message: expect.stringContaining("This could be shorter.") },
      { code: "story_note", severity: "info", message: expect.stringContaining("The stakes could come sooner.") },
    ]);
    expect(engine.requests.length).toBeGreaterThan(0);

    // The next pass buys nothing about the story and says the same.
    const again = await pass();
    expect(await roles()).toHaveLength(4);
    expect(notes(again.report)).toHaveLength(2);
  });

  it("keeps the draft when the rewrite is refused by the script's own checks, or its review finds it worse", { timeout: 120_000 }, async () => {
    await answer("director", { ...STRONG, chapters: [STRONG.chapters[0], { ...STRONG.chapters[1], sections: [plays("point", ["C3", "Then we close it."])] }] }, 2);
    await answer("editor", { findings: [finding(null, "ending", "material", "It ends early.")] }, 1);
    await create();
    const { report, run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(await roles()).toEqual(["director", "editor", "director"]);
    expect(lines(await doc()).at(-1)!.text).toContain("that was the part they wanted");
    expect(report.steps.find((s) => s.kind === "rewrite-story")).toMatchObject({ outcome: "skipped", why: expect.stringContaining("the draft is kept") });
    expect(notes(report).map((f) => f.message)).toEqual([expect.stringContaining("It ends early.")]);
  });

  it("keeps the draft when the rewrite's review finds more wrong than the draft's did", { timeout: 120_000 }, async () => {
    await answer("director", WEAK, 2);
    await answer("editor", { findings: [finding(null, "ending", "material", "It ends early.")] }, 1);
    await answer("editor", WEAK_FINDINGS, 2);
    await create();
    await pass();
    expect(lines(await doc())[0].text).toBe(AGAIN);
  });

  it("never touches a line the person edited, drops a note about it, and stops advising once they approve the script", { timeout: 120_000 }, async () => {
    await answer("editor", { findings: [finding("L2", "delivery", "minor", "This could be shorter."), finding(null, "promise", "minor", "The stakes could come sooner.")] });
    await create();
    expect(notes((await pass()).report)).toHaveLength(2);
    const edited = lines(await doc())[1];
    const before = lines(await doc()).map((l) => l.id);
    await personChange([{ op: "editScriptLine", lineId: edited.id, text: "Clear enough, and it still does not work." }]);
    const second = await pass();
    expect(await roles()).toEqual(["director", "editor"]);
    expect(lines(await doc()).map((l) => l.id)).toEqual(before);
    expect(lines(await doc())[1].text).toBe("Clear enough, and it still does not work.");
    expect(notes(second.report).map((f) => f.message)).toEqual([expect.stringContaining("The stakes could come sooner.")]);
    await personChange([{ op: "setScriptStatus", status: "approved" }]);
    expect(notes((await pass()).report)).toEqual([]);
  });

  it("goes on from what it bought when the server stopped before the script was committed", { timeout: 120_000 }, async () => {
    await answer("director", WEAK, 1);
    await answer("editor", WEAK_FINDINGS, 1);
    const apply = service.apply.bind(service);
    const stopped = vi.spyOn(service, "apply").mockImplementation(async (id, request) => {
      if (request.ops.some((op) => op.op === "initScript")) throw new Error("the server stopped");
      return apply(id, request);
    });
    await create();
    await pass();
    expect((await doc()).script).toBeNull();
    stopped.mockRestore();
    expect((await pass()).run.state).toBe("idle");
    expect(await roles()).toEqual(["director", "editor", "director", "editor"]);
    expect(lines(await doc())[0].text).toBe(AGAIN);
  });

  it("reads again the review a run without a treatment paid for before treatments, and judges it as it was (#585)", { timeout: 120_000 }, async () => {
    // Recorded from main at 6f59048b, before treatments.
    expect(sha256(STORY_EDITOR_SYSTEM_PROMPT)).toBe("d250fb194e443ecbc8cc4facf963ef67d4f272307e0b37110ce2bc049022a70f");
    expect(sha256(JSON.stringify(storyReviewSchema(false)))).toBe("d15ea2e7588f5f6857cfff0e45be15691c0cbb7125b205d3f8d3c726ea35ef09");
    expect([storyEditorPrompt(undefined, true).includes("- insight:"), JSON.stringify(storyReviewSchema(true)).includes("insight")]).toEqual([true, true]);
    const apply = service.apply.bind(service);
    const stopped = vi.spyOn(service, "apply").mockImplementation(async (id, request) => {
      if (request.ops.some((op) => op.op === "initScript")) throw new Error("the server stopped");
      return apply(id, request);
    });
    await create();
    await pass();
    stopped.mockRestore();
    // The version before recorded the review under its own fingerprint, and stopped before the script's record named it.
    const l = ledger();
    const recorded = async (kind: string) => (await l.listSteps()).find((r) => r.kind === kind)!;
    const [review, script] = [await recorded("review-story"), await recorded("script")];
    const was = fingerprint({ kind: "review-story", unit: ID, inputs: { draft: script.proposal, prompt: 2 } });
    await rm(path.join(l.dir, "steps", `${review.fingerprint}.json`));
    await l.writeStep({ ...review, fingerprint: was.fingerprint, inputs: was.inputs });
    await l.writeStep({ ...script, outputs: {} });
    const { run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(await roles()).toEqual(["director", "editor"]);
  });

  it("goes on without a review it cannot read, and says so", { timeout: 120_000 }, async () => {
    await answer("editor", { findings: [finding("L99", "opening", "material", "No such line.")] });
    await create();
    const { report, run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(notes(report)).toEqual([expect.objectContaining({ code: "story_not_reviewed", severity: "info" })]);
    expect(await roles()).toEqual(["director", "editor"]);
  });

  it("stops as any step does when the review cannot be made, and goes on without it after three tries", { timeout: 120_000 }, async () => {
    editorDown = true;
    await create();
    for (let i = 0; i < 3; i++) {
      const { run } = await pass();
      expect(run).toMatchObject({ state: "failed", reason: expect.stringContaining("Resume tries again") });
      expect((await doc()).script).toBeNull();
    }
    const { report, run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(calls.filter((c) => c.systemPrompt.startsWith("You are the story editor"))).toHaveLength(3);
    // The draft was bought once.
    expect(await roles()).toEqual(["director"]);
    expect(notes(report)).toEqual([expect.objectContaining({ code: "story_not_reviewed" })]);
  });

  it("gives the creator's playbook to research, the writer, the story editor and the chapter critic, and to nobody without one", { timeout: 120_000 }, async () => {
    await create(PLAYBOOK);
    const { run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    const by = (start: string) => calls.filter((c) => c.systemPrompt.startsWith(start));
    for (const call of [by("You are the researcher")[0], by("You are the story director")[0], by("You are the story editor")[0], by("You are the editorial critic")[0]]) {
      expect(call.input).toContain("Name the person before the clip.");
      expect(call.input).toContain("Never thank the viewer.");
    }
    for (const start of ["You are the story director", "You are the story editor", "You are the editorial critic"]) expect(by(start)[0].systemPrompt).toContain('The brief\'s "playbook" is how this creator tells stories');
    // The verifier judges evidence and never hears about taste.
    expect(by("You are the fact verifier").every((c) => !c.input.includes("Never thank the viewer."))).toBe(true);
  });

  it("does not call research out of date because its prompt changed since", { timeout: 120_000 }, async () => {
    await create();
    await pass();
    const research = (await ledger().listSteps()).find((r) => r.kind === "research")!;
    await ledger().writeStep({ ...research, fingerprint: "f".repeat(64), inputs: { ...research.inputs, prompt: digest(0) }, at: "2099-01-01T00:00:00.000Z" });
    expect((await pass()).report.findings.filter((f) => f.code === "instruction_changed")).toEqual([]);
  });
});

describe("a story plan", () => {
  it("is trimmed and kept when it is one, and left out when it is not, without refusing the script", () => {
    expect(storyPlanFrom({ ...PLAN, question: `  ${PLAN.question} ` })).toEqual(PLAN);
    expect(storyPlanFrom({ ...PLAN, pictures: [] })).not.toHaveProperty("pictures");
    for (const bad of [null, {}, { ...PLAN, beats: [PLAN.beats[0]] }, { ...PLAN, ending: "" }, { ...PLAN, beats: [...PLAN.beats, { beat: "x", link: "next" }] }]) expect(storyPlanFrom(bad)).toBeNull();
    expect(storyPlanProblem({ ...PLAN, extra: 1 })).not.toBeNull();
  });
});
