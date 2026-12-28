import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A chapter's review and repair once the story was read whole (#580). A run that carries the mark `source.correctsOnly`
// reads everything the viewer has met, repairs only what is wrong or unsupported, and changes only the lines named. A run
// without it reads, buys and repairs exactly as the code before #580 did, which the first tests fix. The library is the
// synthetic fixture and what was seen of it is authored; the models are the stand-in CLI, the narration engine the stand-in.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { chapterViews, CORRECTS_ONLY_CRITIC_SYSTEM_PROMPT, editorialPromptVersion, previousEditorialPromptVersions, SOURCE_CRITIC_SCHEMA, SOURCE_CRITIC_SYSTEM_PROMPT, type EditorialFinding, type RepairedLine } from "@/lib/video/autopilot/editorial";
import { canCommit, correctable, CORRECTION_SCHEMA, CORRECTION_SYSTEM_PROMPT, correctionReport, parseCorrection, REPAIR_SCHEMA, sectionsOf, SOURCE_REPAIR_SYSTEM_PROMPT } from "@/lib/video/autopilot/editorial-repair";
import { digest } from "@/lib/video/autopilot/fingerprint";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { narratableClaims } from "@/lib/video/autopilot/script";
import { ProductionService } from "@/lib/video/autopilot/service";
import type { ReconcileReport } from "@/lib/video/autopilot/types";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { MomentIndex, findablesOf } from "@/lib/video/library/understanding/moment-index";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import type { ProductionOp } from "@/lib/video/production/changes";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { Production } from "@/types/production";
import type { MediaUnderstanding } from "@/types/understanding";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";
import { STORY, storedMoment } from "./helpers/understanding-fixtures";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const CLIP = FIXTURE_MEDIA.clip;
const library = createSourceLibrary(fixtureSnapshot());
const analysis = library.analysis(CLIP)!;
const DAWN = "The signal came back at dawn.";
const FACING = "Two people face a shut door and neither of them moves.";
const SEEN: MediaUnderstanding = {
  mediaId: CLIP,
  by: { id: "creatorbrio.understanding", version: "1" },
  transcript: analysis.analysers.transcript,
  shots: analysis.shots,
  moments: [storedMoment(analysis.shots, 1, 3, 3, { seen: FACING })],
  story: STORY,
};
const moments: PassDeps["moments"] = { holds: async () => ({ watched: [SEEN], index: new MomentIndex(findablesOf(SEEN, "Signal", false)), nameOf: (id) => (id === CLIP ? "Signal" : "") }) };

const RESEARCH = {
  claims: [
    { text: "Someone says the signal came back at dawn.", sensitive: false, evidence: [{ document: "D1", quote: DAWN }] },
    { text: "Two people face a shut door and do not move.", sensitive: false, evidence: [{ document: "V1", quote: FACING }] },
  ],
};
const says = (role: string, ...lines: Array<{ text: string; claims?: string[]; pause?: number }>) => ({ kind: "narrator", role, lines: lines.map((l) => ({ claims: [], tone: null, pause: null, picture: null, ...l })) });
const OPENING = "Weeks go by in that room with nothing on the radio, and then, on a morning like any other, somebody says the one thing nobody expected to hear again.";
/** Says again what the film has just said. */
const REPEATS = "So they are told that the signal came back at dawn, and you can hear how badly everyone in that room had wanted it to be true.";
const TURN = "Which is a strange thing to be afraid of, once you have spent that long waiting for it, and yet nobody goes anywhere near the door.";
const ANSWER = "He decides, right there, that the door stays shut for good, and that is the choice the whole of the night has been leading up to.";
const LAST = "And that is the part I keep coming back to, long after the rest of it has faded, because the quiet was never really the hard part.";
const PURPOSE = "Lets the viewer discover that they are both afraid.";
/** Chapter 1 ends on the film's own words; chapter 2 holds a silence, a moment nobody speaks in and the end of the video. */
const SCRIPT = {
  hooks: [{ text: OPENING, technique: "story", rationale: "It starts there." }],
  chapters: [
    { title: "The signal", sections: [says("hook", { text: OPENING }), { kind: "dialogue", role: "point", room: 2.5, lines: [{ claim: "C1", quotation: DAWN }] }] },
    {
      title: "The door",
      sections: [
        says("context", { text: REPEATS, claims: ["C1"] }, { text: TURN, pause: 1.5 }),
        { kind: "moment", role: "point", claim: "C2", words: null, seconds: 2, purpose: PURPOSE },
        says("summary", { text: ANSWER, claims: ["C2"] }, { text: LAST }),
      ],
    },
  ],
};

