/**
 * Automatic production over HTTP (#284, under #278) through the real route
 * modules against isolated storage: only a person may start or control a run,
 * input is checked strictly, the production is created as the person with
 * brand and format fixed, views carry no local details, a forward edit
 * through the changes route makes the run reconcile exactly once, history
 * commands, recovery and run decisions reach it at once, and a person cannot resume
 * automatic production's own run as an agent run.
 */
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { restartApi } from "./helpers/api-contexts";
import { FAKE_CLAUDE, NARRATED_RESEARCH, NO_FINDINGS, NO_GRAPHICS, OUTLINE, SCRIPT, VERDICT, resetCalls } from "./helpers/autopilot-fixtures";
import { DEFAULT_BUDGET_USD } from "@/lib/video/autopilot/budget-limits";
import { isCaptionsClip } from "@/lib/video/capabilities/catalog";
import { planTrim } from "@/lib/video/studio/edits";
import type { Clip, Production } from "@/types/production";
import { graphicsVideo, learnedGraphic, remove, set, type GraphicsVideo } from "./helpers/graphics-videos";
import { registerFixtureMedia, registerMedia } from "./helpers/media-fixtures";
import { fakePipeline } from "./helpers/render-fixtures";

let claudePath = "";
vi.mock("@/lib/claude-path", () => ({
  isClaudeAvailable: () => true,
  getClaudePath: () => claudePath,
}));
// Where FFmpeg is missing (CI, #142), ffprobe is stood in for on the
// generated PNG stills only; tests/autopilot.test.ts pins the stand-in to
// real ffprobe wherever FFmpeg exists.
// A started run is narrated (#345): its research searches and reads pages. Both
// network boundaries answer with one synthetic page, so nothing leaves the machine.
vi.mock("@/lib/research/providers", () => ({
  configuredSearchProviders: () => [{ name: "brave", search: async () => ({ ok: true, urls: ["https://sleep.example/study"] }) }],
}));
vi.mock("@/lib/source-retrieval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/source-retrieval")>();
  const { NARRATED_PAGE: page } = await import("./helpers/autopilot-fixtures");
  return { ...actual, retrieveLinks: async (urls: string[]) => urls.map((url) => ({ url, host: page.host, ok: true, title: page.title, text: page.text, truncated: false })) };
});

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Routes = Record<string, Record<string, Handler | undefined>>;

const ORIGIN = "http://127.0.0.1:3000";
// The fake pipeline's output is not a real video: its check finds it unreadable
// where FFmpeg exists, and reports the missing tools where it does not (CI, #142).
const ENVIRONMENT_FINDING = expect.stringMatching(/^(unreadable_video|tools_missing)$/);

let workdir: string;
let originalCwd: string;
let fakeDir: string;
let routes: Routes;
let key: string;
let handlers: typeof import("@/lib/video/production/api/handlers");
let autopilot: typeof import("@/lib/video/production/api/autopilot-handlers");

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-autopilot-api-")));
  process.chdir(workdir);
  fakeDir = path.join(workdir, "fake-claude");
  await mkdir(fakeDir);
  claudePath = path.join(fakeDir, "claude.cjs");
  await writeFile(claudePath, FAKE_CLAUDE);
  await chmod(claudePath, 0o755);
  await writeFile(path.join(fakeDir, "output.json"), JSON.stringify(OUTLINE));
  await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
  await writeFile(path.join(fakeDir, "output-verifier.json"), JSON.stringify(VERDICT));
  await writeFile(path.join(fakeDir, "output-director.json"), JSON.stringify(SCRIPT));
  await writeFile(path.join(fakeDir, "output-critic.json"), JSON.stringify(NO_FINDINGS));
  await writeFile(path.join(fakeDir, "output-graphics-editor.json"), JSON.stringify(NO_GRAPHICS));
  process.env.FAKE_CLAUDE_DIR = fakeDir;
  const base = "@/app/api/video";
  routes = {
    start: await import(`${base}/autopilot/route`),
    read: await import(`${base}/productions/[id]/autopilot/route`),
    stop: await import(`${base}/productions/[id]/autopilot/stop/route`),
    resume: await import(`${base}/productions/[id]/autopilot/resume/route`),
    budget: await import(`${base}/productions/[id]/autopilot/budget/route`),
    retry: await import(`${base}/productions/[id]/autopilot/retry-narration/route`),
    assistant: await import(`${base}/productions/[id]/assistant/route`),
    turn: await import(`${base}/productions/[id]/assistant/[turnId]/route`),
    production: await import(`${base}/productions/[id]/route`),
    collection: await import(`${base}/productions/route`),
    changes: await import(`${base}/productions/[id]/changes/route`),
    runs: await import(`${base}/productions/[id]/runs/route`),
    undo: await import(`${base}/productions/[id]/undo/route`),
    redo: await import(`${base}/productions/[id]/redo/route`),
    labels: await import(`${base}/productions/[id]/labels/route`),
    restore: await import(`${base}/productions/[id]/labels/[name]/restore/route`),
    decision: await import(`${base}/productions/[id]/runs/[runId]/decision/route`),
    recover: await import(`${base}/productions/[id]/recover/route`),
    learned: (await import("@/app/api/brands/[id]/graphics/route")) as unknown as Routes[string],
  } as Routes;
  handlers = await import("@/lib/video/production/api/handlers");
  autopilot = await import("@/lib/video/production/api/autopilot-handlers");
  key = await handlers.apiContext().authority.humanKey();
});

afterAll(async () => {
  await restartApi();
  delete process.env.FAKE_CLAUDE_DIR;
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});

beforeEach(async () => {
  await restartApi();
  await rm(path.join(workdir, "data", "video"), { recursive: true, force: true });
  await resetCalls(fakeDir);
  await writeFile(path.join(fakeDir, "scenario"), "ok");
  await registerFixtureMedia(path.join(workdir, "data"));
  // The render runner is the test fake, so no FFmpeg or Chromium is needed.
  const ctx = handlers.apiContext();
  ctx.renders.stop();
  const { RenderJobs } = await import("@/lib/video/render/jobs");
  ctx.renders = new RenderJobs({ root: path.join(workdir, "data", "video-renders"), pipeline: fakePipeline(), backoff: () => 0 });
  await ctx.renders.start();
});

interface CallOptions {
  human?: boolean;
  token?: string;
  body?: unknown;
  params?: Record<string, string>;
  method?: string;
}

async function call(route: string, options: CallOptions = {}) {
  const method = options.method ?? (options.body !== undefined ? "POST" : "GET");
  const headers: Record<string, string> = { host: "127.0.0.1:3000" };
  if (options.human) headers["x-creatorbrio-human-key"] = key;
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  let body: string | undefined;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["content-type"] = "application/json";
  }
  const handler = routes[route][method];
  if (!handler) throw new Error(`${route} has no ${method}`);
  const response = await handler(new Request(`${ORIGIN}/api/video/autopilot`, { method, headers, body }), { params: Promise.resolve(options.params ?? {}) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, text };
}

const human = (route: string, options: CallOptions = {}) => call(route, { human: true, ...options });
const of = (id: string) => ({ params: { id } });
const controller = () => autopilot.autopilotFor(handlers.apiContext());
/** A narrated run's model calls the first time: research, a verification for each of its two grounded claims, the script. Nothing later calls again. */
// Research, two verifications, the script, one editorial review per chapter (two) and the choice of motion graphics (#531).
const FIRST_RUN_CALLS = 8;
const calls = async () => Number(await readFile(path.join(fakeDir, "calls"), "utf-8").catch(() => "0"));

async function start(body: Record<string, unknown> = { instruction: "Explain three habits\nfor better   sleep", format: "youtube" }) {
  const res = await human("start", { body });
  expect(res.status, res.text).toBe(201);
  return res.body.productionId as string;
}

describe("who may start and control a run", () => {
  it("refuses anyone without a credential and every agent", async () => {
    expect((await call("start", { body: { instruction: "x", format: "youtube" } })).status).toBe(401);
    for (const route of ["read", "stop", "resume"]) {
      expect((await call(route, { ...of("prod-footage"), ...(route === "read" ? {} : { body: {} }) })).status, route).toBe(401);
    }
    expect((await call("retry", { ...of("prod-footage"), body: { sceneId: "scene-1" } })).status).toBe(401);
    expect((await call("budget", { ...of("prod-footage"), method: "PUT", body: { capUsd: 3 } })).status).toBe(401);
    const created = await human("collection", { body: { production: (await import("./helpers/production-fixtures")).footageProduction() } });
    expect(created.status).toBe(201);
    const run = await human("runs", { body: {}, ...of("prod-footage") });
    const token = run.body.token as string;
    const asAgent = await call("start", { token, body: { instruction: "x", format: "youtube" } });
    expect(asAgent.status).toBe(403);
    for (const route of ["read", "stop", "resume"]) {
      const res = await call(route, { token, ...of("prod-footage"), ...(route === "read" ? {} : { body: {} }) });
      expect(res.status, route).toBe(403);
    }
    expect((await call("budget", { token, ...of("prod-footage"), method: "PUT", body: { capUsd: 3 } })).status).toBe(403);
    // Sending a charged narration once more is the person's word only (#366).
    expect((await call("retry", { token, ...of("prod-footage"), body: { sceneId: "scene-1" } })).status).toBe(403);
  });
});

