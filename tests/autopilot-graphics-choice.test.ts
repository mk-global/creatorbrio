import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Whole passes that choose motion graphics for what the narrator says (#531): the editor's call, the server's rules, the
// second reader's call, and what each leaves in the plan, the video, the ledger and the report. The library of footage is
// the synthetic fixture, the models the stand-in CLI, the narration engine the stand-in and the graphics the starters.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { Ledger } from "@/lib/video/autopilot/ledger";
import { MAX_ATTEMPTS, Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall, type ModelOutcome } from "@/lib/video/autopilot/runtime";
import { ProductionService } from "@/lib/video/autopilot/service";
import type { LibraryGraphic, MotionCategory } from "@/lib/video/motion/library-types";
import { STARTERS } from "@/lib/video/motion/starters";
import type { MotionGraphic } from "@/lib/video/motion/types";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { heldBy } from "@/lib/video/production/changes";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { sceneSpan } from "@/lib/video/production/scene-span";
import type { VideoPlaybook } from "@/types/playbook";
import type { Clip, GraphicsClip, Production } from "@/types/production";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const footage = createSourceLibrary(fixtureSnapshot());
const WARNING = "If we open it, we can’t close it again.";
const RESEARCH = { claims: [{ text: "Someone warns that an opened door cannot be closed again.", sensitive: false, evidence: [{ document: "D1", quote: WARNING }] }] };
const says = (role: string, ...lines: string[]) => ({ kind: "narrator", role, lines: lines.map((text) => ({ text, claims: ["C1"], tone: null, picture: null })) });
// L1, L2 and L3 as the editor reads them; the film speaks in the scene before them.
const FIRST = "That is about as clear as a warning gets, and still it does not make anyone in the room stop and think.";
const SECOND = "And yet nobody says a word about it, and of all the people who hear a warning like that one, forty percent go on all the same.";
const THIRD = "The door itself was fitted in 1867, it took them 4.6 hours, and once you notice that, the whole of the conversation sounds different to you.";
const SCRIPT = {
  hooks: [{ text: "The warning", technique: "contrast", rationale: "It raises the question by itself." }],
  chapters: [
    { title: "The warning", sections: [{ kind: "dialogue", role: "hook", lines: [{ claim: "C1", quotation: WARNING }] }, says("context", FIRST, SECOND)] },
    { title: "The answer", sections: [says("summary", THIRD)] },
  ],
};
/** Read in about twice the time one line takes. */
const STORY = { title: "", events: ["a warning", "clear as it gets", "still nobody stops", "nobody says a word"].map((what) => ({ when: "Then", what, detail: "in the room" })) };
/** The starters as a library, in the order the editor reads them. */
const IDS = ["statistic", "lower-third", "says-does", "quote", "timeline"] as const;
const starters = (): LibraryGraphic[] => IDS.map((id, i): LibraryGraphic => {
  const { design, ...rest } = structuredClone(STARTERS.find((s) => s.id === `starter-${id}`)!);
  const at = new Date(Date.parse(AT) - i * 1000).toISOString();
  return { ...rest, category: rest.category as MotionCategory, format: 1, collection: null, favourite: false, brandId: null, parentId: null, origin: "starter", revision: 1, content: { design, values: {}, style: {}, speed: 1 }, versions: [], createdAt: at, updatedAt: at };
});
const chooses = (id: (typeof IDS)[number], from: string, values: object, more: object = {}) => ({ graphic: IDS.indexOf(id) + 1, from, to: from, lands: "", values, why: "It is the point of the line.", ...more });
const FORTY = chooses("statistic", "L2", { value: 40, label: "go on all the same" }, { lands: "forty percent" });
const passes = (...oks: boolean[]) => ({ checks: oks.map((ok, i) => ({ graphic: i + 1, ok, problem: ok ? "" : "The two sides are swapped." })) });
const LOOK = { colors: { primary: "#7a1f3d", secondary: "#c98a2b", accent: "#1f7a5c", background: "#fff8ef", surface: "#f4e6d4" }, fonts: { heading: "Playfair Display", body: "Inter" } };

let ws: AutopilotWorkspace;
let service: ProductionService;
let calls: ModelCall[];
/** Answers a call in place of the stand-in CLI, when it returns something. */
let instead: (call: ModelCall) => ModelOutcome | null;

const answer = (role: string, output: unknown) => writeFile(path.join(ws.fakeDir, `output-${role}.json`), JSON.stringify(output));
async function begin(playbook?: VideoPlaybook) {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  calls = [];
  instead = () => null;
  await answer("researcher", RESEARCH);
  await answer("director", SCRIPT);
  await answer("graphics-editor", { graphics: [FORTY] });
  await answer("graphics-check", passes(true));
  await registerMedia(ws.workdir, [{ mediaId: FIXTURE_MEDIA.clip, kind: "video", durationUs: 24_000_000 }]);
  // With the facts an export needs, so a pass goes on to the finished video.
  const file = path.join(ws.workdir, "video-media", "objects", FIXTURE_MEDIA.clip, "record.json");
  const record = JSON.parse(await readFile(file, "utf8"));
  Object.assign(record.facts, { video: { width: 1920, height: 1080, rotation: 0, dynamicRange: "sdr", fps: 30 }, audio: { sampleRate: 48_000, channels: 2 } });
  await writeFile(file, JSON.stringify(record));
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "Why they open the door", fromCollection: true, ...(playbook ? { playbook } : {}) }));
  if (created.status !== "applied") throw new Error(created.status);
}
beforeEach(() => begin());
afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
interface PassOptions { characters?: number | null; graphics?: PassDeps["graphics"]; choosing?: boolean; craft?: boolean; capUsd?: number; state?: string; look?: PassDeps["brand"]["look"] }
async function pass({ characters = 100_000, graphics = async () => starters(), choosing = true, craft = false, capUsd = 8, state = "idle", look = LOOK }: PassOptions = {}) {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(capUsd, AT, characters ?? undefined);
    run.pipeline = "narrated";
    run.source = { collectionId: FIXTURE_COLLECTIONS.shorts, ...(craft ? { craft: true as const } : {}) };
    if (choosing) run.choosesGraphics = true;
  }
  const real = new ModelRuntime(DEFAULT_ROUTES);
  const engine = new StandInNarrationEngine({ plan: "creator" });
  const deps: PassDeps = {
    service, ledger: l, library: footage, graphics,
    runtime: Object.assign(Object.create(null), { route: real.route.bind(real), call: async (call: ModelCall) => (calls.push(call), instead(call) ?? real.call(call)) }) as ModelRuntime,
    brand: { ...BRAND, narration: { engine: "elevenlabs", voiceId: "voice-1" }, look },
    signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [], measureFrames: async (_, at) => at.map(() => null),
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: true, identity: "stand-in" }), transcribe: async () => "" } },
  };
  const { run: after, report } = await new Pass(deps, run, ID, "test").execute();
  expect(after.state, after.reason ?? "").toBe(state);
  return report;
}
type Report = Awaited<ReturnType<typeof pass>>;
const load = async () => {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state;
};
const doc = async (): Promise<Production> => (await load()).history.current;
async function edit(...ops: unknown[]) {
  const d = await doc();
  const applied = await ws.store.apply(ID, { id: `cs-person-${d.revision}`, baseRevision: d.revision, at: AT, by: "user", summary: "An edit", ops } as never);
  expect(applied.status, JSON.stringify(applied)).toBe("applied");
}
/** The person takes the last step back and presses Continue. */
async function undo() {
  expect((await ws.store.undo(ID, { changeSetId: `cs-undo-${(await load()).generation}`, at: AT })).status).toBe("applied");
  const { generation } = await load();
  await ledger().updateRun((r) => ({ ...r!, continuedAtGeneration: generation, historyHold: null }));
}

