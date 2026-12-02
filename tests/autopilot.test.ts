import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";

// Automatic production (#283, under #278): the run controller against the real
// store, media registry and render jobs, on the shared setup
// (helpers/autopilot-fixtures.ts). The model is a subprocess standing in for
// the Claude CLI and the render pipeline is the test fake, so no network and
// no model are needed. Where FFmpeg is missing (CI, #142), ffprobe is stood in
// for on the generated PNG stills only (helpers/probe-stand-in.ts).

const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { AutopilotController, planTimer } from "@/lib/video/autopilot/controller";
import { DEFAULT_ROUTES } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { productionSlice } from "@/lib/video/autopilot/fingerprint";
import type { Production } from "@/types/production";
import { AT, BRAND, OUTLINE, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

let ws: AutopilotWorkspace;
const controllers: AutopilotController[] = [];
// The workspace's parts under short names.
let store: AutopilotWorkspace["store"];
let fakeDir: string;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  ({ store, fakeDir } = ws);
});

const create = (instruction?: string) => ws.create(instruction);
const modelCalls = () => ws.modelCalls();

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
  await ws.dispose();
});

function controller(overrides: Partial<ConstructorParameters<typeof AutopilotController>[0]> = {}): AutopilotController {
  const c = new AutopilotController({
    dataDir: ws.workdir,
    store: ws.store,
    media: ws.media,
    renders: ws.renders,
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