let ws: AutopilotWorkspace;
let service: ProductionService;
let calls: ModelCall[];
let takes: number;
const answer = (role: string, value: unknown, nth?: number) => writeFile(path.join(ws.fakeDir, `output-${role}${nth ? `.${nth}` : ""}.json`), JSON.stringify(value));
const inputsOf = async (role: string) => {
  const names = (await readdir(ws.fakeDir)).filter((n) => new RegExp(`^stdin-${role}-\\d+$`).test(n)).sort((a, b) => Number(a.split("-")[2]) - Number(b.split("-")[2]));
  return Promise.all(names.map((n) => readFile(path.join(ws.fakeDir, n), "utf8")));
};

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  calls = [];
  takes = 0;
  await answer("researcher", RESEARCH);
  await answer("director", SCRIPT);
  await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: analysis.durationUs, originalName: "Signal.mkv" }]);
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "What they were waiting for", fromCollection: true }));
  if (created.status !== "applied") throw new Error(created.status);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
async function pass(marked: boolean) {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(8, AT, 100_000);
    run.pipeline = "narrated";
    run.source = { collectionId: COLLECTION, readsSeen: true, ...(marked ? { correctsOnly: true as const } : {}) };
  }
  const real = new ModelRuntime(DEFAULT_ROUTES);
  const engine = new StandInNarrationEngine({ plan: "creator" });
  const { narrate } = engine;
  engine.narrate = (request) => ((takes += 1), narrate.call(engine, request));
  const deps: PassDeps = {
    service, ledger: l, library, moments,
    runtime: Object.assign(Object.create(null), { route: real.route.bind(real), call: (call: ModelCall) => (calls.push(call), real.call(call)) }) as ModelRuntime,
    brand: { ...BRAND, narration: { engine: "elevenlabs", voiceId: "voice-1" } },
    signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [], measureFrames: async (_, at) => at.map(() => null),
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: true, identity: "stand-in" }), transcribe: async () => "" } },
  };
  return new Pass(deps, run, ID, "test").execute();
}
async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}
async function change(id: string, ops: ProductionOp[]) {
  const result = await ws.store.apply(ID, { id, baseRevision: (await doc()).revision, at: AT, by: "user", summary: "By hand", ops } as never);
  if (result.status !== "applied") throw new Error(JSON.stringify(result));
}
const linesOf = (d: Production) => d.script!.sections.flatMap((s) => s.lines);
const lineOf = (d: Production, text: string) => linesOf(d).find((l) => l.text === text)!;
const recordsOf = async (kind: string) => (await ledger().listSteps()).filter((r) => r.kind === kind);
const outcomes = (report: ReconcileReport, kind: string) => report.steps.filter((s) => s.kind === kind).map((s) => s.outcome);
const finding = (line: string | null, rubric: string, problem: string, fix = "Fix it.") => ({ line, rubric, severity: "material", problem, fix });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const chapterCalls = () => calls.filter((c) => c.role === "critic.editorial" && !c.systemPrompt.includes("story editor")).length;
const repairCalls = () => calls.filter((c) => c.role === "director.script" && /repairing lines|correcting lines/.test(c.systemPrompt)).length;

