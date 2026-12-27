import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// Automatic production (#283, under #278): the run controller against the real
// store, media registry and render jobs, on the shared setup
// (helpers/autopilot-fixtures.ts). The model is a subprocess standing in for
// the Claude CLI and the render pipeline is the test fake, so no network and
// no model are needed. Where FFmpeg is missing (CI, #142), ffprobe is stood in
// for on the generated PNG stills and narration takes only (helpers/probe-stand-in.ts).

const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

// The search providers a controller built without its own `search` option uses (#345): recorded, and answered from here, so no search runs.
const providers = vi.hoisted(() => ({ calls: [] as unknown[], urls: [] as string[] }));
vi.mock("@/lib/research/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/research/providers")>();
  return {
    ...actual,
    configuredSearchProviders: (options: unknown) => {
      providers.calls.push(options);
      return [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: providers.urls }) }];
    },
  };
});

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probeGenerated } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probeGenerated(file, actual.UnsupportedMedia) };
});

import { AutopilotController, planTimer } from "@/lib/video/autopilot/controller";
import { DEFAULT_ROUTES } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { productionSlice } from "@/lib/video/autopilot/fingerprint";
import { RenderJobs } from "@/lib/video/render/jobs";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { NarrationError, type NarrationRequest, type NarrationTake } from "@/lib/video/narration/types";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { chromiumPath } from "./helpers/native-pdf";
import type { Production } from "@/types/production";
import { AT, BRAND, NARRATED_PAGE, NARRATED_RESEARCH, OUTLINE, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

let ws: AutopilotWorkspace;
const controllers: AutopilotController[] = [];
// The workspace's parts under short names.
let store: AutopilotWorkspace["store"];
let media: AutopilotWorkspace["media"];
/** The render jobs the controllers use; the real render test replaces the workspace's. */
let renders: RenderJobs;
let fakeDir: string;
let workdir: string;

const E2E_MISSING = FFMPEG_MISSING ?? (chromiumPath() ? null : "Chromium is not installed for Puppeteer");

beforeEach(async () => {
  providers.calls = [];
  providers.urls = [];
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  ({ store, media, renders, fakeDir, workdir } = ws);
});

const create = (instruction?: string) => ws.create(instruction);
const modelCalls = () => ws.modelCalls();
const scenario = (name: Parameters<AutopilotWorkspace["scenario"]>[0]) => ws.scenario(name);

/** A person's change to the production, as the Studio would commit it. */
async function personEdit(ops: unknown[], summary = "Edit") {
  const d = await doc();
  const result = await store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: d.revision, at: new Date().toISOString(), by: "user", summary, ops } as never);
  expect(result.status).toBe("applied");
}

afterEach(async () => {
  for (const c of controllers.splice(0)) {
    await c.stop(ID).catch(() => undefined);
    await c.idle(ID);
  }
  if (renders !== ws.renders) {
    renders.stop();
    await renders.idle();
  }
  await ws.dispose();
});

function controller(overrides: Partial<ConstructorParameters<typeof AutopilotController>[0]> = {}): AutopilotController {
  const c = new AutopilotController({
    dataDir: ws.workdir,
    store,
    media,
    renders,
    now: () => new Date().toISOString(),
    brand: async () => BRAND,
    routes: async () => ({ ok: true, routes: DEFAULT_ROUTES }),
    debounceMs: 10,
    pollMs: 10,
    checkRender: async () => [],
    ...overrides,
  });
  controllers.push(c);
  return c;
}

async function current() {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state;
}

async function doc(): Promise<Production> {
  return (await current()).history.current;
}

/** Runs one pass through notify and returns the run's status after it. */
async function reconcile(c: AutopilotController) {
  c.notify(ID);
  await new Promise((r) => setTimeout(r, 30));
  await c.idle(ID);
  return (await c.status(ID))!;
}

function ran(status: Awaited<ReturnType<AutopilotController["status"]>>) {
  return status!.report!.steps.filter((s) => s.outcome === "ran").map((s) => `${s.kind}:${s.unit}`).sort();
}

describe("one instruction", () => {
  it("produces a verified 16:9 title-card video with one model call, then a reconcile executes nothing", { timeout: 60_000 }, async () => {
    await ws.create();
    const c = controller();
    const started = await c.start(ID);
    expect(started.ok).toBe(true);
    await c.idle(ID);

    const status = (await c.status(ID))!;
    expect(status.run.state).toBe("idle");
    expect(await ws.modelCalls()).toBe(1);
    const argv = JSON.parse(await readFile(path.join(ws.fakeDir, "argv.json"), "utf-8")) as string[];
    expect(argv).toEqual(expect.arrayContaining(["--model", "opus", "--effort", "medium"]));
    expect(JSON.parse(await readFile(path.join(ws.fakeDir, "stdin"), "utf-8"))).toMatchObject({ instruction: "Explain three habits for better sleep", brand: "Synthetic Brand" });

    const d = await doc();
    expect(d.format).toMatchObject({ width: 1920, height: 1080 });
    expect(d.stage).toBe("review");
    expect(d.stageAdvance).toMatchObject({ policy: "autopilot.stage@1" });
    expect(d.storyboard!.scenes.map((s) => s.status)).toEqual(["realized", "realized", "realized"]);
    for (const s of d.storyboard!.scenes) {
      expect(s.realization).toMatchObject({ diverged: false });
      expect(s.advance).toMatchObject({ policy: "autopilot.realize@1" });
      expect(s.approvals).toEqual([]);
    }
    // Scenes follow one another from frame 0.
    const titles = d.timeline.tracks.find((t) => t.id === "t-titles")!.clips;
    expect(titles.map((c) => c.start)).toEqual([0, titles[0].duration, titles[0].duration + titles[1].duration]);
    expect(ws.pipeline.calls).toHaveLength(1);
    expect(ws.pipeline.calls[0].request.profileId).toBe("youtube");
    // The background is generated media with an origin, and rights recorded separately.
    const bg = d.media.find((m) => m.label === "Brand background")!;
    const record = (await ws.media.list()).find((m) => m.mediaId === bg.mediaId)!;
    expect(record.provenance.origin).toMatchObject({ kind: "generated", generator: "creatorbrio.brand-background", model: null });
    expect(record.provenance.rights.status).not.toBe("unknown");

    expect(status.run.budget.spentUsd).toBeCloseTo(0.04);
    expect(status.report!.costUsd).toBeCloseTo(0.04);
    // Automatic labels the service owns, one per stage reached.
    const state = await current();
    expect(Object.keys(state.history.labels).filter((l) => l.startsWith("auto-")).length).toBeGreaterThanOrEqual(3);
    expect(status.run.labels.length).toBeGreaterThanOrEqual(3);

    const again = await reconcile(c);
    expect(ran(again)).toEqual([]);
    expect(again.report!.committedChangeSets).toBe(0);
    expect(again.report!.steps.every((s) => s.outcome === "reused" || s.outcome === "skipped")).toBe(true);
    expect(await ws.modelCalls()).toBe(1);
    expect(ws.pipeline.calls).toHaveLength(1);
    expect((await current()).generation).toBe(state.generation);
  });
});

