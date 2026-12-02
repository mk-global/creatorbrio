import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";

// One reconcile pass (#297, under #283 and #278), driven directly against
// the real store, media registry and render jobs, with the render pipeline
// faked. Each test asserts only what the step it is about does, so the tests
// stay true as later parts add the pass's other steps.

import { Pass } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import type { StepRecord } from "@/lib/video/autopilot/types";
import { ProductionStore, generationFile } from "@/lib/video/production/store";
import { MediaRegistry } from "@/lib/video/media/registry";
import { RenderJobs } from "@/lib/video/render/jobs";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { fakePipeline } from "./helpers/render-fixtures";

const ID = "auto-1";
const AT = "2026-01-01T10:00:00.000Z";

let workdir: string;
let store: ProductionStore;
let media: MediaRegistry;
let renders: RenderJobs;
let service: ProductionService;

beforeEach(async () => {
  workdir = await mkdtemp(path.join(tmpdir(), "creatorbrio-autopilot-pass-test-"));
  media = new MediaRegistry({ dataDir: workdir });
  store = new ProductionStore({ root: path.join(workdir, "video"), ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG });
  renders = new RenderJobs({ root: path.join(workdir, "video-renders"), pipeline: fakePipeline(), backoff: () => 0 });
  await renders.start();
  service = new ProductionService(store, media, renders);
  expect((await store.create(newAutopilotProduction({ id: ID, name: "Sleep", at: AT, format: "youtube", instruction: "Explain three habits for better sleep" }))).status).toBe("applied");
});

afterEach(async () => {
  renders.stop();
  await renders.idle();
  await rm(workdir, { recursive: true, force: true });
});

function ledger(): Ledger {
  return new Ledger(path.join(workdir, "video"), ID, "test");
}

/** Runs one pass on the run record the ledger holds (a new one the first time). */
async function pass(signal: AbortSignal = new AbortController().signal) {
  const l = ledger();
  const run = (await l.readRun()) ?? l.newRun(2, AT);
  const deps = { service, ledger: l, runtime: new ModelRuntime(DEFAULT_ROUTES), brand: { name: "Synthetic Brand", colors: null }, signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10, checkRender: async () => [] };
  return new Pass(deps, run, ID, "test").execute();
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
    expect(run).toMatchObject({ state: "failed", reason: "another CreatorBrio process may still be running this production; Resume tries again once it has stopped" });
    expect((await current()).run).not.toBeNull();
  });

  it("keeps a service run this process left open, so later commits are not refused", async () => {
    // As when keeping its own run failed after a commit: the run is still open, owned here.
    expect((await store.beginRun(ID, { runId: "svc-00000000-0000-4000-8000-000000000002" })).status).toBe("applied");
    expect((await current()).run).toMatchObject({ ownedHere: true });
    expect((await pass()).run.state).toBe("idle");
    expect((await current()).run).toBeNull();
  });

  it("counts a call twice, never not at all, when the server stops between charging and marking it", async () => {
    const attemptId = "att-00000000-0000-4000-8000-00000000abcd";
    await ledger().writeAttempt({ attemptId, fingerprint: "f".repeat(64), role: "director.outline", model: "opus", effort: "medium", capUsd: 0.5, status: "reserved", costUsd: null, startedAt: AT, endedAt: null });
    const write = Ledger.prototype.writeAttempt;
    Ledger.prototype.writeAttempt = async () => {
      throw new Error("the server stopped");
    };
    try {
      await pass();
    } finally {
      Ledger.prototype.writeAttempt = write;
    }
    // The charge was saved before the attempt could be marked.
    expect((await ledger().readRun())!.budget.uncertainUsd).toBeCloseTo(0.5);
    expect((await ledger().listAttempts())[0].status).toBe("reserved");
    const { run } = await pass();
    expect(run.budget.uncertainUsd).toBeCloseTo(1);
    expect((await ledger().listAttempts())[0].status).toBe("uncertain");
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

  it("adopts a budget raised and a Continue pressed during the pass", async () => {
    await personEdit("First");
    await pass();
    expect((await store.undo(ID, { changeSetId: "u1", at: AT })).status).toBe("applied");
    const continuedAt = (await current()).generation;
    const read = service.historySince.bind(service);
    // The person raises the budget and presses Continue while the pass reads the history.
    service.historySince = (async (id: string, after: number) => {
      await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, capUsd: 9 }, continuedAtGeneration: continuedAt, historyHold: null }));
      return read(id, after);
    }) as typeof service.historySince;
    await pass();
    const saved = (await ledger().readRun())!;
    expect(saved).toMatchObject({ continuedAtGeneration: continuedAt, historyHold: null });
    expect(saved.budget.capUsd).toBe(9);
    service.historySince = read;
    expect((await pass()).run.state).toBe("idle");
  });

  it("keeps the pause for an undo made after a Continue pressed during the pass", async () => {
    await personEdit("First");
    await pass();
    const continuedAt = (await current()).generation;
    expect((await store.undo(ID, { changeSetId: "u1", at: AT })).status).toBe("applied");
    const read = service.historySince.bind(service);
    service.historySince = (async (id: string, after: number) => {
      await ledger().updateRun((r) => ({ ...r!, continuedAtGeneration: continuedAt, historyHold: null }));
      return read(id, after);
    }) as typeof service.historySince;
    const { run } = await pass();
    expect(run.state).toBe("paused_for_history");
    expect(run.historyHold).not.toBeNull();
    expect((await ledger().readRun())!.historyHold).not.toBeNull();
  });

  it("waits while an agent run is open", async () => {
    expect((await store.beginRun(ID, { runId: "run-1" })).status).toBe("applied");
    expect((await pass()).run).toMatchObject({ state: "waiting", reason: "an agent run is open; automatic production waits until it ends" });
  });
});

it("stops at once when asked to, leaving the production as it was", async () => {
  const before = (await current()).generation;
  const controller = new AbortController();
  controller.abort();
  const { run, report } = await pass(controller.signal);
  expect(run.state).toBe("stopped");
  expect(report.committedChangeSets).toBe(0);
  expect((await current()).generation).toBe(before);
});

it("records an unexpected error as failed, with a reason a person can act on", async () => {
  service.load = (async () => {
    throw new Error("boom");
  }) as typeof service.load;
  const { run } = await pass();
  expect(run).toMatchObject({ state: "failed", reason: "an unexpected error stopped this run; Resume tries again" });
});
