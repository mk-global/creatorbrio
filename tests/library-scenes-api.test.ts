/**
 * `/api/video/library/collections/:id/scenes` (#419): a person starts a scene
 * summary run under a cap and follows it. The Claude CLI is replaced at its
 * launch, so the real caller's arguments, environment and answer reading are
 * what is tested, and no call leaves the test.
 */
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { restartApi } from "./helpers/api-contexts";

const cli = vi.hoisted(() => ({ calls: [] as { args: string[]; input: string; env: NodeJS.ProcessEnv }[], cost: 0.07, hold: null as Promise<void> | null }));
vi.mock("@/lib/structured-claude", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/structured-claude")>();
  const runStructuredClaude: typeof actual.runStructuredClaude = async (args, _cwd, input, _timeout, _signal, env) => {
    cli.calls.push({ args, input, env: env ?? process.env });
    await cli.hold;
    const structured_output = { scenes: [{ firstShot: 1, summary: "Thom and Celia argue.", characters: ["Thom", "Celia"] }] };
    return { exitCode: 0, stdout: JSON.stringify({ structured_output, total_cost_usd: cli.cost, is_error: false }), timedOut: false, cancelled: false, startError: false };
  };
  return { ...actual, runStructuredClaude };
});

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Module = Record<string, Handler>;
const FILM = "f".repeat(64);
let workdir: string;
let dataDir: string;
let originalCwd: string;
let humanKey: string;
let scenes: Module;
let collections: Module;
let media: Module;

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-scenes-api-")));
  dataDir = path.join(workdir, "data");
  process.chdir(workdir);
  scenes = (await import("@/app/api/video/library/collections/[id]/scenes/route")) as unknown as Module;
  collections = (await import("@/app/api/video/library/collections/route")) as unknown as Module;
  media = (await import("@/app/api/video/library/collections/[id]/media/route")) as unknown as Module;
  const { apiContext } = await import("@/lib/video/production/api/handlers");
  humanKey = await apiContext().authority.humanKey();
});

afterAll(async () => {
  await restartApi();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});

beforeEach(async () => {
  await restartApi();
  await rm(path.join(dataDir, "video-media"), { recursive: true, force: true });
  cli.calls.length = 0;
  cli.hold = null;
});

function call(handler: Handler, collectionId: string | null, body?: unknown, human = true, token?: string) {
  const headers: Record<string, string> = { host: "127.0.0.1:3000", "content-type": "application/json" };
  if (human) headers["x-creatorbrio-human-key"] = humanKey;
  if (token) headers.authorization = `Bearer ${token}`;
  const request = new Request("http://127.0.0.1:3000/api/video/library/collections", { method: body === undefined ? "GET" : "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return handler(request, collectionId === null ? undefined : { params: Promise.resolve({ id: collectionId }) }).then(async (res) => ({ status: res.status, body: await res.json() }));
}

async function idle(): Promise<void> {
  const { sceneRuns } = await import("@/lib/video/library/scenes-api");
  const { apiContext } = await import("@/lib/video/production/api/handlers");
  await sceneRuns(apiContext().media).idle();
}

/** An imported film with a two-sentence transcript and three shots, in the collection `film`. */
async function filmInCollection(): Promise<void> {
  const dir = path.join(dataDir, "video-media", "objects", FILM);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "record.json"),
    JSON.stringify({
      version: 2,
      mediaId: FILM,
      kind: "video",
      originalName: "film.mkv",
      extension: ".mkv",
      sizeBytes: 1,
      importedAt: "2026-12-17T00:00:00.000Z",
      facts: { kind: "video", container: "fixture", durationUs: 9_000_000 },
      provenance: { origin: { kind: "local-file" }, rights: { status: "usable", basis: "person-supplied", licence: null, attribution: null, decidedBy: "person" } },
    })
  );
  const words = ["You're", "a", "jerk,", "Thom.", "Sorry,", "Celia."].map((text, i) => ({ id: `w00000${i + 1}`, text, startUs: 1_000_000 + i * 300_000, endUs: 1_300_000 + i * 300_000, kind: "word" }));
  const transcript = { mediaId: FILM, engine: "creatorbrio.subtitles", language: "en", words, utterances: [{ id: "s00001", wordIds: words.slice(0, 4).map((w) => w.id) }, { id: "s00002", wordIds: words.slice(4).map((w) => w.id) }], corrections: [] };
  for (const [key, file, content] of [
    ["creatorbrio.subtitles@1", "transcript.json", { stream: null, transcript, none: null }],
    ["creatorbrio.shots@1", "shots.json", { threshold: 0.3, shots: [0, 1, 2].map((i) => ({ id: `t0000${i + 1}`, startUs: i * 3_000_000, endUs: (i + 1) * 3_000_000 })) }],
  ] as const) {
    await mkdir(path.join(dir, "analysis", encodeURIComponent(key)), { recursive: true });
    await writeFile(path.join(dir, "analysis", encodeURIComponent(key), file), JSON.stringify(content));
  }
  const rights = { basis: "open-licence", licence: "CC BY 3.0", credits: ["(CC) Example"], use: "publishable", note: null };
  expect((await call(collections.POST, null, { id: "film", title: "A Film", rights })).status).toBe(201);
  expect((await call(media.POST, "film", { mediaId: FILM })).status).toBe(200);
}

