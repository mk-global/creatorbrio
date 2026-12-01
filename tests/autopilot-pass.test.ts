import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";

// One reconcile pass (#297, #298, #299, #300, under #283 and #278), driven directly
// against the real store, media registry and render jobs, with the render
// pipeline faked and the model a subprocess standing in for the Claude CLI, so
// no network and no model are needed. Where FFmpeg is missing (CI, #142),
// ffprobe is stood in for on the generated PNG stills only. Each test asserts
// only what the step it is about does, so the tests stay true as later parts
// add the pass's other steps.

const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({
  isClaudeAvailable: () => true,
  getClaudePath: () => cli.path,
}));

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { Pass } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { BACKGROUND_LABEL, backgroundMediaId } from "@/lib/video/autopilot/materialize";
import type { StepRecord } from "@/lib/video/autopilot/types";
import { ProductionStore, generationFile } from "@/lib/video/production/store";
import { MediaRegistry } from "@/lib/video/media/registry";
import { RenderJobs } from "@/lib/video/render/jobs";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { fakePipeline, untilAborted } from "./helpers/render-fixtures";
import { RenderFailure } from "@/lib/video/render/execute-types";
import type { RenderPipelineInput } from "@/lib/video/render/render-record";
import type { Finding } from "@/lib/video/autopilot/types";

const ID = "auto-1";
const AT = "2026-01-01T10:00:00.000Z";
const OUTLINE = {
  scenes: [
    { title: "Sleep better tonight", caption: "Three small habits that make evenings calmer." },
    { title: "Morning light", caption: "Get outside within an hour of waking." },
    { title: "Earlier coffee", caption: "Move the last cup before noon." },
  ],
};
const BRAND = { name: "Synthetic Brand", colors: { primary: "#224466", secondary: "#113355" } };