describe("the run's lifecycle", () => {
  it("shows a just-started run as running, not interrupted", { timeout: 60_000 }, async () => {
    await ws.create();
    const c = controller();
    const started = await c.start(ID);
    expect(started.ok && started.status.run.state).toBe("running");
    expect(started.ok && started.status.active).toBe(true);
    await c.idle(ID);
  });

  it("reads a run the server stopped during as interrupted, and resumes only when asked", { timeout: 60_000 }, async () => {
    await ws.create();
    const ledger = new Ledger(path.join(ws.workdir, "video"), ID, "test");
    await ledger.writeRun({ ...ledger.newRun(2, AT), state: "running" });
    const c = controller();
    expect((await c.status(ID))!.run.state).toBe("interrupted");
    c.notify(ID);
    await new Promise((r) => setTimeout(r, 40));
    await c.idle(ID);
    expect(await ws.modelCalls()).toBe(0);
    expect((await c.resume(ID)).ok).toBe(true);
    await c.idle(ID);
    expect((await c.status(ID))!.run.state).toBe("idle");
    expect(await ws.modelCalls()).toBe(1);
  });

  it("stops a run at once, even while its pass is still setting up", { timeout: 30_000 }, async () => {
    await ws.create();
    await ws.scenario("hang");
    let entered!: () => void;
    const inSetup = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const c = controller({
      brand: async () => {
        entered();
        await gate;
        return { name: BRAND.name, colors: null };
      },
    });
    await c.start(ID);
    await inSetup;
    // The pass is between taking its lease and calling the model: Stop must still reach it.
    const stopping = c.stop(ID);
    // Let Stop issue its abort while the pass still waits here, then let the pass go on.
    await new Promise((r) => setTimeout(r, 100));
    release();
    const outcome = await Promise.race([stopping, new Promise<"hung">((r) => setTimeout(() => r("hung"), 5_000))]);
    expect(outcome).not.toBe("hung");
    expect((await c.status(ID))!.run.state).toBe("stopped");
    expect(await ws.modelCalls()).toBe(0);
  });

  it("starts no pass from a notice still being read when the controller shuts down", { timeout: 60_000 }, async () => {
    await ws.create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    const ledger = new Ledger(path.join(ws.workdir, "video"), ID, "test");
    const before = (await ledger.readRun())!.passes;
    // The notice reads the run record asynchronously; shutdown happens while it does.
    c.notify(ID, "history");
    await c.shutdown();
    await new Promise((r) => setTimeout(r, 300));
    await c.idle(ID);
    expect((await ledger.readRun())!.passes).toBe(before);
    c.notify(ID, "history");
    await new Promise((r) => setTimeout(r, 100));
    await c.idle(ID);
    expect((await ledger.readRun())!.passes).toBe(before);
  });

  it("stays stopped when a notice arrives while Stop waits for the pass, even when Stop's write is slow", { timeout: 60_000 }, async () => {
    await ws.create();
    let entered!: () => void;
    const taking = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const acquire = Ledger.prototype.acquire;
    const writeRun = Ledger.prototype.writeRun;
    let first = true;
    let leases = 0;
    // The first pass waits while taking its lease, so Stop's abort lands before the pass could record it.
    Ledger.prototype.acquire = async function (this: InstanceType<typeof Ledger>) {
      leases += 1;
      if (first) {
        first = false;
        entered();
        await gate;
      }
      return acquire.call(this);
    };
    // Stop's own write takes a while, as on a busy disk.
    Ledger.prototype.writeRun = async function (this: InstanceType<typeof Ledger>, run: Parameters<typeof writeRun>[0]) {
      if (run.state === "stopped") await new Promise((r) => setTimeout(r, 300));
      return writeRun.call(this, run);
    };
    try {
      const c = controller();
      await c.start(ID);
      await taking;
      const stopping = c.stop(ID);
      // Stop is now waiting for the pass; a person's undo is heard meanwhile.
      await new Promise((r) => setTimeout(r, 30));
      c.notify(ID, "history");
      await new Promise((r) => setTimeout(r, 30));
      release();
      expect((await stopping).ok).toBe(true);
      const generation = (await current()).generation;
      await new Promise((r) => setTimeout(r, 500));
      await c.idle(ID);
      expect((await c.status(ID))!.run.state).toBe("stopped");
      expect(await ws.modelCalls()).toBe(0);
      expect((await current()).generation).toBe(generation);
      // No follow-up pass even began: the notice heard during Stop scheduled nothing.
      expect(leases).toBe(1);
    } finally {
      Ledger.prototype.acquire = acquire;
      Ledger.prototype.writeRun = writeRun;
    }
  });

  it("stays stopped when another server's pass read the run just before this server's Stop wrote it", { timeout: 60_000 }, async () => {
    await ws.create();
    let entered!: () => void;
    const reading = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const acquire = Ledger.prototype.acquire;
    const readRun = Ledger.prototype.readRun;
    let armed = false;
    let first = true;
    // The pass's first read of the run, right after it takes its lease, is held once it has read.
    Ledger.prototype.acquire = async function (this: InstanceType<typeof Ledger>) {
      const taken = await acquire.call(this);
      if (first) {
        first = false;
        armed = true;
      }
      return taken;
    };
    Ledger.prototype.readRun = async function (this: InstanceType<typeof Ledger>) {
      const run = await readRun.call(this);
      if (armed) {
        armed = false;
        entered();
        await gate;
      }
      return run;
    };
    try {
      const working = controller();
      const other = controller();
      await working.start(ID);
      await reading;
      // Stop reaches a server that is not running the pass, so it cannot abort it.
      expect((await other.stop(ID)).ok).toBe(true);
      release();
      await working.idle(ID);
      expect((await other.status(ID))!.run.state).toBe("stopped");
      expect(await ws.modelCalls()).toBe(0);
    } finally {
      Ledger.prototype.acquire = acquire;
      Ledger.prototype.readRun = readRun;
    }
  });

  it("resumes after a Stop still finishing when Resume is pressed, instead of being overwritten by it", { timeout: 60_000 }, async () => {
    await ws.create();
    let entered!: () => void;
    const taking = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const acquire = Ledger.prototype.acquire;
    let first = true;
    Ledger.prototype.acquire = async function (this: InstanceType<typeof Ledger>) {
      if (first) {
        first = false;
        entered();
        await gate;
      }
      return acquire.call(this);
    };
    try {
      const c = controller();
      await c.start(ID);
      await taking;
      const stopping = c.stop(ID);
      await new Promise((r) => setTimeout(r, 30));
      // A second tab, or a second click, resumes while Stop waits for the pass.
      const resuming = c.resume(ID);
      await new Promise((r) => setTimeout(r, 30));
      release();
      expect(await stopping).toMatchObject({ ok: true, status: { run: { state: "stopped" } } });
      const resumed = await resuming;
      expect(resumed.ok).toBe(true);
      await c.idle(ID);
      expect((await c.status(ID))!.run.state).toBe("idle");
    } finally {
      Ledger.prototype.acquire = acquire;
    }
  });

  it("takes overlapping Stops in turn, so a Resume pressed after them both resumes the run", { timeout: 60_000 }, async () => {
    await ws.create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    let entered!: () => void;
    const reading = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const readRun = Ledger.prototype.readRun;
    let armed = true;
    // The first Stop's read of the run is slow, as on a busy disk.
    Ledger.prototype.readRun = async function (this: InstanceType<typeof Ledger>) {
      if (armed) {
        armed = false;
        entered();
        await gate;
      }
      return readRun.call(this);
    };
    try {
      const first = c.stop(ID);
      await reading;
      let secondAnswered = false;
      const second = c.stop(ID).then((r) => ((secondAnswered = true), r));
      await new Promise((r) => setTimeout(r, 100));
      // The second Stop waits for the first rather than finishing beside it.
      expect(secondAnswered).toBe(false);
      release();
      expect((await first).ok).toBe(true);
      expect((await second).ok).toBe(true);
      expect((await c.resume(ID)).ok).toBe(true);
      await c.idle(ID);
      expect((await c.status(ID))!.run.state).toBe("idle");
    } finally {
      Ledger.prototype.readRun = readRun;
    }
  });

  it("stays stopped when Stop is pressed while a Resume is still working", { timeout: 60_000 }, async () => {
    await ws.create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    expect((await c.stop(ID)).ok).toBe(true);
    let entered!: () => void;
    const reading = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const readRun = Ledger.prototype.readRun;
    let armed = true;
    // Resume's read of the run is slow, so Stop is pressed while Resume works.
    Ledger.prototype.readRun = async function (this: InstanceType<typeof Ledger>) {
      if (armed) {
        armed = false;
        entered();
        await gate;
      }
      return readRun.call(this);
    };
    try {
      const resuming = c.resume(ID);
      await reading;
      const stopping = c.stop(ID);
      await new Promise((r) => setTimeout(r, 50));
      release();
      expect((await resuming).ok).toBe(true);
      expect((await stopping).ok).toBe(true);
      await c.idle(ID);
      expect((await c.status(ID))!.run.state).toBe("stopped");
    } finally {
      Ledger.prototype.readRun = readRun;
    }
  });

  it("keeps nothing for a production without a run that someone tried to stop", async () => {
    await ws.create();
    const c = controller();
    expect(await c.stop(ID)).toMatchObject({ ok: false, code: "no_run" });
    expect((c as unknown as { entries: Map<string, unknown> }).entries.has(ID)).toBe(false);
  });

  it("resumes a run from every state, and answers only no_run or not_found otherwise", { timeout: 60_000 }, async () => {
    const c = controller({ routes: async () => ({ ok: false, message: "test: no model" }) });
    // A production with neither a run nor a document, then a run whose production cannot be loaded.
    expect(await c.resume(ID)).toMatchObject({ ok: false, code: "no_run" });
    const ledger = new Ledger(path.join(ws.workdir, "video"), ID, "test");
    await ledger.writeRun({ ...ledger.newRun(2, AT), state: "idle" });
    expect(await c.resume(ID)).toMatchObject({ ok: false, code: "not_found" });
    await ws.create();
    for (const state of ["running", "idle", "waiting", "stopped", "paused_for_history", "budget_exhausted", "interrupted", "failed"] as const) {
      await c.idle(ID);
      await ledger.writeRun({ ...ledger.newRun(2, AT), state });
      const resumed = await c.resume(ID);
      expect(resumed.ok, state).toBe(true);
    }
    await c.idle(ID);
  });

  it("debounces edits up to the deadline, and never postpones a pass asked for at once", () => {
    const deadline = 12_000;
    // A first edit waits out the debounce.
    expect(planTimer(null, 1_000, 4_000, deadline)).toEqual({ fireAt: 5_000, urgent: false });
    // Another edit postpones a pass only edits asked for: the debounce.
    expect(planTimer({ fireAt: 5_000, urgent: false }, 2_000, 4_000, deadline)).toEqual({ fireAt: 6_000, urgent: false });
    // A stream of edits is capped by the deadline, so it cannot starve the pass.
    expect(planTimer({ fireAt: 11_000, urgent: false }, 10_000, 4_000, deadline)).toEqual({ fireAt: 12_000, urgent: false });
    // A history command brings a waiting pass forward and marks it urgent.
    expect(planTimer({ fireAt: 6_000, urgent: false }, 2_000, 0, deadline)).toEqual({ fireAt: 2_000, urgent: true });
    // An edit right after it never pushes the urgent pass back.
    expect(planTimer({ fireAt: 2_000, urgent: true }, 2_001, 4_000, deadline)).toBe("keep");
    expect(planTimer({ fireAt: 2_000, urgent: true }, 2_001, 0, deadline)).toBe("keep");
  });
});

