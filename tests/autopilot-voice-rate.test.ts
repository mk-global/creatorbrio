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
import { DEFAULT_PACE_UNCERTAINTY, MEASURED_PACE_UNCERTAINTY, parseScript, scriptBudget } from "@/lib/video/autopilot/script";
import { ProductionService } from "@/lib/video/autopilot/service";
import type { ReconcileReport, RunRecord } from "@/lib/video/autopilot/types";
import { DEFAULT_RATE, measuredRate, MIN_TAKE_WORDS, MIN_TAKES, rateOf, type VoiceKey, type VoiceRate } from "@/lib/video/autopilot/voice-rate";
import { DEFAULT_NARRATION_MODELS } from "@/lib/video/narration/config";
import { readTranscript } from "@/lib/video/narration/transcripts";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import type { NarrationRequest, NarrationTake } from "@/lib/video/narration/types";
import { newAutopilotProduction, targetForDuration } from "@/lib/video/production/new-production";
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

  it("passes over a succeeded narrate step whose inputs or outputs are not objects, and still measures the rate from the rest", async () => {
    await earlierTakes("auto-a", 3, new Paced(137));
    // Two more productions each keep one take whose step record was damaged: no inputs in one, outputs that are not an object in the other.
    await earlierTakes("auto-b", 1, new Paced(100));
    await earlierTakes("auto-c", 1, new Paced(100));
    for (const [id, damage] of [["auto-b", (r: Record<string, unknown>) => void delete r.inputs], ["auto-c", (r: Record<string, unknown>) => void (r.outputs = "not an object")]] as const) {
      const steps = path.join(storeRoot(), id, "autopilot", "steps");
      const [name] = await readdir(steps);
      const record = JSON.parse(await readFile(path.join(steps, name), "utf8")) as Record<string, unknown>;
      damage(record);
      await writeFile(path.join(steps, name), JSON.stringify(record));
    }
    const all = await installationTakes(storeRoot());
    expect(all).toHaveLength(3);
    expect(rateOf(all, VOICE)).toEqual({ wpm: 137, takes: 3 });
    expect(await measuredRate(storeRoot(), VOICE)).toEqual({ wpm: 137, takes: 3 });
    // rateOf is given a step it cannot read from elsewhere too: it skips it rather than throw.
    const [{ take, step }] = all;
    const damaged = [{ take, step: { ...step, inputs: undefined } }, { take, step: { ...step, outputs: null } }, { take, step: { ...step, inputs: { ...step.inputs, engine: 7 } } }] as unknown as InstallationTake[];
    expect(rateOf([...all, ...damaged], VOICE)).toEqual({ wpm: 137, takes: 3 });
  });
});