describe("Try once more, for a take charged and not delivered (#366)", () => {
  it("records the person's press for that request and resumes, and refuses one with nothing to try once more", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const id = await start({ instruction: "Explain sleep", format: "youtube", narrationCharacters: 200_000 });
    await human("stop", { ...of(id), body: {} });
    const retry = (body: unknown) => human("retry", { ...of(id), body });
    for (const body of [{}, { sceneId: "not an id!" }, { sceneId: 3 }, { sceneId: "scene-1", fingerprint: "x" }]) expect((await retry(body)).status, JSON.stringify(body)).toBe(400);
    expect((await retry({ sceneId: "scene-1" })).body.error).toMatchObject({ code: "nothing_to_retry" });

    const { Ledger } = await import("@/lib/video/autopilot/ledger");
    const ledger = new Ledger(handlers.apiContext().store.root, id, "test");
    const record = (fingerprint: string, outputs: Record<string, string>, at: string, unit = "scene-1") => ({ kind: "narrate" as const, unit, fingerprint, status: "failed" as const, inputs: {}, outputs: { code: "audio_invalid", failure: "permanent", ...outputs }, changeSetId: null, findings: [], proposal: null, costUsd: null, model: null, failure: "x", at });
    // Possibly charged, or never charged: Resume is what sends those again, not this.
    await ledger.writeStep(record("f".repeat(64), { charged: "40", possiblyCharged: "true" }, "2026-12-01T00:00:00.000Z"));
    expect((await retry({ sceneId: "scene-1" })).status).toBe(409);
    await ledger.writeStep(record("f".repeat(64), { charged: "0" }, "2026-12-01T00:00:01.000Z"));
    expect((await retry({ sceneId: "scene-1" })).status).toBe(409);
    // Charged and not delivered: the press is recorded against that request, and the run resumes.
    await ledger.writeStep(record("f".repeat(64), { charged: "37" }, "2026-12-01T00:00:02.000Z"));
    expect((await retry({ sceneId: "scene-2" })).body.error).toMatchObject({ code: "nothing_to_retry" });
    const pressed = await retry({ sceneId: "scene-1" });
    expect(pressed.status, pressed.text).toBe(200);
    expect(pressed.body.run.state).toBe("running");
    expect((await ledger.readRun())!.narrationRetries).toEqual({ "scene-1": "f".repeat(64) });
    await human("stop", { ...of(id), body: {} });
    // Another scene's press is kept beside it, never in its place.
    await ledger.writeStep(record("e".repeat(64), { charged: "52" }, "2026-12-01T00:00:02.500Z", "scene-2"));
    expect((await retry({ sceneId: "scene-2" })).status).toBe(200);
    expect((await ledger.readRun())!.narrationRetries).toEqual({ "scene-1": "f".repeat(64), "scene-2": "e".repeat(64) });
    await human("stop", { ...of(id), body: {} });
    // Already tried once more: refused, whatever the page shows.
    await ledger.writeStep(record("f".repeat(64), { charged: "37", retried: "true" }, "2026-12-01T00:00:03.000Z"));
    expect((await retry({ sceneId: "scene-1" })).status).toBe(409);
    expect((await human("retry", { ...of("prod-footage"), body: { sceneId: "scene-1" } })).status).toBe(404);
  });
});