const CHOOSING = "where a narrated video gets a motion graphic";
const CHECKING = "the last reader before motion graphics";
const asked = (what: string) => calls.filter((c) => c.systemPrompt.includes(what)).length;
const read = (role: string) => readFile(path.join(ws.fakeDir, `stdin-${role}`), "utf8");
const entries = (d: Production) => d.storyboard!.structure!.graphics ?? [];
const planned = (d: Production) => d.timeline.tracks.flatMap((t) => t.clips as Clip[]).filter((c): c is GraphicsClip => "plannedAt" in c);
const lineIds = (d: Production) => d.storyboard!.scenes.slice(1).flatMap((s) => s.scriptLineIds);
const step = (report: Report) => report.steps.filter((s) => s.kind === "choose-graphics");
const notChosen = (report: Report) => report.findings.filter((f) => f.code === "graphics_not_chosen");
const finished = (report: Report) => report.steps.find((s) => s.kind === "check-render")?.outcome;

describe("motion graphics chosen for what the narrator says", { timeout: 120_000 }, () => {
  it("chooses, checks and shows one on its words in the brand's look, in one pair of calls, and buys nothing again", async () => {
    const library = starters();
    const before = structuredClone(library);
    const report = await pass({ graphics: async () => library });
    const d = await doc();
    const line = lineIds(d)[1];
    expect(entries(d)).toEqual([{
      id: expect.stringMatching(/^graphic-[0-9a-f]{16}$/), fromLineId: line, toLineId: line, basis: expect.any(String), kind: "statistic",
      graphic: expect.objectContaining({ values: { value: 40, label: "go on all the same" }, from: { id: "starter-statistic", name: "Counting percentage" } }),
      landsOn: "forty percent", why: "It is the point of the line.",
    }]);
    const [clip] = planned(d);
    expect(clip).toMatchObject({ id: entries(d)[0].id, sceneId: "scene-2", provenance: { by: "system" } });
    const graphic = clip.capability.params as unknown as MotionGraphic;
    expect(graphic.style.palette!.background).toBe(LOOK.colors.background);
    // The person's library is read and never written.
    expect(library).toEqual(before);
    expect(heldBy(d, d.storyboard!.scenes[1])).toBeNull();
    expect(finished(report)).toBe("ran");
    expect([asked(CHOOSING), asked(CHECKING)]).toEqual([1, 1]);
    expect(step(report)).toEqual([expect.objectContaining({ outcome: "ran", unit: ID, why: "1 graphic chosen for 2 scenes from 5 read", costUsd: 0.08 })]);
    expect(report.findings.filter((f) => f.code.startsWith("graphic"))).toEqual([]);

    // The editor has the whole script, the film's words with it, and is asked about the narrator's lines only.
    const editor = await read("graphics-editor");
    expect(editor).toContain(`film: "${WARNING}"`);
    expect(editor.match(/ \[choose; cites C1; \d+ s to the end of the scene\] narrator/g)).toHaveLength(3);
    expect(editor).toContain(`quote: "${WARNING}"`);
    // The second reader has what is drawn and what it rests on.
    const check = await read("graphics-check");
    expect(check).toContain("40%");
    expect(check).toContain(`- ${SECOND} [cites C1]`);

    const spent = (await ledger().readRun())!.budget.spentUsd;
    const again = await pass();
    expect(again.committedChangeSets).toBe(0);
    expect(step(again)).toEqual([expect.objectContaining({ outcome: "reused", why: "unchanged" })]);
    expect((await ledger().readRun())!.budget.spentUsd).toBe(spent);
  });

  it("never puts a light page beside the film in a run made since #602, whatever the brand's own background is", async () => {
    await pass({ craft: true });
    const [clip] = planned(await doc());
    const { palette } = (clip.capability.params as unknown as MotionGraphic).style;
    expect([palette!.background, palette!.text]).toEqual([LOOK.colors.primary, LOOK.colors.background]);
    expect(await read("graphics-editor")).not.toContain("light page");
  });

  it("chooses none in a run started before they were chosen, which makes the video it always made", async () => {
    const report = await pass({ choosing: false });
    expect([asked(CHOOSING), step(report), entries(await doc())]).toEqual([0, [], []]);
    expect((await doc()).timeline.tracks.some((t) => t.id === "t-motion")).toBe(false);
  });

  it("takes an empty list for an answer: no graphic, no finding, no second call", async () => {
    await answer("graphics-editor", { graphics: [] });
    const report = await pass();
    expect([entries(await doc()), notChosen(report), finished(report)]).toEqual([[], [], "ran"]);
    expect(step(report)[0].why).toBe("0 graphics chosen for 2 scenes from 5 read");
    // Also after a line without one is said in other words.
    await edit({ op: "editScriptLine", lineId: lineIds(await doc())[0], text: FIRST.replace("clear", "plain") });
    await pass();
    expect([asked(CHOOSING), asked(CHECKING)]).toEqual([1, 0]);
  });

  const quoted = { quote: "If we open it, we can close it again.", speaker: "" };
  it.each([
    ["R1", "a graphic that is not there", { ...FORTY, graphic: 9 }],
    ["R2", "lines of two scenes", { ...FORTY, to: "L3" }],
    ["R4", "an unfilled 87%", chooses("statistic", "L2", { label: "go on all the same" })],
    ["R5", "the design's own example", chooses("lower-third", "L1", { name: "Maya Lindqvist" })],
    ["R6", "words that do not fit", chooses("says-does", "L2", { leftLabel: "Said", left: "nobody says a word about it", rightLabel: "Done", right: "Wwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwww" })],
    ["R7", "a value the design has no room for", chooses("statistic", "L2", { value: 140, label: "go on" })],
    ["R9", "4.6 drawn as 5", chooses("lower-third", "L3", { name: "5 hours" })],
    ["R9", "1867 drawn as 1,867", chooses("lower-third", "L3", { name: "Fitted in 1,867" })],
    ["R10", "a quotation that was changed", chooses("quote", "L1", quoted)],
    ["R11", "a speaker nobody named", chooses("quote", "L1", { quote: WARNING, speaker: "The captain" })],
    ["R15", "more than there is time to read", chooses("timeline", "L3", STORY)],
  ])("refuses by %s %s, before anyone is asked to check it, and makes the video without", async (rule, _, choice) => {
    await answer("graphics-editor", { graphics: [choice] });
    const report = await pass();
    expect(step(report)[0].why).toBe(`0 graphics chosen for 2 scenes from 5 read; 1 refused by rule: ${rule} 1`);
    expect([entries(await doc()), planned(await doc()), notChosen(report), asked(CHECKING), finished(report)]).toEqual([[], [], [], 0, "ran"]);
    await pass();
    expect(asked(CHOOSING)).toBe(1);
  });

  it("counts what it refuses by rule, and shows the rest", async () => {
    await answer("graphics-editor", { graphics: [FORTY, chooses("lower-third", "L2", { name: "the door" }), chooses("lower-third", "L3", { name: "5 hours" })] });
    expect(step(await pass())[0].why).toBe("1 graphic chosen for 2 scenes from 5 read; 2 refused by rule: R3 1, R9 1");
    expect(planned(await doc())).toHaveLength(1);
  });

  it("gives one the time until the next that is allowed, and no other", async () => {
    await answer("graphics-editor", { graphics: [chooses("timeline", "L1", STORY), FORTY] });
    expect(step(await pass())[0].why).toBe("1 graphic chosen for 2 scenes from 5 read; 1 refused by rule: R15 1");
    expect(entries(await doc()).map((g) => g.kind)).toEqual(["statistic"]);
  });
  it("gives one the time of a graphic after it that is refused", async () => {
    await answer("graphics-editor", { graphics: [chooses("timeline", "L1", STORY), { ...FORTY, values: { label: "go on" } }] });
    expect(step(await pass())[0].why).toBe("1 graphic chosen for 2 scenes from 5 read; 1 refused by rule: R4 1");
    expect(entries(await doc()).map((g) => g.kind)).toEqual(["timeline"]);
  });

  describe("what the second reader does not pass is not shown (R16)", () => {
    const SIDES = chooses("says-does", "L2", { leftLabel: "What is done", left: WARNING, rightLabel: "What is said", right: "Go on all the same" });
    it.each<[string, unknown]>([
      ["it finds the sides swapped", passes(false)],
      ["it says nothing of it", { checks: [{ graphic: 2, ok: true, problem: "" }] }],
      ["its answer cannot be read", { verdict: "fine" }],
    ])("because %s, and is not bought again", async (_, output) => {
      await answer("graphics-editor", { graphics: [SIDES] });
      await answer("graphics-check", output);
      const report = await pass();
      expect(step(report).at(-1)!.why).toContain("0 graphics chosen for 2 scenes from 5 read; 1 refused by rule: R16 1");
      expect([entries(await doc()), notChosen(report), finished(report)]).toEqual([[], [], "ran"]);
      await pass();
      expect([asked(CHOOSING), asked(CHECKING)]).toEqual([1, 1]);
    });

    const timeout: ModelOutcome = { status: "uncertain", costUsd: null, model: "opus", message: "the model call timed out", cutOff: true };
    const error: ModelOutcome = { status: "failed", costUsd: 0.01, model: "opus", message: "the model call did not return a usable answer" };
    it.each([["it times out twice", timeout, 3], ["its call fails", error, 2]])("while %s, which refuses nothing for good: the check alone is made again", async (_, outcome, checks) => {
      instead = (call) => (call.systemPrompt.includes(CHECKING) ? outcome : null);
      const report = await pass();
      expect([entries(await doc()), planned(await doc()), finished(report)]).toEqual([[], [], "ran"]);
      expect(step(report)).toEqual([expect.objectContaining({ outcome: "skipped", why: outcome.message })]);
      expect(notChosen(report)).toEqual([expect.objectContaining({ resumable: true })]);
      instead = () => null;
      expect(notChosen(await pass())).toEqual([]);
      expect(planned(await doc())).toHaveLength(1);
      expect([asked(CHOOSING), asked(CHECKING)]).toEqual([1, checks]);
    });

    it("nor is one ever shown when the check fails every time it may be made", async () => {
      instead = (call) => (call.systemPrompt.includes(CHECKING) ? error : null);
      for (let i = 0; i < MAX_ATTEMPTS; i++) await pass();
      const report = await pass();
      expect(notChosen(report)).toEqual([{ code: "graphics_not_chosen", severity: "info", message: "no motion graphics were chosen for what 2 scenes say, because it was tried 3 times without a usable answer" }]);
      expect([planned(await doc()), asked(CHOOSING), asked(CHECKING)]).toEqual([[], 1, MAX_ATTEMPTS]);
    });
  });

  describe("with two graphics", () => {
    const BOTH = { graphics: [FORTY, chooses("lower-third", "L3", { name: "The door itself" })] };
    it.each([[[true, false], ["statistic"]], [[false, true], ["lower-third"]]] as const)("gives each its own verdict: %j", async (oks, kinds) => {
      await answer("graphics-editor", BOTH);
      await answer("graphics-check", passes(...oks));
      expect(step(await pass())[0].why).toBe("1 graphic chosen for 2 scenes from 5 read; 1 refused by rule: R16 1");
      expect(entries(await doc()).map((g) => g.kind)).toEqual(kinds);
    });
    it("has each read with its own words, and with the film it leaves in view", async () => {
      await answer("graphics-editor", BOTH);
      await answer("graphics-check", passes(true, true));
      await pass();
      const [first, second] = (await read("graphics-check")).split("Title: Graphic 2");
      expect(first).toContain("It fills the picture.");
      expect(first).not.toContain("On screen");
      expect(second).toContain("The door itself");
      expect(second).not.toContain("go on all the same");
      expect(second).toContain("It sits over the film. On screen while it is there: ");
    });
  });
  it("refuses a figure that only the next line of its scene says", async () => {
    await answer("graphics-editor", { graphics: [chooses("lower-third", "L1", { name: "Forty percent" })] });
    expect(step(await pass())[0].why).toMatch(/^0 graphics chosen .* 1 refused by rule: R\d+ 1$/);
  });

  it("tells the second reader what a shape shows", async () => {
    await pass();
    expect(await read("graphics-check")).toContain("a shape shows 40 as a part of 100");
  });

  it("chooses from the rest of the library when a graphic in it is damaged, and makes the video whatever goes wrong", async () => {
    const [first, second, ...rest] = starters();
    delete (second.editorial as Partial<LibraryGraphic["editorial"]>).mood;
    const report = await pass({ graphics: async () => [first, second, { ...rest[0], content: { ...rest[0].content, design: {} } } as LibraryGraphic] });
    expect(step(report)[0].why).toBe("1 graphic chosen for 2 scenes from 1 read");
    expect(finished(report)).toBe("ran");
  });
  it("makes the video without any when choosing them goes wrong in a way nobody foresaw", async () => {
    instead = (call) => {
      if (call.systemPrompt.includes(CHOOSING)) throw new TypeError("unforeseen");
      return null;
    };
    const report = await pass();
    expect(finished(report)).toBe("ran");
    expect(step(report)).toEqual([expect.objectContaining({ outcome: "skipped", why: "it could not be made" })]);
    expect(notChosen(report)).toEqual([expect.objectContaining({ resumable: true })]);
  });

  it("chooses in a silent video too, and lays them out again on a take without a call", async () => {
    await pass({ characters: null });
    const [clip] = planned(await doc());
    expect(clip).toMatchObject({ sceneId: "scene-2" });
    expect((await pass()).committedChangeSets).toBe(0);
    await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, narrationCapCharacters: 100_000 } }));
    await pass();
    const d = await doc();
    expect(d.timeline.tracks.some((t) => t.id === "t-narration" && t.clips.length > 0)).toBe(true);
    expect(planned(d).map((c) => c.id)).toEqual([clip.id]);
    expect([asked(CHOOSING), asked(CHECKING)]).toEqual([1, 1]);
  });

  it("finishes the video when the answer cannot be read, says so, and gives up after three tries, whatever scene the person takes over", async () => {
    await answer("graphics-editor", { answer: "none" });
    const first = await pass();
    expect(finished(first)).toBe("ran");
    expect(notChosen(first)).toEqual([{ code: "graphics_not_chosen", severity: "info", resumable: true, message: "no motion graphics were chosen for what 2 scenes say, because it could not be made; Resume tries again" }]);
    expect(step(first)).toEqual([expect.objectContaining({ outcome: "skipped", why: "the answer was not in the requested shape", costUsd: 0.04 })]);
    await pass();
    const third = await pass();
    expect(notChosen(third)[0]).toEqual({ code: "graphics_not_chosen", severity: "info", message: "no motion graphics were chosen for what 2 scenes say, because it was tried 3 times without a usable answer" });
    const captions = (await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c): c is GraphicsClip => c.kind === "graphics" && c.sceneId === "scene-3" && c.capability.id === "captions.timed")!;
    await edit({ op: "setGraphicParams", clipId: captions.id, params: { ...(captions.capability.params as object), position: "center" } });
    await pass();
    expect(heldBy(await doc(), (await doc()).storyboard!.scenes[2])).toBe("edited by hand");
    expect(asked(CHOOSING)).toBe(MAX_ATTEMPTS);
  });

  it("says of one that stayed in a scene edited by hand that its lines are said in another now (#572)", async () => {
    await pass();
    const [clip] = planned(await doc());
    const [, from, to] = (await doc()).storyboard!.scenes;
    expect(clip.sceneId).toBe(from.id);
    const captions = (await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c): c is GraphicsClip => c.kind === "graphics" && c.sceneId === from.id && c.capability.id === "captions.timed")!;
    await edit({ op: "setGraphicParams", clipId: captions.id, params: { ...(captions.capability.params as object), position: "center" } });
    await edit({ op: "editScene", sceneId: from.id, patch: { scriptLineIds: [] } }, { op: "editScene", sceneId: to.id, patch: { scriptLineIds: [...from.scriptLineIds, ...to.scriptLineIds] } });
    const report = await pass();
    expect(report.findings.filter((f) => f.code === "graphic_not_shown" && f.sceneId === from.id)).toEqual([expect.objectContaining({ severity: "info", message: expect.stringContaining("moved to another scene") })]);
    expect(planned(await doc()).some((c) => c.id === clip.id && c.sceneId === from.id)).toBe(true);
  });

  it("buys neither call when the budget does not cover both, finishes the video, and chooses once it does", async () => {
    await pass({ choosing: false });
    const { budget } = (await ledger().readRun())!;
    await ledger().updateRun((r) => ({ ...r!, choosesGraphics: true, budget: { ...r!.budget, capUsd: budget.spentUsd + budget.uncertainUsd + 1.4 } }));
    const report = await pass();
    expect(notChosen(report)[0]).toMatchObject({ resumable: true, message: expect.stringMatching(/because choosing them may cost up to \$1\.50 and only \$1\.(39|40) of this video's budget is left; raise the budget, then Resume tries again$/) });
    expect([asked(CHOOSING), finished(report)]).toEqual([0, "reused"]);
    await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, capUsd: 8 } }));
    await pass();
    expect(planned(await doc())).toHaveLength(1);
  });

  it("makes the video without any when the library cannot be read, or has none, and asks nobody", async () => {
    const unread = await pass({ graphics: async () => Promise.reject(new Error("damaged")) });
    expect(step(unread)).toEqual([expect.objectContaining({ outcome: "skipped", why: "the motion graphics library could not be read" })]);
    expect([notChosen(unread).length, finished(unread)]).toEqual([1, "ran"]);
    const none = await pass({ graphics: async () => [] });
    expect(step(none)).toEqual([expect.objectContaining({ outcome: "skipped", why: "the library has no motion graphic this video can use" })]);
    expect([notChosen(none), asked(CHOOSING)]).toEqual([[], 0]);
  });

  it("asks for nothing in a pass that ends before the script is settled", async () => {
    await answer("critic", { unusable: true });
    const report = await pass({ state: "failed" });
    expect([step(report), asked(CHOOSING)]).toEqual([[], 0]);
  });
  it("puts back one the plan lost in such a pass too, and buys none", async () => {
    await pass();
    const [entry] = entries(await doc());
    while (entries(await doc()).length > 0) await undo();
    // Its review is lost, and cannot be made again.
    for (const record of await ledger().listSteps()) if (record.kind === "review-chapter") await rm(path.join(ws.workdir, "video", ID, "autopilot", "steps", `${record.fingerprint}.json`));
    await answer("critic", { unusable: true });
    await pass({ state: "failed" });
    expect([entries(await doc()), asked(CHOOSING)]).toEqual([[entry], 1]);
  });

  it.each([["choice", CHOOSING, MAX_ATTEMPTS + 2, 1], ["check", CHECKING, 1, MAX_ATTEMPTS + 2]])("stops when the person does, during the %s, as often as they like, and pays for the choice once", async (_, during, choosing, checking) => {
    const cancelled: ModelOutcome = { status: "cancelled", costUsd: null, model: "opus", message: "stopped" };
    instead = (call) => (call.systemPrompt.includes(during) ? cancelled : null);
    const resume = () => ledger().updateRun((r) => ({ ...r!, state: "running" }));
    for (let i = 0; i <= MAX_ATTEMPTS; i++) {
      await pass({ state: "stopped" });
      expect(entries(await doc())).toEqual([]);
      await resume();
    }
    instead = () => null;
    await pass();
    expect(planned(await doc())).toHaveLength(1);
    expect([asked(CHOOSING), asked(CHECKING)]).toEqual([choosing, checking]);
  });
});