/** Answers like the Claude CLI: "ok" with the outline, "hang" until stopped, "garbage" that is not JSON. */
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.FAKE_CLAUDE_DIR;
const n = (fs.existsSync(path.join(dir, "calls")) ? Number(fs.readFileSync(path.join(dir, "calls"), "utf8")) : 0) + 1;
fs.writeFileSync(path.join(dir, "calls"), String(n));
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  const scenario = fs.readFileSync(path.join(dir, "scenario"), "utf8");
  const output = JSON.parse(fs.readFileSync(path.join(dir, "output.json"), "utf8"));
  if (scenario === "ok") process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.04, num_turns: 1, structured_output: output }));
  else if (scenario === "hang") setInterval(() => {}, 1000);
  else if (scenario === "garbage") process.stdout.write("not json");
});
`;

let workdir: string;
let fakeDir: string;
/** What each render does before the fake pipeline writes its files; counted in `renderCalls`. */
let renderStep: ((input: RenderPipelineInput) => Promise<void>) | undefined;
let renderCalls = 0;
let store: ProductionStore;
let media: MediaRegistry;
let renders: RenderJobs;
let service: ProductionService;

beforeEach(async () => {
  workdir = await mkdtemp(path.join(tmpdir(), "creatorbrio-autopilot-pass-test-"));
  fakeDir = path.join(workdir, "fake-claude");
  await mkdir(fakeDir);
  cli.path = path.join(fakeDir, "claude.cjs");
  await writeFile(cli.path, FAKE_CLAUDE);
  await chmod(cli.path, 0o755);
  await writeFile(path.join(fakeDir, "output.json"), JSON.stringify(OUTLINE));
  await scenario("ok");
  process.env.FAKE_CLAUDE_DIR = fakeDir;
  media = new MediaRegistry({ dataDir: workdir });
  store = new ProductionStore({ root: path.join(workdir, "video"), ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG });
  renderStep = undefined;
  renderCalls = 0;
  const pipeline = fakePipeline(async (input) => {
    renderCalls += 1;
    await renderStep?.(input);
  });
  renders = new RenderJobs({ root: path.join(workdir, "video-renders"), pipeline, backoff: () => 0 });
  await renders.start();
  service = new ProductionService(store, media, renders);
  expect((await store.create(newAutopilotProduction({ id: ID, name: "Sleep", at: AT, format: "youtube", instruction: "Explain three habits for better sleep" }))).status).toBe("applied");
});

afterEach(async () => {
  renders.stop();
  await renders.idle();
  delete process.env.FAKE_CLAUDE_DIR;
  await rm(workdir, { recursive: true, force: true });
});

function ledger(): Ledger {
  return new Ledger(path.join(workdir, "video"), ID, "test");
}

async function scenario(name: "ok" | "hang" | "garbage") {
  await writeFile(path.join(fakeDir, "scenario"), name);
}

async function modelCalls(): Promise<number> {
  return Number(await readFile(path.join(fakeDir, "calls"), "utf-8").catch(() => "0"));
}

/** Runs one pass on the run record the ledger holds (a new one, with a $2 budget, the first time). */
async function pass({ signal = new AbortController().signal, brand = BRAND, checkRender = async (): Promise<Finding[]> => [] }: { signal?: AbortSignal; brand?: typeof BRAND; checkRender?: () => Promise<Finding[]> } = {}) {
  const l = ledger();
  const run = (await l.readRun()) ?? l.newRun(2, AT);
  const deps = { service, ledger: l, runtime: new ModelRuntime(DEFAULT_ROUTES), brand, signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10, checkRender };
  return new Pass(deps, run, ID, "test").execute();
}

/** A person's change to the production, as the Studio would commit it. */
async function personChange(ops: unknown[], summary = "Edit") {
  const doc = (await current()).history.current;
  const result = await store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: doc.revision, at: AT, by: "user", summary, ops: ops as never });
  expect(result.status).toBe("applied");
}

/** The units of the given kind that a pass ran, in order. */
function ranUnits(report: Awaited<ReturnType<typeof pass>>["report"], kind: string): string[] {
  return report.steps.filter((s) => s.kind === kind && s.outcome === "ran").map((s) => s.unit);
}

/** A title card's parameters. */
async function titleParams(clipId: string) {
  const clip = (await current()).history.current.timeline.tracks.find((t) => t.id === "t-titles")!.clips.find((c) => c.id === clipId)!;
  return (clip as unknown as { capability: { params: Record<string, unknown> } }).capability.params;
}

/** What the last pass's report says of a step. */
function stepOf(report: Awaited<ReturnType<typeof pass>>["report"], kind: string) {
  return report.steps.find((s) => s.kind === kind);
}

async function current() {
  const loaded = await store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state;
}

async function personEdit(name: string, id = `cs-${Math.random().toString(36).slice(2)}`) {
  const doc = (await current()).history.current;
  expect((await store.apply(ID, { id, baseRevision: doc.revision, at: AT, by: "user", summary: "Rename", ops: [{ op: "renameProduction", name }] })).status).toBe("applied");
}

/** Opens a service run from another store, as a process that stopped mid-commit left it, owned by `owner`. */
async function leftOpen(owner: { instance: string; pid: number; host: string }) {
  const other = new ProductionStore({ root: path.join(workdir, "video"), ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG });
  const begun = await other.beginRun(ID, { runId: "svc-00000000-0000-4000-8000-000000000001" });
  expect(begun.status).toBe("applied");
  const file = path.join(workdir, "video", ID, "journal", generationFile((begun as { generation: number }).generation));
  const record = JSON.parse(await readFile(file, "utf-8"));
  record.run.owner = owner;
  await writeFile(file, JSON.stringify(record));
}

function step(fingerprint: string, fields: Partial<StepRecord>): StepRecord {
  return { kind: "outline", unit: ID, fingerprint, status: "committing", inputs: {}, outputs: {}, changeSetId: null, findings: [], proposal: null, costUsd: null, model: null, failure: null, at: AT, ...fields };
}

describe("recovering what a stopped server left", () => {
  it("charges a model call left without an outcome its whole reservation, once", async () => {
    const attemptId = "att-00000000-0000-4000-8000-00000000abcd";
    await ledger().writeAttempt({ attemptId, fingerprint: "f".repeat(64), role: "director.outline", model: "opus", effort: "medium", capUsd: 0.5, status: "reserved", costUsd: null, startedAt: AT, endedAt: null });
    const first = await pass();
    expect(first.run.state).toBe("idle");
    expect(first.run.budget.uncertainUsd).toBeCloseTo(0.5);
    expect((await ledger().listAttempts()).find((a) => a.attemptId === attemptId)).toMatchObject({ status: "uncertain" });
    expect((await pass()).run.budget.uncertainUsd).toBeCloseTo(0.5);
    expect((await ledger().latestReport())!.pass).toBe(2);
  });

  it("keeps a service run whose owner process is gone", async () => {
    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf-8" });
    await leftOpen({ instance: "gone", pid: Number(dead.stdout), host: hostname() });
    expect((await current()).run).not.toBeNull();
    const { run } = await pass();
    expect(run.state).toBe("idle");
    expect((await current()).run).toBeNull();
  });

  it("refuses to go on while another process may still own the service run", async () => {
    await leftOpen({ instance: "elsewhere", pid: process.pid, host: "another-host.invalid" });
    const { run } = await pass();
    expect(run).toMatchObject({ state: "failed", reason: "another CreatorBrio process is still running this production" });
    expect((await current()).run).not.toBeNull();
  });

  it("settles steps that were committing against the change sets the store holds", async () => {
    await personEdit("Renamed", "cs-held");
    const l = ledger();
    await l.writeStep(step("a".repeat(64), { changeSetId: "cs-held" }));
    await l.writeStep(step("b".repeat(64), { changeSetId: "cs-lost" }));
    await l.writeStep(step("c".repeat(64), { changeSetId: "cs-lost-but-bought", proposal: { scenes: [] } }));
    await pass();
    const steps = new Map((await l.listSteps()).map((r) => [r.fingerprint[0], r]));
    expect(steps.get("a")).toMatchObject({ status: "succeeded" });
    expect(steps.get("b")).toMatchObject({ status: "failed", failure: "not committed before the server stopped" });
    // The model's answer was bought and stored: left to be committed, never bought again.
    expect(steps.get("c")).toMatchObject({ status: "committing" });
  });
});

describe("the person's history", () => {
  it("pauses after an undo until the person changes the production again", async () => {
    await personEdit("First");
    expect((await pass()).run.state).toBe("idle");
    expect((await store.undo(ID, { changeSetId: "u1", at: AT })).status).toBe("applied");
    const paused = await pass();
    expect(paused.run.state).toBe("paused_for_history");
    expect(paused.run.historyHold).not.toBeNull();
    // Nothing the pass does releases the hold; it stays paused.
    expect((await pass()).run.state).toBe("paused_for_history");
    await personEdit("Second");
    const resumed = await pass();
    expect(resumed.run.state).toBe("idle");
    expect(resumed.run.historyHold).toBeNull();
  });

  it("pauses, and says why, when the history cannot be read", async () => {
    await personEdit("First");
    service.historySince = (async () => ({ status: "io_error", productionId: ID, message: "unreadable" })) as unknown as typeof service.historySince;
    const { run } = await pass();
    expect(run.state).toBe("paused_for_history");
    expect(run.reason).toMatch(/could not be read/);
  });

  it("waits while an agent run is open", async () => {
    expect((await store.beginRun(ID, { runId: "run-1" })).status).toBe("applied");
    expect((await pass()).run).toMatchObject({ state: "waiting", reason: "an agent run is open; automatic production waits until it ends" });
  });
});

describe("the outline", () => {
  it("makes the outline with one model call, commits it as the service and labels the storyboard stage", async () => {
    const { run, report } = await pass();
    expect(await modelCalls()).toBe(1);
    const state = await current();
    expect(state.history.current.storyboard!.scenes.map((s) => s.title)).toEqual(OUTLINE.scenes.map((s) => s.title));
    expect(state.history.labels["auto-storyboard-1"].production.stage).toBe("storyboard");
    expect(run.labels).toContain("auto-storyboard-1");
    expect(run.budget.spentUsd).toBeCloseTo(0.04);
    expect(stepOf(report, "outline")).toMatchObject({ outcome: "ran", costUsd: 0.04 });
    expect(await ledger().listAttempts()).toEqual([expect.objectContaining({ role: "director.outline", status: "succeeded", costUsd: 0.04 })]);
  });

  it("keeps the outline on the next pass without another model call", async () => {
    await pass();
    const { report } = await pass();
    expect(await modelCalls()).toBe(1);
    expect(stepOf(report, "outline")).toMatchObject({ outcome: "reused", why: "unchanged" });
  });

  it("commits an answer bought before a crash without buying it again", async () => {
    const spy = vi.spyOn(ProductionService.prototype, "apply").mockImplementationOnce(async () => {
      throw new Error("simulated crash");
    });
    try {
      expect((await pass()).run.state).toBe("failed");
    } finally {
      spy.mockRestore();
    }
    expect((await current()).history.current.storyboard).toBeFalsy();
    const { run } = await pass();
    expect(await modelCalls()).toBe(1);
    expect(run.budget.spentUsd).toBeCloseTo(0.04);
    expect((await current()).history.current.storyboard!.scenes).toHaveLength(3);
  });

  it("starts a call only when the budget covers its whole per-call cap, and goes on once the person raises it", async () => {
    await ledger().writeRun(ledger().newRun(0.3, AT));
    expect((await pass()).run.state).toBe("budget_exhausted");
    expect(await modelCalls()).toBe(0);
    expect(await ledger().listAttempts()).toEqual([]);
    await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, capUsd: 2 } }));
    await pass();
    expect(await modelCalls()).toBe(1);
    expect((await current()).history.current.storyboard!.scenes).toHaveLength(3);
  });

  it("stops a call in flight and charges it the whole reservation", { timeout: 30_000 }, async () => {
    await scenario("hang");
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    const { run } = await pass({ signal: controller.signal });
    expect(run.state).toBe("stopped");
    expect(run.budget.uncertainUsd).toBeCloseTo(DEFAULT_ROUTES["director.outline"].capUsd);
    expect(await ledger().listAttempts()).toEqual([expect.objectContaining({ status: "cancelled", costUsd: null })]);
    expect((await current()).history.current.storyboard).toBeFalsy();
  });

  it("gives up after three unusable answers, without a fourth call", { timeout: 30_000 }, async () => {
    await scenario("garbage");
    for (let i = 0; i < 3; i++) expect((await pass()).run).toMatchObject({ state: "failed", reason: expect.stringMatching(/^the outline could not be made/) });
    expect((await pass()).run.reason).toBe("the outline was attempted 3 times without being kept; change the instruction to try again");
    expect(await modelCalls()).toBe(3);
  });
});

describe("the brand background", () => {
  it("adds the brand's background once, then keeps it", async () => {
    const first = await pass();
    const made = backgroundMediaId((await current()).history.current);
    expect(made).not.toBeNull();
    expect(stepOf(first.report, "background")).toMatchObject({ outcome: "ran", why: "no background yet" });
    const second = await pass();
    expect(stepOf(second.report, "background")).toMatchObject({ outcome: "reused" });
    expect(backgroundMediaId((await current()).history.current)).toBe(made);
  });

  it("makes a new background when the brand's colours change, and keeps the earlier one under another name", async () => {
    await pass();
    const earlier = backgroundMediaId((await current()).history.current)!;
    const { report } = await pass({ brand: { ...BRAND, colors: { primary: "#663322", secondary: "#331100" } } });
    expect(stepOf(report, "background")).toMatchObject({ outcome: "ran", why: "changed: background" });
    const doc = (await current()).history.current;
    const now = backgroundMediaId(doc)!;
    expect(now).not.toBe(earlier);
    expect(doc.media.find((m) => m.mediaId === now)!.label).toBe(BACKGROUND_LABEL);
    expect(doc.media.find((m) => m.mediaId === earlier)!.label).toBe("Brand background (earlier)");
  });

  it("never replaces a background it has no record of making", async () => {
    await pass();
    const kept = backgroundMediaId((await current()).history.current);
    // A lost ledger, or a background a person chose under that name: no record says the service made it.
    for (const r of await ledger().listSteps()) {
      if (r.kind === "background") await rm(path.join(workdir, "video", ID, "autopilot", "steps", `${r.fingerprint}.json`));
    }
    const { report } = await pass({ brand: { ...BRAND, colors: { primary: "#663322", secondary: "#331100" } } });
    expect(stepOf(report, "background")).toMatchObject({ outcome: "skipped" });
    expect(backgroundMediaId((await current()).history.current)).toBe(kept);
  });
});

describe("realizing the scenes", () => {
  const longer = (ms: number) => ({ min: ms + 2000, max: ms + 2000 });

  it("realizes every scene, checks each one and labels the assembly stage", async () => {
    const { report } = await pass();
    const state = await current();
    expect(state.history.current.storyboard!.scenes.map((s) => s.status)).toEqual(["realized", "realized", "realized"]);
    expect(ranUnits(report, "realize")).toEqual(["scene-1", "scene-2", "scene-3"]);
    expect(ranUnits(report, "check-scene")).toEqual(["scene-1", "scene-2", "scene-3"]);
    expect(await titleParams("scene-2-title")).toMatchObject({ title: "Morning light" });
    expect(state.history.labels["auto-assembly-1"].production.stage).toBe("assembly");
  });

  it("realizes and checks again only the scene whose title the person changed", async () => {
    await pass();
    await personChange([{ op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } }]);
    const { report } = await pass();
    expect(ranUnits(report, "realize")).toEqual(["scene-2"]);
    expect(report.steps.find((s) => s.kind === "realize" && s.unit === "scene-2")!.why).toContain("title");
    expect(ranUnits(report, "check-scene")).toEqual(["scene-2"]);
    expect(await titleParams("scene-2-title")).toMatchObject({ title: "Sunlight first" });
    expect((await current()).history.current.storyboard!.scenes[1].status).toBe("realized");
  });

  it("never regenerates a hand-edited realization, and names the scene when its inputs change after", async () => {
    await pass();
    await personChange([{ op: "setGraphicParams", clipId: "scene-1-title", params: { ...(await titleParams("scene-1-title")), align: "top" } }]);
    expect((await current()).history.current.storyboard!.scenes[0].realization!.diverged).toBe(true);
    const first = await pass();
    expect(first.report.steps.find((s) => s.kind === "realize" && s.unit === "scene-1")).toMatchObject({ outcome: "skipped", why: "edited by hand; never regenerated" });
    await personChange([{ op: "editScene", sceneId: "scene-1", patch: { title: "A new opening" } }]);
    const second = await pass();
    expect(second.report.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "hand_edit_kept", severity: "material", sceneId: "scene-1" })]));
    expect(await titleParams("scene-1-title")).toMatchObject({ align: "top", title: "Sleep better tonight" });
  });

  it("leaves a scene the person marked final as it is, and keeps working on the others", async () => {
    await pass();
    await personChange([{ op: "setSceneStatus", sceneId: "scene-1", status: "final" }], "Mark final");
    await personChange([{ op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } }], "Retitle");
    const { report } = await pass();
    expect(ranUnits(report, "realize")).toEqual(["scene-2"]);
    expect(report.steps.find((s) => s.kind === "realize" && s.unit === "scene-1")!.outcome).toBe("skipped");
    expect((await current()).history.current.storyboard!.scenes[0].status).toBe("final");
  });

  it("keeps a later scene's check evidence when an earlier scene grows and moves it", async () => {
    await pass();
    const first = (await current()).history.current.storyboard!.scenes[0];
    await personChange([{ op: "editScene", sceneId: "scene-1", patch: { durationTargetMs: longer(first.durationTargetMs.max) } }], "Longer opening");
    const { report } = await pass();
    expect(ranUnits(report, "realize")).toEqual(["scene-1"]);
    expect(report.steps.filter((s) => s.kind === "check-scene").map((s) => `${s.unit}:${s.outcome}`)).toEqual(["scene-1:ran", "scene-2:reused", "scene-3:reused"]);
    // Realizing the longer scene moved the later ones with it; the layout had nothing left to do.
    expect(ranUnits(report, "layout")).toEqual([]);
  });

  it("realizes a later scene the person changed in the same edit that lengthened an earlier one", async () => {
    await pass();
    const first = (await current()).history.current.storyboard!.scenes[0];
    await personChange([
      { op: "editScene", sceneId: "scene-1", patch: { durationTargetMs: longer(first.durationTargetMs.max) } },
      { op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } },
    ], "Longer opening, new second title");
    const { report, run } = await pass();
    expect(run.state).not.toBe("failed");
    expect(ranUnits(report, "realize")).toEqual(["scene-1", "scene-2"]);
    expect((await current()).history.current.storyboard!.scenes.map((s) => s.status)).toEqual(["realized", "realized", "realized"]);
  });
});

describe("the render", () => {
  // A stage label carries the number of the pass that reached the stage.
  const reviewed = async () => Object.keys((await current()).history.labels).some((name) => name.startsWith("auto-review-"));

  it("renders the plan, checks the actual file and labels the review stage", async () => {
    const { report } = await pass();
    expect(ranUnits(report, "render")).toEqual([ID]);
    expect(ranUnits(report, "check-render")).toEqual([ID]);
    expect(renderCalls).toBe(1);
    expect((await current()).history.labels["auto-review-1"].production.stage).toBe("review");
  });

  it("keeps the video and its check while the plan is unchanged", async () => {
    await pass();
    const { report } = await pass();
    expect(report.steps.filter((s) => s.kind === "render" || s.kind === "check-render").map((s) => `${s.kind}:${s.outcome}`)).toEqual(["render:reused", "check-render:reused"]);
    expect(renderCalls).toBe(1);
  });

  it("renders and checks again after the picture changes", async () => {
    await pass();
    await personChange([{ op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } }]);
    const { report } = await pass();
    expect(ranUnits(report, "render")).toEqual([ID]);
    expect(ranUnits(report, "check-render")).toEqual([ID]);
    expect(renderCalls).toBe(2);
  });

  it("checks the same video again when the environment kept the check from running", async () => {
    const missing = await pass({ checkRender: async () => [{ code: "tools_missing", severity: "material", message: "FFmpeg is not installed" }] });
    expect(missing.report.steps.find((s) => s.kind === "check-render")!.outcome).toBe("failed");
    expect(await reviewed()).toBe(false);
    const { report } = await pass();
    expect(report.steps.filter((s) => s.kind === "render" || s.kind === "check-render").map((s) => `${s.kind}:${s.outcome}`)).toEqual(["render:reused", "check-render:ran"]);
    expect(renderCalls).toBe(1);
    expect(await reviewed()).toBe(true);
  });

  it("holds the review stage while the video has a material finding, and keeps reporting it", async () => {
    const black: Finding = { code: "black_frame", severity: "material", message: "the frame in the middle of this scene is black", sceneId: "scene-1" };
    const first = await pass({ checkRender: async () => [black] });
    expect(first.report.findings).toContainEqual(black);
    expect(await reviewed()).toBe(false);
    const second = await pass({ checkRender: async () => [] });
    expect(second.report.steps.find((s) => s.kind === "check-render")!.outcome).toBe("reused");
    expect(second.report.findings).toContainEqual(black);
    expect(await reviewed()).toBe(false);
  });

  it("stops the pass as failed, with a finding, when the render fails", async () => {
    renderStep = async () => {
      throw new RenderFailure("permanent", "tool_failed", "FFmpeg could not encode the video");
    };
    const { run, report } = await pass();
    expect(run).toMatchObject({ state: "failed", reason: "the render did not succeed; Resume tries again" });
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "render_failed", severity: "material" }));
  });

  it("cancels the render it is waiting for when asked to stop", { timeout: 30_000 }, async () => {
    const controller = new AbortController();
    renderStep = async (input) => {
      controller.abort();
      await untilAborted(input.signal);
    };
    const { run } = await pass({ signal: controller.signal });
    expect(run.state).toBe("stopped");
    await renders.idle();
    expect((await renders.list(ID)).map((j) => j.state)).toEqual(["cancelled"]);
  });
});

it("stops at once when asked to", async () => {
  const controller = new AbortController();
  controller.abort();
  const { run, report } = await pass({ signal: controller.signal });
  expect(run.state).toBe("stopped");
  expect(report.committedChangeSets).toBe(0);
});
