/**
 * Automatic production over HTTP (#284, under #278) through the real route
 * modules against isolated storage: only a person may start or control a run,
 * input is checked strictly, the production is created as the person with
 * brand and format fixed, and views carry no local details.
 */
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { restartApi } from "./helpers/api-contexts";
import { FAKE_CLAUDE, OUTLINE } from "./helpers/autopilot-fixtures";
import { registerFixtureMedia } from "./helpers/media-fixtures";
import { fakePipeline } from "./helpers/render-fixtures";

let claudePath = "";
vi.mock("@/lib/claude-path", () => ({
  isClaudeAvailable: () => true,
  getClaudePath: () => claudePath,
}));
// Where FFmpeg is missing (CI, #142), ffprobe is stood in for on the
// generated PNG stills only; tests/autopilot.test.ts pins the stand-in to
// real ffprobe wherever FFmpeg exists.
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
  process.env.FAKE_CLAUDE_DIR = fakeDir;
  const base = "@/app/api/video";
  routes = {
    start: await import(`${base}/autopilot/route`),
    read: await import(`${base}/productions/[id]/autopilot/route`),
    stop: await import(`${base}/productions/[id]/autopilot/stop/route`),
    resume: await import(`${base}/productions/[id]/autopilot/resume/route`),
    budget: await import(`${base}/productions/[id]/autopilot/budget/route`),
    production: await import(`${base}/productions/[id]/route`),
    collection: await import(`${base}/productions/route`),
    runs: await import(`${base}/productions/[id]/runs/route`),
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
  await rm(path.join(fakeDir, "calls"), { force: true });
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
    expect(await refused({ instruction: "x".repeat(301), format: "youtube" })).toBe("invalid_field");
    expect(await refused({ instruction: 5, format: "youtube" })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "tiktok" })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", brandId: "no-such-brand" })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", budgetUsd: 0 })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", budgetUsd: 51 })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "youtube", by: "system" })).toBeTruthy();
    expect(await refused({ instruction: "A video", format: "youtube", extra: 1 })).toBe("unknown_field");
    expect(await refused({ instruction: "A\u0007video", format: "youtube" })).toBe("invalid_field");
    expect(await refused({ instruction: "A video", format: "toString" })).toBe("invalid_field");
    expect(await refused({ format: "youtube" })).toBeTruthy();
  });

  it("creates the production as the person, brand and format fixed, and starts the run", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const id = await start();
    const production = (await human("production", of(id))).body.production;
    expect(production).toMatchObject({ workflow: "script", brandId: "default", format: { width: 1920, height: 1080 } });
    expect(production.brief.objective).toMatchObject({ value: "Explain three habits for better sleep", source: "explicit" });
    expect(production.name).toBe("Explain three habits for better sleep");

    const read = await human("read", of(id));
    expect(read.status).toBe(200);
    // The view is a fixed set of fields: nothing else from the run record reaches a client.
    expect(Object.keys(read.body.run).sort()).toEqual(["active", "budget", "passes", "reason", "report", "state"]);
    expect(Object.keys(read.body.run.budget).sort()).toEqual(["capUsd", "estimate", "narrationCharacters", "otherPaidUsd", "spentUsd", "uncertainUsd"]);
    expect(read.body.run).toMatchObject({ budget: { capUsd: 2, estimate: true } });
    expect(read.text).not.toContain(workdir);

    expect((await human("stop", { ...of(id), body: { extra: 1 } })).status).toBe(400);
    expect((await human("resume", { ...of(id), body: { extra: 1 } })).status).toBe(400);
    const stopped = await human("stop", { ...of(id), body: {} });
    expect(stopped.body.run.state).toBe("stopped");
    const resumed = await human("resume", { ...of(id), body: {} });
    expect(resumed.status).toBe(200);
    await human("stop", { ...of(id), body: {} });

    expect((await human("budget", { ...of(id), method: "PUT", body: { capUsd: 5 } })).body.run.budget.capUsd).toBe(5);
    expect((await human("budget", { ...of(id), method: "PUT", body: { capUsd: -1 } })).status).toBe(400);
    expect((await human("budget", { ...of(id), method: "PUT", body: { capUsd: 5, extra: 1 } })).status).toBe(400);
  });

  it("carries the person's budget and brand into the run and the production, at the limits exactly", { timeout: 60_000 }, async () => {
    await writeFile(path.join(fakeDir, "scenario"), "hang");
    const { createBrand } = await import("@/lib/brand");
    const brand = await createBrand({ name: "Second brand" });
    const id = await start({ instruction: "Explain sleep", format: "instagram-reel", brandId: brand.id, budgetUsd: 0.5 });
    expect((await human("read", of(id))).body.run.budget.capUsd).toBe(0.5);
    expect((await human("production", of(id))).body.production).toMatchObject({ brandId: brand.id, format: { width: 1080, height: 1920 } });
    await human("stop", { ...of(id), body: {} });

    const longest = await start({ instruction: "a".repeat(300), format: "youtube", budgetUsd: 50 });
    expect((await human("read", of(longest))).body.run.budget.capUsd).toBe(50);
    await human("stop", { ...of(longest), body: {} });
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
