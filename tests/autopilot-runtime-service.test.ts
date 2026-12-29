/**
 * Automatic production's model runtime and production service (#283, under
 * #278). The runtime runs one structured Claude CLI call per role with the
 * routed model and effort and an honest account of what it cost; the service
 * is the only way automatic production writes, and exposes none of the
 * store's history commands. A subprocess stands in for the Claude CLI, so no
 * network and no model are used.
 */
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let claudePath = "";
/** Lets a test decide whether an interrupted run's owner process is alive (true), gone (false) or on another host (null). */
const owner = vi.hoisted(() => ({ alive: undefined as boolean | null | undefined }));
vi.mock("@/lib/video/process-owner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/process-owner")>();
  return { ...actual, ownerAlive: (o: Parameters<typeof actual.ownerAlive>[0]) => (owner.alive === undefined ? actual.ownerAlive(o) : owner.alive) };
});

vi.mock("@/lib/claude-path", () => ({
  isClaudeAvailable: () => true,
  getClaudePath: () => claudePath,
}));

const { DEFAULT_ROUTES, loadRoutes, ModelRuntime, OVERRIDE_VARIABLES } = await import("@/lib/video/autopilot/runtime");
const { ProductionService } = await import("@/lib/video/autopilot/service");
const { ProductionStore } = await import("@/lib/video/production/store");
const { MediaRegistry } = await import("@/lib/video/media/registry");
const { RenderJobs } = await import("@/lib/video/render/jobs");
const { DEFAULT_CATALOG } = await import("@/lib/video/capabilities/catalog");
const { newEditProduction } = await import("@/lib/video/production/new-production");
const { fakePipeline } = await import("./helpers/render-fixtures");

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.FAKE_CLAUDE_DIR;
fs.writeFileSync(path.join(dir, "argv.json"), JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(path.join(dir, "env.json"), JSON.stringify(Object.keys(process.env).filter((k) => /^(ANTHROPIC_|CLAUDE_CODE_EFFORT|MAX_THINKING|BRAVE_SEARCH_API_KEY$)/.test(k)).sort()));
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  fs.writeFileSync(path.join(dir, "stdin"), input);
  const scenario = fs.readFileSync(path.join(dir, "scenario"), "utf8");
  const result = (extra) => process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.04, num_turns: 1, ...extra }));
  if (scenario === "ok") result({ structured_output: { ok: true }, modelUsage: { "claude-haiku-5-5": { costUSD: 0.001 }, "claude-opus-5-5": { costUSD: 0.039 } } });
  else if (scenario === "error") result({ is_error: true, subtype: "error_during_execution", total_cost_usd: 0.03 });
  else if (scenario === "cap") result({ is_error: true, subtype: "error_max_budget_usd", total_cost_usd: 0.5 });
  else if (scenario === "no-cost") result({ structured_output: { ok: true }, total_cost_usd: undefined });
  else if (scenario === "hang") setInterval(() => {}, 1000);
  else if (scenario === "hang-then-report") {
    // Prints a settled-looking zero cost as it is stopped: not an account of what the call cost.
    process.on("SIGTERM", () => { result({ is_error: true, subtype: "error_during_execution", total_cost_usd: 0 }); process.exit(143); });
    setInterval(() => {}, 1000);
  }
  else if (scenario === "garbage") process.stdout.write("not json");
});
`;

let workdir: string;
let fakeDir: string;

beforeEach(async () => {
  workdir = await mkdtemp(path.join(tmpdir(), "autopilot-runtime-"));
  fakeDir = path.join(workdir, "fake-claude");
  await mkdir(fakeDir);
  claudePath = path.join(fakeDir, "claude.cjs");
  await writeFile(claudePath, FAKE_CLAUDE);
  await chmod(claudePath, 0o755);
  await writeFile(path.join(fakeDir, "scenario"), "ok");
  process.env.FAKE_CLAUDE_DIR = fakeDir;
});

afterEach(async () => {
  delete process.env.FAKE_CLAUDE_DIR;
  await rm(workdir, { recursive: true, force: true });
});

const CALL = { role: "director.outline" as const, systemPrompt: "Plan.", schema: { type: "object" }, input: "Explain sleep", capUsd: 0.25 };

async function scenario(name: string) {
  await writeFile(path.join(fakeDir, "scenario"), name);
}

describe("routing", () => {
  it("uses the shipped routes when the installation has no file", async () => {
    expect(await loadRoutes(workdir)).toEqual({ ok: true, routes: DEFAULT_ROUTES });
  });

  it("applies a valid installation route, keeping the role's timeout", async () => {
    await writeFile(path.join(workdir, "video-models.json"), JSON.stringify({ roles: { "director.outline": { model: "sonnet", effort: "high", capUsd: 1 } } }));
    expect(await loadRoutes(workdir)).toEqual({ ok: true, routes: { ...DEFAULT_ROUTES, "director.outline": { ...DEFAULT_ROUTES["director.outline"], model: "sonnet", effort: "high", capUsd: 1 } } });
  });

  it("routes the researcher like any role (#343)", async () => {
    // An installation's own cap holds for every call of the role, a longer video's too (#601).
    await writeFile(path.join(workdir, "video-models.json"), JSON.stringify({ roles: { researcher: { model: "sonnet", effort: "low", capUsd: 0.4 } } }));
    expect(await loadRoutes(workdir)).toEqual({ ok: true, routes: { ...DEFAULT_ROUTES, researcher: { ...DEFAULT_ROUTES.researcher, model: "sonnet", effort: "low", capUsd: 0.4, longUsd: undefined } } });
    await writeFile(path.join(workdir, "video-models.json"), JSON.stringify({ roles: { researcher: { model: "sonnet", effort: "low", capUsd: 25 } } }));
    expect(await loadRoutes(workdir)).toMatchObject({ ok: false });
  });

  it("refuses a file that does not validate, whole, with a message", async () => {
    for (const body of [
      "not json",
      JSON.stringify({ roles: {}, extra: 1 }),
      JSON.stringify({ roles: { "director.storyboard": { model: "opus", effort: "low", capUsd: 1 } } }),
      JSON.stringify({ roles: { "director.outline": { model: "opus", effort: "extreme", capUsd: 1 } } }),
      JSON.stringify({ roles: { "director.outline": { model: "opus", effort: "low", capUsd: 0 } } }),
      // Below the smallest cap a call may carry: a route the runtime would refuse on every call.
      JSON.stringify({ roles: { "director.outline": { model: "opus", effort: "low", capUsd: 0.005 } } }),
      JSON.stringify({ roles: { "director.outline": { model: "opus", effort: "low", capUsd: 21 } } }),
      JSON.stringify({ roles: { "director.outline": { model: "Opus Latest!", effort: "low", capUsd: 1 } } }),
      JSON.stringify({ roles: { "director.outline": { model: "opus", effort: "low", capUsd: 1, timeoutMs: 1 } } }),
      JSON.stringify({ roles: { "director.outline": null } }),
      JSON.stringify({ roles: { "director.outline": ["opus", "low", 1] } }),
    ]) {
      await writeFile(path.join(workdir, "video-models.json"), body);
      const loaded = await loadRoutes(workdir);
      expect(loaded.ok, body).toBe(false);
      expect((loaded as { message: string }).message).toMatch(/video-models\.json/);
    }
  });
});

describe("a model call", () => {
  it("passes the routed model, effort and the call's cap, and drops the person's model and effort overrides", async () => {
    const saved = { ...process.env };
    // Every override set, and a provider setting the call must keep.
    for (const name of OVERRIDE_VARIABLES) process.env[name] = "sentinel";
    process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
    try {
      const outcome = await new ModelRuntime(DEFAULT_ROUTES).call(CALL);
      expect(outcome).toEqual({ status: "succeeded", output: { ok: true }, costUsd: 0.04, model: "claude-opus-5-5" });
    } finally {
      for (const name of [...OVERRIDE_VARIABLES, "ANTHROPIC_BASE_URL"]) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    }
    expect([...OVERRIDE_VARIABLES].sort()).toEqual(["ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "CLAUDE_CODE_EFFORT_LEVEL", "MAX_THINKING_TOKENS"]);
    const argv = JSON.parse(await readFile(path.join(fakeDir, "argv.json"), "utf-8")) as string[];
    expect(argv.slice(argv.indexOf("--model"), argv.indexOf("--model") + 2)).toEqual(["--model", "opus"]);
    expect(argv.slice(argv.indexOf("--effort"), argv.indexOf("--effort") + 2)).toEqual(["--effort", "medium"]);
    expect(argv.slice(argv.indexOf("--max-budget-usd"), argv.indexOf("--max-budget-usd") + 2)).toEqual(["--max-budget-usd", "0.25"]);
    const childEnv = JSON.parse(await readFile(path.join(fakeDir, "env.json"), "utf-8")) as string[];
    expect(childEnv.filter((name) => (OVERRIDE_VARIABLES as readonly string[]).includes(name))).toEqual([]);
    expect(childEnv).toContain("ANTHROPIC_BASE_URL");
    expect(await readFile(path.join(fakeDir, "stdin"), "utf-8")).toBe("Explain sleep");
  });

  it("does not give the child the Brave Search key, for any role, and leaves the server's own environment alone", async () => {
    const saved = process.env.BRAVE_SEARCH_API_KEY;
    process.env.BRAVE_SEARCH_API_KEY = "synthetic-search-key";
    try {
      for (const role of ["director.outline", "researcher"] as const) {
        await rm(path.join(fakeDir, "env.json"), { force: true });
        expect(await new ModelRuntime(DEFAULT_ROUTES).call({ ...CALL, role, capUsd: 0.25 })).toMatchObject({ status: "succeeded" });
        expect(JSON.parse(await readFile(path.join(fakeDir, "env.json"), "utf-8")) as string[], role).not.toContain("BRAVE_SEARCH_API_KEY");
      }
      expect(process.env.BRAVE_SEARCH_API_KEY).toBe("synthetic-search-key");
    } finally {
      if (saved === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
      else process.env.BRAVE_SEARCH_API_KEY = saved;
    }
  });

  it("refuses a cap that is not a finite amount between a cent and the role's cap, without starting the CLI", async () => {
    for (const capUsd of [Number.NaN, Infinity, -1, 0, 0.00001, DEFAULT_ROUTES["director.outline"].capUsd + 0.01]) {
      await rm(path.join(fakeDir, "argv.json"), { force: true });
      expect(await new ModelRuntime(DEFAULT_ROUTES).call({ ...CALL, capUsd }), String(capUsd)).toEqual({ status: "failed", costUsd: 0, model: "opus", message: "the call's spending cap is not valid" });
      await expect(readFile(path.join(fakeDir, "argv.json"))).rejects.toThrow();
    }
  });

  it("lets a call for a longer video spend and take what it says, as far as its role goes (#586)", async () => {
    const { longUsd, ...own } = { ...DEFAULT_ROUTES["footage.editor"], timeoutMs: 1 };
    const call = (route: typeof own & { longUsd?: number }, capUsd: number, timeoutMs?: number) => new ModelRuntime({ ...DEFAULT_ROUTES, "footage.editor": route }).call({ ...CALL, role: "footage.editor", capUsd, ...(timeoutMs ? { timeoutMs } : {}) });
    expect(await call({ ...own, longUsd }, longUsd!)).toMatchObject({ status: "uncertain", message: "the model call timed out" });
    expect(await call({ ...own, longUsd }, longUsd!, 30_000)).toMatchObject({ status: "succeeded" });
    // Never more than that, nor than an installation's own cap, which is one however long the video is.
    for (const [route, capUsd] of [[{ ...own, longUsd }, longUsd! + 0.01], [own, own.capUsd + 0.01]] as const) {
      expect(await call(route, capUsd, 30_000)).toMatchObject({ status: "failed", message: "the call's spending cap is not valid" });
    }
    expect(await call({ ...own, longUsd, capUsd: 7 }, 7, 30_000)).toMatchObject({ status: "succeeded" });
  });

  it("charges a reported error its reported cost, and says when the call reached its cap", async () => {
    await scenario("error");
    expect(await new ModelRuntime(DEFAULT_ROUTES).call(CALL)).toMatchObject({ status: "failed", costUsd: 0.03, message: "the model call did not return a usable answer" });
    await scenario("cap");
    expect(await new ModelRuntime(DEFAULT_ROUTES).call(CALL)).toMatchObject({ status: "failed", costUsd: 0.5, message: "the call reached its spending cap" });
  });

  it("marks an answer it cannot read, or one with no cost, as uncertain, so the caller charges the whole reservation", async () => {
    await scenario("garbage");
    expect(await new ModelRuntime(DEFAULT_ROUTES).call(CALL)).toMatchObject({ status: "uncertain", costUsd: null });
    await scenario("no-cost");
    expect(await new ModelRuntime(DEFAULT_ROUTES).call(CALL)).toMatchObject({ status: "uncertain", costUsd: null, message: "the Claude CLI reported no cost" });
  });

  it("marks a timed-out call uncertain and a stopped one cancelled", { timeout: 30_000 }, async () => {
    await scenario("hang");
    const quick = new ModelRuntime({ ...DEFAULT_ROUTES, "director.outline": { ...DEFAULT_ROUTES["director.outline"], timeoutMs: 500 } });
    expect(await quick.call(CALL)).toMatchObject({ status: "uncertain", message: "the model call timed out" });
    const controller = new AbortController();
    const pending = new ModelRuntime(DEFAULT_ROUTES).call({ ...CALL, signal: controller.signal });
    setTimeout(() => controller.abort(), 300);
    expect(await pending).toMatchObject({ status: "cancelled", message: "stopped" });
  });

  it("leaves the cost of a timed-out or stopped call unknown, even when the CLI prints one as it stops", { timeout: 30_000 }, async () => {
    await scenario("hang-then-report");
    const quick = new ModelRuntime({ ...DEFAULT_ROUTES, "director.outline": { ...DEFAULT_ROUTES["director.outline"], timeoutMs: 500 } });
    expect(await quick.call(CALL)).toMatchObject({ status: "uncertain", costUsd: null });
    const controller = new AbortController();
    const pending = new ModelRuntime(DEFAULT_ROUTES).call({ ...CALL, signal: controller.signal });
    setTimeout(() => controller.abort(), 300);
    expect(await pending).toMatchObject({ status: "cancelled", costUsd: null });
  });

  it("charges nothing when the CLI cannot be started", async () => {
    claudePath = path.join(fakeDir, "missing-claude");
    expect(await new ModelRuntime(DEFAULT_ROUTES).call(CALL)).toEqual({ status: "failed", costUsd: 0, model: "opus", message: "the Claude CLI could not be started" });
  });
});

describe("production-service authority", () => {
  const ID = "auto-1";
  let store: InstanceType<typeof ProductionStore>;
  let media: InstanceType<typeof MediaRegistry>;
  let renders: InstanceType<typeof RenderJobs>;

  beforeEach(async () => {
    media = new MediaRegistry({ dataDir: workdir });
    store = new ProductionStore({ root: path.join(workdir, "video"), ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG });
    renders = new RenderJobs({ root: path.join(workdir, "video-renders"), pipeline: fakePipeline(), backoff: () => 0 });
    await renders.start();
    expect((await store.create(newEditProduction({ id: ID, name: "Sleep", at: "2026-01-01T10:00:00.000Z" }))).status).toBe("applied");
  });

  afterEach(async () => {
    renders.stop();
    await renders.idle();
  });

  it("has exactly its own members, none of the store's history commands, and no reachable store", () => {
    const members = Object.getOwnPropertyNames(ProductionService.prototype).filter((m) => m !== "constructor").sort();
    expect(members).toEqual(["apply", "beginRun", "cancelRender", "clipWords", "filmLevels", "finishedRender", "footageName", "generatedDir", "historySince", "keepInterruptedRun", "keepRun", "label", "levelAt", "load", "loudness", "mediaFile", "mediaKind", "musicPiece", "narrationAudio", "newRunId", "originalName", "pictureSize", "preview", "previewFile", "readRender", "readSourceText", "readTranscript", "registerGenerated", "removeOwnLabels", "renderAskedAgain", "renderFile", "requestRender", "storeRoot", "writeSourceText", "writeTranscript"]);
    for (const forbidden of ["undo", "redo", "restoreLabel", "recover", "removeLabels", "endRun", "resolveInterruptedRun", "create"]) expect(members).not.toContain(forbidden);
    const service = new ProductionService(store, media, renders);
    expect(Object.keys(service)).toEqual([]);
    expect((service as unknown as Record<string, unknown>).store).toBeUndefined();
  });

  it("issues service run ids and refuses any other run id", async () => {
    const service = new ProductionService(store, media, renders);
    const runId = service.newRunId();
    expect(runId).toMatch(/^svc-[0-9a-f-]{36}$/);
    expect(ProductionService.isServiceRun(runId)).toBe(true);
    expect(ProductionService.isServiceRun("agent-run")).toBe(false);
    expect(() => service.beginRun(ID, "agent-run", null, 0)).toThrow(/not a service run id/);
    expect(() => service.apply(ID, { runId: "agent-run", changeSetId: "cs-x", baseRevision: 1, summary: "x", ops: [] })).toThrow(/not a service run id/);
    expect(() => service.keepRun(ID, "agent-run")).toThrow(/not a service run id/);
    await expect(service.keepInterruptedRun(ID, "agent-run")).rejects.toThrow(/not a service run id/);
  });

  it("keeps an interrupted run of its own only once the owning process is gone", async () => {
    const service = new ProductionService(store, media, renders);
    const runId = service.newRunId();
    const loaded = await service.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    expect((await service.beginRun(ID, runId, null, loaded.state.generation)).status).toBe("applied");
    // This process owns the open run and is alive.
    expect(await service.keepInterruptedRun(ID, runId)).toEqual({ status: "owner_alive" });
    // Another instance, as after a restart: refused while the owner is on another host, kept once it is gone.
    const later = new ProductionService(new ProductionStore({ root: path.join(workdir, "video"), ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG }), media, renders);
    try {
      owner.alive = null;
      expect(await later.keepInterruptedRun(ID, runId)).toEqual({ status: "owner_alive" });
      owner.alive = false;
      expect((await later.keepInterruptedRun(ID, runId)).status).toBe("applied");
    } finally {
      owner.alive = undefined;
    }
    const after = await later.load(ID);
    expect(after.status === "ok" && after.state.run).toBe(null);
  });

  it("writes only auto- labels, and removes only labels it created", async () => {
    const service = new ProductionService(store, media, renders);
    expect(() => service.label(ID, "Final cut", 0)).toThrow(/auto- labels/);
    const loaded = await service.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    expect((await service.label(ID, "auto-review-1", loaded.state.generation)).status).toBe("applied");
    expect(() => service.removeOwnLabels(ID, ["auto-review-1"], [], 0)).toThrow(/labels it created/);
    expect(() => service.removeOwnLabels(ID, ["Final cut"], ["Final cut"], 0)).toThrow(/labels it created/);
    const after = await service.load(ID);
    if (after.status !== "ok") throw new Error(after.status);
    expect((await service.removeOwnLabels(ID, ["auto-review-1"], ["auto-review-1"], after.state.generation)).status).toBe("applied");
  });

  it("is reachable from no route under the API", async () => {
    const sources: string[] = [];
    for (const dir of ["src/lib/video/production/api", "src/app/api/video"]) {
      for (const entry of await readdir(path.resolve(__dirname, "..", dir), { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && /\.tsx?$/.test(entry.name)) sources.push(await readFile(path.join(entry.parentPath, entry.name), "utf-8"));
      }
    }
    expect(sources.some((s) => /service\.(apply|beginRun|keepRun|keepInterruptedRun|removeOwnLabels)\(/.test(s))).toBe(false);
  });
});