describe("starting from one instruction", () => {
  it("checks the instruction, format, brand and budget strictly", async () => {
    const refused = async (body: unknown) => {
      const res = await human("start", { body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      return res.body.error.code as string;
    };
    expect(await refused({ instruction: "   ", format: "youtube" })).toBe("invalid_field");
    // A creative direction may be long (#498): up to 10,000 characters after its spaces are tidied.
    expect(await refused({ instruction: "x".repeat(10_001), format: "youtube" })).toBe("invalid_field");
    expect(await refused({ instruction: `${"x".repeat(9_999)}\n\n\n\ny`, format: "youtube" })).toBe("invalid_field");
    expect(await refused({ instruction: 5, format: "youtube" })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "tiktok" })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", brandId: "no-such-brand" })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", budgetUsd: 0 })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", budgetUsd: 101 })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", by: "system" })).toBeTruthy();
    expect(await refused({ instruction: "A video", format: "youtube", extra: 1 })).toBe("unknown_field");
    expect(await refused({ instruction: "A\u0007video", format: "youtube" })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "toString" })).toBe("invalid_field");
    expect(await refused({ format: "youtube" })).toBeTruthy();
    // The intended length (#345): whole seconds inside the format's range.
    expect(await refused({ instruction: "A video", format: "instagram-reel", durationSeconds: 91 })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "instagram-reel", durationSeconds: 14 })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", durationSeconds: 60.5 })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", durationSeconds: "180" })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", durationSeconds: 1_801 })).toBe("invalid_field");
    // The shortest and longest it may run (#558): exactly two whole numbers, inside the format, around the length, not too close.
    for (const durationRange of [null, [240, 420], {}, { min: 240 }, { min: 240, max: 420, aim: 300 }, { min: "240", max: 420 }, { min: 240.5, max: 420 }, { min: 29, max: 420 }, { min: 240, max: 1_801 }, { min: 301, max: 420 }, { min: 240, max: 299 }, { min: 280, max: 324 }]) {
      expect(await refused({ instruction: "A video", format: "youtube", durationSeconds: 300, durationRange }), JSON.stringify(durationRange)).toBe("invalid_field");
    }
    expect(await refused({ instruction: "A video", format: "youtube", durationRange: { min: 240, max: 420 } })).toBe("invalid_field");
    // The narration cap (#348): a whole number of characters from 1 to 200,000.
    for (const narrationCharacters of [0, -1, 200_001, 2.5, "5000", null]) {
      expect(await refused({ instruction: "A video", format: "youtube", narrationCharacters })).toBe("invalid_field");
    }
  });

  it("sets the brief's target from the intended length, kept inside the format's range", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const target = async (body: Record<string, unknown>) => {
      const id = await start({ instruction: "Explain sleep", ...body });
      const production = (await human("production", of(id))).body.production;
      await human("stop", { ...of(id), body: {} });
      return production.brief.targetDurationMs;
    };
    expect(await target({ format: "youtube", durationSeconds: 180 })).toEqual({ min: 153_000, max: 207_000 });
    expect(await target({ format: "instagram-reel", durationSeconds: 90 })).toEqual({ min: 77_000, max: 90_000 });
    expect(await target({ format: "instagram-reel" })).toEqual({ min: 15_000, max: 90_000 });
    expect(await target({ format: "youtube" })).toEqual({ min: 30_000, max: 600_000 });
    expect(await target({ format: "youtube", durationSeconds: 600 })).toEqual({ min: 510_000, max: 690_000 });
    // Any whole second, and the person's own range in place of the 15% (#558).
    expect(await target({ format: "youtube", durationSeconds: 450 })).toEqual({ min: 383_000, max: 518_000 });
    expect(await target({ format: "youtube", durationSeconds: 300, durationRange: { min: 240, max: 420 } })).toEqual({ min: 240_000, max: 420_000 });
  });

  it("creates the production as the person, brand and format fixed, and starts the run", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const id = await start();
    const production = (await human("production", of(id))).body.production;
    expect(production).toMatchObject({ workflow: "script", brandId: "default", format: { width: 1920, height: 1080 } });
    // Its line breaks are kept (#498); runs of spaces become one, and the name is one line.
    expect(production.brief.objective).toMatchObject({ value: "Explain three habits\nfor better sleep", source: "explicit" });
    expect(production.name).toBe("Explain three habits for better sleep");

    const read = await human("read", of(id));
    expect(read.status).toBe(200);
    // The view is a fixed set of fields: nothing else from the run record reaches a client.
    expect(Object.keys(read.body.run).sort()).toEqual(["active", "budget", "draft", "passes", "progress", "reason", "report", "source", "state"]);
    // A web run reads no collection. Once its pass begins (held at its first call) it reports its progress: under way, no step finished yet (#498).
    expect(read.body.run.source).toBeNull();
    let progress = read.body.run.progress;
    // The pass recovers and reloads before it enters its first phase, so the phase is waited for, not assumed.
    for (let i = 0; (progress === null || progress.current === null) && i < 200; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      progress = (await human("read", of(id))).body.run.progress;
    }
    expect(progress).toEqual({ startedAt: expect.any(String), steps: [], current: "research" });
    expect(Object.keys(read.body.run.budget).sort()).toEqual(["capUsd", "estimate", "narrationCapCharacters", "narrationCharacters", "narrationUncertainCharacters", "otherPaidUsd", "spentUsd", "uncertainUsd"]);
    expect(read.body.run).toMatchObject({ budget: { capUsd: DEFAULT_BUDGET_USD, estimate: true } });
    expect(read.text).not.toContain(workdir);

    expect((await human("stop", { ...of(id), body: { extra: 1 } })).status).toBe(400);
    expect((await human("resume", { ...of(id), body: { extra: 1 } })).status).toBe(400);
    const stopped = await human("stop", { ...of(id), body: {} });
    expect(stopped.body.run.state).toBe("stopped");
    // A stopped run has no pass under way, so no progress.
    expect((await human("read", of(id))).body.run.progress).toBeNull();
    const resumed = await human("resume", { ...of(id), body: {} });
    expect(resumed.status).toBe(200);
    await human("stop", { ...of(id), body: {} });

    expect((await human("budget", { ...of(id), method: "PUT", body: { capUsd: 5 } })).body.run.budget.capUsd).toBe(5);
    expect((await human("budget", { ...of(id), method: "PUT", body: { capUsd: -1 } })).status).toBe(400);
    expect((await human("budget", { ...of(id), method: "PUT", body: { capUsd: 5, extra: 1 } })).status).toBe(400);
  });

  it("carries the narration cap into the run, and sets either cap or both, refusing an empty or out-of-range one before changing either (#348)", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const silent = await start();
    expect((await human("read", of(silent))).body.run.budget).toMatchObject({ narrationCapCharacters: null, narrationCharacters: 0, narrationUncertainCharacters: 0 });
    await human("stop", { ...of(silent), body: {} });

    const id = await start({ instruction: "Explain sleep", format: "youtube", narrationCharacters: 200_000 });
    expect((await human("read", of(id))).body.run.budget).toMatchObject({ capUsd: DEFAULT_BUDGET_USD, narrationCapCharacters: 200_000, narrationCharacters: 0 });
    await human("stop", { ...of(id), body: {} });

    const budget = (body: unknown) => human("budget", { ...of(id), method: "PUT", body });
    const empty = await budget({});
    expect(empty.status).toBe(400);
    expect(empty.body.error).toMatchObject({ code: "missing_field", fields: ["capUsd", "narrationCharacters"] });
    for (const narrationCharacters of [0, 200_001, 2.5, "5000"]) {
      const res = await budget({ narrationCharacters });
      expect(res.status, String(narrationCharacters)).toBe(400);
      expect(res.body.error.code).toBe("invalid_budget");
    }
    // Neither changes when one of the two is refused.
    expect((await budget({ capUsd: 5, narrationCharacters: 0 })).body.error.code).toBe("invalid_budget");
    expect((await budget({ capUsd: 0, narrationCharacters: 5000 })).body.error.code).toBe("invalid_budget");
    expect((await human("read", of(id))).body.run.budget).toMatchObject({ capUsd: DEFAULT_BUDGET_USD, narrationCapCharacters: 200_000 });

    expect((await budget({ narrationCharacters: 5000 })).body.run.budget).toMatchObject({ capUsd: DEFAULT_BUDGET_USD, narrationCapCharacters: 5000 });
    expect((await budget({ capUsd: 3, narrationCharacters: 6000 })).body.run.budget).toMatchObject({ capUsd: 3, narrationCapCharacters: 6000 });
    expect((await budget({ capUsd: 4 })).body.run.budget).toMatchObject({ capUsd: 4, narrationCapCharacters: 6000 });
    // The stopped run stays stopped: a cap goes on only when the person presses Resume.
    expect((await human("read", of(id))).body.run.state).toBe("stopped");
    expect((await human("budget", { ...of("prod-footage"), method: "PUT", body: { narrationCharacters: 5000 } })).body.error.code).toBe("no_run");
  });

  it("snapshots the brand's narration default as the production's voice, which later brand changes never touch (#347)", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const { createBrand, getBrandById, updateBrandById } = await import("@/lib/brand");
    const brand = await createBrand({ name: "Narrated brand", narration: { engine: "elevenlabs", voiceId: "brand-voice", model: "eleven_v4", pronunciations: { Lovell: "LUV-ul" } } });
    const id = await start({ instruction: "Explain Apollo 13", format: "youtube", brandId: brand.id });
    const expected = { voiceId: "brand-voice", engine: "elevenlabs", model: "eleven_v4", lexiconId: null, defaultDirection: { rate: 1, pronunciations: { Lovell: "LUV-ul" } } };
    expect((await human("production", of(id))).body.production.voice).toEqual(expected);
    await updateBrandById(brand.id, { narration: { engine: "elevenlabs", voiceId: "another-voice" } });
    expect((await getBrandById(brand.id))!.narration).toEqual({ engine: "elevenlabs", voiceId: "another-voice" });
    expect((await human("production", of(id))).body.production.voice).toEqual(expected);
    await human("stop", { ...of(id), body: {} });
  });

  it("carries the person's budget and brand into the run and the production, at the limits exactly", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const { createBrand } = await import("@/lib/brand");
    const brand = await createBrand({ name: "Second brand" });
    const id = await start({ instruction: "Explain sleep", format: "instagram-reel", brandId: brand.id, budgetUsd: 0.5 });
    expect((await human("read", of(id))).body.run.budget.capUsd).toBe(0.5);
    expect((await human("production", of(id))).body.production).toMatchObject({ brandId: brand.id, format: { width: 1080, height: 1920 } });
    await human("stop", { ...of(id), body: {} });

    // A brand without a narration default gives a production without a voice.
    expect((await human("production", of(id))).body.production.voice).toBeNull();

    const longest = await start({ instruction: "a".repeat(10_000), format: "youtube", budgetUsd: 50 });
    expect((await human("read", of(longest))).body.run.budget.capUsd).toBe(50);
    await human("stop", { ...of(longest), body: {} });
  });

  it("stores a long creative direction whole, with its paragraphs, and names the production from the working title (#498)", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const paragraph = "Open on the moment the plan falls apart, then go back to the morning that started it. ";
    const direction = `Video type: character analysis.\r\n\r\n${paragraph.repeat(60).trim()}\n\n\n\nAvoid:\tspoilers   past the first act.`;
    const id = await start({ instruction: direction, format: "youtube", title: "  The plan that fell apart  " });
    const production = (await human("production", of(id))).body.production;
    const stored = production.brief.objective.value as string;
    expect(stored).toBe(`Video type: character analysis.\n\n${paragraph.repeat(60).trim()}\n\nAvoid: spoilers past the first act.`);
    expect(stored.length).toBeGreaterThan(5_000);
    expect(production.name).toBe("The plan that fell apart");
    await human("stop", { ...of(id), body: {} });
    for (const title of ["", "   ", "two\nlines", "x".repeat(121), 5]) {
      const res = await human("start", { body: { instruction: "A video", format: "youtube", title } });
      expect(res.status, JSON.stringify(title)).toBe(400);
      expect(res.body.error.code).toBe("invalid_field");
    }
  });

  it("derives the narration cap from the length when narration is turned on without one (#498)", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const { defaultNarrationCharacters } = await import("@/lib/video/autopilot/budget-limits");
    const derived = await start({ instruction: "Explain sleep", format: "youtube", durationSeconds: 300, narration: true });
    expect((await human("read", of(derived))).body.run.budget.narrationCapCharacters).toBe(defaultNarrationCharacters(300));
    expect(defaultNarrationCharacters(300)).toBe(13_500);
    await human("stop", { ...of(derived), body: {} });
    // Without a stated length, the allowance covers the format's longest.
    const longest = await start({ instruction: "Explain sleep", format: "instagram-reel", narration: true });
    expect((await human("read", of(longest))).body.run.budget.narrationCapCharacters).toBe(defaultNarrationCharacters(90));
    await human("stop", { ...of(longest), body: {} });
    const youtube = await start({ instruction: "Explain sleep", format: "youtube", narration: true });
    expect((await human("read", of(youtube))).body.run.budget.narrationCapCharacters).toBe(defaultNarrationCharacters(600));
    await human("stop", { ...of(youtube), body: {} });
    // With a range, it covers the length the script is written to, the middle of it (#558).
    const ranged = await start({ instruction: "Explain sleep", format: "youtube", durationSeconds: 300, durationRange: { min: 240, max: 420 }, narration: true });
    expect((await human("read", of(ranged))).body.run.budget.narrationCapCharacters).toBe(defaultNarrationCharacters(330));
    await human("stop", { ...of(ranged), body: {} });
    // A figure the person chose wins; narration turned off is silent, as no cap always was.
    const chosen = await start({ instruction: "Explain sleep", format: "youtube", narration: true, narrationCharacters: 2_000 });
    expect((await human("read", of(chosen))).body.run.budget.narrationCapCharacters).toBe(2_000);
    await human("stop", { ...of(chosen), body: {} });
    const off = await start({ instruction: "Explain sleep", format: "youtube", narration: false });
    expect((await human("read", of(off))).body.run.budget.narrationCapCharacters).toBeNull();
    await human("stop", { ...of(off), body: {} });
    for (const body of [{ narration: "yes" }, { narration: false, narrationCharacters: 2_000 }]) {
      const res = await human("start", { body: { instruction: "A video", format: "youtube", ...body } });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it("stores a local voice chosen for the video as the production's own, keeping the brand's, and refuses any other engine (#502)", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const chosen = await start({ instruction: "Explain sleep", format: "youtube", narration: true, voice: { engine: "local", voiceId: "bm_george" } });
    const { voice } = (await human("production", of(chosen))).body.production as { voice: { engine: string; voiceId: string } | null };
    expect(voice).toMatchObject({ engine: "local", voiceId: "bm_george" });
    await human("stop", { ...of(chosen), body: {} });
    // Without one, the brand's narration default is the voice, as before.
    const plain = await start({ instruction: "Explain sleep", format: "youtube", narration: true });
    const brandVoice = ((await human("production", of(plain))).body.production as { voice: { voiceId: string } | null }).voice;
    expect(brandVoice?.voiceId ?? null).not.toBe("bm_george");
    await human("stop", { ...of(plain), body: {} });
    for (const voice of [{ engine: "elevenlabs", voiceId: "rachel" }, { engine: "local", voiceId: "../x" }, { engine: "local" }, { engine: "local", voiceId: "v", model: "m" }, "bm_george", null]) {
      const res = await human("start", { body: { instruction: "A video", format: "youtube", narration: true, voice } });
      expect(res.status, JSON.stringify(voice)).toBe(400);
      expect(res.body.error.code, JSON.stringify(voice)).toBe("invalid_field");
    }
    const silent = await human("start", { body: { instruction: "A video", format: "youtube", narration: false, voice: { engine: "local", voiceId: "bm_george" } } });
    expect(silent.status).toBe(400);
    // A brand whose own voice is ElevenLabs, with a model, a rate and its words: the local voice keeps the words only, and the brand is unchanged.
    const { createBrand, getBrandById } = await import("@/lib/brand");
    const own = { engine: "elevenlabs" as const, voiceId: "brand-voice", model: "eleven_v4", direction: { rate: 1.1, energy: "calm" as const }, pronunciations: { Lovell: "LUV-ul" } };
    const brand = await createBrand({ name: "Paid voice brand", narration: own });
    const local = await start({ instruction: "Explain Apollo 13", format: "youtube", brandId: brand.id, narration: true, voice: { engine: "local", voiceId: "bm_george" } });
    expect((await human("production", of(local))).body.production.voice).toEqual({ voiceId: "bm_george", engine: "local", lexiconId: null, defaultDirection: { rate: 1, pronunciations: { Lovell: "LUV-ul" } } });
    expect((await getBrandById(brand.id))!.narration).toEqual(own);
    await human("stop", { ...of(local), body: {} });
  });

  it("names the production from the instruction without splitting a character", { timeout: 60_000 }, async () => {
    const id = await start({ instruction: `${"a".repeat(58)}\u{1F600} and a few more words`, format: "youtube" });
    const { name } = (await human("production", of(id))).body.production as { name: string };
    expect(name.endsWith("…")).toBe(true);
    expect(name).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    await controller().idle(id);
  });

  it("answers a production made by hand with no run, and 404 only for a production that does not exist", async () => {
    const created = await human("collection", { body: { production: (await import("./helpers/production-fixtures")).footageProduction() } });
    expect(created.status).toBe(201);
    const none = await human("read", of("prod-footage"));
    expect(none.status, none.text).toBe(200);
    expect(none.body).toEqual({ run: null });
    for (const route of ["stop", "resume"]) {
      const res = await human(route, { ...of("prod-footage"), body: {} });
      expect(res.status, route).toBe(404);
      expect(res.body.error.code, route).toBe("no_run");
    }
    expect((await human("budget", { ...of("prod-footage"), method: "PUT", body: { capUsd: 3 } })).body.error.code).toBe("no_run");
    const missing = await human("read", of("nothing-here"));
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("not_found");
  });
});