describe("incremental reconciliation", () => {
  async function produced() {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    expect((await c.status(ID))!.run.state).toBe("idle");
    return c;
  }

  it("runs the model without a person's model, alias, effort or thinking overrides", { timeout: 60_000 }, async () => {
    const names = ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "CLAUDE_CODE_EFFORT_LEVEL", "MAX_THINKING_TOKENS"];
    const saved = names.map((n) => [n, process.env[n]] as const);
    for (const n of names) process.env[n] = "personal-setting";
    try {
      await produced();
    } finally {
      for (const [n, v] of saved) if (v === undefined) delete process.env[n]; else process.env[n] = v;
    }
    const seen = JSON.parse(await readFile(path.join(fakeDir, "env.json"), "utf-8")) as string[];
    for (const n of names) expect(seen).not.toContain(n);
  });

  it("re-runs only one scene's work after a person changes its title, and reuses every other piece of evidence", { timeout: 60_000 }, async () => {
    const c = await produced();
    await personEdit([{ op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } }]);
    const status = await reconcile(c);
    expect(ran(status)).toEqual(["check-render:auto-1", "check-scene:scene-2", "realize:scene-2", "render:auto-1"]);
    expect(status.report!.steps.find((s) => s.kind === "realize" && s.unit === "scene-2")!.why).toContain("title");
    expect(await modelCalls()).toBe(1);
    const d = await doc();
    const title = d.timeline.tracks.find((t) => t.id === "t-titles")!.clips.find((c) => c.id === "scene-2-title")!;
    expect((title as unknown as { capability: { params: { title: string } } }).capability.params.title).toBe("Sunlight first");
    expect(d.storyboard!.scenes[1].status).toBe("realized");
    expect(d.storyboard!.scenes[1].title).toBe("Sunlight first");
  });

  it("gives an agent change set exactly the same invalidation as the person's edit", { timeout: 60_000 }, async () => {
    const c = await produced();
    const d = await doc();
    expect((await store.beginRun(ID, { runId: "agent-run", scope: [{ kind: "scene", sceneId: "scene-2" }] })).status).toBe("applied");
    const applied = await store.apply(ID, { id: "cs-agent", baseRevision: d.revision, at: AT, by: "agent", runId: "agent-run", summary: "Agent edit", ops: [{ op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } }] });
    expect(applied.status).toBe("applied");
    // While the agent's run is open the video is not current: the run says it waits, and changes nothing.
    const open = await current();
    const waiting = await reconcile(c);
    expect(waiting.run.state).toBe("waiting");
    expect(waiting.run.reason).toMatch(/agent run is open/);
    expect(waiting.report!.steps).toEqual([]);
    expect((await current()).generation).toBe(open.generation);
    expect((await store.endRun(ID, { runId: "agent-run", decision: "keep", changeSetId: "keep-agent", at: AT })).status).toBe("applied");
    const status = await reconcile(c);
    expect(status.run.state).toBe("idle");
    expect(ran(status)).toEqual(["check-render:auto-1", "check-scene:scene-2", "realize:scene-2", "render:auto-1"]);
  });

  it("coalesces several quick edits into one pass", { timeout: 60_000 }, async () => {
    await create();
    const c = controller({ debounceMs: 400 });
    await c.start(ID);
    await c.idle(ID);
    const passes = (await c.status(ID))!.run.passes;
    await personEdit([{ op: "editScene", sceneId: "scene-2", patch: { title: "One" } }]);
    c.notify(ID);
    await personEdit([{ op: "editScene", sceneId: "scene-2", patch: { title: "Two" } }]);
    c.notify(ID);
    await personEdit([{ op: "editScene", sceneId: "scene-3", patch: { title: "Three" } }]);
    c.notify(ID);
    await new Promise((r) => setTimeout(r, 450));
    await c.idle(ID);
    const status = (await c.status(ID))!;
    expect(status.run.passes).toBe(passes + 1);
    expect(ran(status)).toEqual(["check-render:auto-1", "check-scene:scene-2", "check-scene:scene-3", "realize:scene-2", "realize:scene-3", "render:auto-1"]);
  });
});


