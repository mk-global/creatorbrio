import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFile } from "node:fs/promises";
import path from "node:path";

// The warning before narration is bought (#402, under #398): through the run controller, with the real store, media
// registry and render jobs on the shared setup (helpers/autopilot-fixtures.ts), the model a subprocess standing in for the
// Claude CLI and narration the stand-in engine, so no network, model or provider is needed. Where FFmpeg is missing,
// ffprobe is stood in for on the generated stills and narration takes only (helpers/probe-stand-in.ts).

const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

const providers = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock("@/lib/research/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/research/providers")>();
  return { ...actual, configuredSearchProviders: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: providers.urls }) }] };
});

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probeGenerated } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probeGenerated(file, actual.UnsupportedMedia) };
});

import { AutopilotController } from "@/lib/video/autopilot/controller";
import { DEFAULT_ROUTES } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { expectedCharacters, narratedWords, narrationText, sectionDirection } from "@/lib/video/autopilot/narration";
import { measuredRate } from "@/lib/video/autopilot/voice-rate";
import { DEFAULT_NARRATION_MODELS, voiceSnapshot } from "@/lib/video/narration/config";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { NarrationError, type NarrationRequest, type NarrationTake } from "@/lib/video/narration/types";
import { narratableClaimIds } from "@/lib/video/production/claims";
import type { Production } from "@/types/production";
import { BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

let ws: AutopilotWorkspace;
const controllers: AutopilotController[] = [];

const VOICE = { engine: "elevenlabs" as const, voiceId: "voice-1" };
const voiced = async () => ({ ...BRAND, narration: VOICE });
const narratedPage = async (urls: string[]) => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true as const, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false }));
const narrating = (engine: StandInNarrationEngine) => () => ({
  installation: { elevenlabs: { configured: true }, local: { configured: false } },
  engine: () => engine,
  transcriber: { ready: async () => ({ ok: false as const, reason: "no check in this test" }), transcribe: async () => "" },
});

function controller(engine: StandInNarrationEngine, overrides: Partial<ConstructorParameters<typeof AutopilotController>[0]> = {}): AutopilotController {
  const c = new AutopilotController({
    dataDir: ws.workdir,
    store: ws.store,
    media: ws.media,
    renders: ws.renders,
    now: () => new Date().toISOString(),
    brand: voiced,
    routes: async () => ({ ok: true, routes: DEFAULT_ROUTES }),
    debounceMs: 10,
    pollMs: 10,
    checkRender: async () => [],
    retrieve: narratedPage,
    narration: narrating(engine),
    ...overrides,
  });
  controllers.push(c);
  return c;
}

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");

async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error("the production did not load");
  return loaded.state.history.current;
}

/** A person's change, committed as the Studio would and announced to the controller. */
async function personEdit(c: AutopilotController, ops: unknown[]) {
  const d = await doc();
  const result = await ws.store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: d.revision, at: new Date().toISOString(), by: "user", summary: "Edit", ops } as never);
  expect(result.status).toBe("applied");
  c.notify(ID);
}

async function settled(c: AutopilotController) {
  await c.idle(ID);
  await new Promise((r) => setTimeout(r, 50));
  await c.idle(ID);
  return (await c.status(ID))!;
}

type Status = Awaited<ReturnType<typeof settled>>;
const warning = (status: Status) => status.report!.findings.find((f) => f.code === "narration_expected_off_target");

/** The scenes that say something, in order, with what each would cost to narrate. */
function speaking(d: Production) {
  const ok = narratableClaimIds(d);
  const voice = d.voice ?? voiceSnapshot(VOICE)!;
  return (d.storyboard?.scenes ?? [])
    .map((scene) => ({ scene, text: narrationText(d, scene, ok) }))
    .filter((o) => o.text !== "")
    .map((o) => ({ ...o, characters: expectedCharacters(o.text, sectionDirection(voice, d, o.scene, ok), voice.engine as "elevenlabs" | "local", voice.model) }));
}

/** A run that made the silent version first (no narration cap), so the script is written before the target is changed. */
async function silentRun(engine: StandInNarrationEngine, overrides: Partial<ConstructorParameters<typeof AutopilotController>[0]> = {}) {
  const c = controller(engine, overrides);
  await c.start(ID, 5, { pipeline: "narrated" });
  const silent = await settled(c);
  expect(silent.run.state, silent.run.reason ?? "").toBe("idle");
  expect(engine.requests).toHaveLength(0);
  return c;
}

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  providers.urls = [NARRATED_PAGE.url];
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
  await ws.create("Explain why morning light helps you sleep");
});