describe("starting from a source collection (#471)", () => {
  // Each test has its own collection and media: membership lives on the media's records, which stay in the shared data folder.
  let made = 0;
  let COLLECTION = "";
  const media = (n: number) => createHash("sha256").update(`synthetic source media ${n}`).digest("hex");
  const dataDir = () => path.join(workdir, "data");

  /** A long film's transcript and shots: 1,500 spoken sentences, about 73,000 characters, over 28 minutes. */
  function longFilm(mediaId: string) {
    const words: { id: string; text: string; startUs: number; endUs: number; kind: "word" }[] = [];
    const utterances: { id: string; wordIds: string[] }[] = [];
    for (let s = 0; s < 1_500; s++) {
      const ids: string[] = [];
      for (const text of ["The", "signal", "came", "back", "at", "dawn", "and", "nobody", "answered."]) {
        const at = words.length * 140_000;
        const id = `w${String(words.length + 1).padStart(6, "0")}`;
        words.push({ id, text, startUs: at, endUs: at + 100_000, kind: "word" });
        ids.push(id);
      }
      utterances.push({ id: `s${String(s + 1).padStart(5, "0")}`, wordIds: ids });
    }
    const end = words.length * 140_000;
    const shots = Array.from({ length: Math.ceil(end / 20_000_000) }, (_, i) => ({ id: `shot${String(i + 1).padStart(4, "0")}`, startUs: i * 20_000_000, endUs: Math.min(end, (i + 1) * 20_000_000) }));
    return { durationUs: end, transcript: { mediaId, engine: "fixture-subtitles", language: "en", words, utterances, corrections: [] }, shots };
  }

  /** A collection holding the given media, and the fixture's analysis published for the ones transcribed, as the analysers publish it; a long film's own. */
  async function collection(ids: string[], transcribed: string[], long: string[] = []): Promise<void> {
    const { CollectionStore } = await import("@/lib/video/media/collections");
    const { analyserKey, SHOTS, SHOTS_FILE, SUBTITLES, TRANSCRIPT_FILE } = await import("@/lib/video/library/analysers");
    const { fixtureSnapshot } = await import("./helpers/source-library-fixture");
    await registerMedia(dataDir(), ids.map((mediaId) => ({ mediaId, kind: "video" as const, durationUs: long.includes(mediaId) ? longFilm(mediaId).durationUs : 24_000_000 })));
    const store = new CollectionStore(handlers.apiContext().media);
    COLLECTION = `signal-shorts-${++made}`;
    await store.create({ id: COLLECTION, title: "Signal shorts", rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Synthetic clips, no real film"], use: "internal-only", note: null } });
    for (const id of ids) await store.addMedia(COLLECTION, id);
    for (const id of transcribed) {
      const analysis = long.includes(id) ? longFilm(id) : fixtureSnapshot(id).analyses[0];
      const place = (identity: { id: string; version: string }) => path.join(dataDir(), "video-media", "objects", id, "analysis", encodeURIComponent(analyserKey(identity)));
      await mkdir(place(SUBTITLES), { recursive: true });
      await mkdir(place(SHOTS), { recursive: true });
      await writeFile(path.join(place(SUBTITLES), TRANSCRIPT_FILE), JSON.stringify({ stream: null, transcript: analysis.transcript, none: null }));
      await writeFile(path.join(place(SHOTS), SHOTS_FILE), JSON.stringify({ threshold: 0.3, shots: analysis.shots }));
    }
  }

  const runOf = async (id: string) => {
    const { Ledger } = await import("@/lib/video/autopilot/ledger");
    return new Ledger(handlers.apiContext().store.root, id, "test").readRun();
  };

  it("creates a hybrid production whose run keeps the collection, and researches the collection's transcripts", { timeout: 60_000 }, async () => {
    await collection([media(1)], [media(1)]);
    await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify({ claims: [] }));
    try {
      const id = await start({ instruction: "Make a short film essay about waiting for a signal", format: "youtube", collectionId: COLLECTION });
      await controller().idle(id);
      const production = (await human("production", of(id))).body.production;
      expect(production).toMatchObject({ workflow: "hybrid", brandId: "default" });
      expect((await runOf(id))!.source).toEqual({ collectionId: COLLECTION, choosesFootage: true, readsSeen: true, treats: true, correctsOnly: true, steadySound: true, craft: true });
      // Set when the run starts, and never on one there is already.
      expect(await controller().start(id, 5, { pipeline: "narrated" })).toMatchObject({ ok: false, code: "already_started" });
      // The researcher was given the collection's transcript, never a web page.
      const input = await readFile(path.join(fakeDir, "stdin-researcher"), "utf-8");
      expect(input).toContain("The signal came back at dawn.");
      expect(input).not.toContain("sleep.example");
    } finally {
      await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
    }
  });

  it("reviews its chapters with all the viewer has met, and rewrites nothing for a finding that is not about truth (#580)", { timeout: 60_000 }, async () => {
    await collection([media(20)], [media(20)]);
    const DAWN = "The signal came back at dawn.";
    const says = (role: string, ...lines: string[]) => ({ kind: "narrator", role, lines: lines.map((text) => ({ text, claims: [], tone: null, pause: null, picture: null })) });
    const OPENING = "Weeks go by in that room with nothing on the radio, and then, on a morning like any other, somebody says the one thing nobody expected to hear again.";
    const written = {
      hooks: [{ text: OPENING, technique: "story", rationale: "It starts there." }],
      chapters: [
        { title: "The signal", sections: [says("hook", OPENING), { kind: "dialogue", role: "point", room: 2, lines: [{ claim: "C1", quotation: DAWN }] }] },
        { title: "The door", sections: [says("summary", "Which is a strange thing to be afraid of, once you have spent that long waiting for it, and yet nobody goes anywhere near the door.", "And that is the part I keep coming back to, long after the rest of it has faded, because the quiet was never really the hard part.")] },
      ],
    };
    const answers = { researcher: { claims: [{ text: "Someone says the signal came back at dawn.", sensitive: false, evidence: [{ document: "D1", quote: DAWN }] }] }, director: written, editor: NO_FINDINGS, critic: { findings: [{ line: null, rubric: "structure", severity: "material", problem: "Nobody has said why they are afraid.", fix: "Add a line that says it." }] } };
    for (const [role, value] of Object.entries(answers)) await writeFile(path.join(fakeDir, `output-${role}.json`), JSON.stringify(value));
    await rm(path.join(fakeDir, "roles"), { force: true });
    try {
      const id = await start({ instruction: "Make a short film essay about waiting for a signal", format: "youtube", collectionId: COLLECTION });
      await controller().idle(id);
      const { run } = (await human("read", of(id))).body;
      expect(run.reason ?? "").toBe("");
      expect((await readFile(path.join(fakeDir, "roles"), "utf-8")).split("\n").filter((role) => /critic|repairer|corrector/.test(role))).toEqual(["critic", "critic"]);
      expect(await readFile(path.join(fakeDir, "stdin-critic"), "utf-8")).toContain(`The film plays, in its own words:\n<untrusted-page-content>\n${DAWN}\n</untrusted-page-content>\n\nThe film then stays on the scene for up to 2.0 seconds.`);
      expect(run.report.findings.filter((f: { code: string }) => f.code.startsWith("editorial_")).map((f: { code: string; severity: string }) => [f.code, f.severity])).toEqual(Array(2).fill(["editorial_note", "info"]));
    } finally {
      await rm(path.join(fakeDir, "output-editor.json"));
      await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
      await writeFile(path.join(fakeDir, "output-director.json"), JSON.stringify(SCRIPT));
      await writeFile(path.join(fakeDir, "output-critic.json"), JSON.stringify(NO_FINDINGS));
    }
  });

  it("refuses an unknown or malformed collection, and one with no transcribed media, before creating anything", async () => {
    await collection([media(3), media(4)], []);
    const productions = async () => (await readdir(path.join(dataDir(), "video")).catch(() => [] as string[])).filter((name) => name.startsWith("auto"));
    const before = await productions();
    for (const [collectionId, message] of [
      ["no-such-collection", /one of your source collections/],
      ["../escape", /one of your source collections/],
      [5, /one of your source collections/],
      ["", /one of your source collections/],
      [COLLECTION, /no transcribed media yet/],
    ] as const) {
      const res = await human("start", { body: { instruction: "A video", format: "youtube", collectionId } });
      expect(res.status, String(collectionId)).toBe(400);
      expect(res.body.error.code).toBe("invalid_field");
      expect(res.body.error.message).toMatch(message);
    }
    expect(await productions()).toEqual(before);
  });

  it("scopes a run to the media the person chose, so research reads only theirs (#498)", { timeout: 60_000 }, async () => {
    await collection([media(6), media(7)], [media(6), media(7)]);
    await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify({ claims: [] }));
    const documents = async () => Number(/Documents \((\d+)\):/.exec(await readFile(path.join(fakeDir, "stdin-researcher"), "utf-8"))![1]);
    try {
      const all = await start({ instruction: "A film essay about waiting", format: "youtube", collectionId: COLLECTION });
      await controller().idle(all);
      const both = await documents();
      const one = await start({ instruction: "A film essay about waiting", format: "youtube", collectionId: COLLECTION, mediaIds: [media(7)] });
      await controller().idle(one);
      expect(await documents()).toBe(both / 2);
      expect((await runOf(one))!.source).toEqual({ collectionId: COLLECTION, mediaIds: [media(7)], choosesFootage: true, readsSeen: true, treats: true, correctsOnly: true, steadySound: true, craft: true });
      expect((await human("read", of(one))).body.run.source).toEqual({ collectionId: COLLECTION, mediaIds: [media(7)] });
      expect((await human("read", of(all))).body.run.source).toEqual({ collectionId: COLLECTION, mediaIds: null });
    } finally {
      await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
    }
  });

  it("refuses footage more than one research call reads before creating anything, and starts once fewer films are chosen (#498)", { timeout: 60_000 }, async () => {
    const [first, second] = [media(11), media(12)];
    await collection([first, second], [first, second], [first, second]);
    const productions = async () => (await readdir(path.join(dataDir(), "video")).catch(() => [] as string[])).filter((name) => name.startsWith("auto"));
    const before = await productions();
    for (const body of [{ collectionId: COLLECTION }, { collectionId: COLLECTION, mediaIds: [first, second] }]) {
      const res = await human("start", { body: { instruction: "A film essay about waiting", format: "youtube", ...body } });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error).toEqual({ code: "source_too_large", message: "the chosen footage is more than one research pass reads, and none of it has been watched yet to be searched; choose fewer films" });
    }
    expect(await productions()).toEqual(before);
    await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify({ claims: [] }));
    try {
      const one = await start({ instruction: "A film essay about waiting", format: "youtube", collectionId: COLLECTION, mediaIds: [first] });
      await controller().idle(one);
      expect((await runOf(one))!.source).toEqual({ collectionId: COLLECTION, mediaIds: [first], choosesFootage: true, readsSeen: true, treats: true, correctsOnly: true, steadySound: true, craft: true });
    } finally {
      await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
    }
  });

  it("starts from footage of any size once some of it is watched, and research then finds its scenes (#537)", { timeout: 60_000 }, async () => {
    const { storedMoment, understoodFilm } = await import("./helpers/understanding-fixtures");
    const [first, second] = [media(40), media(41)];
    await collection([first, second], [first, second], [first, second]);
    const { shots } = longFilm(first);
    await understoodFilm(dataDir(), first, shots, [storedMoment(shots, 1, 0, shots.length - 1, { seen: "A boat leaves without its crew." })]);
    // What is watched is searched for an idea, which is then tested against what was found (#585).
    const idea = { question: "Who is left?", thesis: "Leaving is the kind thing.", obvious: "They were forgotten.", proof: [{ video: "Film", event: "A boat leaves.", changes: "It is chosen." }], against: "Nobody waves.", ending: "The empty quay." };
    await writeFile(path.join(fakeDir, "output-idea.json"), JSON.stringify({ everybody: "A tour of the harbour.", ideas: [idea], best: 1, why: "It can be seen.", searches: [{ for: "Who is left behind", notes: ["A boat leaves."], words: ["boat"] }] }));
    const event = { event: "The boat leaves", link: "cause", entries: [1], insight: "It is chosen.", believes: "It was planned.", newcomer: null, heard: null, whyHeard: null };
    await writeFile(path.join(fakeDir, "output-treatment.json"), JSON.stringify({ tested: "It held.", title: "The boat", question: "Who is left?", thesis: "Leaving is the kind thing.", events: [event], withheld: "Why.", opening: { entry: 1, thought: "It goes." }, ending: { entry: 1, unsaid: "Why." }, echo: "The boat.", spare: [], seconds: 45 }));
    await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify({ claims: [] }));
    try {
      const id = await start({ instruction: "A film essay about waiting", format: "youtube", collectionId: COLLECTION });
      await controller().idle(id);
      expect(await readFile(path.join(fakeDir, "stdin-treatment"), "utf-8")).toContain("A boat leaves without its crew.");
    } finally {
      await writeFile(path.join(fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
    }
  });

  it("refuses media outside the collection, untranscribed, repeated or without a collection, before creating anything (#498)", async () => {
    await collection([media(8), media(9)], [media(8)]);
    const productions = async () => (await readdir(path.join(dataDir(), "video")).catch(() => [] as string[])).filter((name) => name.startsWith("auto"));
    const before = await productions();
    for (const body of [
      { collectionId: COLLECTION, mediaIds: [] },
      { collectionId: COLLECTION, mediaIds: [media(1)] },
      { collectionId: COLLECTION, mediaIds: [media(8), media(8)] },
      { collectionId: COLLECTION, mediaIds: [media(9)] },
      { collectionId: COLLECTION, mediaIds: media(8) },
      { mediaIds: [media(8)] },
    ]) {
      const res = await human("start", { body: { instruction: "A video", format: "youtube", ...body } });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe("invalid_field");
    }
    expect(await productions()).toEqual(before);
  });

  it("puts a balance for one video in that video's own playbook, leaves the brand alone, and refuses a malformed one before creating anything (#514)", { timeout: 60_000 }, async () => {
    const { createBrand, getBrandById, updateBrandById } = await import("@/lib/brand");
    await collection([media(13)], [media(13)]);
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const own = { dialogueSeconds: 30, breathingSeconds: 15, pictures: { dialogue: 10, moving: 25, stills: 30, graphics: 20, other: 15 } };
    const mix = { dialogueSeconds: 90, breathingSeconds: 0, pictures: { dialogue: 30, moving: 30, stills: 40, graphics: 0, other: 0 } };
    const brand = await createBrand({ name: "Second Look", playbook: { tone: "Dry", mix: own } });
    const plain = await createBrand({ name: "Plain" });
    const before = JSON.stringify(await getBrandById(brand.id));
    const body = { instruction: "A film essay about waiting", format: "youtube", collectionId: COLLECTION, brandId: brand.id };
    const playbookOf = async (over: Record<string, unknown>) => {
      const id = await start({ ...body, ...over });
      await human("stop", { ...of(id), body: {} });
      return { id, playbook: ((await human("production", of(id))).body.production as Production).brief.playbook };
    };
    const changed = await playbookOf({ mix });
    expect(changed.playbook).toEqual({ tone: "Dry", mix });
    expect((await playbookOf({})).playbook).toEqual({ tone: "Dry", mix: own });
    // The brand's playbook switched off, or none at all: the video's holds the balance and nothing else.
    expect((await playbookOf({ mix, playbook: false })).playbook).toEqual({ mix });
    expect((await playbookOf({ mix, brandId: plain.id })).playbook).toEqual({ mix });
    expect(JSON.stringify(await getBrandById(brand.id))).toBe(before);
    // Changing the brand afterwards does not change what the person started.
    await updateBrandById(brand.id, { playbook: { tone: "Tender" } });
    expect(((await human("production", of(changed.id))).body.production as Production).brief.playbook).toEqual({ tone: "Dry", mix });

    const productions = async () => (await readdir(path.join(dataDir(), "video"))).filter((name) => name.startsWith("auto"));
    const made = await productions();
    for (const bad of [null, "more", {}, { dialogueSeconds: 30 }, { dialogueSeconds: 290, breathingSeconds: 10 }, { ...mix, voice: "x" }, { ...mix, pictures: { ...mix.pictures, stills: 41 } }, { ...mix, pictures: { stills: 100 } }]) {
      const res = await human("start", { body: { ...body, mix: bad } });
      expect([res.status, res.body.error.code], JSON.stringify(bad)).toEqual([400, "invalid_field"]);
    }
    // A video about a topic has no footage to share its time with.
    expect((await human("start", { body: { instruction: "x", format: "youtube", mix } })).body.error.message).toContain("collectionId");
    // And only a person chooses it.
    expect((await call("start", { body: { ...body, mix } })).status).toBeGreaterThanOrEqual(401);
    expect(await productions()).toEqual(made);
  });

  it("refuses footage on a drive that is away as that, before creating anything (#505)", async () => {
    await collection([media(21), media(22)], [media(21)]);
    const record = path.join(dataDir(), "video-media", "objects", media(22), "record.json");
    await writeFile(record, JSON.stringify({ ...JSON.parse(await readFile(record, "utf-8")), source: { path: "/nonexistent/drive/e2.mkv", workDir: "/nonexistent/drive/index" } }));
    // The registry reads its records again once their folder's time moves, as its own rewrites make it.
    await utimes(path.join(dataDir(), "video-media", "objects"), new Date(), new Date(Date.now() + 1000));
    const productions = async () => (await readdir(path.join(dataDir(), "video")).catch(() => [] as string[])).filter((name) => name.startsWith("auto"));
    const before = await productions();
    const res = await human("start", { body: { instruction: "A video", format: "youtube", collectionId: COLLECTION, mediaIds: [media(22)] } });
    expect([res.status, res.body.error.code]).toEqual([409, "source_unavailable"]);
    expect(await productions()).toEqual(before);
  });

  it("finds a line in a collection's transcripts for a person, with its time and scene, and refuses agents and bad queries (#498)", async () => {
    await collection([media(10)], [media(10)]);
    const { GET } = await import("@/app/api/video/library/collections/[id]/search/route");
    const search = async (q: string, headers: Record<string, string> = { "x-creatorbrio-human-key": key }, id = COLLECTION) => {
      const res = await GET(new Request(`${ORIGIN}/api/video/library/collections/${id}/search?q=${encodeURIComponent(q)}`, { headers: { host: "127.0.0.1:3000", ...headers } }), { params: Promise.resolve({ id }) });
      return { status: res.status, body: await res.json() };
    };
    const found = await search("signal came back");
    expect(found.status).toBe(200);
    expect(found.body.hits.length).toBeGreaterThan(0);
    const hit = found.body.hits[0];
    expect(hit).toMatchObject({ mediaId: media(10), text: expect.stringMatching(/signal came back/i), sentence: expect.stringContaining("signal came back") });
    expect(hit.endUs).toBeGreaterThan(hit.startUs);
    expect(JSON.stringify(found.body)).not.toContain(workdir);
    expect((await search("no such words anywhere")).body.hits).toEqual([]);
    expect((await search("")).status).toBe(400);
    expect((await search("x".repeat(201))).status).toBe(400);
    expect((await search("signal", { "x-creatorbrio-human-key": key }, "no-such-collection")).status).toBe(404);
    expect((await search("signal", {})).status).toBe(401);
    // The Studio page itself searches with no credential (#493), and an agent's run token is refused.
    expect((await search("signal came back", { "x-creatorbrio-request": "studio", "sec-fetch-site": "same-origin" })).status).toBe(200);
    expect((await human("collection", { body: { production: (await import("./helpers/production-fixtures")).footageProduction() } })).status).toBe(201);
    const token = (await human("runs", { body: {}, ...of("prod-footage") })).body.token as string;
    const asAgent = await search("signal came back", { authorization: `Bearer ${token}` });
    expect(asAgent.status).toBe(403);
    expect(asAgent.body.error.code).toBe("forbidden");
  });

  it("leaves a start without a collection as it was: a script production, a run with no source, the same model calls", { timeout: 60_000 }, async () => {
    await collection([media(5)], [media(5)]);
    const id = await start();
    await controller().idle(id);
    const production = (await human("production", of(id))).body.production;
    expect(production.workflow).toBe("script");
    const run = (await runOf(id))!;
    expect("source" in run).toBe(false);
    expect(run.pipeline).toBe("narrated");
    expect(await calls()).toBe(FIRST_RUN_CALLS);
    // Research read the web page, not the collection.
    const input = await readFile(path.join(fakeDir, "stdin-researcher"), "utf-8");
    expect(input).not.toContain("The signal came back at dawn.");
  });
});