describe("scene summaries over HTTP", () => {
  it("starts a run a person caps, calls the pinned model once with the dialogue on stdin, and reports what was spent", async () => {
    await filmInCollection();
    process.env.ANTHROPIC_MODEL = "a-model-the-person-prefers";
    try {
      const started = await call(scenes.POST, "film", { capUsd: 2 });
      expect(started.status).toBe(202);
      expect(started.body.run).toMatchObject({ collectionId: "film", capUsd: 2, state: "running" });
      const { sceneRuns } = await import("@/lib/video/library/scenes-api");
      const { apiContext } = await import("@/lib/video/production/api/handlers");
      await sceneRuns(apiContext().media).idle();
    } finally {
      delete process.env.ANTHROPIC_MODEL;
    }
    expect(cli.calls).toHaveLength(1);
    const [{ args, input, env }] = cli.calls;
    expect(args).toEqual(expect.arrayContaining(["--model", "claude-sonnet-5-5", "--effort", "low", "--max-budget-usd", "1", "--no-session-persistence", "--strict-mcp-config"]));
    expect(args.join(" ")).not.toContain("jerk");
    expect(input).toContain("[0:01.000] You're a jerk, Thom.");
    expect(env.ANTHROPIC_MODEL).toBeUndefined();

    const read = await call(scenes.GET, "film");
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ collectionId: "film", spentUsd: 0.07, run: { state: "finished", media: [{ mediaId: FILM, state: "summarised", costUsd: 0.07 }] } });
    expect(read.body.media).toEqual([{ mediaId: FILM, analysed: true, scenes: 1, analyser: { id: "creatorbrio.scenes", version: expect.stringMatching(/^1\./) }, callUnsettled: false }]);
    expect(JSON.stringify(read.body)).not.toMatch(/argue|jerk|\/data\//);
  });

  it("refuses a request without a person's key, a bad cap, an unknown or malformed collection, and an unknown field", async () => {
    await filmInCollection();
    expect((await call(scenes.POST, "film", { capUsd: 2 }, false)).status).toBe(401);
    expect((await call(scenes.GET, "film", undefined, false)).status).toBe(401);
    expect(await call(scenes.POST, "film", { capUsd: 50 })).toMatchObject({ status: 400, body: { error: { code: "invalid_cap" } } });
    expect(await call(scenes.POST, "film", {})).toMatchObject({ status: 400 });
    expect(await call(scenes.POST, "film", { capUsd: 2, model: "opus" })).toMatchObject({ status: 400 });
    expect(await call(scenes.POST, "elsewhere", { capUsd: 2 })).toMatchObject({ status: 404, body: { error: { code: "collection_not_found" } } });
    expect(await call(scenes.GET, "elsewhere")).toMatchObject({ status: 404, body: { error: { code: "collection_not_found" } } });
    expect(await call(scenes.GET, "Not An Id")).toMatchObject({ status: 400, body: { error: { code: "invalid_id" } } });
    expect(cli.calls).toHaveLength(0);
  });

  it("refuses an agent's token on both routes, whatever production it is for, and never calls the model", async () => {
    await filmInCollection();
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const token = apiContext().authority.mintRunToken("prod-footage", "run-x");
    expect((await call(scenes.GET, "film", undefined, false, token)).status).toBe(403);
    expect((await call(scenes.POST, "film", { capUsd: 2 }, false, token)).status).toBe(403);
    expect(cli.calls).toHaveLength(0);
    // Nothing was started, reserved or locked.
    expect(await stat(path.join(dataDir, "video-media", "scene-summaries")).then(() => true, () => false)).toBe(false);
    expect((await call(scenes.GET, "film")).body.run).toBeNull();
  });

  it("starts one run when two people post at once: one is accepted, one is refused with 409, and the model is called once", async () => {
    await filmInCollection();
    let release!: () => void;
    cli.hold = new Promise<void>((resolve) => (release = resolve));
    try {
      const posts = await Promise.all([call(scenes.POST, "film", { capUsd: 2 }), call(scenes.POST, "film", { capUsd: 2 })]);
      expect(posts.map((p) => p.status).sort()).toEqual([202, 409]);
      expect(posts.find((p) => p.status === 409)!.body).toMatchObject({ error: { code: "run_in_progress" } });
    } finally {
      release();
      await idle();
    }
    expect(cli.calls).toHaveLength(1);
    expect((await call(scenes.GET, "film")).body).toMatchObject({ spentUsd: 0.07, run: { state: "finished" } });
  });

  it("keeps one set of runs for the folder when this module is loaded again", async () => {
    const first = await import("@/lib/video/library/scenes-api");
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const runs = first.sceneRuns(apiContext().media);
    vi.resetModules();
    const again = await import("@/lib/video/library/scenes-api");
    expect(again).not.toBe(first);
    expect(again.sceneRuns(apiContext().media)).toBe(runs);
  });

  it("after a restart reads a call the stopped server left as unsettled, counted at its cap, and does not make it again", async () => {
    await filmInCollection();
    const dir = path.join(dataDir, "video-media", "scene-summaries");
    await mkdir(dir, { recursive: true });
    const left = { id: "res-left-behind", at: "2026-12-16T00:00:00.000Z", collectionId: "film", mediaId: FILM, costUsd: 1, counted: "cap", outcome: "reserved" };
    await writeFile(path.join(dir, "ledger.json"), JSON.stringify({ version: 1, entries: [left] }));
    await writeFile(path.join(dir, "run.lock"), JSON.stringify({ pid: spawnSync(process.execPath, ["-e", ""]).pid, host: hostname(), instance: "a-server-that-stopped" }));

    const before = await call(scenes.GET, "film");
    expect(before.body).toMatchObject({ spentUsd: 1, run: null, media: [{ mediaId: FILM, scenes: null, callUnsettled: true }] });

    expect((await call(scenes.POST, "film", { capUsd: 5 })).status).toBe(202);
    await idle();
    expect(cli.calls).toHaveLength(0);
    const after = await call(scenes.GET, "film");
    expect(after.body).toMatchObject({ spentUsd: 1, run: { state: "finished", media: [{ mediaId: FILM, state: "failed", code: "call_uncertain", costUsd: 1 }] }, media: [{ mediaId: FILM, callUnsettled: false }] });
    expect(JSON.parse(await readFile(path.join(dir, "ledger.json"), "utf-8")).entries).toEqual([expect.objectContaining({ id: "res-left-behind", counted: "cap", outcome: "uncertain", costUsd: 1 })]);
    expect(await stat(path.join(dir, "run.lock")).then(() => true, () => false)).toBe(false);
  });
});