afterEach(async () => {
  for (const c of controllers.splice(0)) {
    await c.stop(ID).catch(() => undefined);
    await c.idle(ID);
  }
  await ws.dispose();
});

describe("the warning before narration is bought (#402)", () => {
  it("buys nothing for a script expected to miss its target, says how long it will be and why, and narrates it as it is after Resume", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await silentRun(engine);
    // The script runs about half a minute; the person asks for one to two minutes.
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 60_000, max: 120_000 } } }]);
    await settled(c);
    expect((await c.setNarrationBudget(ID, 100_000)).ok).toBe(true);

    const warned = await settled(c);
    expect(engine.requests).toHaveLength(0);
    expect(warned.run.state).toBe("idle");
    expect(warning(warned)).toMatchObject({
      severity: "material",
      message: expect.stringMatching(/^The narration is expected to make the video \d+(\.\d)? seconds long, \d+(\.\d)? seconds shorter than the 60 to 120 seconds the brief asks for, counting the takes already bought as they are and the other lines at 150 words a minute \(the default, since this voice has fewer than 3 takes long enough to measure\)\. .*press Resume to narrate it as it is$/),
    });
    expect(warned.report!.steps.filter((s) => s.kind === "narrate").map((s) => s.outcome)).toContain("skipped");
    // The run records the warning as a digest, never the lines.
    const record = (await ledger().readRun())!;
    expect(record.lengthWarning).toEqual({ key: expect.stringMatching(/^[0-9a-f]{64}$/), pass: warned.report!.pass, accepted: false, expectedMs: expect.any(Number), target: { min: 60_000, max: 120_000 } });
    expect(JSON.stringify(record)).not.toContain("morning light");

    // A pass the person did not start with Resume, over the same script, still buys nothing.
    c.notify(ID);
    const unchanged = await settled(c);
    expect(engine.requests).toHaveLength(0);
    expect(warning(unchanged)).toBeDefined();

    expect((await c.resume(ID)).ok).toBe(true);
    const narrated = await settled(c);
    expect(narrated.run.state, narrated.run.reason ?? "").toBe("idle");
    expect(engine.requests).toHaveLength(speaking(await doc()).length);
    expect(warning(narrated)).toBeUndefined();
    expect(narrated.report!.findings).toContainEqual(expect.objectContaining({ code: "narration_off_target", severity: "info" }));
    expect((await ledger().readRun())!.lengthWarning).toMatchObject({ key: record.lengthWarning!.key, accepted: true });

    // A later pass over the unchanged production buys nothing and warns of nothing.
    const bought = engine.requests.length;
    c.notify(ID);
    const later = await settled(c);
    expect(engine.requests).toHaveLength(bought);
    expect(warning(later)).toBeUndefined();
  });

  it("goes on without another warning when an edit leaves the miss about as it was accepted, and buys only that scene's take (#451)", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await silentRun(engine);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 60_000, max: 120_000 } } }]);
    await settled(c);
    await c.setNarrationBudget(ID, 100_000);
    await settled(c);
    await c.resume(ID);
    await settled(c);
    const bought = engine.requests.length;

    const { scene } = speaking(await doc())[0];
    const line = (await doc()).script!.sections.flatMap((s) => s.lines).find((l) => l.id === scene.scriptLineIds[0])!;
    await personEdit(c, [{ op: "editScriptLine", lineId: line.id, text: `Well, ${line.text}` }]);
    const after = await settled(c);
    expect(warning(after)).toBeUndefined();
    expect(engine.requests).toHaveLength(bought + 1);
    expect(engine.requests.at(-1)!.text).toMatch(/^Well, /);
  });

  it("warns again when an edit takes the video further from its target than was accepted, keeps every other scene's narration, and buys only that take after Resume (#451)", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await silentRun(engine);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 5_000, max: 15_000 } } }]);
    await settled(c);
    await c.setNarrationBudget(ID, 100_000);
    const first = (await settled(c)).run.lengthWarning!;
    await c.resume(ID);
    await settled(c);
    const bought = engine.requests.length;

    const d = await doc();
    const line = d.script!.sections.flatMap((s) => s.lines).find((l) => l.text !== "" && l.claimIds.length === 0) ?? d.script!.sections[0].lines[0];
    await personEdit(c, [{ op: "editScriptLine", lineId: line.id, text: `${line.text} It is the habit most people skip, and the one that costs them the most, every night, for years, without their ever knowing why.`, claimIds: [] }]);
    const warned = await settled(c);
    expect(engine.requests).toHaveLength(bought);
    expect(warning(warned)).toMatchObject({ severity: "material" });
    // The measured rate of the takes bought is the one this estimate uses now.
    expect(warning(warned)!.message).toMatch(/words a minute \(measured from \d+ takes of this voice\)/);
    // Only the scene that changed is without its narration; the message says which.
    const now = await doc();
    const changed = now.storyboard!.scenes.find((s) => s.scriptLineIds.includes(line.id))!;
    const voiced = new Set(now.timeline.tracks.find((t) => t.id === "t-narration")!.clips.map((k) => k.sceneId));
    expect(speaking(now).filter((o) => !voiced.has(o.scene.id)).map((o) => o.scene.id)).toEqual([changed.id]);
    expect(warning(warned)!.message).toContain(`scene ${now.storyboard!.scenes.indexOf(changed) + 1} is without narration and the others keep theirs`);
    const again = (await ledger().readRun())!.lengthWarning!;
    expect(again.accepted).toBe(false);
    expect(again.key).not.toBe(first.key);

    await c.resume(ID);
    const narrated = await settled(c);
    expect(engine.requests).toHaveLength(bought + 1);
    expect(warning(narrated)).toBeUndefined();
  });

  it("warns again for a changed target, though the person had gone on for the target of before", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await silentRun(engine);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 60_000, max: 120_000 } } }]);
    await settled(c);
    // Room for no take at all, so the person's Resume is accepted and nothing is bought yet.
    await c.setNarrationBudget(ID, 1);
    expect(warning(await settled(c))!.message).toContain("the 60 to 120 seconds");
    await c.resume(ID);
    expect((await settled(c)).run.state).toBe("budget_exhausted");
    const accepted = (await ledger().readRun())!.lengthWarning!;
    expect(accepted.accepted).toBe(true);

    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 50_000, max: 120_000 } } }]);
    await c.setNarrationBudget(ID, 100_000);
    await c.resume(ID);
    // The Resume accepted the warning of before; the target now is another, so the pass warns again and buys nothing.
    const warned = await settled(c);
    expect(engine.requests).toHaveLength(0);
    expect(warning(warned)!.message).toContain("the 50 to 120 seconds");
    const again = (await ledger().readRun())!.lengthWarning!;
    expect(again).toMatchObject({ key: expect.not.stringMatching(accepted.key), accepted: false });

    await c.resume(ID);
    await settled(c);
    expect(engine.requests.length).toBeGreaterThan(0);
  });

  it("goes on after a stop at the narration cap without warning again, though the voice's measured rate moved with the takes bought", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await silentRun(engine);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 60_000, max: 120_000 } } }]);
    await settled(c);
    const scenes = speaking(await doc());
    expect(scenes.length).toBeGreaterThanOrEqual(4);
    // Room for the first three takes and not the fourth.
    const three = scenes.slice(0, 3).reduce((sum, s) => sum + s.characters, 0);
    await c.setNarrationBudget(ID, three + Math.floor(scenes[3].characters / 2));
    expect(warning(await settled(c))).toBeDefined();
    expect(engine.requests).toHaveLength(0);

    await c.resume(ID);
    const capped = await settled(c);
    expect(capped.run.state).toBe("budget_exhausted");
    expect(engine.requests).toHaveLength(3);
    const voice = (await doc()).voice!;
    const rate = await measuredRate(path.join(ws.workdir, "video"), { engine: voice.engine!, voiceId: voice.voiceId, model: voice.model ?? DEFAULT_NARRATION_MODELS[voice.engine!] ?? null });
    expect(rate.takes).toBe(3);
    expect(rate.wpm).not.toBe(150);

    await c.setNarrationBudget(ID, 100_000);
    await c.resume(ID);
    const narrated = await settled(c);
    expect(narrated.run.state, narrated.run.reason ?? "").toBe("idle");
    expect(engine.requests).toHaveLength(scenes.length);
    expect(warning(narrated)).toBeUndefined();
  });

  it("never accepts a warning no report has shown yet: a Resume pressed while the pass that gave it still runs is followed by the warning again", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    let hold = false;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const rendering = new Promise<void>((r) => (reached = r));
    // New brand colours give the warning pass a new background, so it renders and its render check can be held.
    let colors = BRAND.colors;
    const c = await silentRun(engine, {
      brand: async () => ({ ...BRAND, colors, narration: VOICE }),
      checkRender: async () => {
        if (!hold) return [];
        hold = false;
        reached();
        await gate;
        return [];
      },
    });
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 60_000, max: 120_000 } } }]);
    await settled(c);
    hold = true;
    colors = { primary: "#664422", secondary: "#553311" };
    await c.setNarrationBudget(ID, 100_000);
    // The pass has warned and is checking its render when the person presses Resume.
    await rendering;
    expect((await c.status(ID))!.run.state).toBe("running");
    expect((await ledger().readRun())!.lengthWarning!.accepted).toBe(false);
    expect((await c.resume(ID)).ok).toBe(true);
    release();
    // The person had not seen the warning when they pressed Resume, so the pass after it warns again and buys nothing.
    const again = await settled(c);
    expect(engine.requests).toHaveLength(0);
    expect(warning(again)).toBeDefined();
    expect((await ledger().readRun())!.lengthWarning).toMatchObject({ pass: again.report!.pass, accepted: false });
    // A Resume once the warning is shown goes on.
    await c.resume(ID);
    const narrated = await settled(c);
    expect(narrated.run.state, narrated.run.reason ?? "").toBe("idle");
    expect(engine.requests.length).toBeGreaterThan(0);
    expect(warning(narrated)).toBeUndefined();
  });

  it("never accepts a new warning on the strength of an earlier one a report showed: a Resume while the pass that warns again still runs accepts nothing", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    let hold = false;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const rendering = new Promise<void>((r) => (reached = r));
    const c = await silentRun(engine, {
      checkRender: async () => {
        if (!hold) return [];
        hold = false;
        reached();
        await gate;
        return [];
      },
    });
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 60_000, max: 120_000 } } }]);
    await settled(c);
    await c.setNarrationBudget(ID, 100_000);
    const shown = await settled(c);
    expect(warning(shown)).toBeDefined();
    const first = (await ledger().readRun())!.lengthWarning!;

    // The person rewrites a line, still outside the target; the pass that follows warns again and is checking its render.
    const d = await doc();
    const line = d.script!.sections.flatMap((x) => x.lines).find((l) => l.text !== "")!;
    hold = true;
    await personEdit(c, [{ op: "editScriptLine", lineId: line.id, text: `${line.text} It is the habit most people skip.`, claimIds: [] }]);
    await rendering;
    const pending = (await ledger().readRun())!.lengthWarning!;
    expect(pending.key).not.toBe(first.key);
    expect(pending.pass).toBeGreaterThan(shown.report!.pass);
    // The latest report still shows the earlier warning; a Resume now must not accept the new one.
    expect((await c.status(ID))!.report!.pass).toBe(shown.report!.pass);
    expect((await c.resume(ID)).ok).toBe(true);
    expect((await ledger().readRun())!.lengthWarning!.accepted).toBe(false);
    release();
    const again = await settled(c);
    expect(engine.requests).toHaveLength(0);
    expect(warning(again)).toBeDefined();
    expect((await ledger().readRun())!.lengthWarning!.accepted).toBe(false);
  });

  it("clears a warning not accepted once the script is expected inside its target, and buys in that pass", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await silentRun(engine);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 60_000, max: 120_000 } } }]);
    await settled(c);
    await c.setNarrationBudget(ID, 100_000);
    expect(warning(await settled(c))).toBeDefined();
    expect((await ledger().readRun())!.lengthWarning).toBeDefined();

    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 20_000, max: 120_000 } } }]);
    const narrated = await settled(c);
    expect(engine.requests.length).toBeGreaterThan(0);
    expect(warning(narrated)).toBeUndefined();
    expect((await ledger().readRun())!.lengthWarning).toBeUndefined();
  });

  it("leaves the person's Try once more unspent when the pass it starts warns, and sends it after Resume", { timeout: 180_000 }, async () => {
    // The first take fails after the engine charged for it; every later one is made.
    const engine = new (class extends StandInNarrationEngine {
      calls = 0;
      override async narrate(request: NarrationRequest): Promise<NarrationTake> {
        if (++this.calls > 1) return super.narrate(request);
        this.requests.push(request);
        throw new NarrationError("permanent", "audio_invalid", "the narration engine's audio could not be read", 37);
      }
    })({ plan: "creator" });
    const c = await silentRun(engine);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 60_000, max: 120_000 } } }]);
    await settled(c);
    await c.setNarrationBudget(ID, 100_000);
    expect(warning(await settled(c))).toBeDefined();
    await c.resume(ID);
    const failed = await settled(c);
    expect(failed.run.state).toBe("failed");
    const sceneId = failed.report!.findings.find((f) => f.code === "narration_take_failed" && f.retryCharacters !== undefined)!.sceneId!;
    expect(engine.requests).toHaveLength(1);

    // The person changes the target, still missed, then presses Try once more.
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 70_000, max: 120_000 } } }]);
    expect((await c.retryNarration(ID, sceneId)).ok).toBe(true);
    const warned = await settled(c);
    expect(warning(warned)).toBeDefined();
    expect(engine.requests).toHaveLength(1);
    expect((await ledger().readRun())!.narrationRetries).toEqual({ [sceneId]: expect.any(String) });

    await c.resume(ID);
    const narrated = await settled(c);
    expect(narrated.run.state, narrated.run.reason ?? "").toBe("idle");
    expect(engine.requests).toHaveLength(1 + speaking(await doc()).length);
    expect((await ledger().readRun())!.narrationRetries).toBeUndefined();
  });

  it("never accepts a warning with a Resume pressed before it was given", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await silentRun(engine);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 60_000, max: 120_000 } } }]);
    await settled(c);
    // A Resume pressed before any warning stands accepts nothing.
    await c.resume(ID);
    await settled(c);
    expect((await ledger().readRun())!.lengthWarning).toBeUndefined();
    await c.setNarrationBudget(ID, 100_000);
    const warned = await settled(c);
    expect(warning(warned)).toBeDefined();
    expect(engine.requests).toHaveLength(0);
    // The warning stands; Resume accepts it and the pass it starts narrates.
    await c.resume(ID);
    await settled(c);
    expect(engine.requests.length).toBeGreaterThan(0);
  });

  it("buys in the same pass, with no warning and no record of one, when the script is expected inside its target", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await silentRun(engine);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 20_000, max: 120_000 } } }]);
    await settled(c);
    await c.setNarrationBudget(ID, 100_000);
    const narrated = await settled(c);
    expect(engine.requests.length).toBeGreaterThan(0);
    expect(warning(narrated)).toBeUndefined();
    expect((await ledger().readRun())!.lengthWarning).toBeUndefined();
  });
});