describe("edits through the changes route", () => {
  it("make the run reconcile once, redoing only the edited scene", { timeout: 60_000 }, async () => {
    const id = await start();
    await controller().idle(id);
    const first = (await human("read", of(id))).body.run;
    expect(first.state).toBe("idle");
    expect(first.report.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: ENVIRONMENT_FINDING, severity: "material" })]));
    expect(await calls()).toBe(FIRST_RUN_CALLS);

    const production = (await human("production", of(id))).body;
    const edit = await human("changes", { ...of(id), body: { baseRevision: production.revision, summary: "Title", ops: [{ op: "editScene", sceneId: "scene-2", patch: { title: "Sunlight first" } }] } });
    expect(edit.status, edit.text).toBe(200);
    // The notice is debounced; wait for it to be scheduled, then for the pass.
    await new Promise((r) => setTimeout(r, 300));
    await controller().idle(id);
    const after = (await human("read", of(id))).body.run;
    expect(after.passes).toBe(first.passes + 1);
    const ran = after.report.steps.filter((s: { outcome: string }) => s.outcome === "ran").map((s: { kind: string; unit: string }) => `${s.kind}:${s.unit}`);
    expect(ran).toEqual(expect.arrayContaining(["realize:scene-2", "check-scene:scene-2"]));
    // The finished video waits until the person stops editing (#556).
    expect(after.report.steps).toContainEqual(expect.objectContaining({ kind: "render", outcome: "skipped", why: "the finished video is made once you stop editing" }));
    expect(ran).not.toContain("realize:scene-1");
    expect(after.state).toBe("idle");
    // This controller has no assistant, so nobody directs the cut.
    expect(await calls()).toBe(FIRST_RUN_CALLS - 1);
  });

  it("make the run see a person's undo at once and pause on it, with nothing else to trigger it", { timeout: 60_000 }, async () => {
    const id = await start();
    await controller().idle(id);
    expect((await human("read", of(id))).body.run.state).toBe("idle");
    const { generation } = (await human("production", of(id))).body;
    const undone = await human("undo", { ...of(id), body: { expectedGeneration: generation } });
    expect(undone.status, undone.text).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    await controller().idle(id);
    const after = (await human("read", of(id))).body.run;
    expect(after.state).toBe("paused_for_history");
    expect(await calls()).toBe(FIRST_RUN_CALLS);
  });

  it("wake the run after a redo, a label restore and an agent run's end, with nothing else to trigger it", { timeout: 120_000 }, async () => {
    const id = await start();
    await controller().idle(id);
    const generation = async () => (await human("production", of(id))).body.generation as number;
    const passes = async () => {
      await new Promise((r) => setTimeout(r, 300));
      await controller().idle(id);
      return (await human("read", of(id))).body.run as { passes: number; state: string };
    };
    expect((await human("labels", { ...of(id), body: { name: "made" } })).status).toBe(200);
    expect((await human("undo", { ...of(id), body: { expectedGeneration: await generation() } })).status).toBe(200);
    const undone = await passes();
    expect(undone.state).toBe("paused_for_history");

    expect((await human("redo", { ...of(id), body: { expectedGeneration: await generation() } })).status).toBe(200);
    const redone = await passes();
    expect(redone.passes).toBeGreaterThan(undone.passes);

    const restored = await human("restore", { params: { id, name: "made" }, body: { expectedGeneration: await generation() } });
    expect(restored.status, restored.text).toBe(200);
    const afterRestore = await passes();
    expect(afterRestore.passes).toBeGreaterThan(redone.passes);
    expect(afterRestore.state).toBe("paused_for_history");

    // An agent run's end: its change set makes the run wait, and keeping it wakes the run at once.
    expect((await human("resume", { ...of(id), body: {} })).status).toBe(200);
    await passes();
    const begun = await human("runs", { ...of(id), body: { scope: ["scene-1"] } });
    expect(begun.status, begun.text).toBe(201);
    const { revision } = (await human("production", of(id))).body;
    const edited = await call("changes", { ...of(id), token: begun.body.token, body: { baseRevision: revision, summary: "Agent retitles scene 1", ops: [{ op: "editScene", sceneId: "scene-1", patch: { title: "A new opening" } }] } });
    expect(edited.status, edited.text).toBe(200);
    const waiting = await passes();
    expect(waiting.state).toBe("waiting");
    const kept = await human("decision", { params: { id, runId: begun.body.runId }, body: { decision: "keep", expectedGeneration: await generation() } });
    expect(kept.status, kept.text).toBe(200);
    const after = await passes();
    expect(after.passes).toBeGreaterThan(waiting.passes);
    expect(after.state).toBe("idle");
    // This controller has no assistant, so nobody directs the cut.
    expect(await calls()).toBe(FIRST_RUN_CALLS - 1);
  });

  it("tell the run at once after each history command, and nothing after a refused one", { timeout: 120_000 }, async () => {
    // Edits wait a minute here, so a pass within seconds can only come from a history notice.
    const ctx = handlers.apiContext();
    const { autopilotController } = await import("@/lib/video/autopilot/controller");
    autopilotController({ dataDir: ctx.dataDir, store: ctx.store, media: ctx.media, renders: ctx.renders, now: ctx.now, debounceMs: 60_000, maxWaitMs: 120_000 });
    const id = await start();
    await controller().idle(id);
    const read = async () => (await human("read", of(id))).body.run as { passes: number; state: string; active: boolean };
    const generation = async () => (await human("production", of(id))).body.generation as number;
    const passAfter = async (before: number) => {
      await vi.waitFor(async () => {
        const run = await read();
        expect(run.passes).toBeGreaterThan(before);
        expect(run.active).toBe(false);
      }, { timeout: 15_000, interval: 50 });
      return read();
    };
    expect((await human("labels", { ...of(id), body: { name: "made" } })).status).toBe(200);

    // Refused commands tell the run nothing.
    const before = await read();
    expect((await human("undo", { ...of(id), body: { expectedGeneration: 1 } })).status).toBe(409);
    const { revision } = (await human("production", of(id))).body;
    expect((await human("changes", { ...of(id), body: { baseRevision: revision - 1, summary: "Stale", ops: [{ op: "renameProduction", name: "Stale" }] } })).status).toBe(409);
    await new Promise((r) => setTimeout(r, 500));
    expect(await read()).toMatchObject({ passes: before.passes, active: false });

    expect((await human("undo", { ...of(id), body: { expectedGeneration: await generation() } })).status).toBe(200);
    const undone = await passAfter(before.passes);
    expect(undone.state).toBe("paused_for_history");
    expect((await human("redo", { ...of(id), body: { expectedGeneration: await generation() } })).status).toBe(200);
    const redone = await passAfter(undone.passes);
    expect((await human("restore", { params: { id, name: "made" }, body: { expectedGeneration: await generation() } })).status).toBe(200);
    const restored = await passAfter(redone.passes);
    expect(restored.state).toBe("paused_for_history");

    // An agent's edit waits for the minute; keeping its run is a history notice and is heard at once.
    expect((await human("resume", { ...of(id), body: {} })).status).toBe(200);
    const resumed = await passAfter(restored.passes);
    const begun = await human("runs", { ...of(id), body: { scope: ["scene-1"] } });
    expect(begun.status, begun.text).toBe(201);
    const current = (await human("production", of(id))).body.revision;
    const edited = await call("changes", { ...of(id), token: begun.body.token, body: { baseRevision: current, summary: "Agent retitles scene 1", ops: [{ op: "editScene", sceneId: "scene-1", patch: { title: "A new opening" } }] } });
    expect(edited.status, edited.text).toBe(200);
    await vi.waitFor(async () => expect((await read()).active).toBe(true), { timeout: 5_000, interval: 50 });
    const kept = await human("decision", { params: { id, runId: begun.body.runId }, body: { decision: "keep", expectedGeneration: await generation() } });
    expect(kept.status, kept.text).toBe(200);
    const after = await passAfter(resumed.passes);
    expect(after.state).toBe("idle");
    // This controller has no assistant, so nobody directs the cut.
    expect(await calls()).toBe(FIRST_RUN_CALLS - 1);
  });

  it("tell the run at once after a damaged production is recovered, as a history change", { timeout: 120_000 }, async () => {
    // Edits wait a minute here, so a pass within seconds can only come from a history notice.
    const ctx = handlers.apiContext();
    const { autopilotController } = await import("@/lib/video/autopilot/controller");
    autopilotController({ dataDir: ctx.dataDir, store: ctx.store, media: ctx.media, renders: ctx.renders, now: ctx.now, debounceMs: 60_000, maxWaitMs: 120_000 });
    const id = await start();
    await controller().idle(id);
    const read = async () => (await human("read", of(id))).body.run as { passes: number; state: string; active: boolean };
    const before = await read();
    expect(before.state).toBe("idle");

    // Tear the newest journal record, as a crash mid-write would.
    const generation = (await human("production", of(id))).body.generation as number;
    const journal = path.join(workdir, "data", "video", id, "journal");
    await writeFile(path.join(journal, (await readdir(journal)).sort().at(-1)!), "{ torn");
    expect((await human("production", of(id))).body.error.code).toBe("production_corrupt");

    const recovered = await human("recover", { ...of(id), body: { fromGeneration: generation - 1, expectedGeneration: generation } });
    expect(recovered.status, recovered.text).toBe(200);
    await vi.waitFor(async () => {
      const run = await read();
      expect(run.passes).toBeGreaterThan(before.passes);
      expect(run.active).toBe(false);
    }, { timeout: 15_000, interval: 50 });
    // A recovery is history: the run pauses for the person instead of building on it.
    expect((await read()).state).toBe("paused_for_history");
  });

  it("never fail the request when the run cannot be told, and say so without content", async () => {
    const created = await human("collection", { body: { production: (await import("./helpers/production-fixtures")).footageProduction() } });
    expect(created.status).toBe(201);
    const notify = vi.spyOn(controller(), "notify").mockImplementation(() => {
      throw new Error("the controller is gone");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { revision } = (await human("production", of("prod-footage"))).body;
      const edit = await human("changes", { ...of("prod-footage"), body: { baseRevision: revision, summary: "Rename", ops: [{ op: "renameProduction", name: "Renamed" }] } });
      expect(edit.status, edit.text).toBe(200);
      await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("[video autopilot] notify failed", { productionId: "prod-footage", cause: "edit", name: "Error" }));
      expect(notify).toHaveBeenCalledWith("prod-footage", "edit");
    } finally {
      notify.mockRestore();
      logged.mockRestore();
    }
  });
});

