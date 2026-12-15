import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// A voice's measured rate and the script's time budget (#396, under #398),
// with the stand-in CLI and a stand-in engine paced to a chosen rate: no
// network. ffprobe is stood in for on the PNG stills and WAV takes where
// FFmpeg is missing (CI, #142).
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probeGenerated } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probeGenerated(file, actual.UnsupportedMedia) };
});

import { fingerprint } from "@/lib/video/autopilot/fingerprint";
import { installationTakes, Ledger, type InstallationTake } from "@/lib/video/autopilot/ledger";
import { narrateInputs, takeTranscript } from "@/lib/video/autopilot/narration";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { DEFAULT_WPM, narratorSceneMs, speechMs } from "@/lib/video/autopilot/scene-length";
import { parseScript, scriptBudget } from "@/lib/video/autopilot/script";
import { ProductionService } from "@/lib/video/autopilot/service";
import type { ReconcileReport, RunRecord } from "@/lib/video/autopilot/types";
import { measuredRate, MIN_TAKE_WORDS, MIN_TAKES, rateOf, type VoiceKey } from "@/lib/video/autopilot/voice-rate";
import { DEFAULT_NARRATION_MODELS } from "@/lib/video/narration/config";
import { readTranscript } from "@/lib/video/narration/transcripts";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import type { NarrationRequest, NarrationTake } from "@/lib/video/narration/types";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { BrandNarration } from "@/types/brand";
import type { Clip, Production, VoiceSettings } from "@/types/production";
import { AT, BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

const NARRATION: BrandNarration = { engine: "elevenlabs", voiceId: "voice-1" };
/** The voice the pass narrates with: the brand's, with the engine's default model. */
const VOICE: VoiceKey = { engine: "elevenlabs", voiceId: "voice-1", model: DEFAULT_NARRATION_MODELS.elevenlabs };
/** Six letters each, so the paced stand-in gives every word the same length. */
const WORDS = ["garden", "silver", "window", "forest", "bright", "simple", "orange", "yellow", "planet", "moment", "travel", "stream"];

/**
 * A stand-in that says every six-letter word in `60000 / wpm` milliseconds: the stand-in gives a word its letters at
 * 60 ms each over the rate, and a 60 ms gap after it.
 */
class Paced extends StandInNarrationEngine {
  constructor(readonly wpm: number) {
    super({ plan: "creator" });
  }
  override narrate(request: NarrationRequest): Promise<NarrationTake> {
    return super.narrate({ ...request, direction: { ...request.direction, rate: 360 / (60_000 / this.wpm - 60) } });
  }
}

/** `count` six-letter words, without punctuation. */
const words = (count: number, offset = 0) => Array.from({ length: count }, (_, i) => WORDS[(i + offset) % WORDS.length]).join(" ");

let ws: AutopilotWorkspace;
let service: ProductionService;
let engine: Paced;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
  engine = new Paced(137);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const storeRoot = () => path.join(ws.workdir, "video");

/**
 * Records a take another production bought, as the pass records one: the take kept in the ledger and its succeeded
 * narrate step, named by the engine, voice and model it was asked for.
 */
async function boughtTake(productionId: string, voice: VoiceKey, text: string, by: StandInNarrationEngine, options: { status?: "succeeded" | "failed" } = {}) {
  const settings: VoiceSettings = { voiceId: voice.voiceId, engine: voice.engine as VoiceSettings["engine"], ...(voice.model ? { model: voice.model } : {}), defaultDirection: { rate: 1 }, lexiconId: null };
  const take = await by.narrate({ text, voiceId: voice.voiceId, direction: { rate: 1 }, usage: "commercial", previousText: null, nextText: null });
  const mediaId = createHash("sha256").update(take.wav).digest("hex");
  const fp = fingerprint({ kind: "narrate", unit: "scene-1", inputs: narrateInputs(voice.engine as "elevenlabs", settings, { rate: 1 }, text) });
  const ledger = new Ledger(storeRoot(), productionId, "test-instance");
  await ledger.writeTake(fp.fingerprint, { mediaId, provenance: take.provenance, transcript: takeTranscript(mediaId, take) });
  await ledger.writeStep({ kind: "narrate", unit: "scene-1", fingerprint: fp.fingerprint, status: options.status ?? "succeeded", inputs: fp.inputs, outputs: { mediaId, durationUs: String(take.durationMs * 1000) }, changeSetId: null, findings: [], proposal: null, costUsd: null, model: null, failure: null, at: AT });
}

/** `count` takes of 30 words each, bought by another production with `by`. */
async function earlierTakes(productionId: string, count: number, by: StandInNarrationEngine, voice: VoiceKey = VOICE) {
  for (let i = 0; i < count; i++) await boughtTake(productionId, voice, words(30, i), by);
}

describe("a voice's measured rate (#396)", () => {
  it("counts words as narration does, at the rate, and adds the tail for a narrator scene", () => {
    expect(speechMs(words(30), 150)).toBe(12_000);
    expect(speechMs(words(30), 137)).toBe(13_100);
    // At least half a second, even with nothing to say.
    expect(speechMs("", 150)).toBe(500);
    expect(narratorSceneMs([{ text: words(30) }, { text: words(15) }], 150)).toBe(12_000 + 6_000 + 400);
  });

  it("is the median of the same voice's takes, from every production on the installation, and the default with too few", async () => {
    const slow = new Paced(120);
    const usual = new Paced(137);
    const fast = new Paced(160);
    expect(await measuredRate(storeRoot(), VOICE)).toEqual({ wpm: DEFAULT_WPM, takes: 0 });
    await earlierTakes("auto-a", MIN_TAKES - 1, usual);
    // Too few takes to measure.
    expect(await measuredRate(storeRoot(), VOICE)).toEqual({ wpm: DEFAULT_WPM, takes: 0 });
    await earlierTakes("auto-b", 1, slow);
    await earlierTakes("auto-c", 2, fast);
    // 120, 137, 137, 160 and 160: the median, read across three productions.
    expect(await measuredRate(storeRoot(), VOICE)).toEqual({ wpm: 137, takes: 5 });
    // Each production its own takes: the same words with the same voice are the same take, recorded once.
    await earlierTakes("auto-d", 1, slow);
    // An even count takes the mean of the middle two: 120, 120, 137, 137, 160, 160.
    expect(await measuredRate(storeRoot(), VOICE)).toEqual({ wpm: 137, takes: 6 });
    await earlierTakes("auto-e", 1, fast);
    expect(await measuredRate(storeRoot(), VOICE)).toEqual({ wpm: 137, takes: 7 });
    await earlierTakes("auto-f", 1, fast);
    // 120, 120, 137, 137, 160, 160, 160, 160: halfway between 137 and 160, to a tenth.
    expect(await measuredRate(storeRoot(), VOICE)).toEqual({ wpm: 148.5, takes: 8 });
  });

  it("counts only takes of the same engine, voice and model, long enough and succeeded, and never one an engine names itself", async () => {
    const usual = new Paced(137);
    const slow = new Paced(100);
    await earlierTakes("auto-a", 3, usual);
    await earlierTakes("auto-b", 3, slow, { ...VOICE, voiceId: "voice-2" });
    await earlierTakes("auto-b", 3, slow, { ...VOICE, model: "another-model" });
    await earlierTakes("auto-b", 3, slow, { ...VOICE, engine: "local" });
    for (let i = 0; i < 3; i++) await boughtTake("auto-c", VOICE, words(MIN_TAKE_WORDS - 1, i), slow);
    for (let i = 0; i < 3; i++) await boughtTake("auto-c", VOICE, words(40, i), slow, { status: "failed" });
    // The stand-in calls itself "stand-in", yet its takes count under the engine they were asked for.
    const all = await installationTakes(storeRoot());
    expect(new Set(all.map((t) => t.take.provenance.engine))).toEqual(new Set(["stand-in"]));
    expect(await measuredRate(storeRoot(), VOICE)).toEqual({ wpm: 137, takes: 3 });
    expect(await measuredRate(storeRoot(), { ...VOICE, voiceId: "voice-2" })).toEqual({ wpm: 100, takes: 3 });
  });

  it("passes over a take it cannot read, and anything in the store that is not a production", async () => {
    await earlierTakes("auto-a", 3, new Paced(137));
    const takes = path.join(storeRoot(), "auto-a", "autopilot", "takes");
    const [first] = await readdir(takes);
    await writeFile(path.join(takes, first), "{ not json");
    await writeFile(path.join(takes, `${"0".repeat(64)}.json`), JSON.stringify({ mediaId: "x" }));
    await mkdir(path.join(storeRoot(), "not a production", "autopilot", "takes"), { recursive: true });
    const all: InstallationTake[] = await installationTakes(storeRoot());
    expect(all).toHaveLength(2);
    expect(rateOf(all, VOICE)).toEqual({ wpm: DEFAULT_WPM, takes: 0 });
  });
});

describe("the script's time budget (#396)", () => {
  const target = { min: 153_000, max: 207_000 };
  const docOf = (targetDurationMs: { min: number; max: number }) => ({ brief: { targetDurationMs } }) as Production;

  it("aims at the middle of the target at the voice's rate, after the pause each scene keeps", () => {
    // The middle half is 166.5 to 193.5 seconds; about 12 scenes keep 4.8 seconds of pauses.
    expect(scriptBudget(docOf(target), 150)).toEqual({ wpm: 150, targetMs: target, words: { min: 404, max: 472 } });
    expect(scriptBudget(docOf(target), 137)).toEqual({ wpm: 137, targetMs: target, words: { min: 369, max: 431 } });
  });

  it("refuses a script whose narrated length at the voice's rate is outside the target, whatever it would be at 150", () => {
    const sized = (count: number) => ({
      hooks: [{ text: words(10), technique: "question", rationale: "Opens on the viewer." }],
      chapters: [0, 1, 2].map((c) => ({ title: `Part ${c + 1}`, sections: [0, 1, 2, 3].map((k) => ({ role: "point", lines: [{ text: words(count / 12, c * 4 + k), claims: [] as string[] }] })) })),
    });
    // 480 words: 196.8 seconds with the pauses at 150 words a minute, inside; 215 seconds at 137, past the target.
    expect(parseScript(sized(480), [], { wpm: 150, targetMs: target }).ok).toBe(true);
    expect(parseScript(sized(480), [], { wpm: 137, targetMs: target })).toMatchObject({ ok: false, message: "the script has 480 words, about 215 seconds at 137 words a minute with the pause after each section, outside the target of 153 to 207 seconds" });
    expect(parseScript(sized(360), [], { wpm: 137, targetMs: target }).ok).toBe(true);
    expect(parseScript(sized(360), [], { wpm: 200, targetMs: target })).toMatchObject({ ok: false, message: expect.stringContaining("about 113 seconds at 200 words a minute") });
  });
});

// -- the pass ----------------------------------------------------------------------

const ledger = () => new Ledger(storeRoot(), ID, "test-instance");
const retrieve = async (urls: string[]): Promise<SourceOutcome[]> => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false }));