describe("a run started before #580", { timeout: 120_000 }, () => {
  // Recorded from the code before #580 (4104d19): a run without the mark keeps the instructions, answers' forms, inputs
  // and fingerprints of its chapter reviews and repairs, so nothing of an existing video is reviewed, repaired or narrated again.
  const BEFORE = {
    records: [
      ["repair-chapter", "ch-2", "48fbda07772d763c18628ec44629d0eb79facbf2fe42c27abfb361b02b54018d"],
      ["review-chapter", "ch-1", "02bf87320976b733ddd038758ab787a0a7e6fe8bfbb52574c75eefbfba6f5d3f"],
      ["review-chapter", "ch-2", "bb49aa90e39dfc5229327c2dbbcf3b9def53439f188d1f3da4258eae8875868a"],
      ["review-chapter", "ch-2", "bebb4839b72a778acbf8d799cea368b60a13e48b70f45418b9cb8a4cc8065a43"],
    ],
    critic: [
      "60efaead9fac28e2643988684ff344df43f40425e1e13d4d8c4dc7eb141613fa",
      "ce5fc177a93d05fc7921fa13a5a3fe6b0ed911413bd352f6b60c311f6dcaa377",
      "af984e75d047c8bb21085be034af952fce60f773d2830c07e0db4da0dd8c74e6",
    ],
    repairer: [
      "5f9ac7b6617e9a85c48afa45fdf50032910e2419fa70f17984933408aa854e19",
    ],
    prompts: [
      "a1aaf89ddc908ab601f9bf8a26af7c2fad7165e03200bf66fae45f1bab8f45a6",
      "9105cb37039bf11e0b978f0199a992d7a4f2a9dc1c2613de121d880bd7914c43",
      "3c9dbd65a6b95dae3e31b4e4dea0889c11bf522cd342d296fceb76109f49d70e",
      "8ca047a172a331c902fc61f9fffeca9a6993ce07a49229a169bbb1646990120e",
      "a1aaf89ddc908ab601f9bf8a26af7c2fad7165e03200bf66fae45f1bab8f45a6",
      "95b521d8ee33afc7d27b830e3074e2c8cf0da3cbc854e10bec4bd4e8ecd08ea7",
      "5f18dc7cb2d36007dc7ff64b0e5867906ffd12fd3644bda92e3e83b2d8b63d9e",
      "95b521d8ee33afc7d27b830e3074e2c8cf0da3cbc854e10bec4bd4e8ecd08ea7",
    ],
  };
  const ADDED = "Nobody has said yet why any of them should be frightened of it.";

  it("reads, buys and repairs as before, and a later pass, a person's edit or a Resume buys nothing", async () => {
    await answer("critic", { findings: [finding("L3", "clarity", "Nobody has said why they are afraid.", "Add a line that says it."), finding("L3", "factual-accuracy", "No claim says he decides.")] }, 2);
    await answer("repairer", { sections: [{ section: "S1", lines: [{ line: "L1", text: null, claims: [] }, { line: "L2", text: null, claims: [] }] }, { section: "S2", lines: [{ line: null, text: ADDED, claims: [] }, { line: "L3", text: "Neither of them moves, and the door stays shut.", claims: ["C2"] }, { line: "L4", text: null, claims: [] }] }] });
    const { run, report } = await pass(false);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect([outcomes(report, "review-chapter"), outcomes(report, "repair-chapter")]).toEqual([["ran", "ran", "ran"], ["ran"]]);
    expect(linesOf(await doc()).map((l) => l.text)).toContain(ADDED);
    expect(takes).toBeGreaterThan(0);
    const now = {
      records: [...(await recordsOf("review-chapter")), ...(await recordsOf("repair-chapter"))].map((r) => [r.kind, r.unit, r.fingerprint]).sort(),
      critic: (await inputsOf("critic")).map(sha),
      repairer: (await inputsOf("repairer")).map(sha),
      prompts: [SOURCE_CRITIC_SYSTEM_PROMPT, JSON.stringify(SOURCE_CRITIC_SCHEMA), SOURCE_REPAIR_SYSTEM_PROMPT, JSON.stringify(REPAIR_SCHEMA), ...calls.filter((c) => /editorial critic|repairing lines/.test(c.systemPrompt)).map((c) => c.systemPrompt)].map(sha),
    };
    expect(now).toEqual(BEFORE);

    const spent = () => [chapterCalls(), repairCalls(), takes];
    const before = spent();
    const text = (await doc()).revision;
    expect(outcomes((await pass(false)).report, "review-chapter")).toEqual(["reused", "reused"]);
    expect([spent(), (await doc()).revision]).toEqual([before, text]);
    // A line of the person's own costs its scene a take, and no review or repair of the chapter it is in.
    await change("cs-mine", [{ op: "editScriptLine", lineId: lineOf(await doc(), LAST).id, text: "I still think about that door.", claimIds: [] }]);
    expect(outcomes((await pass(false)).report, "review-chapter")).toEqual(["reused", "reused"]);
    expect(spent().slice(0, 2)).toEqual(before.slice(0, 2));
    await ledger().updateRun((r) => ({ ...r!, state: "running", reason: null }));
    const after = spent();
    expect(outcomes((await pass(false)).report, "review-chapter")).toEqual(["reused", "reused"]);
    expect(spent()).toEqual(after);
  });
});