describe("history commands", () => {
  it("leaves undo and redo exactly where the person put them until they continue", { timeout: 60_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    const produced = await doc();

    await personEdit([{ op: "editScene", sceneId: "scene-2", patch: { title: "Hand edit" } }]);
    const edited = await reconcile(c);
    expect(edited.run.state).toBe("idle");
    const reconciled = await doc();
    expect(reconciled.storyboard!.scenes[1].title).toBe("Hand edit");

    // One undo takes back the hand edit with what automatic production did because of it (#556), and one redo brings both back.
    expect((await store.undo(ID, { changeSetId: "u1", at: AT })).status).toBe("applied");
    expect(productionSlice(await doc())).toEqual(productionSlice(produced));
    expect((await reconcile(c)).run.state).toBe("paused_for_history");
    expect(productionSlice(await doc())).toEqual(productionSlice(produced));

    expect((await store.redo(ID, { changeSetId: "r1", at: AT })).status).toBe("applied");
    expect(productionSlice(await doc())).toEqual(productionSlice(reconciled));
    const paused = await reconcile(c);
    expect(paused.run.state).toBe("paused_for_history");
    expect(paused.report!.committedChangeSets).toBe(0);
    expect(productionSlice(await doc())).toEqual(productionSlice(reconciled));

    // Continue: the person's choice, and the run finds the edit made already.
    expect((await c.resume(ID)).ok).toBe(true);
    await c.idle(ID);
    const resumed = await doc();
    expect(resumed.storyboard!.scenes[1].status).toBe("realized");
    expect((await c.status(ID))!.run.state).toBe("idle");
  });

  it("takes an edit made while a pass runs back with one undo too, whatever started the pass (#556)", { timeout: 60_000 }, async () => {
    await create();
    let hold: Promise<void> | null = null;
    let entered = () => undefined as void;
    let release = () => undefined as void;
    const c = controller({
      brand: async () => {
        entered();
        await hold;
        return { name: BRAND.name, colors: null };
      },
    });
    await c.start(ID);
    await c.idle(ID);
    const produced = await doc();
    hold = new Promise<void>((resolve) => (release = resolve));
    const inPass = new Promise<void>((resolve) => (entered = resolve));
    expect((await c.resume(ID)).ok).toBe(true);
    await inPass;
    await personEdit([{ op: "editScene", sceneId: "scene-2", patch: { title: "Hand edit" } }]);
    c.notify(ID);
    await new Promise((r) => setTimeout(r, 100));
    release();
    await c.idle(ID);
    expect((await doc()).storyboard!.scenes[1].status).toBe("realized");
    expect((await store.undo(ID, { changeSetId: "u1", at: AT })).status).toBe("applied");
    expect(productionSlice(await doc())).toEqual(productionSlice(produced));
  });
});


describe("spend", () => {
  it("stops at the budget before a call, and goes on after the person raises it", { timeout: 60_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID, 0.01);
    await c.idle(ID);
    let status = (await c.status(ID))!;
    expect(status.run.state).toBe("budget_exhausted");
    expect(status.run.reason).toContain("budget");
    expect(await modelCalls()).toBe(0);
    expect((await c.setBudget(ID, 1)).ok).toBe(true);
    expect((await c.setBudget(ID, 0)).ok).toBe(false);
    expect((await c.setBudget(ID, 1000)).ok).toBe(false);
    await c.resume(ID);
    await c.idle(ID);
    status = (await c.status(ID))!;
    expect(status.run.state).toBe("idle");
    expect(await modelCalls()).toBe(1);
  });

});

describe("a narrated run through the controller", () => {
  const narratedPage = async (urls: string[]) => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true as const, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false }));
  const kinds = (status: Awaited<ReturnType<AutopilotController["status"]>>) => new Set(status!.report!.steps.map((s) => s.kind));

  it("keeps its pipeline through a budget change, Stop and Resume, and searches with the configured providers", { timeout: 120_000 }, async () => {
    await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
    providers.urls = [NARRATED_PAGE.url];
    await create("Explain why morning light helps you sleep");
    // No `search` option: the controller's own wiring asks the configured providers, with whether Claude is available.
    const c = controller({ retrieve: narratedPage });

    // A budget below the research's own cost stops the run before anything is bought; the person raises it and resumes.
    const started = await c.start(ID, 0.5, { pipeline: "narrated" });
    expect(started.ok && started.status.run.pipeline).toBe("narrated");
    await c.idle(ID);
    let status = (await c.status(ID))!;
    expect(status.run).toMatchObject({ state: "budget_exhausted", pipeline: "narrated" });
    expect(providers.calls).toEqual([{ claudeAvailable: true }]);
    expect(await modelCalls()).toBe(0);

    const raised = await c.setBudget(ID, 5);
    expect(raised.ok && raised.status.run).toMatchObject({ pipeline: "narrated", budget: { capUsd: 5 } });
    expect((await c.resume(ID)).ok).toBe(true);
    await c.idle(ID);
    status = (await c.status(ID))!;
    expect(status.run).toMatchObject({ state: "idle", pipeline: "narrated" });
    expect(providers.calls).toHaveLength(2);
    // Research, verification, the script and its chapters' review ran; the walking skeleton's outline did not.
    // With no narration budget, narration is reported as skipped and the video is silent (#348).
    expect(kinds(status)).toEqual(new Set(["research", "verify-claim", "script", "review-chapter", "narrate", "background", "realize", "layout", "check-scene", "render", "check-render"]));
    expect((await doc()).script?.chapters).toHaveLength(2);

    // Stop and Resume keep it too: the next pass reuses research and the script, and neither searches nor writes an outline.
    const stopped = await c.stop(ID);
    expect(stopped.ok && stopped.status.run).toMatchObject({ state: "stopped", pipeline: "narrated" });
    const calls = await modelCalls();
    expect((await c.resume(ID)).ok).toBe(true);
    await c.idle(ID);
    status = (await c.status(ID))!;
    expect(status.run).toMatchObject({ state: "idle", pipeline: "narrated" });
    expect(kinds(status).has("outline")).toBe(false);
    expect(status.report!.steps.filter((s) => s.kind === "research" || s.kind === "script").map((s) => s.outcome)).toEqual(["reused", "reused"]);
    expect(providers.calls).toHaveLength(2);
    expect(await modelCalls()).toBe(calls);
  });
});