describe("an edit while automatic production is on (#556)", () => {
  const narrationOf = (d: Production) => (d.timeline.tracks.find((t) => t.id === "t-narration")?.clips ?? []).map((k) => [k.sceneId, "source" in k ? k.source.mediaId : null]);

  /** A narrated video whose target its script meets, so no length warning is given. */
  async function narratedRun(engine: StandInNarrationEngine, overrides: Partial<ConstructorParameters<typeof AutopilotController>[0]> = {}) {
    const c = await silentRun(engine, overrides);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 5_000, max: 600_000 } } }]);
    await settled(c);
    await c.setNarrationBudget(ID, 100_000);
    const status = await settled(c);
    expect(status.run.state, status.run.reason ?? "").toBe("idle");
    return c;
  }

  it("removes a sentence without narrating anything again, and one undo brings back the video as it was", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await narratedRun(engine);
    const before = await doc();
    const { scene } = speaking(before).find((o) => o.scene.scriptLineIds.length > 1)!;
    const bought = engine.requests.length;
    const steps = async () => {
      const loaded = await ws.store.load(ID);
      return loaded.status === "ok" ? loaded.state.history.undo.length : -1;
    };
    const depth = await steps();

    await personEdit(c, [{ op: "editScene", sceneId: scene.id, patch: { scriptLineIds: scene.scriptLineIds.slice(1) } }, { op: "removeScriptLine", lineId: scene.scriptLineIds[0] }]);
    const after = await settled(c);
    expect(after.run.state, after.run.reason ?? "").toBe("idle");
    expect(engine.requests).toHaveLength(bought);
    const cut = await doc();
    // The same recording, without the sentence; the video is shorter and nothing else moved in it.
    expect(new Set(narrationOf(cut).map(String))).toEqual(new Set(narrationOf(before).map(String)));
    const end = (d: Production) => Math.max(...d.timeline.tracks.flatMap((t) => t.clips.map((k) => k.start + k.duration)));
    expect(end(cut)).toBeLessThan(end(before));
    expect(after.report!.findings.map((f) => f.code)).not.toContain("narration_differs");

    // What automatic production made of the edit is part of it.
    expect(await steps()).toBe(depth + 1);
    const loaded = await ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    expect((await ws.store.undo(ID, { changeSetId: "cs-undo", at: new Date().toISOString() }, { expectedGeneration: loaded.state.generation })).status).toBe("applied");
    expect((await doc()).timeline).toEqual(before.timeline);
    expect((await doc()).script).toEqual(before.script);
  });

  it("leaves the finished video until editing stops, then makes it once", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await narratedRun(engine, { renderIdleMs: 1_500 });
    const render = (s: Status) => s.report!.steps.find((x) => x.kind === "render");
    const { scene } = speaking(await doc())[0];
    await personEdit(c, [{ op: "editScene", sceneId: scene.id, patch: { captions: { emphasisWordIds: [], hidden: true } } }]);
    const edited = await settled(c);
    expect(render(edited)).toMatchObject({ outcome: "skipped", why: "the finished video is made once you stop editing" });
    expect(edited.run).toMatchObject({ state: "idle", renderDue: true });

    await vi.waitFor(async () => expect((await c.status(ID))!.run.renderDue).toBeUndefined(), { timeout: 30_000, interval: 50 });
    const made = await settled(c);
    expect(made.report!.trigger).toBe("editing_stopped");
    expect(render(made)!.outcome).toBe("ran");
  });

  it("does not keep a length accepted with one change for a later one", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await narratedRun(engine);
    const bought = engine.requests.length;
    const { scene } = speaking(await doc())[0];
    await c.acceptLength(ID, { [scene.id]: narratedWords(await doc(), scene.id) });
    await personEdit(c, [{ op: "editScene", sceneId: scene.id, patch: { captions: { emphasisWordIds: [], hidden: true } } }]);
    await settled(c);
    expect((await ledger().readRun())!.lengthGranted).toBeUndefined();
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 5_000, max: 6_000 } } }, { op: "editScriptLine", lineId: scene.scriptLineIds[0], text: "It is the habit most people skip, every night, for years, without their ever knowing why.", claimIds: [] }]);
    expect(warning(await settled(c))).toBeDefined();
    expect(engine.requests).toHaveLength(bought);
  });

  it("keeps the narration of every other scene when one take cannot be had, says which one waits, and buys only that one later (#566)", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    let refused: NarrationError | null = null;
    let configured = true;
    const c = await narratedRun(engine, {
      narration: () => ({ ...narrating(engine)(), installation: { elevenlabs: { configured }, local: { configured: false } }, engine: () => (refused ? new StandInNarrationEngine({ refuse: refused }) : engine) }),
    });
    const before = narrationOf(await doc());
    expect(before.length).toBeGreaterThan(2);
    const bought = engine.requests.length;
    const { scene } = speaking(await doc())[1];
    const place = (await doc()).storyboard!.scenes.findIndex((s) => s.id === scene.id) + 1;
    const voices = async () => new Set((await doc()).timeline.tracks.find((t) => t.id === "t-narration")!.clips.map((k) => k.sceneId));
    const all = await voices();

    refused = new NarrationError("user-correctable", "quota", "The voice service has no characters left this month");
    await personEdit(c, [{ op: "editScriptLine", lineId: scene.scriptLineIds[0], text: "Light in the morning sets the clock you sleep by.", claimIds: [] }]);
    const told = await settled(c);
    expect(told.report!.findings.find((f) => f.code === "narration_quota")).toMatchObject({ severity: "material", message: `The voice service has no characters left this month. Meanwhile scene ${place} is without narration and the others keep theirs` });
    expect(await voices()).toEqual(new Set([...all].filter((id) => id !== scene.id)));

    refused = null;
    configured = false;
    c.notify(ID);
    const unset = await settled(c);
    expect(unset.report!.findings.find((f) => f.code === "narration_engine_not_set_up")!.message).toMatch(/^This voice uses ElevenLabs, which is not set up: .* without narration and the others keep theirs$/);
    expect(await voices()).toEqual(new Set([...all].filter((id) => id !== scene.id)));
    expect(engine.requests).toHaveLength(bought);

    configured = true;
    c.notify(ID);
    await settled(c);
    expect(engine.requests).toHaveLength(bought + 1);
    expect(await voices()).toEqual(all);
  });

  it("plays a take that was paid for when the voice runs out before the next one, and names only the scene that waits (#566)", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    let refused: NarrationError | null = null;
    const c = await narratedRun(engine, { narration: () => ({ ...narrating(engine)(), engine: () => (refused ? new StandInNarrationEngine({ refuse: refused }) : engine) }) });
    const voices = async () => new Set((await doc()).timeline.tracks.find((t) => t.id === "t-narration")!.clips.map((k) => k.sceneId));
    const all = await voices();
    const [first, second] = speaking(await doc()).map((o) => o.scene);
    const place = (await doc()).storyboard!.scenes.findIndex((s) => s.id === second.id) + 1;
    const narrate = engine.narrate.bind(engine);
    let sent = 0;
    const spy = vi.spyOn(engine, "narrate").mockImplementation(async (request) => {
      if (++sent === 1) return narrate(request);
      throw (refused = new NarrationError("user-correctable", "quota", "The voice service has no characters left this month"));
    });
    await personEdit(c, [
      { op: "editScriptLine", lineId: first.scriptLineIds[0], text: "Light in the morning sets the clock you sleep by.", claimIds: [] },
      { op: "editScriptLine", lineId: second.scriptLineIds[0], text: "A walk before nine is enough for most people.", claimIds: [] },
    ]);
    await settled(c);
    const bought = engine.requests.length;
    await c.resume(ID);
    const told = await settled(c);
    expect(told.report!.findings.find((f) => f.code === "narration_quota")!.message).toContain(`Meanwhile scene ${place} is without narration and the others keep theirs`);
    expect(await voices()).toEqual(new Set([...all].filter((id) => id !== second.id)));
    // The take in the video is the one of the new words, and what waited is all that is bought later.
    spy.mockRestore();
    refused = null;
    await c.resume(ID);
    await settled(c);
    expect(engine.requests).toHaveLength(bought + 1);
    expect(await voices()).toEqual(all);
  });

  it("never pays for words that were changed while it was narrating the scenes before them (#566)", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await silentRun(engine);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 5_000, max: 600_000 } } }]);
    await settled(c);
    const told = speaking(await doc());
    const last = told.at(-1)!;
    const narrate = engine.narrate.bind(engine);
    let changed = false;
    vi.spyOn(engine, "narrate").mockImplementation(async (request) => {
      if (!changed) {
        changed = true;
        const d = await doc();
        await ws.store.apply(ID, { id: "cs-meanwhile", baseRevision: d.revision, at: new Date().toISOString(), by: "user", summary: "Edit", ops: [{ op: "editScriptLine", lineId: last.scene.scriptLineIds[0], text: "And that is all it takes.", claimIds: [] }] } as never);
      }
      return narrate(request);
    });
    expect((await c.setNarrationBudget(ID, 100_000)).ok).toBe(true);
    await settled(c);
    const said = engine.requests.map((r) => r.text);
    expect(said).not.toContain(last.text);
    expect(said.at(-1)).toContain("And that is all it takes.");
    // What was bought before the change is kept, never bought again.
    expect(said).toHaveLength(told.length);
  });

  it("warns before it buys words the person was not told about, though they accepted the length of that scene with others (#556)", { timeout: 60_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await narratedRun(engine);
    const bought = engine.requests.length;
    const { scene } = speaking(await doc())[0];
    await c.acceptLength(ID, { [scene.id]: narratedWords(await doc(), scene.id) });
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 5_000, max: 6_000 } } }, { op: "editScriptLine", lineId: scene.scriptLineIds[0], text: "It is the habit most people skip, every night, for years, without their ever knowing why.", claimIds: [] }]);
    expect(warning(await settled(c))).toBeDefined();
    expect(engine.requests).toHaveLength(bought);
    // One stored before it named its words accepts nothing.
    await ledger().updateRun((r) => ({ ...r!, lengthGranted: { id: "older", scenes: [scene.id] } }) as never);
    await personEdit(c, [{ op: "updateBrief", patch: { targetDurationMs: { min: 4_000, max: 5_000 } } }]);
    const again = await settled(c);
    expect(again.run.state, again.run.reason ?? "").toBe("idle");
    expect(warning(again)).toBeDefined();
    expect(engine.requests).toHaveLength(bought);
  });

  it("takes an edit back with one undo when the finished video, made once editing stopped, moved the video on to review", { timeout: 180_000 }, async () => {
    const c = await narratedRun(new StandInNarrationEngine({ plan: "creator" }), { renderIdleMs: 1_500 });
    await vi.waitFor(async () => expect((await c.status(ID))!.run.renderDue).toBeUndefined(), { timeout: 30_000, interval: 50 });
    await settled(c);
    const before = await doc();
    const { scene } = speaking(before)[0];
    await personEdit(c, [{ op: "editScene", sceneId: scene.id, patch: { captions: { emphasisWordIds: [], hidden: true } } }, { op: "setStage", stage: "storyboard" }]);
    expect((await settled(c)).run.renderDue).toBe(true);
    await vi.waitFor(async () => expect((await c.status(ID))!.run.renderDue).toBeUndefined(), { timeout: 30_000, interval: 50 });
    await settled(c);
    expect((await doc()).stage).toBe("review");
    const loaded = await ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    expect((await ws.store.undo(ID, { changeSetId: "cs-undo", at: new Date().toISOString() }, { expectedGeneration: loaded.state.generation })).status).toBe("applied");
    expect((await doc()).storyboard!.scenes).toEqual(before.storyboard!.scenes);
    expect((await doc()).timeline).toEqual(before.timeline);
  });

  it("makes the finished video that was due when the server stopped, once the video is looked at again", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = await narratedRun(engine, { renderIdleMs: 60_000 });
    const { scene } = speaking(await doc())[0];
    await personEdit(c, [{ op: "editScene", sceneId: scene.id, patch: { captions: { emphasisWordIds: [], hidden: true } } }]);
    expect((await settled(c)).run).toMatchObject({ state: "idle", renderDue: true });
    await c.shutdown();
    const again = controller(engine, { renderIdleMs: 300 });
    expect((await again.status(ID))!.run.renderDue).toBe(true);
    await vi.waitFor(async () => expect((await again.status(ID))!.run.renderDue).toBeUndefined(), { timeout: 60_000, interval: 50 });
    expect((await settled(again)).report!.trigger).toBe("editing_stopped");
  });

  it("ends its own render for an edit made meanwhile, and deals with the edit at once", { timeout: 180_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    let rendering: (() => void) | null = null;
    const c = await narratedRun(engine, { renderIdleMs: 400 });
    await vi.waitFor(async () => expect((await c.status(ID))!.run.renderDue).toBeUndefined(), { timeout: 30_000, interval: 50 });
    await settled(c);

    // The render of the next version never ends by itself.
    const read = c.service.readRender.bind(c.service);
    const cancelled: string[] = [];
    const cancel = c.service.cancelRender.bind(c.service);
    vi.spyOn(c.service, "cancelRender").mockImplementation(async (id, renderId) => {
      cancelled.push(renderId);
      await cancel(id, renderId);
    });
    const reached = new Promise<void>((r) => (rendering = r));
    const held = vi.spyOn(c.service, "readRender").mockImplementation(async (id, renderId) => {
      rendering?.();
      const job = await read(id, renderId);
      return job && { ...job, state: "running" as const };
    });
    const { scene } = speaking(await doc())[0];
    await personEdit(c, [{ op: "editScene", sceneId: scene.id, patch: { captions: { emphasisWordIds: [], hidden: true } } }]);
    await reached;
    held.mockRestore();
    const spy = vi.spyOn(c.service, "readRender").mockImplementation(async (id, renderId) => {
      const job = await read(id, renderId);
      return job && !cancelled.includes(renderId) ? { ...job, state: "running" as const } : job;
    });
    await personEdit(c, [{ op: "editScene", sceneId: scene.id, patch: { captions: { emphasisWordIds: [], hidden: false } } }]);
    await vi.waitFor(() => expect(cancelled).toHaveLength(1), { timeout: 20_000, interval: 20 });
    spy.mockRestore();
    const done = await settled(c);
    expect(done.run.state).toBe("idle");
    expect((await doc()).storyboard!.scenes.find((s) => s.id === scene.id)!.captions.hidden).toBeFalsy();
  });
});
