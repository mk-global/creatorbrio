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

import { Pass, stageBefore } from "@/lib/video/autopilot/pass";
import { WORKFLOW_STAGES } from "@/lib/video/production";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { digest, productionSlice } from "@/lib/video/autopilot/fingerprint";
import { BACKGROUND_LABEL, backgroundMediaId, ownedClips } from "@/lib/video/autopilot/materialize";
import type { RenderEvidence } from "@/lib/video/autopilot/checks";
import type { StepRecord } from "@/lib/video/autopilot/types";
import { ProductionStore, generationFile } from "@/lib/video/production/store";
import { MediaRegistry } from "@/lib/video/media/registry";
import { RenderJobs } from "@/lib/video/render/jobs";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { PASSING, fakeManifest, untilAborted, writeOutputs } from "./helpers/render-fixtures";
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
/** The bytes each render writes as its video. */
let videoBytes = "0123456789abcdefghij";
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
  videoBytes = "0123456789abcdefghij";
  const pipeline = {
    async run(input: RenderPipelineInput) {
      renderCalls += 1;
      await renderStep?.(input);
      await writeOutputs(input.workDir, videoBytes);
      return { manifest: fakeManifest(input, PASSING), verification: PASSING };
    },
  };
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
async function pass({ signal = new AbortController().signal, brand = BRAND, log = () => undefined, checkRender = async (): Promise<Finding[]> => [] }: { signal?: AbortSignal; brand?: typeof BRAND; log?: (event: string, fields: Record<string, unknown>) => void; checkRender?: (evidence: RenderEvidence) => Promise<Finding[]> } = {}) {
  const l = ledger();
  const run = (await l.readRun()) ?? l.newRun(2, AT);
  const deps = { service, ledger: l, runtime: new ModelRuntime(DEFAULT_ROUTES), brand, signal, now: () => new Date().toISOString(), log, pollMs: 10, checkRender };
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

/** A person's change to the brief's objective, the instruction the outline is made from. */
async function briefEdit(objective: string) {
  const doc = (await current()).history.current;
  const result = await store.apply(ID, { id: `cs-b-${Math.random().toString(36).slice(2)}`, baseRevision: doc.revision, at: AT, by: "user", summary: "Brief", ops: [{ op: "updateBrief", patch: { objective: { value: objective, source: "explicit", at: AT } } }] } as never);
  expect(result.status).toBe("applied");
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

  it("keeps a pause saved before schema 4, when its hold digested the document with its old schema version (#342)", async () => {
    await personEdit("First");
    expect((await pass()).run.state).toBe("idle");
    expect((await store.undo(ID, { changeSetId: "u1", at: AT })).status).toBe("applied");
    expect((await pass()).run.state).toBe("paused_for_history");
    // The hold as the schema 3 code saved it: the same content, digested with its schema version.
    const doc = (await current()).history.current;
    await ledger().updateRun((r) => ({ ...r!, historyHold: { ...r!.historyHold!, content: digest({ ...(productionSlice(doc) as Record<string, unknown>), schemaVersion: 3 }) } }));
    const kept = await pass();
    expect(kept.run.state).toBe("paused_for_history");
    expect(kept.report.committedChangeSets).toBe(0);
    expect((await current()).history.redo).toHaveLength(1);
    // A forward change still releases it.
    await personEdit("Second");
    expect((await pass()).run.state).toBe("idle");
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
    // Stop once the call has started, however slow the machine.
    const started = setInterval(() => void modelCalls().then((n) => n > 0 && controller.abort()), 20);
    const { run } = await pass({ signal: controller.signal }).finally(() => clearInterval(started));
    expect(run.state).toBe("stopped");
    expect(run.budget.uncertainUsd).toBeCloseTo(DEFAULT_ROUTES["director.outline"].capUsd);
    expect(await ledger().listAttempts()).toEqual([expect.objectContaining({ status: "cancelled", costUsd: null })]);
    expect((await current()).history.current.storyboard).toBeFalsy();
  });

  it("gives up after three answers it cannot read, two of them in one pass (#592), without a fourth call", { timeout: 30_000 }, async () => {
    await scenario("garbage");
    for (let i = 0; i < 2; i++) expect((await pass()).run).toMatchObject({ state: "failed", reason: expect.stringMatching(/^the outline could not be made/) });
    expect((await pass()).run.reason).toBe("the outline was attempted 3 times without being kept; change the instruction to try again");
    expect(await modelCalls()).toBe(3);
  });

  it("gives up after three answers that are not a usable outline, without a fourth call", { timeout: 30_000 }, async () => {
    await writeFile(path.join(fakeDir, "output.json"), JSON.stringify({ scenes: [] }));
    for (let i = 0; i < 3; i++) expect((await pass()).run.reason).toMatch(/^the outline was not usable/);
    expect((await pass()).run.reason).toBe("the outline was attempted 3 times without being kept; change the instruction to try again");
    expect(await modelCalls()).toBe(3);
  });

  it("keeps the outline when the instruction changes, and says so", async () => {
    await pass();
    await briefEdit("Something else entirely");
    const { report } = await pass();
    expect(await modelCalls()).toBe(1);
    expect(stepOf(report, "outline")).toMatchObject({ outcome: "reused" });
    expect(report.findings.map((f) => f.code)).toContain("instruction_changed");
  });

  it("buys a new answer when the instruction changed after an earlier one was bought", async () => {
    const spy = vi.spyOn(ProductionService.prototype, "apply").mockImplementationOnce(async () => {
      throw new Error("simulated crash");
    });
    try {
      await pass();
    } finally {
      spy.mockRestore();
    }
    await briefEdit("Something else entirely");
    await pass();
    expect(await modelCalls()).toBe(2);
  });

  it("saves the charge before marking the call finished", async () => {
    const write = Ledger.prototype.writeAttempt;
    let charged: number | null = null;
    const spy = vi.spyOn(Ledger.prototype, "writeAttempt").mockImplementation(async function (this: Ledger, attempt) {
      if (attempt.status !== "reserved") charged = (await ledger().readRun())!.budget.spentUsd;
      return write.call(this, attempt);
    });
    try {
      await pass();
    } finally {
      spy.mockRestore();
    }
    expect(charged).toBeCloseTo(0.04);
  });
});