describe("who wrote an automatic caption's words, once the journal no longer reaches them (#372)", () => {
  it("is automatic production for words a pass realized, after more edits than the journal keeps, so nothing is offered", { timeout: 120_000 }, async () => {
    const id = await start();
    await controller().idle(id);
    // The run is stopped, so the edits below start no pass.
    expect((await human("stop", { ...of(id), body: {} })).status).toBe(200);
    const view = async () => (await human("production", of(id))).body as { revision: number; production: Production; captionAuthors: unknown[] };
    const edit = async (ops: unknown[]) => {
      const res = await human("changes", { ...of(id), body: { baseRevision: (await view()).revision, summary: "Edit", ops } });
      expect(res.status, res.text).toBe(200);
    };
    const production = (await view()).production;
    const caption = production.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.kind === "graphics" && isCaptionsClip(c) && c.sceneId !== undefined)!;
    expect(caption.provenance.by).toBe("system");
    const scene = production.storyboard!.scenes.find((s) => s.id === caption.sceneId)!;
    // The person trims the caption a frame, which keeps its words and its stamp, then rewrites the scene's lines: the caption's words are no line's now.
    await edit(planTrim(production, caption.id, "out", caption.start + caption.duration - 1)!.ops);
    await edit(scene.scriptLineIds.map((lineId, k) => ({ op: "editScriptLine", lineId, text: `Rewritten in my own words, part ${k + 1}.`, claimIds: [] })));
    const authors = [{ clipId: caption.id, writtenBy: "system" }];
    expect((await view()).captionAuthors).toEqual(authors);
    for (let k = 1; k <= 100; k++) await edit([{ op: "renameProduction", name: `Sleep, take ${k}` }]);
    // The journal no longer reaches the realization; what the pass kept of the words it realized still says whose they are.
    expect((await view()).captionAuthors).toEqual(authors);
  });
});

