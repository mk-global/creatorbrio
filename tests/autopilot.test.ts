import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";

// Automatic production (#283, under #278): the run controller against the real
// store, media registry and render jobs. The model is a subprocess standing in
// for the Claude CLI and the render pipeline is the test fake, so no network
// and no model are needed. Where FFmpeg is missing (CI, #142), ffprobe is
// stood in for on the generated PNG stills only (helpers/probe-stand-in.ts,
// pinned to real ffprobe below); the rendered-file probe is replaced here and
// exercised for real in the 16:9 render test.

let claudePath = "";
vi.mock("@/lib/claude-path", () => ({
  isClaudeAvailable: () => true,
  getClaudePath: () => claudePath,
}));

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

const { AutopilotController, planTimer } = await import("@/lib/video/autopilot/controller");
const { ProductionService } = await import("@/lib/video/autopilot/service");
const { DEFAULT_ROUTES } = await import("@/lib/video/autopilot/runtime");
const { Ledger } = await import("@/lib/video/autopilot/ledger");
const { fingerprint, sceneSlice, productionSlice, digest } = await import("@/lib/video/autopilot/fingerprint");
const { ProductionStore, generationFile } = await import("@/lib/video/production/store");
const { MediaRegistry } = await import("@/lib/video/media/registry");
const { RenderJobs } = await import("@/lib/video/render/jobs");
const { DEFAULT_CATALOG } = await import("@/lib/video/capabilities/catalog");
const { newAutopilotProduction } = await import("@/lib/video/production/new-production");
const { fakePipeline } = await import("./helpers/render-fixtures");
const { FFMPEG_MISSING } = await import("./helpers/media-fixtures");
const { chromiumPath } = await import("./helpers/native-pdf");
const E2E_MISSING = FFMPEG_MISSING ?? (chromiumPath() ? null : "Chromium is not installed for Puppeteer");
import type { AutopilotController as Controller } from "@/lib/video/autopilot/controller";
import type { Production } from "@/types/production";