describe("the narration budget through the controller (#348)", () => {
  const narratedPage = async (urls: string[]) => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true as const, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false }));
  const voiced = async () => ({ ...BRAND, narration: { engine: "elevenlabs" as const, voiceId: "voice-1" } });
  const narrating = (engine: StandInNarrationEngine) => () => ({
    installation: { elevenlabs: { configured: true }, local: { configured: false } },
    engine: () => engine,
    transcriber: { ready: async () => ({ ok: false as const, reason: "no check in this test" }), transcribe: async () => "" },
  });
  const narrated = (status: Awaited<ReturnType<AutopilotController["status"]>>) => status!.report!.steps.filter((s) => s.kind === "narrate").map((s) => s.outcome);
  const settled = async (c: AutopilotController) => {
    await c.idle(ID);
    await new Promise((r) => setTimeout(r, 50));
    await c.idle(ID);
    return (await c.status(ID))!;
  };

  beforeEach(async () => {
    await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
    providers.urls = [NARRATED_PAGE.url];
    await create("Explain why morning light helps you sleep");
  });

  it("narrates at once when the person sets a cap on a run that made the silent version", { timeout: 120_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    const c = controller({ retrieve: narratedPage, brand: voiced, narration: narrating(engine) });
    await c.start(ID, 5, { pipeline: "narrated" });
    const silent = await settled(c);
    expect(silent.run.state, silent.run.reason ?? "").toBe("idle");
    expect(engine.requests).toHaveLength(0);

    const set = await c.setNarrationBudget(ID, 100_000);
    expect(set.ok).toBe(true);
    const status = await settled(c);
    expect(status.run.state).toBe("idle");
    expect(engine.requests.length).toBeGreaterThan(0);
    expect(narrated(status).every((o) => o === "ran")).toBe(true);
    expect(status.run.budget.narrationCapCharacters).toBe(100_000);
  });

  it("acts on a cap set while a pass runs, with one more pass after it", { timeout: 120_000 }, async () => {
    const engine = new StandInNarrationEngine({ plan: "creator" });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const rendering = new Promise<void>((r) => (reached = r));
    const c = controller({
      retrieve: narratedPage,
      brand: voiced,
      narration: narrating(engine),
      checkRender: async () => {
        reached();
        await gate;
        return [];
      },
    });
    await c.start(ID, 5, { pipeline: "narrated" });
    // The pass made the silent version and is checking its render when the person sets the cap.
    await rendering;
    expect((await c.status(ID))!.run.state).toBe("running");
    expect((await c.setNarrationBudget(ID, 100_000)).ok).toBe(true);
    release();
    const status = await settled(c);
    expect(engine.requests.length).toBeGreaterThan(0);
    expect(narrated(status).every((o) => o === "ran")).toBe(true);
    expect(status.run.state).toBe("idle");
  });

  // A Resume pressed while the take is still out (through the API, or a panel that has not caught up) is the person's
  // Resume of the run as it was then, not of the failure that follows: only a Resume pressed after it sends the take again (#366).
  for (const trigger of ["cap", "edit", "resume"] as const) {
    it(`never sends a take whose outcome is unknown again on the pass a ${trigger} asked for, only on a Resume pressed after it failed`, { timeout: 120_000 }, async () => {
      let reached!: () => void;
      const out = new Promise<void>((r) => (reached = r));
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const engine = new (class extends StandInNarrationEngine {
        override async narrate(request: NarrationRequest): Promise<NarrationTake> {
          if (this.requests.length > 0) return super.narrate(request);
          this.requests.push(request);
          reached();
          await gate;
          throw new NarrationError("transient", "no_answer", "ElevenLabs did not answer this narration in time", 0, { possiblyCharged: true });
        }
      })({ plan: "creator" });
      const c = controller({ retrieve: narratedPage, brand: voiced, narration: narrating(engine) });
      await c.start(ID, 5, { pipeline: "narrated", narrationCapCharacters: 100_000 });
      await out;
      if (trigger === "cap") expect((await c.setNarrationBudget(ID, 200_000)).ok).toBe(true);
      else if (trigger === "resume") expect((await c.resume(ID)).ok).toBe(true);
      else c.notify(ID);
      await new Promise((r) => setTimeout(r, 50));
      release();
      const failed = await settled(c);
      expect(engine.requests).toHaveLength(1);
      expect(failed.run).toMatchObject({ state: "failed", reason: expect.stringContaining("may have been charged") });
      expect(failed.run.budget.narrationCapCharacters).toBe(trigger === "cap" ? 200_000 : 100_000);

      expect((await c.resume(ID)).ok).toBe(true);
      const resumed = await settled(c);
      expect(engine.requests.filter((r) => r.text === engine.requests[0].text)).toHaveLength(2);
      expect(resumed.run.state).toBe("idle");
    });
  }

  it("refuses a second Try once more while the first is out, and sends that request no more after a Stop and Resume (#366)", { timeout: 120_000 }, async () => {
    let reached!: () => void;
    const out = new Promise<void>((r) => (reached = r));
    // The first take fails after a charge; the second is out until the run is stopped, when it may have been charged.
    const engine = new (class extends StandInNarrationEngine {
      calls = 0;
      override async narrate(request: NarrationRequest): Promise<NarrationTake> {
        if (++this.calls > 2) return super.narrate(request);
        this.requests.push(request);
        if (this.calls === 1) throw new NarrationError("permanent", "audio_invalid", "the narration engine's audio could not be read", 37);
        reached();
        return new Promise<NarrationTake>((_, reject) => request.signal?.addEventListener("abort", () => reject(new NarrationError("cancelled", "cancelled", "the narration was stopped", 0, { possiblyCharged: true }))));
      }
    })({ plan: "creator" });
    const c = controller({ retrieve: narratedPage, brand: voiced, narration: narrating(engine) });
    await c.start(ID, 5, { pipeline: "narrated", narrationCapCharacters: 100_000 });
    const failed = await settled(c);
    expect(failed.run.state).toBe("failed");
    const sceneId = failed.report!.findings.find((f) => f.code === "narration_take_failed" && f.retryCharacters !== undefined)!.sceneId!;

    expect((await c.retryNarration(ID, sceneId)).ok).toBe(true);
    await out;
    // Pressed again while that request is out (another tab, or the API): refused, so it is never sent a third time.
    expect(await c.retryNarration(ID, sceneId)).toMatchObject({ ok: false, code: "nothing_to_retry" });
    expect((await c.stop(ID)).ok).toBe(true);
    expect((await settled(c)).run.state).toBe("stopped");
    expect(await c.retryNarration(ID, sceneId)).toMatchObject({ ok: false, code: "nothing_to_retry" });
    expect((await c.resume(ID)).ok).toBe(true);
    const resumed = await settled(c);
    expect(engine.requests).toHaveLength(2);
    expect(resumed.report!.findings.find((f) => f.code === "narration_take_failed")).toMatchObject({ sceneId });
    expect(resumed.report!.findings.find((f) => f.code === "narration_take_failed")!.retryCharacters).toBeUndefined();
  });
});