describe("the script's time budget (#396)", () => {
  const target = { min: 153_000, max: 207_000 };
  const docOf = (targetDurationMs: { min: number; max: number }) => ({ brief: { targetDurationMs } }) as Production;
  const measured = (wpm: number): VoiceRate => ({ wpm, takes: MIN_TAKES });
  /** What narrating `count` words in `scenes` scenes takes at `pace` words a minute, with the pause each scene keeps. */
  const narratedMs = (count: number, scenes: number, pace: number) => (count / pace) * 60_000 + scenes * 400;

  it("tells the director the words that hold for any pace within the rate's uncertainty, never more than the middle half of the target", () => {
    // About 12 scenes keep 4.8 seconds of pauses. At the default 150 the pace may be 10% off: 135 to 165 words a minute.
    expect(scriptBudget(docOf(target), DEFAULT_RATE)).toEqual({ wpm: 150, targetMs: target, words: { min: 408, max: 454 }, acceptedWords: { min: 371, max: 505 } });
    // At a measured 137 it may be 5% off, and the middle half of the target (369 to 431 words) is the narrower range.
    expect(scriptBudget(docOf(target), measured(137))).toEqual({ wpm: 137, targetMs: target, words: { min: 369, max: 431 }, acceptedWords: { min: 339, max: 461 } });
  });

  it.each([
    ["the default rate", DEFAULT_RATE, DEFAULT_PACE_UNCERTAINTY],
    ["a measured slow rate", measured(120), MEASURED_PACE_UNCERTAINTY],
    ["a measured fast rate", measured(165), MEASURED_PACE_UNCERTAINTY],
  ])("keeps the narrated length inside the target at both ends of the told words, at either end of the pace's uncertainty, for %s", (_, rate, uncertainty) => {
    const { words: told, acceptedWords } = scriptBudget(docOf(target), rate);
    for (const count of [told.min, told.max]) {
      expect(count).toBeGreaterThanOrEqual(acceptedWords.min);
      expect(count).toBeLessThanOrEqual(acceptedWords.max);
      for (const pace of [rate.wpm * (1 - uncertainty), rate.wpm, rate.wpm * (1 + uncertainty)]) {
        expect(narratedMs(count, 12, pace)).toBeGreaterThanOrEqual(target.min);
        expect(narratedMs(count, 12, pace)).toBeLessThanOrEqual(target.max);
      }
    }
  });

  it("falls back to the one count that aims at the middle of a target too narrow for the uncertainty, and tells the limits of what is accepted", () => {
    // A 15 second Reel is given 15 to 17 seconds, and its 2 scenes keep 0.8 seconds of them.
    const reel = targetForDuration("instagram-reel", 15);
    expect(reel).toEqual({ min: 15_000, max: 17_000 });
    const budget = scriptBudget(docOf(reel), DEFAULT_RATE);
    expect(budget.words).toEqual({ min: 38, max: 38 });
    expect(budget.acceptedWords).toEqual({ min: 36, max: 40 });
    // Every count the director is told lies inside what is accepted, and the first one outside each end is refused.
    const script = (count: number) => ({
      hooks: [{ text: words(5), technique: "question", rationale: "Opens on the viewer." }],
      chapters: [0, 1].map((c) => ({ title: `Part ${c + 1}`, sections: [{ role: "point", lines: [{ text: words(Math.floor(count / 2) + (c === 0 ? count % 2 : 0), c * 5), claims: [] as string[] }] }] })),
    });
    for (const count of [budget.words.min, budget.words.max, budget.acceptedWords.min, budget.acceptedWords.max]) expect(parseScript(script(count), [], budget).ok, `${count} words`).toBe(true);
    for (const count of [budget.acceptedWords.min - 1, budget.acceptedWords.max + 1]) expect(parseScript(script(count), [], budget), `${count} words`).toMatchObject({ ok: false, message: expect.stringContaining("outside the target of 15 to 17 seconds") });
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

/**
 * The story director's answer: a script of the words it is told, in twelve sections of six-letter words. It writes at
 * `at` in the range it is told: the bottom, the middle or the top of it.
 */
async function directorWrites(budget: { words: { min: number; max: number } }, at: "bottom" | "middle" | "top" = "middle") {
  const total = at === "bottom" ? budget.words.min : at === "top" ? budget.words.max : Math.round((budget.words.min + budget.words.max) / 2);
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
    const budget = scriptBudget(await doc(), DEFAULT_RATE);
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
    const budget = scriptBudget(await doc(), { wpm: 137, takes: 5 });
    await directorWrites(budget);
    const { run } = await pass();
    expect(run.state).toBe("idle");
    expect(await directorInput()).toEqual(expect.objectContaining({ targetWords: budget.words, wordsPerMinute: 137 }));
    const ms = videoMs(await doc());
    expect(Math.abs(ms - 180_000)).toBeLessThan(5_000);
  });

  it("stays inside the target at the top of the words it is told when the voice is 9% slower than the 150 it was sized at", { timeout: 120_000 }, async () => {
    await create180();
    const budget = scriptBudget(await doc(), DEFAULT_RATE);
    await directorWrites(budget, "top");
    const { run } = await pass();
    expect(run.state).toBe("idle");
    expect(await directorInput()).toEqual(expect.objectContaining({ targetWords: budget.words, acceptedWords: budget.acceptedWords, wordsPerMinute: DEFAULT_WPM }));
    const d = await doc();
    expect(engine.requests.length).toBe(12);
    // 454 words at 137 words a minute: 198.8 seconds, with the pauses 203.6 of the 153 to 207.
    expect(videoMs(d)).toBeGreaterThan(200_000);
    expect(videoMs(d)).toBeLessThanOrEqual(d.brief.targetDurationMs.max);
  });

  it("stays inside the target at the bottom of the words it is told when the voice is 9% faster than the 150 it was sized at", { timeout: 120_000 }, async () => {
    engine = new Paced(163);
    await create180();
    const budget = scriptBudget(await doc(), DEFAULT_RATE);
    await directorWrites(budget, "bottom");
    const { run } = await pass();
    expect(run.state).toBe("idle");
    const d = await doc();
    // 408 words at 163 words a minute: 150.2 seconds, with the pauses 155 of the 153 to 207.
    expect(videoMs(d)).toBeGreaterThanOrEqual(d.brief.targetDurationMs.min);
    expect(videoMs(d)).toBeLessThan(160_000);
  });

  it("stays inside the target at the top of the words it is told when a measured rate is 5% too fast for the voice", { timeout: 120_000 }, async () => {
    await earlierTakes("auto-earlier", 5, new Paced(137));
    engine = new Paced(130);
    await create180();
    const budget = scriptBudget(await doc(), { wpm: 137, takes: 5 });
    await directorWrites(budget, "top");
    const { run } = await pass();
    expect(run.state).toBe("idle");
    expect(await directorInput()).toEqual(expect.objectContaining({ targetWords: budget.words, wordsPerMinute: 137 }));
    // 431 words at 130 words a minute: 198.9 seconds, with the pauses 203.7.
    const d = await doc();
    expect(videoMs(d)).toBeGreaterThan(200_000);
    expect(videoMs(d)).toBeLessThanOrEqual(d.brief.targetDurationMs.max);
  });

  it("buys nothing again, revises and reviews nothing again and commits nothing when only the rate moved", { timeout: 120_000 }, async () => {
    await create180();
    await directorWrites(scriptBudget(await doc(), DEFAULT_RATE));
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
    const requests = engine.requests.length;
    // The person undoes everything back to before the script, and another production's takes move the rate meanwhile.
    for (let i = 0; i < 60 && (await doc()).script; i++) expect((await ws.store.undo(ID, { changeSetId: `undo-${i}`, at: AT })).status).toBe("applied");
    expect((await doc()).script).toBeNull();
    const before = await measuredRate(storeRoot(), VOICE);
    await earlierTakes("auto-other", 20, new Paced(100));
    expect((await measuredRate(storeRoot(), VOICE)).wpm).not.toBe(before.wpm);
    const calls = await ws.modelCalls();
    const applied = vi.spyOn(service, "apply");
    const scriptCommits = () => applied.mock.calls.filter(([, request]) => request.ops.some((op) => op.op === "initScript")).length;
    expect((await pass()).run.state).toBe("paused_for_history");
    expect(scriptCommits()).toBe(0);
    const loaded = await ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    await ledger().updateRun((r) => ({ ...r!, state: "running", continuedAtGeneration: loaded.state.generation, historyHold: null }));
    const { run, report } = await pass();
    expect(run.state).toBe("idle");
    expect(await ws.modelCalls()).toBe(calls);
    expect(report.steps.find((s) => s.kind === "script")).toMatchObject({ outcome: "ran", why: "committing the script written earlier for these inputs; no new model call" });
    // The takes already bought are heard again, and nothing is narrated again.
    expect(engine.requests).toHaveLength(requests);
    // The script's own change set is committed once, however many the steps after it commit.
    expect(scriptCommits()).toBe(1);
    expect((await doc()).script!.sections.flatMap((s) => s.lines.map((l) => l.text))).toEqual(script!.sections.flatMap((s) => s.lines.map((l) => l.text)));
  });

  it("commits a script a crash left committing when the rate moved before the next pass, with no new director call", { timeout: 120_000 }, async () => {
    await create180();
    await directorWrites(scriptBudget(await doc(), DEFAULT_RATE));
    // The script's own commit fails once, as a crash would: its record is left committing with its proposal.
    const apply = service.apply.bind(service);
    vi.spyOn(service, "apply").mockImplementation(async (id, request) => {
      if (request.ops.some((op) => op.op === "initScript")) throw new Error("the server stopped");
      return apply(id, request);
    });
    expect((await pass()).run.state).toBe("failed");
    vi.restoreAllMocks();
    const stored = (await ledger().listSteps()).filter((r) => r.kind === "script");
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ status: "committing", proposal: expect.anything() });
    expect((await doc()).script ?? null).toBeNull();
    const directors = async () => (await readdir(ws.fakeDir)).filter((n) => /^stdin-director-\d+$/.test(n)).length;
    expect(await directors()).toBe(1);

    // Takes another production buys move the voice's rate before the run is resumed.
    await earlierTakes("auto-other", 12, new Paced(100));
    expect(await measuredRate(storeRoot(), VOICE)).toEqual({ wpm: 100, takes: 12 });
    const { run, report } = await pass();
    expect(run.state).toBe("idle");
    expect(await directors()).toBe(1);
    expect(report.steps.find((s) => s.kind === "script")).toMatchObject({ outcome: "ran", why: "committing the script written earlier for these inputs; no new model call" });
    // The same record, now succeeded, and its lines planned at the rate of the moment.
    const kept = (await ledger().listSteps()).filter((r) => r.kind === "script");
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ fingerprint: stored[0].fingerprint, status: "succeeded" });
    const written = (await doc()).script!.sections.flatMap((s) => s.lines);
    expect(written.length).toBeGreaterThan(0);
    for (const line of written) expect(line.estimatedMs).toBe(speechMs(line.text, 100));
  });
});
