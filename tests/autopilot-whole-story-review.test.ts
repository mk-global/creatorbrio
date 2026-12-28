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

import { SOURCE_CRITIC_SCHEMA, SOURCE_CRITIC_SYSTEM_PROMPT } from "@/lib/video/autopilot/editorial";
import { REPAIR_SCHEMA, SOURCE_REPAIR_SYSTEM_PROMPT } from "@/lib/video/autopilot/editorial-repair";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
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