describe("decisions after a restore", () => {
  it("uses the outline it already bought after a restore to before it, without a second model call", { timeout: 60_000 }, async () => {
    await create();
    expect((await store.label(ID, "Start")).status).toBe("applied");
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    expect(await modelCalls()).toBe(1);
    const spent = (await c.status(ID))!.run.budget.spentUsd;
    const before = await current();
    expect((await store.restoreLabel(ID, "Start", { changeSetId: "cs-restore", at: new Date().toISOString() }, { expectedGeneration: before.generation })).status).toBe("applied");
    expect((await reconcile(c)).run.state).toBe("paused_for_history");

    await c.resume(ID);
    await c.idle(ID);
    const status = (await c.status(ID))!;
    expect(status.run.state).toBe("idle");
    expect(await modelCalls()).toBe(1);
    expect(status.run.budget.spentUsd).toBe(spent);
    expect(status.report!.steps.find((s) => s.kind === "outline")!.why).toContain("no new model call");
    expect((await doc()).storyboard!.scenes.map((s) => s.title)).toEqual(OUTLINE.scenes.map((s) => s.title));
  });

  it("pauses when a person restores a version between the service's commit and its label", { timeout: 60_000 }, async () => {
    await create();
    expect((await store.label(ID, "Start")).status).toBe("applied");
    const c = controller();
    const label = c.service.label.bind(c.service);
    let restored = false;
    c.service.label = (async (...args: Parameters<typeof label>) => {
      if (!restored) {
        restored = true;
        const now = await current();
        const r = await store.restoreLabel(ID, "Start", { changeSetId: "cs-restore", at: new Date().toISOString() }, { expectedGeneration: now.generation });
        expect(r.status).toBe("applied");
      }
      return label(...args);
    }) as typeof c.service.label;
    await c.start(ID);
    await c.idle(ID);
    const status = (await c.status(ID))!;
    expect(status.run.state).toBe("paused_for_history");
    // The person's restored state stands: no outline, and no label on it.
    const after = await current();
    expect(after.history.current.storyboard ?? null).toBeNull();
    expect(Object.keys(after.history.labels).filter((n) => n.startsWith("auto-"))).toEqual([]);
  });

  it("still pauses when the person names the version they restored before the pass reads it", { timeout: 60_000 }, async () => {
    await create();
    expect((await store.label(ID, "Start")).status).toBe("applied");
    const c = controller();
    const label = c.service.label.bind(c.service);
    let restored = false;
    c.service.label = (async (...args: Parameters<typeof label>) => {
      if (!restored) {
        restored = true;
        const now = await current();
        expect((await store.restoreLabel(ID, "Start", { changeSetId: "cs-restore", at: new Date().toISOString() }, { expectedGeneration: now.generation })).status).toBe("applied");
        // Naming a version changes no content, so it must not hide the restore.
        expect((await store.label(ID, "Back-to-start")).status).toBe("applied");
      }
      return label(...args);
    }) as typeof c.service.label;
    await c.start(ID);
    await c.idle(ID);
    expect((await c.status(ID))!.run.state).toBe("paused_for_history");
    expect((await current()).history.current.storyboard ?? null).toBeNull();
  });

  it("stays paused after a restore that an agent run then left unchanged, kept empty or discarded", { timeout: 60_000 }, async () => {
    await create();
    expect((await store.label(ID, "Start")).status).toBe("applied");
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    const now = await current();
    expect((await store.restoreLabel(ID, "Start", { changeSetId: "cs-restore", at: AT }, { expectedGeneration: now.generation })).status).toBe("applied");
    // An agent run that changed nothing, kept.
    expect((await store.beginRun(ID, { runId: "agent-empty" })).status).toBe("applied");
    expect((await store.endRun(ID, { runId: "agent-empty", decision: "keep", changeSetId: "keep-empty", at: AT })).status).toBe("applied");
    expect((await reconcile(c)).run.state).toBe("paused_for_history");
    // An agent run whose change was discarded.
    expect((await store.beginRun(ID, { runId: "agent-discarded" })).status).toBe("applied");
    const d = await doc();
    expect((await store.apply(ID, { id: "cs-agent-x", baseRevision: d.revision, at: AT, by: "agent", runId: "agent-discarded", summary: "Agent edit", ops: [{ op: "renameProduction", name: "Something else" }] })).status).toBe("applied");
    expect((await store.endRun(ID, { runId: "agent-discarded", decision: "discard", changeSetId: "discard-x", at: AT })).status).toBe("applied");
    expect((await reconcile(c)).run.state).toBe("paused_for_history");
    expect((await current()).history.current.storyboard ?? null).toBeNull();
    // A forward edit by the person lets it go on.
    await personEdit([{ op: "renameProduction", name: "Sleep better" }], "Rename");
    expect((await reconcile(c)).run.state).toBe("idle");
    expect((await doc()).storyboard).not.toBeNull();
  });

  it("goes on after more edits than the journal keeps, and records how far it checked", { timeout: 180_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    const checked = (await c.status(ID))!.run.historyCheckedThrough!;
    for (let i = 0; i < 80; i++) await personEdit([{ op: "renameProduction", name: `Sleep ${i}` }], `Rename ${i}`);
    // The journal no longer reaches back to the last check.
    const gap = await store.historySince(ID, checked);
    expect(gap).toMatchObject({ status: "ok", complete: false, latest: null });
    const lastEdit = (await current()).generation;
    const status = await reconcile(c);
    expect(status.run.state).toBe("idle");
    expect(status.run.historyCheckedThrough).toBeGreaterThanOrEqual(lastEdit);
  });

  it("keeps the pause through an agent run longer than the journal, once the run is discarded", { timeout: 180_000 }, async () => {
    await create();
    expect((await store.label(ID, "Start")).status).toBe("applied");
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    const now = await current();
    expect((await store.restoreLabel(ID, "Start", { changeSetId: "cs-restore", at: AT }, { expectedGeneration: now.generation })).status).toBe("applied");
    expect((await store.beginRun(ID, { runId: "agent-long" })).status).toBe("applied");
    // A pass during the agent run sees the restore and records it, then waits for the run to end.
    expect((await reconcile(c)).run.state).toBe("waiting");
    for (let i = 0; i < 70; i++) {
      const d = await doc();
      expect((await store.apply(ID, { id: `cs-agent-${i}`, baseRevision: d.revision, at: AT, by: "agent", runId: "agent-long", summary: "Agent edit", ops: [{ op: "renameProduction", name: `Agent ${i}` }] })).status).toBe("applied");
    }
    expect((await store.endRun(ID, { runId: "agent-long", decision: "discard", changeSetId: "discard-long", at: AT })).status).toBe("applied");
    const status = await reconcile(c);
    expect(status.run.state).toBe("paused_for_history");
    expect((await current()).history.current.storyboard ?? null).toBeNull();
    // Continue lets it go on.
    expect((await c.resume(ID)).ok).toBe(true);
    await c.idle(ID);
    expect((await c.status(ID))!.run.state).toBe("idle");
    expect((await doc()).storyboard).not.toBeNull();
  });

  it("still pauses for an unseen restore when it already holds an older one", { timeout: 180_000 }, async () => {
    await create();
    expect((await store.label(ID, "Start")).status).toBe("applied");
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    expect((await store.label(ID, "Produced")).status).toBe("applied");
    let d = await current();
    expect((await store.restoreLabel(ID, "Start", { changeSetId: "cs-r1", at: AT }, { expectedGeneration: d.generation })).status).toBe("applied");
    expect((await reconcile(c)).run.state).toBe("paused_for_history");
    // A second restore no pass sees before the journal has moved past it.
    d = await current();
    expect((await store.restoreLabel(ID, "Produced", { changeSetId: "cs-r2", at: AT }, { expectedGeneration: d.generation })).status).toBe("applied");
    const checked = (await c.status(ID))!.run.historyCheckedThrough!;
    for (let i = 0; i < 90; i++) expect((await store.label(ID, `named-${i}`)).status).toBe("applied");
    expect(await store.historySince(ID, checked)).toMatchObject({ status: "ok", complete: false, latest: null });
    const status = await reconcile(c);
    expect(status.run.state).toBe("paused_for_history");
    expect(status.report!.committedChangeSets).toBe(0);
  });

});