describe("committing", () => {
  it("starts again from the new state when the person changes the production as it begins to commit", async () => {
    const begin = ProductionService.prototype.beginRun;
    let edited = false;
    const spy = vi.spyOn(ProductionService.prototype, "beginRun").mockImplementation(async function (this: ProductionService, ...args) {
      if (!edited) {
        edited = true;
        await personEdit("Concurrent");
      }
      return begin.apply(this, args);
    });
    try {
      const { retry } = await pass();
      expect(retry).toBe(true);
      // The person's change stands; nothing was committed over it.
      expect((await current()).history.current.name).toBe("Concurrent");
      expect((await current()).history.current.storyboard).toBeFalsy();
    } finally {
      spy.mockRestore();
    }
  });

  it("says so in the log when a stage label is refused, and goes on", async () => {
    vi.spyOn(service, "label").mockResolvedValueOnce({ status: "invalid", productionId: ID, issues: [] } as never);
    const events: Array<[string, Record<string, unknown>]> = [];
    const { run } = await pass({ log: (event, fields) => void events.push([event, fields]) });
    expect(run.state).toBe("idle");
    expect(events).toContainEqual(["label_refused", { productionId: ID, status: "invalid" }]);
    expect(run.labels).not.toContain("auto-storyboard-1");
  });

  it("orders stages as every workflow passes through them, so a stage is never advanced backwards", () => {
    for (const path of Object.values(WORKFLOW_STAGES)) {
      path.forEach((stage, i) => {
        for (const later of path.slice(i + 1)) {
          expect(stageBefore(stage, later)).toBe(true);
          expect(stageBefore(later, stage)).toBe(false);
        }
        expect(stageBefore(stage, stage)).toBe(false);
      });
    }
  });

  it("keeps only the newest ten automatic labels it created, and never a person's", async () => {
    const own = Array.from({ length: 10 }, (_, i) => `auto-old-${i}`);
    for (const name of own) expect((await store.label(ID, name)).status).toBe("applied");
    expect((await store.label(ID, "persons-label")).status).toBe("applied");
    await ledger().writeRun({ ...ledger().newRun(2, AT), labels: own });
    const { run } = await pass();
    // Each stage the pass reaches adds a label; as many of the oldest go.
    expect(run.labels).toHaveLength(10);
    const dropped = own.filter((name) => !run.labels.includes(name));
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped).toEqual(own.slice(0, dropped.length));
    const labels = Object.keys((await current()).history.labels);
    for (const name of dropped) expect(labels).not.toContain(name);
    expect(labels).toEqual(expect.arrayContaining([...run.labels, "persons-label"]));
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

  it("names the earlier background the background again when the colours are set back", async () => {
    await pass();
    const first = backgroundMediaId((await current()).history.current)!;
    await pass({ brand: { ...BRAND, colors: { primary: "#663322", secondary: "#331100" } } });
    const second = backgroundMediaId((await current()).history.current)!;
    const { report } = await pass();
    expect(stepOf(report, "background")).toMatchObject({ outcome: "ran", why: "changed: background" });
    const doc = (await current()).history.current;
    expect(backgroundMediaId(doc)).toBe(first);
    expect(doc.media.find((m) => m.mediaId === second)!.label).toBe("Brand background (earlier)");
    // Changing them once more, and back, works the same way.
    await pass({ brand: { ...BRAND, colors: { primary: "#663322", secondary: "#331100" } } });
    expect(backgroundMediaId((await current()).history.current)).toBe(second);
    await pass();
    expect(backgroundMediaId((await current()).history.current)).toBe(first);
  });

  it("keeps the name a person gave the background it made", async () => {
    await pass();
    const made = backgroundMediaId((await current()).history.current)!;
    const before = (await current()).history.current;
    expect((await store.apply(ID, { id: "cs-rename", baseRevision: before.revision, at: AT, by: "user", summary: "Rename", ops: [{ op: "relabelMedia", mediaId: made, label: "My gradient" }] })).status).toBe("applied");
    const { report } = await pass();
    expect(stepOf(report, "background")).toMatchObject({ outcome: "skipped" });
    const doc = (await current()).history.current;
    expect(doc.media.find((m) => m.mediaId === made)!.label).toBe("My gradient");
    expect(backgroundMediaId(doc)).toBeNull();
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

// Realizing runs two or three passes per test: generous limits for a loaded machine.
describe("realizing the scenes", { timeout: 30_000 }, () => {
  const longer = (ms: number) => ({ min: ms + 2000, max: ms + 2000 });
  /** A scene's clips and where they start. */
  const clipsOf = async (sceneId: string) =>
    (await current()).history.current.timeline.tracks.flatMap((t) => t.clips.filter((c) => c.sceneId === sceneId).map((c) => `${c.id}@${c.start}`)).sort();
  const realizeSteps = (report: Awaited<ReturnType<typeof pass>>["report"]) => report.steps.filter((s) => s.kind === "realize").map((s) => `${s.unit}:${s.outcome}:${s.why}`);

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

  it("realizes every scene again, each within its own scene, when the background changes", async () => {
    await pass();
    const { report, run } = await pass({ brand: { ...BRAND, colors: { primary: "#AA2233", secondary: "#331122" } } });
    // The scenes are realized already, so the engine refuses changes to them unless each run names its scene.
    expect(run.state).not.toBe("failed");
    expect(ranUnits(report, "realize")).toEqual(["scene-1", "scene-2", "scene-3"]);
  });

  it("records scenes it finds already made when the server stopped before recording them", async () => {
    const write = Ledger.prototype.writeStep;
    const spy = vi.spyOn(Ledger.prototype, "writeStep").mockImplementation(async function (this: Ledger, record: StepRecord) {
      if (record.kind === "realize") throw new Error("the server stopped");
      return write.call(this, record);
    });
    try {
      await pass();
    } finally {
      spy.mockRestore();
    }
    expect((await current()).history.current.storyboard!.scenes.map((s) => s.status)).toEqual(["realized", "realized", "realized"]);
    const { report } = await pass();
    expect(realizeSteps(report)).toEqual(["scene-1", "scene-2", "scene-3"].map((id) => `${id}:reused:already as it would be made; recorded`));
    expect(realizeSteps((await pass()).report)).toEqual(["scene-1", "scene-2", "scene-3"].map((id) => `${id}:reused:unchanged`));
  });

  it("leaves a scene the person made by hand as it is, and names it", async () => {
    await pass();
    // The person keeps scene 2's clips but drops its realization: the clips are now theirs.
    await personChange([
      { op: "setSceneStatus", sceneId: "scene-2", status: "changes_requested" },
      { op: "setSceneStatus", sceneId: "scene-2", status: "proposed" },
      { op: "setSceneRealization", sceneId: "scene-2", realization: null },
    ], "Take over scene 2");
    const before = await clipsOf("scene-2");
    await personChange([{ op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } }], "Retitle");
    const { report, run } = await pass();
    expect(run.state).not.toBe("failed");
    expect(ranUnits(report, "realize")).not.toContain("scene-2");
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "hand_made_kept", severity: "material", sceneId: "scene-2" }));
    expect(await clipsOf("scene-2")).toEqual(before);
  });

  it("moves locked and hand-edited later scenes with an earlier scene that grows, without changing them", async () => {
    await pass();
    await personChange([{ op: "setSceneStatus", sceneId: "scene-3", status: "final" }], "Final");
    await personChange([{ op: "setSceneStatus", sceneId: "scene-3", status: "locked" }], "Lock");
    await personChange([{ op: "setGraphicParams", clipId: "scene-2-title", params: { ...(await titleParams("scene-2-title")), align: "top" } }]);
    const first = (await current()).history.current.storyboard!.scenes[0];
    await personChange([{ op: "editScene", sceneId: "scene-1", patch: { durationTargetMs: longer(first.durationTargetMs.max), title: "Longer" } }], "Longer");
    const { report, run } = await pass();
    expect(run.state).not.toBe("failed");
    expect(ranUnits(report, "realize")).toEqual(["scene-1"]);
    expect(await titleParams("scene-2-title")).toMatchObject({ align: "top" });
    expect((await current()).history.current.storyboard!.scenes[2].status).toBe("locked");
    expect(realizeSteps((await pass()).report)).toContain("scene-2:skipped:edited by hand; never regenerated");
  });

  it("skips a scene whose text a title card cannot show, keeps reporting why, and names a changed caption", async () => {
    await pass();
    await personChange([{ op: "editScene", sceneId: "scene-2", patch: { title: "Tab\there" } }]);
    const blocked = await pass();
    expect(blocked.run.state).not.toBe("failed");
    expect(ranUnits(blocked.report, "realize")).toEqual([]);
    const reasons = blocked.report.findings.filter((f) => f.sceneId === "scene-2");
    expect(reasons).toContainEqual(expect.objectContaining({ code: "unusable_text" }));
    // Nothing changed: the scene check is reused, and its findings are still reported.
    const again = await pass();
    expect(again.report.steps.find((s) => s.kind === "check-scene" && s.unit === "scene-2")!.outcome).toBe("reused");
    expect(again.report.findings.filter((f) => f.sceneId === "scene-2")).toEqual(reasons);
    const line = (await current()).history.current.storyboard!.scenes[0].scriptLineIds[0];
    await personChange([{ op: "editScriptLine", lineId: line, text: "A different caption." }]);
    const recaptioned = await pass();
    expect(recaptioned.report.steps.find((s) => s.kind === "realize" && s.unit === "scene-1")).toMatchObject({ outcome: "ran", why: "changed: caption" });
  });
});

// Render tests run two or three passes each: generous limits for a loaded machine.
describe("the render", { timeout: 30_000 }, () => {
  // A stage label carries the number of the pass that reached the stage.
  const reviewed = async () => Object.keys((await current()).history.labels).some((name) => name.startsWith("auto-review-"));
  const videoOf = async () => service.renderFile(ID, (await renders.list(ID))[0].renderId, "video.mp4");
  /** The middle frame of each scene's clips as the production holds them. */
  const middles = async () => {
    const doc = (await current()).history.current;
    return doc.storyboard!.scenes.map((s) => {
      const owned = ownedClips(doc, s.id);
      const start = Math.min(...owned.map((o) => o.clip.start));
      const end = Math.max(...owned.map((o) => o.clip.start + o.clip.duration));
      return { sceneId: s.id, frame: start + Math.floor((end - start) / 2) };
    });
  };
  const environmental = (code: string) => async (): Promise<Finding[]> => [{ code, severity: "material", message: "the check could not run here" }];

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

  for (const code of ["tools_missing", "unreadable_video"]) {
    it(`checks the same video again when the environment kept the check from running (${code})`, async () => {
      const missing = await pass({ checkRender: environmental(code) });
      expect(missing.report.steps.find((s) => s.kind === "check-render")!.outcome).toBe("failed");
      expect(await reviewed()).toBe(false);
      const { report } = await pass();
      expect(report.steps.filter((s) => s.kind === "render" || s.kind === "check-render").map((s) => `${s.kind}:${s.outcome}`)).toEqual(["render:reused", "check-render:ran"]);
      expect(renderCalls).toBe(1);
      expect(await reviewed()).toBe(true);
    });
  }

  it("renders again when the recorded video's bytes changed or it is gone", async () => {
    await pass();
    await writeFile(await videoOf(), "tampered");
    expect(ranUnits((await pass()).report, "render")).toEqual([ID]);
    expect(renderCalls).toBe(2);
    for (const job of await renders.list(ID)) await rm(service.renderFile(ID, job.renderId, "video.mp4"), { force: true });
    expect(ranUnits((await pass()).report, "render")).toEqual([ID]);
    expect(renderCalls).toBe(3);
  });

  it("checks the actual file, at the middle frame of each scene", async () => {
    const seen: RenderEvidence[] = [];
    await pass({ checkRender: async (evidence) => (seen.push(evidence), []) });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ state: "succeeded", verificationOk: true, videoPath: await videoOf() });
    expect(seen[0].sceneFrames).toEqual(await middles());
  });

  it("samples no frame for a scene the person holds with no clips, and every other scene's middle", async () => {
    await pass();
    const doc = (await current()).history.current;
    const owned = ownedClips(doc, "scene-2").map((o) => o.clip.id);
    expect(owned.length).toBeGreaterThan(0);
    // The person marks the scene final, then empties it: its realization lists no clips, and they are removed.
    await personChange([{ op: "setSceneStatus", sceneId: "scene-2", status: "final" }], "Mark final");
    await personChange([{ op: "setSceneRealization", sceneId: "scene-2", realization: { clipIds: [] } }, ...owned.map((clipId) => ({ op: "removeClip", clipId, ripple: false }))], "Empty scene 2");
    const seen: RenderEvidence[] = [];
    const { report } = await pass({ checkRender: async (evidence) => (seen.push(evidence), []) });
    // A scene the person holds is left as they made it, with no clips.
    expect(report.steps.find((x) => x.kind === "realize" && x.unit === "scene-2")!.outcome).toBe("skipped");
    expect(seen).toHaveLength(1);
    expect(seen[0].sceneFrames.map((f) => f.sceneId)).toEqual(["scene-1", "scene-3"]);
    for (const { frame } of seen[0].sceneFrames) expect(Number.isInteger(frame) && frame >= 0 && frame < seen[0].durationFrames).toBe(true);
    expect(seen[0].sceneFrames).toEqual((await middles()).filter((f) => f.sceneId !== "scene-2"));
  });

  it("samples each scene where its clips are, when a scene the person kept is not its target length", async () => {
    await pass({ checkRender: environmental("tools_missing") });
    await personChange([{ op: "setGraphicParams", clipId: "scene-1-title", params: { ...(await titleParams("scene-1-title")), align: "top" } }]);
    const first = (await current()).history.current.storyboard!.scenes[0];
    await personChange([{ op: "editScene", sceneId: "scene-1", patch: { durationTargetMs: { min: first.durationTargetMs.min, max: first.durationTargetMs.max * 3 } } }]);
    const seen: RenderEvidence[] = [];
    await pass({ checkRender: async (evidence) => (seen.push(evidence), []) });
    expect(seen).toHaveLength(1);
    expect(seen[0].sceneFrames).toEqual(await middles());
    for (const { frame } of seen[0].sceneFrames) expect(frame).toBeLessThan(seen[0].durationFrames);
  });

  it("checks a new video with other bytes again, even when the plan is unchanged", async () => {
    const black: Finding = { code: "black_frame", severity: "material", message: "the frame in the middle of this scene is black", sceneId: "scene-1" };
    await pass({ checkRender: async () => [black] });
    await rm(await videoOf());
    videoBytes = "other bytes";
    const { report } = await pass();
    expect(ranUnits(report, "check-render")).toEqual([ID]);
    expect(report.findings).not.toContainEqual(black);
  });

  it("does not render a revision that cannot be exported, and says why", async () => {
    vi.spyOn(service, "preview").mockResolvedValueOnce({ ok: false, issues: [{ code: "media_missing", message: "a clip's media is missing" }] } as never);
    const { run, report } = await pass();
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "cannot_export", severity: "material" }));
    expect(report.steps.find((s) => s.kind === "render")).toMatchObject({ outcome: "skipped" });
    expect(renderCalls).toBe(0);
    expect(await reviewed()).toBe(false);
    expect(run.state).toBe("idle");
  });

  it("reaches review while reporting a scene the person keeps against changed inputs", async () => {
    await pass({ checkRender: environmental("tools_missing") });
    await personChange([{ op: "setGraphicParams", clipId: "scene-1-title", params: { ...(await titleParams("scene-1-title")), align: "top" } }]);
    await personChange([{ op: "editScene", sceneId: "scene-1", patch: { title: "A new opening" } }]);
    const { report } = await pass();
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "hand_edit_kept", severity: "material", sceneId: "scene-1" }));
    expect(ranUnits(report, "check-render")).toEqual([ID]);
    // Only the person can settle a scene they keep; review is not held hostage to it.
    expect(await reviewed()).toBe(true);
    expect((await pass()).report.findings).toContainEqual(expect.objectContaining({ code: "hand_edit_kept", sceneId: "scene-1" }));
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

  it("takes the check version 2 made of the same video, and checks that video no more (#581)", async () => {
    await pass({ checkRender: async () => [{ code: "narration_silent", severity: "info", message: "As it was found then." }] });
    const kept = (await ledger().listSteps()).find((r) => r.kind === "check-render")!;
    const inputs = { ...kept.inputs, validator: digest({ id: "autopilot.check-render", version: 2 }) };
    const before = { ...kept, inputs, fingerprint: digest({ kind: kept.kind, unit: kept.unit, inputs }) };
    await rm(path.join(workdir, "video", ID, "autopilot", "steps", `${kept.fingerprint}.json`));
    await ledger().writeStep(before);
    const check = vi.fn(async (): Promise<Finding[]> => []);
    const { report } = await pass({ checkRender: check });
    expect(check).not.toHaveBeenCalled();
    expect(report.steps.filter((s) => s.kind === "check-render").map((s) => s.outcome)).toEqual(["reused"]);
    expect(report.findings).toContainEqual(kept.findings[0]);
    expect((await ledger().listSteps()).filter((r) => r.kind === "check-render")).toEqual([before]);
    expect(renderCalls).toBe(1);
  });

  it("holds review for film without a picture until the person takes the scene, and again once they hand it back, with the video unchanged (#581)", async () => {
    const check = vi.fn(async (): Promise<Finding[]> => [{ code: "black_frame", severity: "material", message: "the picture is black", sceneId: "scene-2", clipId: "scene-2-background" }]);
    const severity = (report: { findings: Finding[] }) => report.findings.find((f) => f.code === "black_frame")!.severity;
    const first = await pass({ checkRender: check });
    expect([severity(first.report), await reviewed()]).toEqual(["material", false]);
    await personChange([{ op: "setSceneStatus", sceneId: "scene-2", status: "final" }], "Keep it");
    expect([severity((await pass({ checkRender: check })).report), await reviewed()]).toEqual(["info", true]);
    await personChange([{ op: "setSceneStatus", sceneId: "scene-2", status: "changes_requested" }], "Not yet");
    await personChange([{ op: "setSceneStatus", sceneId: "scene-2", status: "proposed" }], "Hand it back");
    expect(severity((await pass({ checkRender: check })).report)).toBe("material");
    expect([check.mock.calls.length, renderCalls]).toEqual([1, 1]);
    // What was found is kept as it was found.
    expect((await ledger().listSteps()).find((r) => r.kind === "check-render")!.findings[0].severity).toBe("material");
  });

  it("stops the pass as failed, with a finding, when the render fails", async () => {
    renderStep = async () => {
      throw new RenderFailure("permanent", "tool_failed", "FFmpeg could not encode the video");
    };
    const { run, report } = await pass();
    expect(run).toMatchObject({ state: "failed", reason: "the render did not succeed; Resume tries again" });
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "render_failed", severity: "material" }));
  });

  it("stops as failed when the render it waits for disappears", async () => {
    vi.spyOn(service, "readRender").mockResolvedValue(null);
    const { run, report } = await pass();
    expect(run).toMatchObject({ state: "failed", reason: "the render did not succeed; Resume tries again" });
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "render_failed" }));
  });

  it("requests no render when asked to stop before it would", async () => {
    const controller = new AbortController();
    const preview = service.preview.bind(service);
    vi.spyOn(service, "preview").mockImplementation(async (doc) => {
      controller.abort();
      return preview(doc);
    });
    expect((await pass({ signal: controller.signal })).run.state).toBe("stopped");
    expect(await renders.list(ID)).toEqual([]);
  });

  it("cancels the render it waits for when stopped, even one requested before a restart", async () => {
    const controller = new AbortController();
    const request = service.requestRender.bind(service);
    // The render service answers with a job already in progress for this revision, as after a restart.
    vi.spyOn(service, "requestRender").mockImplementation(async (doc) => ({ ...(await request(doc)), created: false }));
    renderStep = async (input) => {
      controller.abort();
      await untilAborted(input.signal);
    };
    expect((await pass({ signal: controller.signal })).run.state).toBe("stopped");
    await renders.idle();
    expect((await renders.list(ID)).map((j) => j.state)).toEqual(["cancelled"]);
  });

  it("cancels the render it is waiting for when asked to stop", async () => {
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

it("stops at once when asked to, leaving the production as it was", async () => {
  const before = (await current()).generation;
  const controller = new AbortController();
  controller.abort();
  const { run, report } = await pass({ signal: controller.signal });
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