describe("a choice that was made", { timeout: 120_000 }, () => {
  it("is put back in the plan without a call after an undo, or when it was never committed", async () => {
    const apply = service.apply.bind(service);
    const spy = vi.spyOn(service, "apply").mockImplementation(async (id, set) => (set.summary === "Motion graphics" ? ({ status: "rejected", issues: [] } as never) : apply(id, set)));
    const report = await pass();
    // Whatever keeps it from the plan, the video is made.
    expect(notChosen(report)).toEqual([{ code: "graphics_not_chosen", severity: "info", message: "the motion graphics chosen for this video could not be put in its plan, so it is made without them" }]);
    expect([entries(await doc()), finished(report)]).toEqual([[], "ran"]);
    spy.mockRestore();
    const next = await pass();
    expect(step(next)).toEqual([expect.objectContaining({ outcome: "ran", why: "1 chosen before put back in the plan" })]);
    const [entry] = entries(await doc());
    expect(planned(await doc()).map((c) => c.id)).toEqual([entry.id]);

    while (entries(await doc()).length > 0) await undo();
    await pass();
    expect(entries(await doc())).toEqual([entry]);
    expect([asked(CHOOSING), asked(CHECKING)]).toEqual([1, 1]);
  });

  it("is made again when its line was changed before it was in the plan", async () => {
    const begin = service.apply.bind(service);
    const spy = vi.spyOn(service, "apply").mockImplementation(async (id, set) => (set.summary === "Motion graphics" ? ({ status: "rejected", issues: [] } as never) : begin(id, set)));
    await pass();
    spy.mockRestore();
    await edit({ op: "editScriptLine", lineId: lineIds(await doc())[1], text: SECOND.replace("forty", "sixty") });
    await answer("graphics-editor", { graphics: [{ ...FORTY, lands: "sixty percent", values: { value: 60, label: "go on all the same" } }] });
    await pass();
    expect(entries(await doc()).map((g) => g.graphic.values)).toEqual([{ value: 60, label: "go on all the same" }]);
    expect([asked(CHOOSING), asked(CHECKING)]).toEqual([2, 2]);
  });

  it("is not made again for one the person deleted, nor for a scene they hold", async () => {
    await pass();
    const [clip] = planned(await doc());
    await edit({ op: "removeClip", clipId: clip.id, ripple: false });
    await pass();
    await edit({ op: "editScriptLine", lineId: lineIds(await doc())[1], text: SECOND.replace("forty", "sixty") });
    await pass();
    expect([planned(await doc()), entries(await doc())[0].removed, asked(CHOOSING)]).toEqual([[], true, 1]);
  });

  it("gives way to one that is asked for in words, and comes back, once, when no design can show that (#615)", async () => {
    await pass();
    const first = entries(await doc())[0];
    const wish = async (id: string, what: string) => {
      const { structure } = (await doc()).storyboard!;
      const [clip] = planned(await doc());
      await edit({ op: "removeClip", clipId: clip.id, ripple: false }, { op: "setStoryStructure", structure: { ...structure, graphics: structure!.graphics!.map((g) => (g.id === clip.id ? { ...g, removed: true } : g)), wishes: [...(structure!.wishes ?? []).filter((w) => w.id === "none"), { id, fromLineId: first.fromLineId, toLineId: first.toLineId, what, instead: [clip.id] }] } });
    };
    await answer("graphics-editor", { graphics: [] });
    await wish("wish-1", "A map of every door in the street");
    const report = await pass();
    expect(report.findings.filter((f) => f.code === "graphic_wish_refused")).toHaveLength(1);
    expect(entries(await doc())).toEqual([first]);
    expect(planned(await doc()).map((c) => c.id)).toEqual([first.id]);
    // Asked once, and what a person takes away now stays away.
    await edit({ op: "removeClip", clipId: first.id, ripple: false });
    await pass();
    expect([planned(await doc()), asked(CHOOSING)]).toEqual([[], 2]);
    await undo();

    await answer("graphics-editor", { graphics: [chooses("statistic", "L2", { value: 40, label: "open the door anyway" }, { lands: "forty percent" })] });
    await wish("wish-2", "The share who open the door");
    await pass();
    expect(entries(await doc()).filter((g) => !g.removed).map((g) => g.graphic.values)).toEqual([{ value: 40, label: "open the door anyway" }]);
    expect(planned(await doc())).toHaveLength(1);
  });

  it("never asks about a scene the person holds, and has it read all the same", async () => {
    await pass({ choosing: false });
    const captions = (await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c): c is GraphicsClip => c.kind === "graphics" && c.sceneId === "scene-2" && c.capability.id === "captions.timed")!;
    await edit({ op: "setGraphicParams", clipId: captions.id, params: { ...(captions.capability.params as object), position: "center" } });
    await ledger().updateRun((r) => ({ ...r!, choosesGraphics: true }));
    expect(step(await pass())[0].why).toContain("0 graphics chosen for 1 scene from 5 read; 1 refused by rule: R2 1");
    const editor = await read("graphics-editor");
    expect(editor).toContain(SECOND);
    expect(editor.match(/\[choose/g)).toHaveLength(1);
    expect(planned(await doc())).toEqual([]);
  });

  it("is made again for the line it was about when that says something else, and keeps how the person showed it", async () => {
    await pass();
    const [clip] = planned(await doc());
    await edit({ op: "setGraphicParams", clipId: clip.id, params: { ...(clip.capability.params as object), speed: 1.2 } }, { op: "moveClip", clipId: clip.id, start: clip.start + 6 });
    const line = lineIds(await doc())[1];
    await edit({ op: "editScriptLine", lineId: line, text: SECOND.replace("forty", "sixty") });
    await answer("graphics-editor", { graphics: [{ ...FORTY, lands: "sixty percent", values: { value: 60, label: "go on all the same" } }] });
    await pass();
    const editor = await read("graphics-editor");
    expect(editor.match(/ \[choose/g)).toHaveLength(1);
    expect(editor).toMatch(/L2 \[choose; cites C1; /);
    const [entry, ...others] = entries(await doc());
    expect(others).toEqual([]);
    expect(entry).toMatchObject({ fromLineId: line, graphic: { values: { value: 60 }, speed: 1 }, changed: { offset: 6, graphic: { values: { value: 60 }, speed: 1.2 } } });
    expect(planned(await doc()).map((c) => c.id)).toEqual([entry.id]);
    expect([asked(CHOOSING), asked(CHECKING)]).toEqual([2, 2]);
    expect((await pass()).committedChangeSets).toBe(0);
  });

  it("stays with the words the person gave it when its line changes, and says so in every report", async () => {
    await pass();
    const [clip] = planned(await doc());
    const theirs = { ...(clip.capability.params as object), values: { value: 41, label: "go on" } };
    await edit({ op: "setGraphicParams", clipId: clip.id, params: theirs });
    await edit({ op: "editScriptLine", lineId: lineIds(await doc())[1], text: SECOND.replace("forty", "sixty") });
    for (let i = 0; i < 2; i++) {
      const kept = (await pass()).findings.filter((f) => f.code === "graphic_words_kept");
      expect(kept).toEqual([expect.objectContaining({ severity: "info", sceneId: "scene-2", lineIds: [lineIds(await doc())[1]] })]);
    }
    expect(planned(await doc())[0].capability.params).toEqual(theirs);
    expect(asked(CHOOSING)).toBe(1);
  });

  it("goes from the plan with its line, without a call", async () => {
    await pass();
    const d = await doc();
    const [first] = lineIds(d);
    await edit({ op: "editScene", sceneId: "scene-2", patch: { scriptLineIds: [first] } });
    await pass();
    expect([entries(await doc()), planned(await doc()), asked(CHOOSING)]).toEqual([[], [], 1]);
    expect(sceneSpan(await doc(), "scene-2")).not.toBeNull();
  });
});

describe("what a brand prefers", { timeout: 120_000 }, () => {
  const NIGHT = { colors: { primary: "#dbeafe", secondary: "#93c5fd", accent: "#facc15", background: "#0b1020", surface: "#16203a" }, fonts: { heading: "Montserrat", body: "Lora" } };
  const CALM: VideoPlaybook = { graphics: { energy: "calm", pace: "slower", size: "larger", kinds: { statistic: "never" } } };
  const QUICK: VideoPlaybook = { graphics: { energy: "high", pace: "faster", size: "smaller", kinds: { quote: "never" } } };
  // One for them all: the starters are put in a library once for each server.
  let folder: string;
  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), "graphics-library-"));
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));
  /** The library's own storage, in the test's folder. */
  const library = async (): Promise<LibraryGraphic[]> => {
    const { libraryGraphics } = await import("@/lib/video/motion/store");
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(folder);
    try {
      return await libraryGraphics();
    } finally {
      cwd.mockRestore();
    }
  };
  const files = async () => {
    const at = path.join(folder, "data", "motion-graphics");
    return Object.fromEntries(await Promise.all((await readdir(at)).sort().map(async (name) => [name, await readFile(path.join(at, name), "utf8")])));
  };
  /** Asks for the number on L2, or, where no number may be shown, for a label with it, and for the same label on L3. */
  const choosing = (call: ModelCall): ModelOutcome | null => {
    if (!call.systemPrompt.includes(CHOOSING)) return null;
    const numbered = (name: string) => Number(new RegExp(`^(\\d+)\\. ${name} \\(`, "m").exec(call.input)?.[1] ?? 0);
    const label = (from: string, name: string) => ({ graphic: numbered("Sweep name label"), from, to: from, lands: "", values: { name }, why: "It is the point of the line." });
    const number = numbered("Counting percentage");
    return { status: "succeeded", output: { graphics: [number ? { ...FORTY, graphic: number } : label("L2", "Forty percent"), label("L3", "The door itself")] }, costUsd: 0.04, model: "opus" };
  };
  /** A new video about the same subject, for a brand. */
  const video = async (playbook: VideoPlaybook, look: PassOptions["look"]) => {
    await ws.dispose();
    await begin(playbook);
    await answer("graphics-check", passes(true, true));
    instead = choosing;
    expect(finished(await pass({ look, graphics: library }))).toBe("ran");
    const made = await doc();
    return { made, clips: planned(made).map((c) => c.capability.params as unknown as MotionGraphic), read: calls.find((c) => c.systemPrompt.includes(CHOOSING))!.input };
  };

  it("gives two brands with one subject graphics of another look, pace, size and kind, from library files that stay as they are", async () => {
    await library();
    const before = await files();
    expect(Object.keys(before)).toContain("starter-lower-third.json");
    const [calm, quick] = [await video(CALM, LOOK), await video(QUICK, NIGHT)];
    expect(await files()).toEqual(before);

    // One is never shown a number, the other is.
    expect([entries(calm.made), entries(quick.made)].map((own) => own.map((g) => g.kind))).toEqual([["lower-third", "lower-third"], ["statistic", "lower-third"]]);
    expect(calm.read).not.toContain("(statistic;");
    expect(quick.read).not.toContain("(quote;");
    expect([calm.read, quick.read].map((read) => /Energy of the motion graphics: \w+/.exec(read)?.[0])).toEqual(["Energy of the motion graphics: calm", "Energy of the motion graphics: high"]);

    // The same label from the same file, saying the same.
    const [a, b] = [calm, quick].map(({ clips }) => clips[1]);
    expect([a.design, a.values, a.from]).toEqual([b.design, b.values, b.from]);
    expect(a.design).toEqual(JSON.parse(before["starter-lower-third.json"]).content.design);
    expect([a.speed, b.speed, a.place.scale, b.place.scale]).toEqual([0.85, 1.2, 1.15, 0.85]);
    expect([a.style.palette!.surface, b.style.palette!.surface]).toEqual([LOOK.colors.surface, NIGHT.colors.surface]);
    expect([a.style.fonts!.heading, b.style.fonts!.heading]).toEqual(["serif", "geometric"]);
    // The clips are what the plan holds, at the pace that was asked for.
    expect(entries(quick.made)[0].graphic.speed).toBe(1.2);
    const seconds = planned(quick.made).map((c) => c.duration / quick.made.format.fps);
    expect(seconds.every((s) => s > 1)).toBe(true);
  });

  it("changes no video that is made, whatever the brand says since, and comes after what the person sets in it", async () => {
    await video(CALM, LOOK);
    const before = await doc();
    const again = await pass({ look: NIGHT, graphics: library });
    expect([again.committedChangeSets, await doc()]).toEqual([0, before]);
    const clip = planned(before)[1];
    await edit({ op: "setGraphicParams", clipId: clip.id, params: { ...(clip.capability.params as object), speed: 1, place: { x: 0, y: 0, scale: 1 } } });
    await pass({ look: NIGHT, graphics: library });
    expect(planned(await doc())[1].capability.params).toMatchObject({ speed: 1, place: { x: 0, y: 0, scale: 1 }, style: { palette: { surface: LOOK.colors.surface } } });
    expect(entries(await doc())[1].graphic).toMatchObject({ speed: 0.85, place: { scale: 1.15 } });
  });

  it("makes the video without any when every kind this library has is never chosen, and asks nobody", async () => {
    await ws.dispose();
    await begin({ graphics: { kinds: Object.fromEntries(starters().map((g) => [g.category, "never"])) } });
    const report = await pass();
    expect(step(report)).toEqual([expect.objectContaining({ outcome: "skipped", why: "the library has no motion graphic this video can use" })]);
    expect([notChosen(report), asked(CHOOSING), finished(report)]).toEqual([[], 0, "ran"]);
  });
});