describe("a decision on automatic production's own run", () => {
  async function openServiceRun(store: import("@/lib/video/production/store").ProductionStore) {
    const created = await human("collection", { body: { production: (await import("./helpers/production-fixtures")).footageProduction() } });
    expect(created.status).toBe(201);
    const runId = `svc-${randomUUID()}`;
    expect((await store.beginRun("prod-footage", { runId })).status).toBe("applied");
    return runId;
  }
  const decide = async (runId: string, decision: string) =>
    human("decision", { params: { id: "prod-footage", runId }, body: { decision, expectedGeneration: (await human("production", of("prod-footage"))).body.generation } });

  it("refuses to resume it as an agent run, whether it is live or interrupted, and mints no token", async () => {
    const live = await openServiceRun(handlers.apiContext().store);
    const refused = await decide(live, "resume");
    expect(refused.status, refused.text).toBe(409);
    expect(refused.body.error.code).toBe("service_run");
    expect(refused.text).not.toContain("token");
    expect((await decide(live, "discard")).status).toBe(200);

    // Opened by another store instance, as a server that stopped mid-pass leaves it.
    const { ProductionStore } = await import("@/lib/video/production/store");
    const { DEFAULT_CATALOG } = await import("@/lib/video/capabilities/catalog");
    const ctx = handlers.apiContext();
    const other = new ProductionStore({ root: path.join(workdir, "data", "video"), ledger: () => ctx.media.ledger(), capabilities: DEFAULT_CATALOG });
    const runId = `svc-${randomUUID()}`;
    expect((await other.beginRun("prod-footage", { runId })).status).toBe("applied");
    const again = await decide(runId, "resume");
    expect(again.status, again.text).toBe(409);
    expect(again.body.error.code).toBe("service_run");
    const kept = await decide(runId, "keep");
    expect(kept.status, kept.text).toBe(200);
    expect(kept.body.token).toBeUndefined();
  });
});

describe("a video starts from its brand's playbook (#512)", () => {
  it("copies the brand's playbook when it is made, keeps that copy when the brand changes, and gives the next video the new one", { timeout: 60_000 }, async () => {
    const { createBrand, updateBrandById, addBrandLesson } = await import("@/lib/brand");
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const first = await createBrand({ name: "Second Look", playbook: { tone: "Dry", channelName: "Second Look", graphics: { pace: "slower", kinds: { quote: "never" } } } });
    const second = await createBrand({ name: "Quiet Hour", playbook: { tone: "Tender" } });
    const none = await createBrand({ name: "Plain" });
    const briefOf = async (id: string) => (await human("production", of(id))).body.production.brief as Production["brief"];
    const begin = async (brandId: string, over: Record<string, unknown> = {}) => {
      const id = await start({ instruction: "Why June lies", format: "youtube", brandId, narration: false, ...over });
      await human("stop", { ...of(id), body: {} });
      return id;
    };
    const one = await begin(first.id);
    const copied = { tone: "Dry", graphics: { pace: "slower", kinds: { quote: "never" } } };
    expect((await briefOf(one)).playbook).toEqual(copied);
    // The creator's words stay the creator's words.
    expect((await briefOf(one)).objective?.value).toBe("Why June lies");
    expect((await briefOf(await begin(second.id))).playbook).toEqual({ tone: "Tender" });
    expect(await briefOf(await begin(none.id))).not.toHaveProperty("playbook");
    expect(await briefOf(await begin(first.id, { playbook: false }))).not.toHaveProperty("playbook");

    const lesson = await addBrandLesson(first.id, { text: "Name the person first." });
    await updateBrandById(first.id, { playbook: { tone: "Deadpan", graphics: { pace: "faster" } } });
    expect((await briefOf(one)).playbook).toEqual(copied);
    expect((await briefOf(await begin(first.id))).playbook).toEqual({ tone: "Deadpan", graphics: { pace: "faster" }, lessons: [lesson] });
    expect((await human("start", { body: { instruction: "x", format: "youtube", playbook: "yes" } })).body.error.code).toBe("invalid_field");
  });
});

describe("a video starts from what its brand's earlier ones taught (#531)", () => {
  /** Two videos of a brand whose graphics the person made faster and whose quotations they deleted. */
  const teach = async (brandId: string) => {
    for (const [i, name] of ["The harbour", "The lighthouse"].entries()) {
      const video: GraphicsVideo = { id: `taught-${i}`, name, brandId, hour: i, graphics: ["lower-third", "quote"] };
      const created = await handlers.apiContext().store.create(remove(set(graphicsVideo(video), 1, { speed: 1.4 }), 2));
      expect(created.status).toBe("applied");
    }
  };
  const begin = async (brandId: string, over: Record<string, unknown> = {}) => {
    const id = await start({ instruction: "Why the light turns", format: "youtube", brandId, narration: false, ...over });
    await human("stop", { ...of(id), body: {} });
    return ((await human("production", of(id))).body.production as Production).brief.playbook;
  };
  const learned = async (id: string) => (await human("learned", of(id))).body;
  const from = ["The lighthouse", "The harbour"];
  const TAUGHT = { learned: [{ setting: "pace", value: "faster", from }, { setting: "kinds", kind: "quote", value: "never", from }] };

  it("with the brand's own words before it, none of it without the playbook, and nothing for another brand", { timeout: 90_000 }, async () => {
    const { createBrand, updateBrandById, getBrandById } = await import("@/lib/brand");
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const [brand, other] = [await createBrand({ name: "Coast" }), await createBrand({ name: "Inland" })];
    expect(await learned(brand.id)).toEqual({ learned: [] });
    await teach(brand.id);

    expect(await learned(brand.id)).toEqual(TAUGHT);
    expect(await learned(other.id)).toEqual({ learned: [] });
    expect(await begin(brand.id)).toEqual({ graphics: { pace: "faster", kinds: { quote: "never" } } });
    expect(await begin(other.id)).toBeUndefined();
    expect(await begin(brand.id, { playbook: false })).toBeUndefined();
    // Nothing of it is written into the brand.
    expect(await getBrandById(brand.id)).toEqual(brand);

    // Removed is what the brand says itself, and stays: the videos still teach what they did.
    await updateBrandById(brand.id, { playbook: { tone: "Dry", graphics: { pace: "as-designed", kinds: { quote: "allowed" } } } });
    expect(await learned(brand.id)).toEqual(TAUGHT);
    expect(await begin(brand.id)).toEqual({ tone: "Dry", graphics: { pace: "as-designed", kinds: { quote: "allowed" } } });
  });

  it("with nothing offered from graphics that are another brand's", async () => {
    const { createBrand } = await import("@/lib/brand");
    const [brand, other] = [await createBrand({ name: "Coast" }), await createBrand({ name: "Inland" })];
    const folder = path.join(workdir, "data", "motion-graphics");
    await mkdir(folder, { recursive: true });
    const library = [learnedGraphic(1, "Slow tide.mp4", "calm"), learnedGraphic(2, "Quiet pier.mp4", "calm", other.id)];
    try {
      for (const graphic of library) await writeFile(path.join(folder, `${graphic.id}.json`), JSON.stringify(graphic));
      expect(await learned(brand.id)).toEqual({ learned: [] });
      expect(await learned(other.id)).toEqual({ learned: [{ setting: "energy", value: "calm", from: ["Quiet pier.mp4", "Slow tide.mp4"] }] });
    } finally {
      for (const { id } of library) await rm(path.join(folder, `${id}.json`), { force: true });
    }
  });

  it("is for a person to read, of a brand there is", async () => {
    const { createBrand } = await import("@/lib/brand");
    const brand = await createBrand({ name: "Coast" });
    expect((await call("learned", of(brand.id))).status).toBe(401);
    await human("collection", { body: { production: (await import("./helpers/production-fixtures")).footageProduction() } });
    const { token } = (await human("runs", { body: {}, ...of("prod-footage") })).body;
    expect((await call("learned", { token, ...of(brand.id) })).status).toBe(403);
    expect((await human("learned", of("no-brand"))).status).toBe(404);
  });

  it("reads past a production that is damaged, and starts without any of it when the videos cannot be read or take too long", { timeout: 90_000 }, async () => {
    const { createBrand } = await import("@/lib/brand");
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const brand = await createBrand({ name: "Coast" });
    await teach(brand.id);
    const { store } = handlers.apiContext();
    const [broken, headless] = [graphicsVideo({ id: "taught-2", name: "Broken", brandId: brand.id, hour: 9, graphics: ["quote"] }), graphicsVideo({ id: "taught-3", name: "Headless", brandId: brand.id, hour: 9, graphics: ["quote"] })];
    for (const video of [broken, headless]) await store.create(video);
    const folder = path.join(store.root, broken.id, "journal");
    for (const file of await readdir(folder)) await writeFile(path.join(folder, file), "{");
    await rm(path.join(store.root, headless.id, "snapshots"), { recursive: true });
    await restartApi();
    expect(await learned(brand.id)).toEqual(TAUGHT);

    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const now = handlers.apiContext().store;
    const reading = vi.spyOn(now, "journal").mockImplementation(() => new Promise(() => undefined));
    try {
      expect(await begin(brand.id)).toBeUndefined();
      expect((await human("learned", of(brand.id))).status).toBe(503);
      reading.mockRejectedValue(new Error("the disk is gone"));
      expect(await begin(brand.id)).toBeUndefined();
      expect(quiet.mock.calls.filter(([what]) => String(what).includes("learned_unreadable"))).toHaveLength(3);
    } finally {
      reading.mockRestore();
      quiet.mockRestore();
    }
  });
});