describe("decisions, history and evidence a pass must respect", () => {
  it("does not pause for a redo left from before Continue", { timeout: 60_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    // An edit automatic production does not depend on, so Continue has nothing to commit and the redo stays.
    await personEdit([{ op: "renameProduction", name: "Sleep, renamed" }], "Rename");
    expect((await reconcile(c)).report!.committedChangeSets).toBe(0);
    const d = await current();
    expect((await store.undo(ID, { changeSetId: "u1", at: AT }, { expectedGeneration: d.generation })).status).toBe("applied");
    expect((await reconcile(c)).run.state).toBe("paused_for_history");
    expect((await c.resume(ID)).ok).toBe(true);
    await c.idle(ID);
    expect((await c.status(ID))!.report!.committedChangeSets).toBe(0);
    expect((await current()).history.redo.length).toBeGreaterThan(0);
    expect((await store.label(ID, "named-later")).status).toBe("applied");
    expect((await reconcile(c)).run.state).toBe("idle");
  });

  it("honours Continue pressed while a pass is waiting to run", { timeout: 60_000 }, async () => {
    await create();
    expect((await store.label(ID, "Start")).status).toBe("applied");
    const c = controller({ debounceMs: 400 });
    await c.start(ID);
    await c.idle(ID);
    const d = await current();
    expect((await store.restoreLabel(ID, "Start", { changeSetId: "cs-restore", at: AT }, { expectedGeneration: d.generation })).status).toBe("applied");
    c.notify(ID, "history");
    await new Promise((r) => setTimeout(r, 30));
    await c.idle(ID);
    expect((await c.status(ID))!.run.state).toBe("paused_for_history");
    // A notice puts a pass in waiting; Continue lands before it runs.
    c.notify(ID);
    await new Promise((r) => setTimeout(r, 50));
    expect((await c.status(ID))!.active).toBe(true);
    expect((await c.resume(ID)).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    await c.idle(ID);
    expect((await c.status(ID))!.run.state).toBe("idle");
    expect((await doc()).storyboard).not.toBeNull();
  });

  it("runs a pass during a stream of edits closer together than the debounce", { timeout: 60_000 }, async () => {
    await create();
    const c = controller({ debounceMs: 300, maxWaitMs: 900 });
    await c.start(ID);
    await c.idle(ID);
    const before = (await c.status(ID))!.run.passes;
    const started = Date.now();
    let passedDuringStream = false;
    while (Date.now() - started < 3_000) {
      c.notify(ID);
      await new Promise((r) => setTimeout(r, 60));
      if ((await c.status(ID))!.run.passes > before) passedDuringStream = true;
    }
    expect(passedDuringStream).toBe(true);
    await c.idle(ID);
  });

  it("looks at once after a history command, without waiting out the debounce", { timeout: 60_000 }, async () => {
    await create();
    const c = controller({ debounceMs: 60_000, maxWaitMs: 120_000 });
    await c.start(ID);
    await c.idle(ID);
    const d = await current();
    expect((await store.undo(ID, { changeSetId: "u1", at: AT }, { expectedGeneration: d.generation })).status).toBe("applied");
    c.notify(ID, "history");
    await new Promise((r) => setTimeout(r, 30));
    await c.idle(ID);
    expect((await c.status(ID))!.run.state).toBe("paused_for_history");
  });

  it("pauses for an undo hidden by a journal gap even when the content changed since", { timeout: 180_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    const checked = (await c.status(ID))!.run.historyCheckedThrough!;
    // The person undoes the last automatic step; then a long agent run changes content and is kept, all before any pass looks.
    let d = await current();
    expect((await store.undo(ID, { changeSetId: "u-gap", at: AT }, { expectedGeneration: d.generation })).status).toBe("applied");
    expect((await store.beginRun(ID, { runId: "agent-gap" })).status).toBe("applied");
    for (let i = 0; i < 70; i++) {
      const p = await doc();
      expect((await store.apply(ID, { id: `cs-gap-${i}`, baseRevision: p.revision, at: AT, by: "agent", runId: "agent-gap", summary: "Agent edit", ops: [{ op: "renameProduction", name: `Agent ${i}` }] })).status).toBe("applied");
    }
    expect((await store.endRun(ID, { runId: "agent-gap", decision: "discard", changeSetId: "discard-gap", at: AT })).status).toBe("applied");
    d = await current();
    expect(d.history.redo.length).toBeGreaterThan(0);
    expect(await store.historySince(ID, checked)).toMatchObject({ status: "ok", complete: false, latest: null });
    const status = await reconcile(c);
    expect(status.run.state).toBe("paused_for_history");
    expect(status.report!.committedChangeSets).toBe(0);
  });

  it("lets a stream of edits postpone the pass, so it runs after the person pauses", { timeout: 60_000 }, async () => {
    await create();
    const c = controller({ debounceMs: 1_500, maxWaitMs: 60_000 });
    await c.start(ID);
    await c.idle(ID);
    const before = (await c.status(ID))!.run.passes;
    const first = Date.now();
    // Edits every 200 ms for a second: without the debounce a pass would start 1.5 s after the first one.
    let last = first;
    c.notify(ID);
    while (Date.now() - first < 1_000) {
      await new Promise((r) => setTimeout(r, 200));
      last = Date.now();
      c.notify(ID);
    }
    // Timers never fire early, so before the last edit's debounce ends no pass can have run;
    // a machine too loaded to look in time skips the check rather than failing it.
    await new Promise((r) => setTimeout(r, Math.max(0, first + 1_900 - Date.now())));
    const lookedAt = Date.now();
    const passes = (await c.status(ID))!.run.passes;
    if (lookedAt < last + 1_500) expect(passes).toBe(before);
    await new Promise((r) => setTimeout(r, 1_500));
    await c.idle(ID);
    expect((await c.status(ID))!.run.passes).toBe(before + 1);
  });

  it("labels a follow-up pass by what asked for it: a history command outranks an edit", { timeout: 60_000 }, async () => {
    await scenario("slow");
    await create();
    const c = controller();
    await c.start(ID);
    // The first pass is inside its model call.
    for (let i = 0; i < 200 && (await modelCalls()) === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(await modelCalls()).toBe(1);
    c.notify(ID, "history");
    await new Promise((r) => setTimeout(r, 100));
    c.notify(ID);
    await new Promise((r) => setTimeout(r, 100));
    await c.idle(ID);
    const status = (await c.status(ID))!;
    expect(status.run.passes).toBe(2);
    expect(status.report!.trigger).toBe("history");
  });

  it("pauses when the journal it keeps cannot show whether a version was restored", { timeout: 180_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    // Nothing but named versions, more than the journal keeps: no content changed across the whole kept window.
    const checked = (await c.status(ID))!.run.historyCheckedThrough!;
    for (let i = 0; i < 90; i++) expect((await store.label(ID, `named-${i}`)).status).toBe("applied");
    expect(await store.historySince(ID, checked)).toMatchObject({ status: "ok", complete: false, latest: null });
    const status = await reconcile(c);
    expect(status.run.state).toBe("paused_for_history");
    expect(status.run.reason).toMatch(/could not tell/);
  });

  it("pauses, and says why, when the production's history cannot be read", { timeout: 60_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    c.service.historySince = (async () => ({ status: "io_error", productionId: ID, message: "unreadable" })) as unknown as typeof c.service.historySince;
    await personEdit([{ op: "renameProduction", name: "Renamed" }], "Rename");
    const status = await reconcile(c);
    expect(status.run.state).toBe("paused_for_history");
    expect(status.run.reason).toMatch(/could not be read/);
  });

  it("counts an unknown outcome even when the server stops again while recovering it", { timeout: 60_000 }, async () => {
    await create();
    const first = controller();
    await first.start(ID);
    await first.idle(ID);
    const ledger = new Ledger(path.join(workdir, "video"), ID, "test");
    const attemptId = "att-00000000-0000-4000-8000-00000000beef";
    await ledger.writeAttempt({ attemptId, fingerprint: "e".repeat(64), role: "director.outline", model: "opus", effort: "medium", capUsd: 0.5, status: "reserved", costUsd: null, startedAt: AT, endedAt: null });
    // The server stops right after recovery marks the attempt uncertain: nothing is written after that.
    const write = Ledger.prototype.writeAttempt;
    const writeRun = Ledger.prototype.writeRun;
    let stopped = false;
    Ledger.prototype.writeAttempt = async function (this: InstanceType<typeof Ledger>, attempt: Parameters<typeof write>[0]) {
      if (stopped) throw new Error("the server stopped");
      await write.call(this, attempt);
      if (attempt.attemptId === attemptId && attempt.status === "uncertain") {
        stopped = true;
        throw new Error("the server stopped");
      }
    };
    Ledger.prototype.writeRun = async function (this: InstanceType<typeof Ledger>, run: Parameters<typeof writeRun>[0]) {
      if (stopped) throw new Error("the server stopped");
      return writeRun.call(this, run);
    };
    try {
      const crashed = controller();
      // A stopped server writes nothing more, so its own failure handling throws too.
      await crashed.resume(ID).catch(() => undefined);
      await crashed.idle(ID).catch(() => undefined);
    } finally {
      Ledger.prototype.writeAttempt = write;
      Ledger.prototype.writeRun = writeRun;
    }
    const restarted = controller();
    await restarted.resume(ID);
    await restarted.idle(ID);
    expect((await restarted.status(ID))!.run.budget.uncertainUsd).toBeGreaterThanOrEqual(0.5);
  });

  it("realizes a later scene the person changed in the same edit that lengthened an earlier one", { timeout: 60_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    const first = (await doc()).storyboard!.scenes[0];
    await personEdit([
      { op: "editScene", sceneId: "scene-1", patch: { durationTargetMs: { min: first.durationTargetMs.max + 2000, max: first.durationTargetMs.max + 2000 } } },
      { op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } },
    ], "Longer opening, new second title");
    const status = await reconcile(c);
    expect(status.run.state).toBe("idle");
    expect(ran(status)).toEqual(expect.arrayContaining(["realize:scene-1", "realize:scene-2", `render:${ID}`]));
    expect(ran(status)).not.toContain("realize:scene-3");
    expect((await doc()).storyboard!.scenes.map((s) => s.status)).toEqual(["realized", "realized", "realized"]);
  });
});

describe.skipIf(FFMPEG_MISSING)(`the ffprobe stand-in${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  it("reports exactly what ffprobe reports for the backgrounds this suite generates", async () => {
    const { probeFile } = await vi.importActual<typeof import("@/lib/video/media/facts")>("@/lib/video/media/facts");
    const { probePngStill } = await import("./helpers/probe-stand-in");
    const { writeBackground, backgroundInput } = await import("@/lib/video/autopilot/materialize");
    await create();
    const { file } = await writeBackground(path.join(workdir, "generated"), backgroundInput(await doc(), { primary: "#224466", secondary: "#113355" }));
    expect(await probePngStill(file)).toEqual(await probeFile(file));
  });
});


describe.skipIf(E2E_MISSING)(`a real 16:9 render${E2E_MISSING ? ` (skipped: ${E2E_MISSING})` : ""}`, () => {
  it("renders, probes the actual file and reaches review", { timeout: 300_000 }, async () => {
    const { symlink } = await import("node:fs/promises");
    const { createRenderPipeline } = await import("@/lib/video/render/pipeline");
    // The bundled fonts are read from the app's node_modules, relative to the working folder.
    const cwd = process.cwd();
    await symlink(path.join(cwd, "node_modules"), path.join(workdir, "node_modules"));
    process.chdir(workdir);
    try {
      renders.stop();
      await renders.idle();
      renders = new RenderJobs({ root: path.join(workdir, "video-renders"), pipeline: createRenderPipeline({ media }), backoff: () => 0 });
      await renders.start();
      await create();
      const c = controller({ checkRender: undefined });
      await c.start(ID);
      await c.idle(ID);
      const status = (await c.status(ID))!;
      expect(status.report!.findings.filter((f) => f.severity === "material")).toEqual([]);
      expect(status.run.state).toBe("idle");
      expect((await doc()).stage).toBe("review");
      expect(ran(status)).toEqual(expect.arrayContaining(["render:auto-1", "check-render:auto-1"]));
    } finally {
      process.chdir(cwd);
    }
  });
});
