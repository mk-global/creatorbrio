import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BrandConfig } from "@/types/brand";
import { createChatStreamParser, legacyWithProviderCredentialsMessage, type ChatStreamEvent } from "@/lib/chat-stream";
import { ENVIRONMENT_FILE_LIST, ENVIRONMENT_FILE_NAMES, PROVIDER_SECRET_ENV } from "@/lib/provider-secrets";
import { stubDirector, typographyPlanFor } from "./helpers/stub-director";

/**
 * The legacy Design Agent runs an unscoped shell in the checkout and could read
 * `.env.local`, so by the founder's decision of 2026-12-06 it is refused while a
 * provider credential is configured (#347): in the environment or in any
 * environment file the app loads, found when the request arrives and again just
 * before the agent starts, and a running agent is stopped when one appears.
 *
 * Through the real chat route, real storage and a real subprocess, with a
 * synthetic key and a temporary application root (the working folder). The Claude
 * CLI is a script that records that it ran. No provider is ever called.
 */
let director: ReturnType<typeof stubDirector>;
let claudePath = "";
vi.mock("@/lib/claude-path", () => ({
  isClaudeAvailable: () => true,
  getClaudePath: () => claudePath,
}));
// A running agent is checked every few milliseconds here instead of every two seconds.
vi.mock("@/lib/provider-credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/provider-credentials")>();
  return { ...actual, watchProviderCredentials: (options: Parameters<typeof actual.watchProviderCredentials>[0]) => actual.watchProviderCredentials({ ...options, intervalMs: 25 }) };
});

const { POST: chat } = await import("@/app/api/chat/route");
const { GET: generationStatus } = await import("@/app/api/carousels/[id]/generation/route");
const { GET: statusRoute } = await import("@/app/api/status/route");
const { addSlide, createCarousel, getCarousel } = await import("@/lib/carousels");
const { isGenerating } = await import("@/lib/generation-status");

const SESSION = "6c1f9a52-8d3e-4b7a-9f21-0e4d5c6b7a89";
const OTHER_SESSION = "0f8b7c2e-3d4a-4b5c-9d6e-7f8091a2b3c4";
const RUN = "1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9";
/** Synthetic, and never real: every assertion below looks for it in everything the app emits. */
const KEY = "sk_synthetic_elevenlabs_0123456789abcdef";
const OTHER_KEY = "synthetic-brave-key-fedcba9876543210";

/**
 * Records that it ran, then plays its scenario: a finished reply, a reply that never ends, or one that never ends and
 * starts a child in its own process group (the way its shell's commands are): the CLI and the child each either end on
 * SIGTERM, as a process does by default, or ignore it, as a stubborn one does.
 */