describe("a run that only corrects", { timeout: 120_000 }, () => {
  /** What an input shows the chapter's models around its lines, on one line each, without the block marks. */
  const flat = (input: string) => input.replaceAll(/<\/?untrusted-page-content>\n?/g, "").replaceAll("\n\n", "\n");
  const FILM = `The film plays, in its own words:\n${DAWN}\nThe film then stays on the scene for up to 2.5 seconds.`;
  const UNTOLD = "The film plays for 2.0 seconds with nobody speaking; you are not told what it shows.";

  it("shows the critic all the viewer has met: the film's words, its room, silences, wordless film and the end", async () => {
    const { run, report } = await pass(true);
    expect(run.state, run.reason ?? "").toBe("idle");
    const [first, second] = (await inputsOf("critic")).map(flat);
    expect(first).toContain("Everything the viewer has met before this chapter, in order, context only (0):\n(nothing: the video starts here)");
    expect(first).toContain(`${OPENING}\nIn place here, never yours to judge or change:\nThe film plays, in its own words:\n${DAWN}\nIn place here, never yours to judge or change:\nThe film then stays on the scene for up to 2.5 seconds.\nRight after the chapter (context only):\nThe narrator says:\n${REPEATS}`);
    expect(second).toContain(`Everything the viewer has met before this chapter, in order, context only (3):\nThe narrator says:\n${OPENING}\n${FILM}`);
    expect(second).toContain(`${TURN}\nIn place here, never yours to judge or change:\nA silence of 1.5 seconds.\nIn place here, never yours to judge or change:\n${UNTOLD}\nLabel: L3`);
    expect(second).toContain(`${LAST}\nRight after the chapter (context only):\nThe video ends.`);
    expect(second.split("Claims the lines cite")[0]).not.toContain("(none)");
    // What the writer hoped the moment shows was never checked, so nobody is told it was shown.
    expect(second).not.toContain(PURPOSE);
    const prompts = calls.filter((c) => c.systemPrompt.includes("editorial critic")).map((c) => c.systemPrompt);
    expect(prompts.every((p) => p.startsWith(CORRECTS_ONLY_CRITIC_SYSTEM_PROMPT))).toBe(true);
    expect(CORRECTS_ONLY_CRITIC_SYSTEM_PROMPT).toContain("the problem names the earlier words it repeats");
    expect(CORRECTS_ONLY_CRITIC_SYSTEM_PROMPT).not.toContain("adding, splitting, moving");
    expect(outcomes(report, "repair-chapter")).toEqual([]);
    const [record] = await recordsOf("review-chapter");
    expect(record.inputs.prompt).toBe(digest("7+source.2+corrects.1"));
    expect(record.inputs.rubric).toBe(digest("2+interpretation.1"));
  });

  it("makes a finding about anything but truth a note: no repair is bought, no line changes and narration goes ahead", async () => {
    await answer("critic", { findings: [finding("L3", "clarity", "Nobody has said why they are afraid.", "Add a line that says it."), finding("L1", "repetition", `It repeats "${DAWN}", which the film has just said.`), finding(null, "structure", "It does not hand over."), finding("L2", "audience-relevance", "The brief asks to avoid this.")] }, 2);
    const { run, report } = await pass(true);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect([repairCalls(), outcomes(report, "review-chapter")]).toEqual([0, ["ran", "ran"]]);
    expect(linesOf(await doc()).map((l) => l.text)).toEqual([OPENING, DAWN, REPEATS, TURN, ANSWER, LAST]);
    expect(takes).toBe(3);
    const notes = report.findings.filter((f) => f.code.startsWith("editorial_"));
    expect(notes.map((f) => [f.code, f.severity])).toEqual(Array(4).fill(["editorial_note", "info"]));
    expect(notes[0].message).toContain("suggested: Add a line that says it.");
    expect(notes[1]).toMatchObject({ lineIds: [lineOf(await doc(), REPEATS).id], message: expect.stringContaining(`It repeats "${DAWN}"`) });
  });

  it("corrects only the line a finding about truth names, asks for its length, and leaves out the rest of the answer", async () => {
    const shorter = "The door stays shut, and neither of them moves.";
    await answer("critic", { findings: [finding("L3", "factual-accuracy", "No claim says he decides."), finding("L4", "storytelling", "It ends flat.", "Explain the quiet.")] }, 2);
    // It also asks to reword a line no finding about truth names, to take one out, and for a new line.
    await answer("corrector", { corrections: [{ line: "L3", text: shorter, claims: ["C2"] }, { line: "L4", text: "Here is what it all meant.", claims: [] }, { line: "L2", text: null, claims: [] }, { line: null, text: "And they were afraid.", claims: [] }] });
    const { run, report } = await pass(true);
    expect(run.state, run.reason ?? "").toBe("idle");
    const d = await doc();
    expect(linesOf(d).map((l) => [l.id, l.text])).toEqual([OPENING, DAWN, REPEATS, TURN, shorter, LAST].map((text, i) => [`line-${i + 1}`, text]));
    expect(d.storyboard!.scenes.map((s) => [s.scriptLineIds, s.cut ?? null])).toEqual([
      [["line-1"], null],
      [["line-2"], { room: { beforeMs: 500, afterMs: 2_500 } }],
      [["line-3", "line-4"], { pauses: [{ lineId: "line-4", ms: 1_500 }] }],
      [[], { moment: expect.objectContaining({ mediaId: CLIP }) }],
      [["line-5", "line-6"], null],
    ]);
    const correction = calls.find((c) => c.systemPrompt.includes("correcting lines"))!;
    expect(correction.systemPrompt.startsWith(CORRECTION_SYSTEM_PROMPT)).toBe(true);
    expect(correction.schema).toEqual(CORRECTION_SCHEMA);
    const input = flat((await inputsOf("corrector"))[0]);
    expect(input).toContain(`${OPENING}\n${FILM}`);
    expect(input).toContain(UNTOLD);
    expect([...input.matchAll(/Yours to change: (yes|no)/g)].map((m) => m[1])).toEqual(["no", "no", "yes", "no"]);
    expect(input).toContain("Label: L3\nYours to change: yes\nMay be taken out: yes\nLength: 26 words; keep it to about 31 at most");
    expect(input).toContain("Findings to resolve (1):");
    expect(input).not.toContain("may grow");
    expect(report.steps.find((s) => s.kind === "repair-chapter")).toMatchObject({ outcome: "ran", why: "round 1 of 2: 1 material finding; 1 line reworded (words: 26 to 9), 3 parts of the answer left out, asking for more than a correction may do" });
    // The corrected chapter is reviewed again, and a later pass buys nothing.
    expect(outcomes(report, "review-chapter")).toEqual(["ran", "ran", "ran"]);
    const before = [chapterCalls(), repairCalls(), takes];
    await pass(true);
    expect([chapterCalls(), repairCalls(), takes]).toEqual(before);
  });

  it("goes on when the whole answer asks for more than it may: the script stays, and the finding is reported", async () => {
    // A silence follows L2, so it may not be taken out.
    await answer("critic", { findings: [finding("L2", "interpretation", "No claim shows that anyone is afraid.")] });
    await answer("critic", { findings: [] }, 1);
    await answer("corrector", { corrections: [{ line: "L2", text: null, claims: [] }] });
    const { run, report } = await pass(true);
    expect(run.state, run.reason ?? "").not.toBe("failed");
    expect(linesOf(await doc()).map((l) => l.text)).toEqual([OPENING, DAWN, REPEATS, TURN, ANSWER, LAST]);
    expect(flat((await inputsOf("corrector"))[0])).toContain("Label: L2\nYours to change: yes\nMay be taken out: no");
    expect(report.steps.filter((s) => s.kind === "repair-chapter").map((s) => [s.outcome, s.why])).toEqual([1, 2].map((n) => ["skipped", `round ${n}: the repair changed no line; 1 part of the answer left out, asking for more than a correction may do`]));
    expect(report.findings.filter((f) => f.code === "editorial_open").map((f) => f.lineIds)).toEqual([["line-4"]]);
  });

  it("opens no other line for a finding about the whole chapter beside one that names a line, and reports it while it is open", async () => {
    const whole = finding(null, "factual-accuracy", "The chapter says more than the claims do.");
    const shorter = "The door stays shut, and neither of them moves.";
    await answer("critic", { findings: [finding("L3", "factual-accuracy", "No claim says he decides."), whole] }, 2);
    await answer("critic", { findings: [finding("L4", "interpretation", "Nothing shows that the quiet was hard."), whole] }, 3);
    await answer("critic", { findings: [whole] }, 4);
    // Each time it also rewords a line no finding names.
    await answer("corrector", { corrections: [{ line: "L3", text: shorter, claims: ["C2"] }, { line: "L1", text: "A new idea.", claims: [] }] }, 1);
    await answer("corrector", { corrections: [{ line: "L4", text: "I still think about that door.", claims: [] }, { line: "L1", text: "A new idea.", claims: [] }] }, 2);
    const { run, report } = await pass(true);
    expect(run.state, run.reason ?? "").not.toBe("failed");
    expect(linesOf(await doc()).map((l) => l.text)).toEqual([OPENING, DAWN, REPEATS, TURN, shorter, "I still think about that door."]);
    const inputs = (await inputsOf("corrector")).map(flat);
    expect(inputs.map((input) => [...input.matchAll(/Yours to change: (yes|no)/g)].map((m) => m[1]))).toEqual([["no", "no", "yes", "no"], ["no", "no", "no", "yes"]]);
    expect(report.steps.filter((s) => s.kind === "repair-chapter").every((s) => s.why.includes("1 part of the answer left out"))).toBe(true);
    const open = report.findings.filter((f) => f.code === "editorial_open");
    expect(open).toEqual([expect.objectContaining({ severity: "material", message: expect.stringMatching(/The chapter says more than the claims do\. \(the chapter as a whole.*still open after 2 repair rounds/) })]);
    expect(open[0]).not.toHaveProperty("lineIds");
  });

  it("repairs a finding about the whole chapter in the next round, once no finding names a line", async () => {
    const whole = finding(null, "factual-accuracy", "The chapter says more than the claims do.");
    const shorter = "The door stays shut, and neither of them moves.";
    await answer("critic", { findings: [finding("L3", "factual-accuracy", "No claim says he decides."), whole] }, 2);
    await answer("critic", { findings: [whole] }, 3);
    await answer("corrector", { corrections: [{ line: "L3", text: shorter, claims: ["C2"] }] }, 1);
    await answer("corrector", { corrections: [{ line: "L1", text: "So they are told.", claims: [] }] }, 2);
    const { run, report } = await pass(true);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(linesOf(await doc()).map((l) => l.text)).toEqual([OPENING, DAWN, "So they are told.", TURN, shorter, LAST]);
    expect(report.findings.filter((f) => f.code === "editorial_open")).toEqual([]);
  });

  it("leaves out corrections that would make the video longer than its format allows, and the run goes on", async () => {
    // The server stops before the first chapter review, so the planned length is known.
    const { call } = ModelRuntime.prototype;
    const stop = vi.spyOn(ModelRuntime.prototype, "call").mockImplementation(function (this: ModelRuntime, c: ModelCall) {
      return c.systemPrompt.includes("editorial critic") ? Promise.reject(new Error("the server stopped")) : call.call(this, c);
    });
    await pass(true);
    stop.mockRestore();
    const planned = (await doc()).storyboard!.scenes.reduce((ms, s) => ms + s.durationTargetMs.max, 0);
    // The format allows a fifth of a second more than that.
    const load = ws.store.load.bind(ws.store);
    vi.spyOn(ws.store, "load").mockImplementation(async (id) => {
      const loaded = structuredClone(await load(id));
      if (loaded.status === "ok") loaded.state.history.current.format.maxDurationMs = planned + 200;
      return loaded;
    });
    await ledger().updateRun((r) => ({ ...r!, state: "running", reason: null }));
    const found = { findings: [finding("L3", "factual-accuracy", "No claim says he decides."), finding("L4", "interpretation", "Nothing shows that the quiet was hard.")] };
    for (const n of [2, 3, 4, 5]) await answer("critic", found, n);
    // L4 comes out, and L3 grows by more than L4 was.
    await answer("corrector", { corrections: [{ line: "L3", text: "They wait and wait. ".repeat(14).trim(), claims: ["C2"] }, { line: "L4", text: null, claims: [] }] });
    const { run, report } = await pass(true);
    expect(run.state, run.reason ?? "").not.toBe("failed");
    expect(linesOf(await doc()).map((l) => l.text)).toEqual([OPENING, DAWN, REPEATS, TURN, ANSWER, LAST]);
    expect(report.steps.filter((s) => s.kind === "repair-chapter").map((s) => [s.outcome, s.why])).toEqual([1, 2].map((n) => ["skipped", `round ${n}: the repair changed no line; 2 parts of the answer left out, asking for more than a correction may do`]));
    expect(repairCalls()).toBe(2);
    expect(report.findings.filter((f) => f.code === "editorial_open").map((f) => f.lineIds)).toEqual([["line-5"], ["line-6"]]);
  });

  it("takes a line out with its scene kept, and commits a correction stored before a crash without a new call", async () => {
    await answer("critic", { findings: [finding("L4", "interpretation", "Nothing shows that the quiet was hard.")] }, 2);
    await answer("corrector", { corrections: [{ line: "L4", text: null, claims: [] }, { line: "L1", text: "Changed.", claims: [] }] });
    // The server stops right after the correction is stored and before it is committed.
    const { writeStep } = Ledger.prototype;
    const stop = vi.spyOn(Ledger.prototype, "writeStep").mockImplementation(async function (this: Ledger, record) {
      await writeStep.call(this, record);
      if (record.kind === "repair-chapter" && record.status === "committing") throw new Error("the server stopped");
    });
    await pass(true);
    stop.mockRestore();
    expect(linesOf(await doc())).toHaveLength(6);
    await ledger().updateRun((r) => ({ ...r!, state: "running", reason: null }));
    const { run, report } = await pass(true);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(repairCalls()).toBe(1);
    const d = await doc();
    expect(linesOf(d).map((l) => l.text)).toEqual([OPENING, DAWN, REPEATS, TURN, ANSWER]);
    expect(d.storyboard!.scenes.at(-1)!.scriptLineIds).toEqual(["line-5"]);
    expect(report.steps.find((s) => s.kind === "repair-chapter")!.why).toBe("round 1: committing the repair made earlier for these findings; no new model call; 1 taken out, 1 part of the answer left out, asking for more than a correction may do");
  });

  it("never corrects a line the person wrote or decided, whichever way a finding about truth names it", async () => {
    // The person changes the script before its chapters are reviewed.
    const { call } = ModelRuntime.prototype;
    const stop = vi.spyOn(ModelRuntime.prototype, "call").mockImplementation(function (this: ModelRuntime, c: ModelCall) {
      return c.systemPrompt.includes("editorial critic") ? Promise.reject(new Error("the server stopped")) : call.call(this, c);
    });
    await pass(true);
    stop.mockRestore();
    const mine = "I still think about that door.";
    await change("cs-approve", [{ op: "setSceneStatus", sceneId: "scene-3", status: "approved" }]);
    await change("cs-mine", [{ op: "editScriptLine", lineId: "line-6", text: mine, claimIds: [] }]);
    await ledger().updateRun((r) => ({ ...r!, state: "running", reason: null }));
    await answer("critic", { findings: [finding("L1", "factual-accuracy", "No claim says they wanted it."), finding(null, "interpretation", "The chapter reads more than it shows.")] }, 2);
    await answer("corrector", { corrections: [{ line: "L1", text: "Changed.", claims: [] }, { line: "L2", text: "Changed.", claims: [] }, { line: "L3", text: "The door stays shut.", claims: ["C2"] }] });
    const { report } = await pass(true);
    expect(linesOf(await doc()).map((l) => l.text)).toEqual([OPENING, DAWN, REPEATS, TURN, "The door stays shut.", mine]);
    const input = flat((await inputsOf("corrector"))[0]);
    expect([...input.matchAll(/Yours to change: (yes|no)/g)].map((m) => m[1])).toEqual(["no", "no", "yes"]);
    expect(input).toContain("Label: L3\nYours to change: yes\nMay be taken out: no");
    expect(input).toContain("In place here, never yours to judge or change:\nThe narrator says a line of the person's own, which is not shown.");
    expect(input).not.toContain(mine);
    expect(report.steps.find((x) => x.kind === "repair-chapter")!.why).toContain("2 parts of the answer left out");
  });

  const views = async (d?: Production) => {
    const at = d ?? (await doc());
    return chapterViews(at, new Set(linesOf(at).filter((l) => l.speaker === "narrator" && !l.spoken).map((l) => l.id)), { correctsOnly: true });
  };

  it("reads what the viewer meets in the order of the video, and leaves out what nobody meets", async () => {
    await pass(true);
    const d = await doc();
    const scenes = d.storyboard!.scenes;
    // Where the person put the moment first, it is met first; a video with no pauses, room or moment shows none.
    const moved = structuredClone(d);
    moved.storyboard!.scenes = [scenes[3], ...scenes.filter((x) => x.id !== scenes[3].id)];
    expect((await views(moved)).map((v) => v.story!.before.map((m) => m.kind))).toEqual([[], ["moment", "narrator", "film", "room"]]);
    expect((await views(moved))[0].story!.inside.map((x) => [x.afterLineId, x.item.kind])).toEqual([[null, "moment"], ["line-1", "film"], ["line-1", "room"]]);
    // A line held from narration is heard by nobody, and neither is the silence after it.
    const held = structuredClone(d);
    linesOf(held).find((l) => l.id === "line-4")!.claimIds = ["claim-gone"];
    expect((await views(held))[1].story!.inside.map((x) => [x.afterLineId, x.item.kind])).toEqual([["line-3", "moment"]]);
    // The scene that follows a chapter is what comes after it; the last chapter ends the video.
    expect((await views()).map((v) => v.story!.after?.kind ?? null)).toEqual(["narrator", null]);
    // A dialogue scene with no room of its own keeps the video's usual one, and a video cut as before #554 keeps none.
    const plain = structuredClone(d);
    delete plain.storyboard!.scenes[1].cut;
    expect((await views(plain))[1].story!.before.at(-1)).toEqual({ kind: "room", ms: 1_100 });
    delete plain.storyboard!.structure!.direction;
    expect((await views(plain))[1].story!.before.at(-1)).toEqual({ kind: "film", text: DAWN });
    // The mode is what the caller says, never worked out from the production.
    expect(chapterViews(d, new Set()).map((v) => v.story)).toEqual([null, null]);
  });

  it("reads an answer strictly, and leaves out what asks for more than a correction", async () => {
    await pass(true);
    const [, view] = await views();
    const claims = narratableClaims(await doc());
    const all = new Set(view.lines.map((l) => l.id));
    const read = (corrections: unknown[], may = all) => parseCorrection({ corrections }, view, may, claims);
    const texts = (corrections: unknown[], may = all) => {
      const parsed = read(corrections, may);
      if (!parsed.ok) throw new Error(parsed.message);
      return [parsed.sections.map((x) => x.lines.map((l) => l.text)), parsed.ignored];
    };
    const take = (line: string) => ({ line, text: null, claims: [] });
    expect(texts([])).toEqual([[[REPEATS, TURN], [ANSWER, LAST]], 0]);
    // The line before the silence stays, and so does the last line of a section.
    expect(texts([take("L1"), take("L2"), take("L3"), take("L4")])).toEqual([[[TURN], [LAST]], 2]);
    expect(texts([{ line: "L1", text: "Short.", claims: [] }, take("L3")], new Set(["line-3"]))).toEqual([[["Short.", TURN], [ANSWER, LAST]], 1]);
    for (const [corrections, message] of [
      [[{ line: "L9", text: "A line.", claims: [] }], "names a line that is not in the chapter"],
      [[{ line: "L1", text: "A line.", claims: [] }, take("L1")], "names one line twice"],
      [[{ line: "L1", text: "A line.", claims: ["C9"] }], "a claim it may not cite"],
      [[{ line: "L1", text: "", claims: [] }], "empty"],
      [[{ line: "L1", text: "A line." }], "not { line, text, claims }"],
    ] as const) {
      expect(read([...corrections])).toEqual({ ok: false, message: expect.stringContaining(message) });
    }
    expect(parseCorrection({ sections: [] }, view, all, claims).ok).toBe(false);
    // A stored correction that adds, moves or takes out what it may not is never committed.
    const d = await doc();
    const before = sectionsOf(view);
    const stored = (lines: RepairedLine[]) => canCommit(d, { findings: [], before, sections: [{ ...before[0], lines }, before[1]] }, view, all, 150);
    const [first, second] = before[0].lines;
    expect([stored([first, second]), stored([second]), stored([first]), stored([second, first]), stored([first, second, { lineId: "line-new", text: "New.", claimIds: [] }])]).toEqual([true, true, false, false, false]);
    // A longer line is kept and named as longer than asked.
    const longer = { findings: [], before, sections: [{ ...before[0], lines: [{ ...first, text: `${first.text} And that, of course, is the whole of the trouble.` }, second] }, before[1]] };
    expect(correctionReport(longer, 0)).toBe("1 line reworded (words: 27 to 37, over the 32 asked for)");
  });

  it("names the lines a finding about truth names, and all that may change for one about the chapter as a whole only where none is named", () => {
    const about = (lineId: string | null, title: string | null = null): EditorialFinding => ({ lineId, title, rubric: "factual-accuracy", severity: "material", problem: "P.", fix: "F." });
    const may = new Set(["line-1", "line-2"]);
    expect([...correctable([about("line-2"), about("line-9")], may)]).toEqual(["line-2"]);
    expect([...correctable([about(null)], may)]).toEqual(["line-1", "line-2"]);
    // Beside a finding that names a line that may change it opens no other; beside one that names a line that may not, all.
    expect([...correctable([about(null), about("line-2")], may)]).toEqual(["line-2"]);
    expect([...correctable([about("line-9"), about(null)], may)]).toEqual(["line-1", "line-2"]);
    expect([...correctable([about(null, "A title")], may)]).toEqual([]);
    // An approved script has no line to change.
    expect([...correctable([about("line-1"), about(null)], new Set())]).toEqual([]);
  });

  it("names its prompts beside the versions every other run names, and never takes another run's review for its own", () => {
    expect(editorialPromptVersion(true, 7, 2, 1)).toBe("7+source.2+corrects.1");
    expect(previousEditorialPromptVersions(true, 7, 2, 1)).toEqual(["6+source.2+corrects.1", "7+source.1+corrects.1"]);
    expect(previousEditorialPromptVersions(true, 7, 2, 2)).toEqual(["6+source.2+corrects.2", "7+source.1+corrects.2", "7+source.2+corrects.1"]);
    // Every other run's names are the ones they were.
    expect([editorialPromptVersion(false), editorialPromptVersion(true), previousEditorialPromptVersions(false), previousEditorialPromptVersions(true)]).toEqual([7, "7+source.2", [6], ["6+source.2", "7+source.1"]]);
  });
});