async function pass(): Promise<{ report: ReconcileReport; run: RunRecord }> {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(5, AT, 100_000);
    run.pipeline = "narrated";
  }
  const deps: PassDeps = {
    service,
    ledger: l,
    runtime: new ModelRuntime(DEFAULT_ROUTES),
    brand: { ...BRAND, narration: NARRATION },
    signal: new AbortController().signal,
    now: () => new Date().toISOString(),
    log: () => undefined,
    pollMs: 10,
    checkRender: async () => [],
    search: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: [NARRATED_PAGE.url] }) }],
    retrieve,
    narration: {
      installation: { elevenlabs: { configured: true }, local: { configured: false } },
      engine: () => engine,
      // Hears exactly the words the take's transcript names: the media id is the folder of its stored original.
      transcriber: { ready: async () => ({ ok: true, identity: "stand-in-transcriber" }), transcribe: async (file) => (await readTranscript(ws.store.root, ID, path.basename(path.dirname(file))))!.words.map((w) => w.text).join(" ") },
    },
  };
  return new Pass(deps, run, ID, "test").execute();
}

async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}

/** The story director's answer: a script of the middle of the words it is told, in twelve sections of six-letter words. */
async function directorWrites(budget: { words: { min: number; max: number } }) {
  const total = Math.round((budget.words.min + budget.words.max) / 2);
  const per = Math.floor(total / 12);
  const counts = Array.from({ length: 12 }, (_, i) => per + (i < total - per * 12 ? 1 : 0));
  const sections = counts.map((count, i) => {
    const lines = [];
    for (let left = count, k = 0; left > 0; left -= 25, k += 25) lines.push({ text: words(Math.min(25, left), i + k), claims: [] as string[] });
    return { role: i === 0 ? "hook" : "point", lines };
  });
  const script = {
    hooks: [{ text: sections[0].lines[0].text, technique: "question", rationale: "Opens on the viewer." }],
    chapters: [0, 1, 2].map((c) => ({ title: `Part ${c + 1}`, sections: sections.slice(c * 4, c * 4 + 4) })),
  };
  await writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(script));
}