const FAKE_CLAUDE = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const dir = process.env.FAKE_CLAUDE_DIR;
appendFileSync(path.join(dir, "argv.jsonl"), JSON.stringify(process.argv.slice(2)) + "\\n");
writeFileSync(path.join(dir, "pid"), String(process.pid));
const scenario = readFileSync(path.join(dir, "scenario"), "utf8");
const out = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
const resumeAt = process.argv.indexOf("--resume");
const session = resumeAt === -1 ? "${SESSION}" : process.argv[resumeAt + 1];
out({ type: "system", subtype: "init", session_id: session });
out({ type: "assistant", message: { type: "message", content: [{ type: "text", text: "Designing slide 1" }] } });
const family = /^(cli-(ends|ignores)-term)\\+child-(ends|ignores)-term$/.exec(scenario);
if (scenario === "hang") setInterval(() => {}, 1000);
else if (scenario === "cli-ignores-term") {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
} else if (family) {
  if (family[2] === "ignores") process.on("SIGTERM", () => {});
  // The child says it is ready once its own SIGTERM disposition is in place, so a test never stops it before that.
  const child = spawn(process.execPath, ["-e", (family[3] === "ignores" ? "process.on('SIGTERM', () => {});" : "") + "console.log('ready'); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "ignore"] });
  child.stdout.once("data", () => writeFileSync(path.join(dir, "child-pid"), String(child.pid)));
  setInterval(() => {}, 1000);
} else {
  out({ type: "result", subtype: "success", is_error: false, session_id: session, result: "Done." });
  process.exit(0);
}
`;

const BRAND: BrandConfig = {
  name: "Synthetic Test Brand",
  colors: { primary: "#111111", secondary: "#222222", accent: "#e94560", background: "#ffffff", surface: "#f4f4f4" },
  fonts: { heading: "Inter", body: "Inter" },
  customFonts: [],
  logoPath: null,
  styleKeywords: [],
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z",
};

let workdir: string;
let originalCwd: string;
let fakeDir: string;
const sinks: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(async () => {
  director = stubDirector();
  originalCwd = process.cwd();
  workdir = await mkdtemp(path.join(tmpdir(), "creatorbrio-legacy-credentials-"));
  await mkdir(path.join(workdir, "data"), { recursive: true });
  await writeFile(path.join(workdir, "data", "brand.json"), JSON.stringify(BRAND));
  fakeDir = path.join(workdir, "fake-claude");
  await mkdir(fakeDir);
  claudePath = path.join(fakeDir, "claude.mjs");
  await writeFile(claudePath, FAKE_CLAUDE);
  await chmod(claudePath, 0o755);
  process.env.FAKE_CLAUDE_DIR = fakeDir;
  for (const name of PROVIDER_SECRET_ENV) delete process.env[name];
  delete process.env.CREATORBRIO_DESIGN_AGENT_PROFILE;
  process.chdir(workdir);
  sinks.push(vi.spyOn(console, "error").mockImplementation(() => {}), vi.spyOn(console, "warn").mockImplementation(() => {}), vi.spyOn(console, "info").mockImplementation(() => {}));
});

afterEach(async () => {
  director.restore();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  sinks.length = 0;
  for (const name of ["pid", "child-pid"]) {
    const pid = await recordedPid(name).catch(() => null);
    // The CLI's whole group (it leads one), then the process itself; either may be gone, or never have started.
    for (const target of name === "pid" ? [-pid!, pid!] : [pid!]) {
      try {
        if (pid !== null) process.kill(target, "SIGKILL");
      } catch {
        // Already exited.
      }
    }
  }
  process.chdir(originalCwd);
  delete process.env.FAKE_CLAUDE_DIR;
  for (const name of PROVIDER_SECRET_ENV) delete process.env[name];
  await rm(workdir, { recursive: true, force: true });
});

type Scenario = "success" | "hang" | "cli-ignores-term" | `cli-${"ends" | "ignores"}-term+child-${"ends" | "ignores"}-term`;
const play = (scenario: Scenario) => writeFile(path.join(fakeDir, "scenario"), scenario);

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const recordedPid = async (name: string) => Number(await readFile(path.join(fakeDir, name), "utf8"));

function postChat(body: Record<string, unknown>) {
  return chat(
    new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", host: "localhost:3000" },
      body: JSON.stringify({ message: "Make a three-slide carousel", ...body }),
    }) as never
  );
}

async function readEvents(res: Response): Promise<{ raw: string; events: ChatStreamEvent[] }> {
  const raw = await res.text();
  const parser = createChatStreamParser();
  return { raw, events: [...parser.push(raw), ...parser.end()] };
}

/** Every CLI invocation's arguments, in order. */
async function invocations(): Promise<string[][]> {
  if (!existsSync(path.join(fakeDir, "argv.jsonl"))) return [];
  return (await readFile(path.join(fakeDir, "argv.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
}

async function waitFor(condition: () => boolean, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Everything the app wrote to its log while a test ran, as one string. */
function everythingLogged(): string {
  return sinks.flatMap((spy) => spy.mock.calls).map((call) => JSON.stringify(call)).join("\n");
}

async function statusOf(id: string) {
  const res = await generationStatus(new Request(`http://localhost:3000/api/carousels/${id}/generation`), { params: Promise.resolve({ id }) });
  return (await res.json()) as { generating: boolean; interrupted: { reason: string } | null; continuation: { runId: string; saved: number; expected: number } | null };
}

/** An 8-slide plan, so a design stopped half way has slides to continue. */
const planOf8 = (request: Parameters<typeof typographyPlanFor>[0]) => {
  const plan = typographyPlanFor(request);
  if (request.carousel.slides.length > 0) return plan;
  return {
    ...plan,
    execution: {
      ...plan.execution,
      slideCount: 8,
      slideCountBasis: "user-explicit",
      slides: Array.from({ length: 8 }, (_, i) => ({ index: i + 1, visualIntent: `Page ${i + 1}`, treatment: "typography", assetRefs: [], styleReferenceIds: [] })),
    },
  };
};

const writeEnvFile = (name: string, text: string) => writeFile(path.join(workdir, name), text);

/** The refusal exactly as the route words it, so a change in the wording is a change in this test. */
const refusalFor = (found: Parameters<typeof legacyWithProviderCredentialsMessage>[0]) => ({
  type: "error",
  code: "legacy_with_provider_credentials",
  message: legacyWithProviderCredentialsMessage(found),
});

describe("a legacy design run while a provider key is configured (#347)", () => {
  it("is refused when the key is in the server's environment, before anything is planned, started or changed", async () => {
    await play("success");
    process.env.ELEVENLABS_API_KEY = KEY;
    const carousel = await createCarousel("Refused", "4:5");
    const { raw, events } = await readEvents(await postChat({ carouselId: carousel.id }));

    expect(events).toEqual([refusalFor({ names: ["ELEVENLABS_API_KEY"], sources: ["the server's environment"], unreadable: [] }), { type: "done", sessionId: null }]);
    const message = (events[0] as { message: string }).message;
    expect(message).toMatch(/ELEVENLABS_API_KEY is set \(in the server's environment\)/);
    expect(message).toMatch(/CREATORBRIO_DESIGN_AGENT_PROFILE=contained.*separate sign-in.*restart CreatorBrio/);
    // The advice to remove the key names every file the check reads, not only .env.local.
    expect(message).toContain(`remove the key from your environment and from the environment files in the app folder (${ENVIRONMENT_FILE_LIST}), restart CreatorBrio`);
    expect(message).toMatch(/Nothing was changed/);
    // No agent, no plan, no slide, no run left behind.
    expect(await invocations()).toEqual([]);
    expect(director.requests).toHaveLength(0);
    expect((await getCarousel(carousel.id))?.slides).toEqual([]);
    expect(await statusOf(carousel.id)).toEqual({ generating: false, interrupted: null, continuation: null });
    expect(isGenerating(carousel.id)).toBe(false);
    // The setting is named in the log, never its value, and the value is nowhere the app wrote.
    expect(console.warn).toHaveBeenCalledWith(
      "[chat] design run refused before it started",
      expect.objectContaining({ carouselId: carousel.id, failureCategory: "legacy_with_provider_credentials", settings: ["ELEVENLABS_API_KEY"] })
    );
    expect(raw).not.toContain(KEY);
    expect(everythingLogged()).not.toContain(KEY);
  });

  it("is refused when the key is only in an environment file written after the route was loaded, and names both settings and the file", async () => {
    await play("success");
    vi.stubEnv("NODE_ENV", "development");
    const carousel = await createCarousel("Refused", "4:5");
    // The route module has long been loaded; the files are read when the request arrives.
    await writeEnvFile(".env.local", `# provider keys\nexport ELEVENLABS_API_KEY="${KEY}"  # paid plan\nBRAVE_SEARCH_API_KEY='${OTHER_KEY}'\n`);
    const { raw, events } = await readEvents(await postChat({ carouselId: carousel.id }));

    expect(events).toEqual([
      refusalFor({ names: ["BRAVE_SEARCH_API_KEY", "ELEVENLABS_API_KEY"], sources: [".env.local"], unreadable: [] }),
      { type: "done", sessionId: null },
    ]);
    expect((events[0] as { message: string }).message).toMatch(/BRAVE_SEARCH_API_KEY and ELEVENLABS_API_KEY are set \(in \.env\.local\)/);
    expect(await invocations()).toEqual([]);
    expect(director.requests).toHaveLength(0);
    for (const secret of [KEY, OTHER_KEY]) {
      expect(raw).not.toContain(secret);
      expect(everythingLogged()).not.toContain(secret);
    }
  });

  it.each([
    ["new design", {}],
    ["Continue", { continueRunId: RUN }],
    ["resumed session", { sessionId: OTHER_SESSION }],
    ["retry", { retryRunId: RUN }],
  ])("refuses a %s the same way, whichever way the run was asked to start", async (_label, extra) => {
    await play("success");
    const carousel = await createCarousel("Every entry", "4:5");
    // A key that appears between two requests changes the second one: nothing about the first is remembered.
    const before = await readEvents(await postChat({ carouselId: carousel.id, ...extra }));
    expect(before.events.some((e) => e.type === "error" && e.code === "legacy_with_provider_credentials")).toBe(false);
    await rm(path.join(fakeDir, "argv.jsonl"), { force: true });
    director.requests.length = 0;

    await writeEnvFile(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    const { raw, events } = await readEvents(await postChat({ carouselId: carousel.id, ...extra }));
    expect(events.map((e) => e.type)).toEqual(["error", "done"]);
    expect(events[0]).toMatchObject({ code: "legacy_with_provider_credentials" });
    expect(await invocations()).toEqual([]);
    expect(director.requests).toHaveLength(0);
    expect(isGenerating(carousel.id)).toBe(false);
    expect(raw).not.toContain(KEY);
  });

  it("keeps the offer to Continue an unfinished design, and runs the Continue once the key is gone", async () => {
    director.restore();
    director = stubDirector(planOf8);
    await play("hang");
    const carousel = await createCarousel("Unfinished", "4:5");
    const res = await postChat({ message: "Make an 8 slides editorial carousel", carouselId: carousel.id });
    await waitFor(() => existsSync(path.join(fakeDir, "pid")));
    for (let n = 1; n <= 4; n++) await addSlide(carousel.id, `<h1>Page ${n}</h1>`, `Page ${n}`);
    // The user's Stop: the design is left unfinished, with Continue on offer.
    process.kill(Number(await readFile(path.join(fakeDir, "pid"), "utf8")), "SIGTERM");
    await readEvents(res);
    const offered = (await statusOf(carousel.id)).continuation;
    expect(offered).toMatchObject({ saved: 4, expected: 8 });
    const started = (await invocations()).length;
    const planned = director.requests.length;

    process.env.ELEVENLABS_API_KEY = KEY;
    const refused = await readEvents(await postChat({ message: "Continue", carouselId: carousel.id, continueRunId: offered!.runId }));
    expect(refused.events.map((e) => e.type)).toEqual(["error", "done"]);
    expect(refused.events[0]).toMatchObject({ code: "legacy_with_provider_credentials" });
    expect((await invocations()).length).toBe(started);
    expect(director.requests.length).toBe(planned);
    expect((await getCarousel(carousel.id))?.slides).toHaveLength(4);
    // The offer is untouched by the refusal.
    expect((await statusOf(carousel.id)).continuation).toEqual(offered);

    delete process.env.ELEVENLABS_API_KEY;
    await play("success");
    const continued = await readEvents(await postChat({ message: "Continue", carouselId: carousel.id, continueRunId: offered!.runId }));
    expect(continued.events.some((e) => e.type === "error")).toBe(false);
    expect((await invocations()).length).toBe(started + 1);
  });

  it("is refused when the key appears while the plan is being made, immediately before the agent would start", async () => {
    await play("success");
    director.restore();
    director = stubDirector((request) => {
      // The person adds the key to .env.local while the Visual Director is planning.
      process.env.ELEVENLABS_API_KEY = KEY;
      return typographyPlanFor(request);
    });
    const carousel = await createCarousel("Late key", "4:5");
    const { raw, events } = await readEvents(await postChat({ carouselId: carousel.id }));

    expect(events.map((e) => e.type)).toEqual(["stage", "stage", "error", "done"]);
    expect(events[2]).toMatchObject({ code: "legacy_with_provider_credentials" });
    expect(director.requests).toHaveLength(1);
    expect(await invocations()).toEqual([]);
    expect((await getCarousel(carousel.id))?.slides).toEqual([]);
    expect(isGenerating(carousel.id)).toBe(false);
    expect(console.warn).toHaveBeenCalledWith("[chat] design run refused before it started", expect.objectContaining({ refusedAt: "before-design" }));
    expect(raw).not.toContain(KEY);
  });

  it("changes nothing for a person with no provider key: empty, commented-out and unlisted entries are not keys, in any environment file", async () => {
    await play("success");
    // None of these configures a provider: an empty value, a commented line, and a name that is not on the list.
    const noKey = "ELEVENLABS_API_KEY=\n# BRAVE_SEARCH_API_KEY=" + KEY + "\nSOME_OTHER_API_KEY=" + KEY + "\n";
    for (const name of ENVIRONMENT_FILE_NAMES) await writeEnvFile(name, noKey);
    const carousel = await createCarousel("No key", "4:5");
    const { events } = await readEvents(await postChat({ carouselId: carousel.id }));

    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(events.at(-1)).toEqual({ type: "done", sessionId: SESSION });
    expect(await invocations()).toHaveLength(1);
  });

  // The legacy shell can open every environment file in the checkout, so a key in a file Next.js loads only for another mode refuses it as one in the running mode's does.
  it.each([
    [".env.production", "development"],
    [".env.production.local", "development"],
    [".env.development", "production"],
    [".env.development.local", "production"],
    [".env.test", "production"],
    [".env.test.local", "development"],
    [".env.local", "test"],
    [".env", "production"],
  ])("is refused for a key in %s although the server runs in %s mode, naming the file", async (file, mode) => {
    await play("success");
    vi.stubEnv("NODE_ENV", mode);
    const carousel = await createCarousel("Other mode", "4:5");
    await writeEnvFile(file, `ELEVENLABS_API_KEY=${KEY}\n`);
    const { raw, events } = await readEvents(await postChat({ carouselId: carousel.id }));

    expect(events).toEqual([refusalFor({ names: ["ELEVENLABS_API_KEY"], sources: [file], unreadable: [] }), { type: "done", sessionId: null }]);
    expect(await invocations()).toEqual([]);
    expect(director.requests).toHaveLength(0);
    expect(raw).not.toContain(KEY);
  });

  it("fails closed for a file of another mode that cannot be checked", async () => {
    await play("success");
    vi.stubEnv("NODE_ENV", "development");
    const carousel = await createCarousel("Unreadable other mode", "4:5");
    await writeFile(path.join(workdir, ".env.production.local"), Buffer.from([0, 1, 2]));
    const { events } = await readEvents(await postChat({ carouselId: carousel.id }));

    expect(events[0]).toMatchObject({ type: "error", code: "legacy_with_provider_credentials" });
    expect((events[0] as { message: string }).message).toMatch(/\.env\.production\.local could not be read/);
    expect(await invocations()).toEqual([]);
  });

  it("fails closed for an environment file it cannot check, with its own reason and nothing of the file in it", async () => {
    await play("success");
    const carousel = await createCarousel("Unreadable", "4:5");
    // Not text: a NUL byte means the file cannot be understood, so a key in it cannot be ruled out.
    await writeFile(path.join(workdir, ".env.test.local"), Buffer.concat([Buffer.from(`ELEVENLABS_API_KEY=${KEY}\n`), Buffer.from([0, 1, 2])]));
    const { raw, events } = await readEvents(await postChat({ carouselId: carousel.id }));

    expect(events).toEqual([refusalFor({ names: [], sources: [], unreadable: [".env.test.local"] }), { type: "done", sessionId: null }]);
    const message = (events[0] as { message: string }).message;
    expect(message).toMatch(/\.env\.test\.local could not be read, so CreatorBrio cannot rule out a provider key in it/);
    expect(message).toMatch(/Fix the file's permissions or contents, or remove it/);
    expect(await invocations()).toEqual([]);
    expect(raw).not.toContain(KEY);
    expect(everythingLogged()).not.toContain(KEY);
  });

  it.skipIf(process.getuid?.() === 0)("fails closed for an environment file it is not permitted to read", async () => {
    await play("success");
    const carousel = await createCarousel("Unreadable", "4:5");
    await writeEnvFile(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    await chmod(path.join(workdir, ".env"), 0o000);
    const { events } = await readEvents(await postChat({ carouselId: carousel.id }));
    await chmod(path.join(workdir, ".env"), 0o600);

    expect(events[0]).toMatchObject({ type: "error", code: "legacy_with_provider_credentials" });
    expect((events[0] as { message: string }).message).toMatch(/\.env could not be read/);
    expect(await invocations()).toEqual([]);
  });
});

describe("a legacy design run already going when a provider key appears (#347)", () => {
  it.each([
    ["an environment file", () => writeEnvFile(".env", `ELEVENLABS_API_KEY=${KEY}\n`), ["ELEVENLABS_API_KEY"], [".env"]],
    ["an environment file of another mode", () => writeEnvFile(".env.production.local", `ELEVENLABS_API_KEY=${KEY}\n`), ["ELEVENLABS_API_KEY"], [".env.production.local"]],
    ["the server's environment", async () => void (process.env.BRAVE_SEARCH_API_KEY = OTHER_KEY), ["BRAVE_SEARCH_API_KEY"], ["the server's environment"]],
  ])("is stopped when a key appears in %s, keeping its saved slides and offering Continue", async (_label, addKey, names, sources) => {
    director.restore();
    director = stubDirector(planOf8);
    await play("hang");
    const carousel = await createCarousel("Running", "4:5");
    const res = await postChat({ message: "Make an 8 slides editorial carousel", carouselId: carousel.id });
    await waitFor(() => existsSync(path.join(fakeDir, "pid")));
    const pid = Number(await readFile(path.join(fakeDir, "pid"), "utf8"));
    for (let n = 1; n <= 4; n++) await addSlide(carousel.id, `<h1>Page ${n}</h1>`, `Page ${n}`);
    // The run began with no key; one appears while the agent is working.
    expect(isGenerating(carousel.id)).toBe(true);
    await addKey();
    const { raw, events } = await readEvents(res);

    expect(events.map((e) => e.type)).toEqual(["stage", "stage", "token", "error", "done"]);
    expect(events[3]).toEqual(refusalFor({ names, sources, unreadable: [], stopped: true }));
    expect((events[3] as { message: string }).message).toMatch(/was stopped because .* set \(in .*\).*Slides it already saved are kept/);
    // The agent is gone, the four saved slides are kept, and the run ended like any other stop.
    expect(() => process.kill(pid, 0)).toThrow();
    expect((await getCarousel(carousel.id))?.slides).toHaveLength(4);
    expect(isGenerating(carousel.id)).toBe(false);
    const status = await statusOf(carousel.id);
    expect(status.interrupted).toMatchObject({ reason: "stopped" });
    expect(status.continuation).toMatchObject({ saved: 4, expected: 8 });
    expect(console.info).toHaveBeenCalledWith(
      "[chat] run finished",
      expect.objectContaining({ carouselId: carousel.id, outcome: "stopped", errorCode: "legacy_with_provider_credentials", continuationAvailable: true })
    );
    expect(console.warn).toHaveBeenCalledWith(
      "[chat] design agent stopped: a provider key is now configured",
      expect.objectContaining({ carouselId: carousel.id, failureCategory: "legacy_with_provider_credentials", settings: names })
    );
    for (const secret of [KEY, OTHER_KEY]) {
      expect(raw).not.toContain(secret);
      expect(everythingLogged()).not.toContain(secret);
    }
  });

  it("is left running while no key appears, and a key added after it ended stops nothing", async () => {
    await play("hang");
    const carousel = await createCarousel("Calm", "4:5");
    const res = await postChat({ carouselId: carousel.id });
    await waitFor(() => existsSync(path.join(fakeDir, "pid")));
    const pid = Number(await readFile(path.join(fakeDir, "pid"), "utf8"));
    // Many checks pass with no key, and a file that is present but holds no key is not one.
    await writeEnvFile(".env", "ELEVENLABS_API_KEY=\n");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(isGenerating(carousel.id)).toBe(true);
    process.kill(pid, "SIGTERM");
    const { events } = await readEvents(res);
    expect(events.some((e) => e.type === "error" && e.code === "legacy_with_provider_credentials")).toBe(false);

    await writeEnvFile(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(console.warn).not.toHaveBeenCalledWith("[chat] design agent stopped: a provider key is now configured", expect.anything());
  });
});

describe("a stop of a legacy run reaches the CLI's whole process group (#347)", () => {
  const FORCE_KILL_WAIT = 20_000;

  /** Starts a design, waits until the CLI (and its child, when the scenario has one) runs, and gives the stream's reader. */
  async function startRun(scenario: Scenario, hasChild: boolean) {
    await play(scenario);
    const carousel = await createCarousel("Group", "4:5");
    const res = await postChat({ carouselId: carousel.id });
    await waitFor(() => existsSync(path.join(fakeDir, "pid")) && (!hasChild || existsSync(path.join(fakeDir, "child-pid"))));
    const cli = await recordedPid("pid");
    const child = hasChild ? await recordedPid("child-pid") : null;
    await waitFor(() => isAlive(cli) && (child === null || isAlive(child)));
    return { carousel, res, cli, child };
  }

  it("starts the CLI as the leader of its own process group, so a stop can reach it and what it started", async () => {
    const { cli, child, res } = await startRun("cli-ends-term+child-ends-term", true);
    // The CLI's process id is its group's id, and its child belongs to that group, not to the server's.
    const groupOf = (pid: number) => Number(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim());
    expect(groupOf(cli)).toBe(cli);
    expect(groupOf(child!)).toBe(cli);
    expect(groupOf(cli)).not.toBe(process.pid);
    process.kill(-cli, "SIGTERM");
    await readEvents(res);
  });

  it("ends the CLI and a child of it that ignore SIGTERM when a key appears, by killing the whole group after the grace period", { timeout: FORCE_KILL_WAIT }, async () => {
    const { carousel, res, cli, child } = await startRun("cli-ignores-term+child-ignores-term", true);
    await writeEnvFile(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    // The stop's SIGTERM is ignored by both, so both are still there after the watch has acted.
    await waitFor(() => vi.mocked(console.warn).mock.calls.some((call) => call[0] === "[chat] design agent stopped: a provider key is now configured"));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(isAlive(cli)).toBe(true);
    expect(isAlive(child!)).toBe(true);

    const { events } = await readEvents(res);
    // After the grace period the fallback kills the group: the CLI is gone, and so is what it started, which the CLI's own kill would not have reached.
    expect(events.find((e) => e.type === "error")).toMatchObject({ code: "legacy_with_provider_credentials" });
    expect(isAlive(cli)).toBe(false);
    await waitFor(() => !isAlive(child!));
    expect(isGenerating(carousel.id)).toBe(false);
  });

  it("ends a CLI that ignores SIGTERM when a key appears: the kill that follows the grace period runs and the run ends as a stop", { timeout: FORCE_KILL_WAIT }, async () => {
    const { carousel, res, cli } = await startRun("cli-ignores-term", false);
    await writeEnvFile(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    const started = Date.now();
    const { events } = await readEvents(res);

    // Not before the five-second grace period, and then ended by the kill: the stream would otherwise never have ended.
    expect(Date.now() - started).toBeGreaterThanOrEqual(4000);
    expect(events.find((e) => e.type === "error")).toMatchObject({ code: "legacy_with_provider_credentials" });
    expect(events.at(-1)).toEqual({ type: "done", sessionId: expect.anything() });
    expect(isAlive(cli)).toBe(false);
    expect(isGenerating(carousel.id)).toBe(false);
    expect(console.info).toHaveBeenCalledWith("[chat] run finished", expect.objectContaining({ carouselId: carousel.id, outcome: "stopped", errorCode: "legacy_with_provider_credentials" }));
  });

  it("ends a child that ignores SIGTERM when the CLI itself ends on it, at once and without waiting for the grace period", { timeout: FORCE_KILL_WAIT }, async () => {
    const { res, cli, child } = await startRun("cli-ends-term+child-ignores-term", true);
    await writeEnvFile(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    const started = Date.now();
    await readEvents(res);

    expect(isAlive(cli)).toBe(false);
    // The CLI left the group a process that ignored the stop: it is killed as the CLI exits, not left behind.
    await waitFor(() => !isAlive(child!), 2000);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it("sends the person's Stop to the whole group too: a child that ends on SIGTERM is gone at once, while the CLI that ignores it is killed after the grace period", { timeout: FORCE_KILL_WAIT }, async () => {
    const { carousel, res, cli, child } = await startRun("cli-ignores-term+child-ends-term", true);
    await res.body!.cancel();
    // SIGTERM went to the group: the child ended on it; the CLI ignored it and is still running until the grace period is over.
    await waitFor(() => !isAlive(child!), 2000);
    expect(isAlive(cli)).toBe(true);
    await waitFor(() => !isAlive(cli) && !isGenerating(carousel.id), 10_000);
  });

  it("leaves a finished run's group alone: nothing is killed that nobody asked to stop", async () => {
    await play("cli-ends-term+child-ignores-term");
    const carousel = await createCarousel("Calm", "4:5");
    const res = await postChat({ carouselId: carousel.id });
    await waitFor(() => existsSync(path.join(fakeDir, "child-pid")));
    const cli = await recordedPid("pid");
    const child = await recordedPid("child-pid");
    // The CLI ends by itself (it was not stopped): what it started is not touched.
    process.kill(cli, "SIGTERM");
    await readEvents(res);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(isAlive(child)).toBe(true);
  });
});

describe("the status route tells Settings and Home that the legacy agent is refused (#347)", () => {
  const designAgent = async () => (await (await statusRoute()).json()).designAgent as Record<string, unknown>;

  it("says so with a boolean when a key is configured in the environment or an environment file, and names nothing", async () => {
    expect(await designAgent()).toEqual({ profile: "legacy", legacyRefusedForProviderCredentials: false });
    await writeEnvFile(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    expect(await designAgent()).toEqual({ profile: "legacy", legacyRefusedForProviderCredentials: true });
    await rm(path.join(workdir, ".env"));
    process.env.BRAVE_SEARCH_API_KEY = OTHER_KEY;
    const text = await (await statusRoute()).text();
    expect(JSON.parse(text).designAgent).toEqual({ profile: "legacy", legacyRefusedForProviderCredentials: true });
    expect(text).not.toContain(OTHER_KEY);
    expect(text).not.toMatch(/BRAVE_SEARCH_API_KEY|\.env/);
  });

});