const ID = "auto-1";
const AT = "2026-01-01T10:00:00.000Z";
const OUTLINE = {
  scenes: [
    { title: "Sleep better tonight", caption: "Three small habits that make evenings calmer." },
    { title: "Morning light", caption: "Get outside within an hour of waking." },
    { title: "Earlier coffee", caption: "Move the last cup before noon." },
  ],
};

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.FAKE_CLAUDE_DIR;
const n = (fs.existsSync(path.join(dir, "calls")) ? Number(fs.readFileSync(path.join(dir, "calls"), "utf8")) : 0) + 1;
fs.writeFileSync(path.join(dir, "calls"), String(n));
fs.writeFileSync(path.join(dir, "argv.json"), JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(path.join(dir, "env.json"), JSON.stringify(Object.keys(process.env).filter((k) => /^(ANTHROPIC_|CLAUDE_CODE_EFFORT|MAX_THINKING)/.test(k))));
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  fs.writeFileSync(path.join(dir, "stdin"), input);
  const scenario = fs.readFileSync(path.join(dir, "scenario"), "utf8");
  const output = JSON.parse(fs.readFileSync(path.join(dir, "output.json"), "utf8"));
  const result = (extra) => process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.04, num_turns: 1, ...extra }));
  if (scenario === "ok") result({ structured_output: output });
  else if (scenario === "hang") setInterval(() => {}, 1000);
  else if (scenario === "garbage") process.stdout.write("not json");
});
`;

let workdir: string;
let fakeDir: string;
let store: InstanceType<typeof ProductionStore>;
let media: InstanceType<typeof MediaRegistry>;
let renders: InstanceType<typeof RenderJobs>;
let pipeline: ReturnType<typeof fakePipeline>;
const controllers: Controller[] = [];

async function scenario(name: string) {
  await writeFile(path.join(fakeDir, "scenario"), name);
}
async function modelCalls(): Promise<number> {
  return Number(await readFile(path.join(fakeDir, "calls"), "utf-8").catch(() => "0"));
}

function controller(overrides: Partial<ConstructorParameters<typeof AutopilotController>[0]> = {}): Controller {
  const c = new AutopilotController({
    dataDir: workdir,
    store,
    media,
    renders,
    now: () => new Date().toISOString(),
    brand: async () => ({ name: "Synthetic Brand", colors: { primary: "#224466", secondary: "#113355" } }),
    routes: async () => ({ ok: true, routes: DEFAULT_ROUTES }),
    debounceMs: 10,
    pollMs: 10,
    checkRender: async () => [],
    ...overrides,
  });
  controllers.push(c);
  return c;
}

async function create(instruction = "Explain three habits for better sleep") {
  const result = await store.create(newAutopilotProduction({ id: ID, name: "Sleep", at: AT, format: "youtube", instruction }));
  expect(result.status).toBe("applied");
}

async function current() {
  const loaded = await store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state;
}

async function doc(): Promise<Production> {
  return (await current()).history.current;
}

/** Runs one pass through notify and returns its report. */
async function reconcile(c: Controller) {
  c.notify(ID);
  await new Promise((r) => setTimeout(r, 30));
  await c.idle(ID);
  return (await c.status(ID))!;
}

async function personEdit(ops: unknown[], summary = "Edit") {
  const d = await doc();
  const result = await store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: d.revision, at: new Date().toISOString(), by: "user", summary, ops });
  expect(result.status).toBe("applied");
}

function ran(status: Awaited<ReturnType<Controller["status"]>>) {
  return status!.report!.steps.filter((s) => s.outcome === "ran").map((s) => `${s.kind}:${s.unit}`).sort();
}

beforeEach(async () => {
  workdir = await mkdtemp(path.join(tmpdir(), "creatorbrio-autopilot-test-"));
  fakeDir = path.join(workdir, "fake-claude");
  await mkdir(fakeDir);
  claudePath = path.join(fakeDir, "claude.cjs");
  await writeFile(claudePath, FAKE_CLAUDE);
  await chmod(claudePath, 0o755);
  await writeFile(path.join(fakeDir, "output.json"), JSON.stringify(OUTLINE));
  await scenario("ok");
  process.env.FAKE_CLAUDE_DIR = fakeDir;
  media = new MediaRegistry({ dataDir: workdir });
  store = new ProductionStore({ root: path.join(workdir, "video"), ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG });
  pipeline = fakePipeline();
  renders = new RenderJobs({ root: path.join(workdir, "video-renders"), pipeline, backoff: () => 0 });
  await renders.start();
});

afterEach(async () => {
  for (const c of controllers.splice(0)) {
    await c.stop(ID).catch(() => undefined);
    await c.idle(ID);
  }
  renders.stop();
  await renders.idle();
  delete process.env.FAKE_CLAUDE_DIR;
  await rm(workdir, { recursive: true, force: true });
});

describe("one instruction", () => {
  it("produces a verified 16:9 title-card video with one model call, then a reconcile executes nothing", { timeout: 60_000 }, async () => {
    await create();
    const c = controller();
    const started = await c.start(ID);
    expect(started.ok).toBe(true);
    await c.idle(ID);

    const status = (await c.status(ID))!;
    expect(status.run.state).toBe("idle");
    expect(await modelCalls()).toBe(1);
    const argv = JSON.parse(await readFile(path.join(fakeDir, "argv.json"), "utf-8")) as string[];
    expect(argv).toEqual(expect.arrayContaining(["--model", "opus", "--effort", "medium"]));
    expect(JSON.parse(await readFile(path.join(fakeDir, "stdin"), "utf-8"))).toMatchObject({ instruction: "Explain three habits for better sleep", brand: "Synthetic Brand" });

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
    expect(pipeline.calls).toHaveLength(1);
    expect(pipeline.calls[0].request.profileId).toBe("youtube");
    // The background is generated media with an origin, and rights recorded separately.
    const bg = d.media.find((m) => m.label === "Brand background")!;
    const record = (await media.list()).find((m) => m.mediaId === bg.mediaId)!;
    expect(record.provenance.origin).toMatchObject({ kind: "generated", generator: "creatorbrio.brand-background", model: null });
    expect(record.provenance.rights.status).not.toBe("unknown");

    expect(status.run.budget.spentUsd).toBeCloseTo(0.04);
    expect(status.report!.costUsd).toBeCloseTo(0.04);
    // One undo step per commit section, and automatic labels the service owns.
    const state = await current();
    expect(Object.keys(state.history.labels).filter((l) => l.startsWith("auto-")).length).toBeGreaterThanOrEqual(3);
    expect(status.run.labels.length).toBeGreaterThanOrEqual(3);

    const again = await reconcile(c);
    expect(ran(again)).toEqual([]);
    expect(again.report!.committedChangeSets).toBe(0);
    expect(again.report!.steps.every((s) => s.outcome === "reused" || s.outcome === "skipped")).toBe(true);
    expect(await modelCalls()).toBe(1);
    expect(pipeline.calls).toHaveLength(1);
    expect((await current()).generation).toBe(state.generation);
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
    expect((await store.endRun(ID, { runId: "agent-run", decision: "keep", changeSetId: "keep-agent", at: AT })).status).toBe("applied");
    const status = await reconcile(c);
    expect(ran(status)).toEqual(["check-render:auto-1", "check-scene:scene-2", "realize:scene-2", "render:auto-1"]);
  });

  it("never regenerates a hand-edited realization, and names the scene when its inputs change after", { timeout: 60_000 }, async () => {
    const c = await produced();
    const before = await doc();
    const title = before.timeline.tracks.find((t) => t.id === "t-titles")!.clips.find((c) => c.id === "scene-1-title")!;
    await personEdit([{ op: "setGraphicParams", clipId: "scene-1-title", params: { ...(title as { capability: { params: object } }).capability.params, align: "top" } }]);
    expect((await doc()).storyboard!.scenes[0].realization!.diverged).toBe(true);

    const first = await reconcile(c);
    expect(first.report!.steps.find((s) => s.kind === "realize" && s.unit === "scene-1")!.outcome).toBe("skipped");
    expect(ran(first)).toEqual(["check-render:auto-1", "check-scene:scene-1", "render:auto-1"]);

    await personEdit([{ op: "editScene", sceneId: "scene-1", patch: { title: "A new opening" } }]);
    const second = await reconcile(c);
    expect(second.report!.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "hand_edit_kept", severity: "material", sceneId: "scene-1" })]));
    const after = await doc();
    const kept = after.timeline.tracks.find((t) => t.id === "t-titles")!.clips.find((c) => c.id === "scene-1-title")!;
    expect((kept as unknown as { capability: { params: { align: string; title: string } } }).capability.params).toMatchObject({ align: "top", title: "Sleep better tonight" });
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

    // Undo the reconcile, then the hand edit, then redo the hand edit.
    expect((await store.undo(ID, { changeSetId: "u1", at: AT })).status).toBe("applied");
    const afterUndo1 = await doc();
    expect(afterUndo1.storyboard!.scenes[1].title).toBe("Hand edit");
    expect(afterUndo1.storyboard!.scenes[1].status).toBe("proposed");
    expect((await reconcile(c)).run.state).toBe("paused_for_history");
    expect(productionSlice(await doc())).toEqual(productionSlice(afterUndo1));

    expect((await store.undo(ID, { changeSetId: "u2", at: AT })).status).toBe("applied");
    expect(productionSlice(await doc())).toEqual(productionSlice(produced));
    expect((await reconcile(c)).report!.committedChangeSets).toBe(0);

    expect((await store.redo(ID, { changeSetId: "r1", at: AT })).status).toBe("applied");
    expect(productionSlice(await doc())).toEqual(productionSlice(afterUndo1));
    const paused = await reconcile(c);
    expect(paused.run.state).toBe("paused_for_history");
    expect(paused.report!.committedChangeSets).toBe(0);
    expect(productionSlice(await doc())).toEqual(productionSlice(afterUndo1));

    // Continue: the person's choice, and the run realizes the edit again.
    expect((await c.resume(ID)).ok).toBe(true);
    await c.idle(ID);
    const resumed = await doc();
    expect(resumed.storyboard!.scenes[1].status).toBe("realized");
    expect((await c.status(ID))!.run.state).toBe("idle");
  });
});

describe("recovery and spend", () => {
  it("does not call the model again when it crashed after the call and before the commit", { timeout: 60_000 }, async () => {
    await create();
    const crashing = controller();
    const apply = ProductionService.prototype.apply;
    const spy = vi.spyOn(ProductionService.prototype, "apply").mockImplementationOnce(async () => {
      throw new Error("simulated crash");
    });
    await crashing.start(ID);
    await crashing.idle(ID);
    spy.mockRestore();
    expect(ProductionService.prototype.apply).toBe(apply);
    expect((await crashing.status(ID))!.run.state).toBe("failed");
    expect(await modelCalls()).toBe(1);

    // A new controller is a restarted server: Resume commits the stored proposal.
    const restarted = controller();
    expect((await restarted.resume(ID)).ok).toBe(true);
    await restarted.idle(ID);
    const status = (await restarted.status(ID))!;
    expect(status.run.state).toBe("idle");
    expect(await modelCalls()).toBe(1);
    expect(status.run.budget.spentUsd).toBeCloseTo(0.04);
    expect((await doc()).storyboard!.scenes).toHaveLength(3);
  });

  it("charges an unknown outcome its whole reservation and keeps a service run a stopped process left open", { timeout: 60_000 }, async () => {
    await create();
    const first = controller();
    await first.start(ID);
    await first.idle(ID);
    // A process that stopped mid-commit: an open service run owned by a dead process, and an attempt with no outcome.
    const other = new ProductionStore({ root: path.join(workdir, "video"), ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG });
    const runId = `svc-00000000-0000-4000-8000-000000000001`;
    const begun = await other.beginRun(ID, { runId });
    expect(begun.status).toBe("applied");
    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf-8" });
    const file = path.join(workdir, "video", ID, "journal", generationFile((begun as { generation: number }).generation));
    const record = JSON.parse(await readFile(file, "utf-8"));
    record.run.owner = { instance: "gone", pid: Number(dead.stdout), host: hostname() };
    await writeFile(file, JSON.stringify(record));
    const ledger = new Ledger(path.join(workdir, "video"), ID, "test");
    await ledger.writeAttempt({ attemptId: "att-00000000-0000-4000-8000-00000000abcd", fingerprint: "f".repeat(64), role: "director.outline", model: "opus", effort: "medium", capUsd: 0.5, status: "reserved", costUsd: null, startedAt: AT, endedAt: null });
    expect((await first.status(ID))!.run.state).toBe("idle");

    const restarted = controller();
    expect((await restarted.resume(ID)).ok).toBe(true);
    await restarted.idle(ID);
    const status = (await restarted.status(ID))!;
    expect(status.run.state).toBe("idle");
    expect(status.run.budget.uncertainUsd).toBeCloseTo(0.5);
    expect((await current()).run).toBeNull();
    expect((await ledger.listAttempts()).find((a) => a.attemptId === "att-00000000-0000-4000-8000-00000000abcd")!.status).toBe("uncertain");
  });

  it("reads a run the server stopped during as interrupted, and resumes only when asked", { timeout: 60_000 }, async () => {
    await create();
    const ledger = new Ledger(path.join(workdir, "video"), ID, "test");
    const run = ledger.newRun(2, AT);
    await ledger.writeRun({ ...run, state: "running" });
    const c = controller();
    expect((await c.status(ID))!.run.state).toBe("interrupted");
    c.notify(ID);
    await new Promise((r) => setTimeout(r, 40));
    await c.idle(ID);
    expect(await modelCalls()).toBe(0);
    expect((await c.resume(ID)).ok).toBe(true);
    await c.idle(ID);
    expect((await c.status(ID))!.run.state).toBe("idle");
  });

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

  it("starts a call only when the budget covers its whole per-call cap", { timeout: 60_000 }, async () => {
    // The CLI checks its cap between turns and an outline is one turn, so a
    // smaller cap would not bound it: below the role's cap, nothing is bought.
    await create();
    const c = controller();
    await c.start(ID, 0.3);
    await c.idle(ID);
    expect(await modelCalls()).toBe(0);
    const stopped = (await c.status(ID))!;
    expect(stopped.run.state).toBe("budget_exhausted");
    expect(stopped.run.reason).toContain("$0.50");
    expect(stopped.run.budget.spentUsd).toBe(0);

    await c.setBudget(ID, 0.5);
    await c.resume(ID);
    await c.idle(ID);
    expect(await modelCalls()).toBe(1);
    const argv = JSON.parse(await readFile(path.join(fakeDir, "argv.json"), "utf-8")) as string[];
    expect(argv[argv.indexOf("--max-budget-usd") + 1]).toBe("0.5");
  });

  it("stops a model call in flight and records the attempt as cancelled", { timeout: 60_000 }, async () => {
    await create();
    await scenario("hang");
    const c = controller();
    await c.start(ID);
    for (let i = 0; i < 200 && (await modelCalls()) === 0; i++) await new Promise((r) => setTimeout(r, 25));
    const stopped = await c.stop(ID);
    expect(stopped.ok).toBe(true);
    const status = (await c.status(ID))!;
    expect(status.run.state).toBe("stopped");
    expect((await doc()).storyboard).toBeNull();
    const attempts = await new Ledger(path.join(workdir, "video"), ID, "test").listAttempts();
    expect(attempts.map((a) => a.status)).toEqual(["cancelled"]);
  });

  it("stops a run at once, even while its pass is still setting up", { timeout: 30_000 }, async () => {
    await create();
    await scenario("hang");
    let entered!: () => void;
    const inSetup = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const c = controller({
      brand: async () => {
        entered();
        await gate;
        return { name: "Synthetic Brand", colors: null };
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
    expect(await modelCalls()).toBe(0);
  });

  it("reports a rendered file FFmpeg cannot read as a finding, and the run stays consistent", { timeout: 60_000 }, async () => {
    const { checkRender } = await import("@/lib/video/autopilot/checks");
    const { writeFile: write } = await import("node:fs/promises");
    const bogus = path.join(workdir, "bogus.mp4");
    await write(bogus, "not a video");
    const findings = await checkRender({ state: "succeeded", verificationOk: true, videoPath: bogus, canvas: { width: 1920, height: 1080, fps: 30 }, durationFrames: 90, sceneFrames: [{ sceneId: "scene-1", frame: 45 }] });
    expect(findings.map((f) => f.code)).toEqual([FFMPEG_MISSING ? "tools_missing" : "unreadable_video"]);
    await create();
    const c = controller({ checkRender: undefined });
    await c.start(ID);
    await c.idle(ID);
    const status = (await c.status(ID))!;
    expect(status.run.state).toBe("idle");
    expect((await doc()).stage).toBe("assembly");
    expect(status.report!.findings.some((f) => f.code === "unreadable_video" || f.code === "tools_missing")).toBe(true);
  });

  it("does not retry an unusable answer without limit", { timeout: 60_000 }, async () => {
    await create();
    await scenario("garbage");
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    for (let i = 0; i < 4; i++) {
      await c.resume(ID);
      await c.idle(ID);
    }
    const status = (await c.status(ID))!;
    expect(status.run.state).toBe("failed");
    expect(await modelCalls()).toBe(3);
    expect(status.run.budget.uncertainUsd).toBeCloseTo(1.5);
  });
});

describe("decisions, history and evidence a pass must respect", () => {
  it("shows a just-started or resumed run as running, not interrupted", { timeout: 60_000 }, async () => {
    await create();
    const c = controller();
    const started = await c.start(ID);
    expect(started.ok && started.status.run.state).toBe("running");
    expect(started.ok && started.status.active).toBe(true);
    await c.idle(ID);
  });

  it("leaves a scene the person marked final or locked as it is, and keeps working on the others", { timeout: 60_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    await personEdit([{ op: "setSceneStatus", sceneId: "scene-1", status: "final" }], "Mark final");
    const settled = await current();
    let status = await reconcile(c);
    expect(status.run.state).toBe("idle");
    // The new status is checked; nothing is made or committed.
    expect(ran(status)).toEqual(["check-scene:scene-1"]);
    expect(status.report!.steps.find((s) => s.kind === "realize" && s.unit === "scene-1")!.outcome).toBe("skipped");
    expect((await current()).generation).toBe(settled.generation);
    status = await reconcile(c);
    expect(ran(status)).toEqual([]);
    expect((await current()).generation).toBe(settled.generation);

    await personEdit([{ op: "setSceneStatus", sceneId: "scene-1", status: "locked" }], "Lock");
    await personEdit([{ op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } }], "Retitle");
    status = await reconcile(c);
    expect(status.run.state).not.toBe("failed");
    expect(ran(status)).toContain("realize:scene-2");
    expect(ran(status)).not.toContain("realize:scene-1");
    expect((await doc()).storyboard!.scenes[0].status).toBe("locked");
  });

  it("leaves a scene whose clips the person took over as it is, and says so", { timeout: 60_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    // The person keeps scene 2's clips but drops its realization: the clips are now theirs.
    await personEdit([
      { op: "setSceneStatus", sceneId: "scene-2", status: "changes_requested" },
      { op: "setSceneStatus", sceneId: "scene-2", status: "proposed" },
      { op: "setSceneRealization", sceneId: "scene-2", realization: null },
    ], "Take over scene 2");
    const before = (await doc()).timeline;
    await personEdit([{ op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } }], "Retitle");
    const status = await reconcile(c);
    expect(status.run.state).not.toBe("failed");
    expect(ran(status)).not.toContain("realize:scene-2");
    expect(status.report!.findings.map((f) => `${f.code}:${f.sceneId}`)).toContain("hand_made_kept:scene-2");
    const owned = (t: Production["timeline"]) => t.tracks.flatMap((k) => k.clips.filter((x) => x.sceneId === "scene-2").map((x) => x.id)).sort();
    expect(owned((await doc()).timeline)).toEqual(owned(before));
  });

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
    // A pass during the agent run sees the restore and records it.
    expect((await reconcile(c)).run.state).toBe("idle");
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
    const started = Date.now();
    // Edits every 200 ms for a second: without the debounce a pass would start 1.5 s after the first one.
    while (Date.now() - started < 1_000) {
      c.notify(ID);
      await new Promise((r) => setTimeout(r, 200));
    }
    // Timers never fire early, so nothing can have run before the last edit's debounce.
    await new Promise((r) => setTimeout(r, Math.max(0, started + 2_000 - Date.now())));
    expect((await c.status(ID))!.run.passes).toBe(before);
    await new Promise((r) => setTimeout(r, 1_500));
    await c.idle(ID);
    expect((await c.status(ID))!.run.passes).toBe(before + 1);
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

  it("runs a render check again when the environment kept it from running", { timeout: 60_000 }, async () => {
    await create();
    let missing = true;
    const c = controller({ checkRender: async () => (missing ? [{ code: "tools_missing", severity: "material" as const, message: "FFmpeg is not installed" }] : []) });
    await c.start(ID);
    await c.idle(ID);
    expect((await doc()).stage).toBe("assembly");
    missing = false;
    const status = await reconcile(c);
    expect(ran(status)).toEqual([`check-render:${ID}`]);
    expect((await doc()).stage).toBe("review");
  });

  it("keeps a later scene's review evidence when an earlier scene grows and moves it", { timeout: 60_000 }, async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    const first = (await doc()).storyboard!.scenes[0];
    await personEdit([{ op: "editScene", sceneId: "scene-1", patch: { durationTargetMs: { min: first.durationTargetMs.max + 2000, max: first.durationTargetMs.max + 2000 } } }], "Longer opening");
    const status = await reconcile(c);
    const checks = status.report!.steps.filter((s) => s.kind === "check-scene");
    expect(status.run.state).toBe("idle");
    expect(checks.find((s) => s.unit === "scene-1")!.outcome).toBe("ran");
    expect(checks.filter((s) => s.unit !== "scene-1").map((s) => s.outcome)).toEqual(["reused", "reused"]);
    // Scenes still follow one another, and the video was made again from the longer plan.
    expect(ran(status)).toEqual(expect.arrayContaining(["realize:scene-1", `render:${ID}`]));
    expect(ran(status)).not.toContain("realize:scene-2");
    expect(status.report!.steps.find((s) => s.kind === "layout")?.outcome ?? "reused").not.toBe("ran");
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

describe("authority", () => {
  it("gives production-service exactly its own members, and none of the store's history commands", () => {
    const members = Object.getOwnPropertyNames(ProductionService.prototype).filter((m) => m !== "constructor").sort();
    expect(members).toEqual(["apply", "beginRun", "cancelRender", "generatedDir", "historySince", "keepInterruptedRun", "keepRun", "label", "load", "newRunId", "preview", "readRender", "registerGenerated", "removeOwnLabels", "renderFile", "requestRender", "storeRoot"]);
    for (const forbidden of ["undo", "redo", "restoreLabel", "recover", "removeLabels", "endRun", "resolveInterruptedRun", "create"]) expect(members).not.toContain(forbidden);
    // Nor through a field at runtime: the store it holds is a true private field.
    const svc = new ProductionService(store, media, renders);
    expect(Object.keys(svc)).toEqual([]);
    expect((svc as unknown as Record<string, unknown>).store).toBeUndefined();
    // Nor through the controller: it holds no reference to the store.
    const c = controller();
    for (const value of Object.values(c as unknown as Record<string, unknown>)) expect(value).not.toBe(store);
  });

  it("keeps an interrupted service run only once its owner is gone, and only its own", async () => {
    await create();
    const c = controller();
    const runId = c.service.newRunId();
    const loaded = await c.service.load(ID);
    expect(loaded.status).toBe("ok");
    const begun = await c.service.beginRun(ID, runId, null, (loaded as { state: { generation: number } }).state.generation);
    expect(begun.status).toBe("applied");
    // This process owns the open run, so it is alive.
    expect(await c.service.keepInterruptedRun(ID, runId)).toEqual({ status: "owner_alive" });
    expect(() => c.service.apply(ID, { runId: "agent-run", changeSetId: "cs-x", baseRevision: 1, summary: "x", ops: [] })).toThrow();
    expect(() => c.service.keepRun(ID, "agent-run")).toThrow();
    expect((await c.service.keepRun(ID, runId)).status).toBe("applied");
  });

  it("refuses a run id the service did not issue, and labels it does not own", async () => {
    await create();
    const c = controller();
    expect(() => c.service.beginRun(ID, "agent-run", null, 0)).toThrow();
    expect(() => c.service.label(ID, "Final cut", 0)).toThrow();
    expect(() => c.service.removeOwnLabels(ID, ["auto-review-1"], [], 0)).toThrow();
  });

  it("puts no route under the API that can reach production-service commits", async () => {
    const sources: string[] = [];
    for (const dir of ["src/lib/video/production/api", "src/app/api/video"]) {
      for (const entry of await readdir(path.resolve(__dirname, "..", dir), { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && /\.tsx?$/.test(entry.name)) sources.push(await readFile(path.join(entry.parentPath, entry.name), "utf-8"));
      }
    }
    expect(sources.some((s) => /service\.(apply|beginRun|keepRun|keepInterruptedRun|removeOwnLabels)\(/.test(s))).toBe(false);
  });
});

describe("fingerprints", () => {
  it("ignore server stamps and keep substantive content, rights and usage intent", async () => {
    await create();
    const c = controller();
    await c.start(ID);
    await c.idle(ID);
    const d = await doc();
    const scene = d.storyboard!.scenes[0];
    const stamped = { ...scene, provenance: { by: "user" as const, changeSetId: "other", at: "2030-01-01T00:00:00.000Z" }, advance: undefined, realization: { ...scene.realization!, materializedAtRevision: 999, diverged: true } };
    expect(digest(sceneSlice(stamped as typeof scene))).toBe(digest(sceneSlice(scene)));
    expect(digest(sceneSlice({ ...scene, title: "Different" }))).not.toBe(digest(sceneSlice(scene)));
    expect(digest(productionSlice({ ...d, revision: 1234, updatedAt: "2030-01-01T00:00:00.000Z" }))).toBe(digest(productionSlice(d)));
    expect(digest(productionSlice({ ...d, usageIntent: "personal" as Production["usageIntent"] }))).not.toBe(digest(productionSlice(d)));
    // A field named like a stamp outside a stamp's path still counts.
    expect(fingerprint({ kind: "k", unit: "u", inputs: { a: { updatedAt: 1 } } }).fingerprint).not.toBe(fingerprint({ kind: "k", unit: "u", inputs: { a: { updatedAt: 2 } } }).fingerprint);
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