const directorInput = async () => {
  const names = (await readdir(ws.fakeDir)).filter((n) => /^stdin-director-\d+$/.test(n));
  expect(names).toHaveLength(1);
  return JSON.parse((await readFile(path.join(ws.fakeDir, names[0]), "utf8")).split("\n")[1]) as { targetWords: { min: number; max: number }; wordsPerMinute: number };
};

/** How long the made video runs, in milliseconds: the end of its last clip. */
const videoMs = (d: Production) => (Math.max(...d.timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => c.start + c.duration))) * 1000) / d.format.fps;

const create180 = async () => expect((await ws.store.create(newAutopilotProduction({ id: ID, name: "Light", at: AT, format: "youtube", instruction: "Explain how light shapes sleep", durationSeconds: 180 }))).status).toBe("applied");

describe("a narrated video sized for its voice (#396)", () => {
  it("comes out inside a 180 second target with a voice of 137 words a minute and no earlier takes, sized at 150", { timeout: 120_000 }, async () => {
    await create180();
    const budget = scriptBudget(await doc(), DEFAULT_WPM);
    await directorWrites(budget);
    const { run, report } = await pass();
    expect(run.state).toBe("idle");
    expect(await directorInput()).toEqual(expect.objectContaining({ targetWords: budget.words, wordsPerMinute: DEFAULT_WPM }));
    const d = await doc();
    const ms = videoMs(d);
    expect(engine.requests.length).toBe(12);
    expect(ms).toBeGreaterThanOrEqual(d.brief.targetDurationMs.min);
    expect(ms).toBeLessThanOrEqual(d.brief.targetDurationMs.max);
    expect(report.findings.find((f) => f.code === "narration_off_target")).toBeUndefined();
  });

  it("comes out near the middle of the target when the voice's rate is measured from its earlier takes", { timeout: 120_000 }, async () => {
    await earlierTakes("auto-earlier", 5, new Paced(137));
    await create180();
    const budget = scriptBudget(await doc(), 137);
    await directorWrites(budget);
    const { run } = await pass();
    expect(run.state).toBe("idle");
    expect(await directorInput()).toEqual(expect.objectContaining({ targetWords: budget.words, wordsPerMinute: 137 }));
    const ms = videoMs(await doc());
    expect(Math.abs(ms - 180_000)).toBeLessThan(5_000);
  });

  it("buys nothing again, revises and reviews nothing again and commits nothing when only the rate moved", { timeout: 120_000 }, async () => {
    await create180();
    await directorWrites(scriptBudget(await doc(), DEFAULT_WPM));
    expect((await pass()).run.state).toBe("idle");
    // The takes the pass itself bought are what the rate is measured from: its twelve scenes, at the voice's 137.
    const before = await measuredRate(storeRoot(), VOICE);
    expect(before).toEqual({ wpm: 137, takes: 12 });
    const requests = engine.requests.length;
    const calls = await ws.modelCalls();
    // Another production buys takes enough to move the voice's median rate.
    await earlierTakes("auto-other", 20, new Paced(100));
    expect((await measuredRate(storeRoot(), VOICE)).wpm).not.toBe(before.wpm);
    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    expect(engine.requests).toHaveLength(requests);
    expect(await ws.modelCalls()).toBe(calls);
    expect(report.committedChangeSets).toBe(0);
    expect(report.steps.find((s) => s.kind === "script")).toMatchObject({ outcome: "reused", why: "unchanged" });
    expect(report.findings.find((f) => f.code === "instruction_changed")).toBeUndefined();
  });

  it("counts the script's attempts whatever the rate was, so a rate that moved never allows a fourth", { timeout: 120_000 }, async () => {
    await create180();
    // Twenty words: far too short for the target at any rate below.
    await directorWrites({ words: { min: 20, max: 20 } });
    const rates: number[] = [];
    const attempt = async () => {
      rates.push((await measuredRate(storeRoot(), VOICE)).wpm);
      return pass();
    };
    for (const [id, count, wpm] of [["auto-x", 0, 0], ["auto-y", 3, 100], ["auto-z", 4, 160]] as const) {
      if (count > 0) await earlierTakes(id, count, new Paced(wpm));
      const { run } = await attempt();
      expect(run.state).toBe("failed");
      expect(run.reason).toContain("the script was not usable");
    }
    await earlierTakes("auto-w", 9, new Paced(120));
    const { run } = await attempt();
    expect(new Set(rates).size).toBe(4);
    expect(run.state).toBe("failed");
    expect(run.reason).toContain("the script was attempted 3 times without being kept");
    expect((await readdir(ws.fakeDir)).filter((n) => /^stdin-director-\d+$/.test(n))).toHaveLength(3);
  });

  it("commits the script bought earlier for the same inputs when the rate moved since, and never buys it again", { timeout: 120_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const script = (await doc()).script;
    // The person undoes everything back to before the script, and another production's takes move the rate meanwhile.
    for (let i = 0; i < 60 && (await doc()).script; i++) expect((await ws.store.undo(ID, { changeSetId: `undo-${i}`, at: AT })).status).toBe("applied");
    expect((await doc()).script).toBeNull();
    const before = await measuredRate(storeRoot(), VOICE);
    await earlierTakes("auto-other", 20, new Paced(100));
    expect((await measuredRate(storeRoot(), VOICE)).wpm).not.toBe(before.wpm);
    const calls = await ws.modelCalls();
    expect((await pass()).run.state).toBe("paused_for_history");
    const loaded = await ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    await ledger().updateRun((r) => ({ ...r!, state: "running", continuedAtGeneration: loaded.state.generation, historyHold: null }));
    const { run, report } = await pass();
    expect(run.state).toBe("idle");
    expect(await ws.modelCalls()).toBe(calls);
    expect(report.steps.find((s) => s.kind === "script")).toMatchObject({ outcome: "ran", why: "committing the script written earlier for these inputs; no new model call" });
    expect((await doc()).script!.sections.flatMap((s) => s.lines.map((l) => l.text))).toEqual(script!.sections.flatMap((s) => s.lines.map((l) => l.text)));
  });
});