describe("the assistant beside the editor (#556)", () => {
  const said = (answer: unknown) => setAssistantCaller(async () => ({ status: "succeeded", costUsd: 0.05, output: JSON.stringify(answer) }));
  let setAssistantCaller: typeof import("@/lib/video/assistant/api").setAssistantCaller;
  let assistantFor: typeof import("@/lib/video/assistant/api").assistantFor;
  beforeAll(async () => {
    ({ setAssistantCaller, assistantFor } = await import("@/lib/video/assistant/api"));
  });
  afterAll(() => setAssistantCaller(undefined));

  it("is a person's only, reads input strictly and has nothing to change in a video without a script or a run", async () => {
    const at = of("prod-footage");
    expect((await call("assistant", { ...at, body: { text: "Shorter" } })).status).toBe(401);
    expect((await call("assistant", { ...at, token: "a".repeat(43) })).status).toBeGreaterThanOrEqual(401);
    expect((await call("turn", { params: { id: "prod-footage", turnId: "turn-1" }, body: { action: "undo" } })).status).toBe(401);
    const { newEditProduction } = await import("@/lib/video/production/new-production");
    await handlers.apiContext().store.create(newEditProduction({ id: "prod-by-hand", name: "By hand", at: new Date().toISOString(), brandId: "default" } as never));
    const byHand = of("prod-by-hand");
    for (const body of [{}, { text: "" }, { text: "x".repeat(2_001) }, { text: "a\u0000b" }, { text: "ok", model: "other" }, { text: "ok", context: [] }, { text: "ok", context: { frame: -1 } }, { text: "ok", context: { clipId: "../x" } }, { text: "ok", context: { scene: "s" } }]) {
      expect((await human("assistant", { ...byHand, body })).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    expect((await human("assistant", byHand)).body.assistant).toEqual({ turns: [], undoable: null });
    const none = await human("assistant", { ...byHand, body: { text: "Shorter" } });
    expect([none.status, none.body.error.code]).toEqual([409, "no_video"]);
    expect((await human("turn", { params: { id: "prod-by-hand", turnId: "turn-1" }, body: { action: "forget" } })).status).toBe(400);
    expect((await human("turn", { params: { id: "prod-by-hand", turnId: "turn-1" }, body: { action: "agree" } })).body.error.code).toBe("nothing_to_decide");
  });

  it("refuses an agent's own run token for everything it offers", { timeout: 120_000 }, async () => {
    const id = await start();
    await controller().idle(id);
    said({ reply: "A new title.", question: null, changes: [{ do: "title", scene: "S1", text: "Another title" }], lesson: "Short titles." });
    await human("assistant", { ...of(id), body: { text: "Call it something else" } });
    await assistantFor(handlers.apiContext()).idle(id);
    await controller().idle(id);
    const before = (await human("assistant", of(id))).body.assistant;
    const { token } = (await human("runs", { ...of(id), body: { scope: ["scene-1"] } })).body;
    // The token is a real one: it reads the production it was made for.
    expect((await call("production", { ...of(id), token })).status).toBe(200);
    expect((await call("assistant", { ...of(id), token })).status).toBe(403);
    expect((await call("assistant", { ...of(id), token, body: { text: "Shorter" } })).status).toBe(403);
    for (const action of ["agree", "decline", "undo", "stop", "lesson_kept", "lesson_left"]) {
      expect((await call("turn", { params: { id, turnId: before.turns.at(-1).id }, token, body: { action } })).status, action).toBe(403);
    }
    expect((await human("assistant", of(id))).body.assistant.turns).toEqual(before.turns);
    expect((await human("turn", { params: { id: "prod-nobody", turnId: "turn-1" }, body: { action: "lesson_kept" } })).status).toBe(409);
    expect(existsSync(path.join(workdir, "data", "video-assistant", "prod-nobody.json"))).toBe(false);
  });

  it("changes the video as the person, has automatic production follow, and takes both back as one step", { timeout: 120_000 }, async () => {
    const id = await start();
    await controller().idle(id);
    const store = handlers.apiContext().store;
    const history = async () => {
      const loaded = await store.load(id);
      if (loaded.status !== "ok") throw new Error(loaded.status);
      return loaded.state.history;
    };
    const before = await history();
    const title = before.current.storyboard!.scenes[0].title;
    said({ reply: "It has a new title.", question: null, changes: [{ do: "title", scene: "S1", text: "Another title" }], lesson: null });
    const asked = await human("assistant", { ...of(id), body: { text: "Call it something else", context: { frame: 0 } } });
    expect(asked.status, asked.text).toBe(202);
    await assistantFor(handlers.apiContext()).idle(id);
    const { assistant } = (await human("assistant", of(id))).body;
    const turn = assistant.turns.at(-1);
    expect(turn).toMatchObject({ state: turn.asks ? "asking" : "changed", reply: "It has a new title." });
    if (turn.asks) {
      expect((await human("turn", { params: { id, turnId: turn.id }, body: { action: "agree" } })).status).toBe(200);
      await assistantFor(handlers.apiContext()).idle(id);
    }
    await new Promise((r) => setTimeout(r, 100));
    await controller().idle(id);
    const after = await history();
    expect(after.current.storyboard!.scenes[0].title).toBe("Another title");
    expect(after.undo).toHaveLength(before.undo.length + 1);
    expect((await human("assistant", of(id))).body.assistant.undoable).toBe(turn.id);
    const undone = await human("turn", { params: { id, turnId: turn.id }, body: { action: "undo" } });
    expect(undone.body.assistant).toMatchObject({ undoable: null, turns: [{ automatic: true }, { undone: true }] });
    expect((await history()).current.storyboard!.scenes[0].title).toBe(title);
    expect(JSON.stringify(undone.body)).not.toMatch(/costUsd|proposal|"pid"/);

    // A review (#557) proposes, and a person makes what they choose, keeping the video as it was.
    expect((await call("assistant", { ...of(id), body: { review: "suggest" } })).status).toBe(401);
    for (const body of [{ review: "all" }, { review: "suggest", text: "x" }]) expect((await human("assistant", { ...of(id), body })).status).toBe(400);
    said({ works: "The opening.", ideas: [{ title: "A plainer title", scene: "S1", problem: "It says little.", fix: "Say it.", changes: [{ do: "title", scene: "S1", text: "Said plainly" }] }] });
    expect((await human("assistant", { ...of(id), body: { review: "suggest" } })).status).toBe(202);
    await assistantFor(handlers.apiContext()).idle(id);
    const review = (await human("assistant", of(id))).body.assistant.turns.at(-1);
    expect(review.review.ideas).toMatchObject([{ id: "idea-1", made: false }]);
    const at = { params: { id, turnId: review.id } };
    for (const body of [{ action: "apply" }, { action: "apply", ideas: [] }, { action: "apply", ideas: ["../x"] }, { action: "undo", ideas: ["idea-1"] }]) expect((await human("turn", { ...at, body })).status, JSON.stringify(body)).toBe(400);
    expect((await human("turn", { ...at, body: { action: "apply", ideas: ["idea-9"] } })).body.error.code).toBe("nothing_to_decide");
    expect((await human("turn", { ...at, body: { action: "go_back" } })).body.error.code).toBe("not_undoable");
    await controller().resume(id);
    await controller().idle(id);
    expect((await human("turn", { ...at, body: { action: "apply", ideas: ["idea-1"] } })).status).toBe(202);
    await assistantFor(handlers.apiContext()).idle(id);
    const made = (await human("assistant", of(id))).body.assistant.turns.at(-1);
    expect(made, JSON.stringify(made)).toMatchObject({ state: "changed", kept: true });
    expect((await history()).current.storyboard!.scenes[0].title).toBe("Said plainly");
    await controller().idle(id);
    expect((await human("turn", { params: { id, turnId: made.id }, body: { action: "go_back" } })).status).toBe(200);
    expect((await history()).current.storyboard!.scenes[0].title).toBe(title);
  });
});
