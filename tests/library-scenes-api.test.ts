/**
 * `/api/video/library/collections/:id/scenes` (#419): putting a video in a
 * collection has its scenes summarised, and a person follows them and has the
 * ones that failed tried again. The Claude CLI is replaced at its
 * launch, so the real caller's arguments, environment and answer reading are
 * what is tested, and no call leaves the test.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { StructuredCliOutcome } from "@/lib/structured-claude";
import { restartApi } from "./helpers/api-contexts";

const cli = vi.hoisted(() => ({ calls: [] as { args: string[]; input: string; env: NodeJS.ProcessEnv; timeoutMs: number }[], cost: 0.07, usable: true, ends: null as null | Record<string, unknown> }));
vi.mock("@/lib/structured-claude", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/structured-claude")>();
  const runStructuredClaude: typeof actual.runStructuredClaude = async (args, _cwd, input, timeoutMs, signal, env) => {
    cli.calls.push({ args, input, env: env ?? process.env, timeoutMs });
    // A test says how the process ended; as the real launch does, one whose signal is aborted ends cancelled.
    if (cli.ends) return { exitCode: 0, stdout: "", timedOut: false, startError: false, ...cli.ends, cancelled: !!signal?.aborted };
    const structured_output = { scenes: !cli.usable ? [] : [{ firstShot: 1, summary: "Thom and Celia argue.", characters: ["Thom", "Celia"] }] };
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
  // The suite turns summaries off (tests/global-setup.ts); here they run as shipped, over the replaced CLI.
  vi.stubEnv("CREATORBRIO_SCENE_SUMMARIES", undefined);
  scenes = (await import("@/app/api/video/library/collections/[id]/scenes/route")) as unknown as Module;
  collections = (await import("@/app/api/video/library/collections/route")) as unknown as Module;
  media = (await import("@/app/api/video/library/collections/[id]/media/route")) as unknown as Module;
  const { apiContext } = await import("@/lib/video/production/api/handlers");
  humanKey = await apiContext().authority.humanKey();
});

afterAll(async () => {
  await restartApi();
  vi.unstubAllEnvs();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});

beforeEach(async () => {
  await restartApi();
  await rm(path.join(dataDir, "video-media"), { recursive: true, force: true });
  cli.calls.length = 0;
  cli.usable = true;
  cli.ends = null;
});

function call(handler: Handler, collectionId: string | null, body?: unknown, human = true, token?: string) {
  const headers: Record<string, string> = { host: "127.0.0.1:3000", "content-type": "application/json" };
  if (human) headers["x-creatorbrio-human-key"] = humanKey;
  if (token) headers.authorization = `Bearer ${token}`;
  const request = new Request("http://127.0.0.1:3000/api/video/library/collections", { method: body === undefined ? "GET" : "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return handler(request, collectionId === null ? undefined : { params: Promise.resolve({ id: collectionId }) }).then(async (res) => ({ status: res.status, body: await res.json() }));
}

async function idle(): Promise<void> {
  const { apiContext } = await import("@/lib/video/production/api/handlers");
  await apiContext().scenes.idle();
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
  it("summarises a video put in a collection without being asked, with the pinned model and the dialogue on stdin", async () => {
    vi.stubEnv("ANTHROPIC_MODEL", "a-model-the-person-prefers");
    await filmInCollection();
    await idle();
    expect(cli.calls).toHaveLength(1);
    const [{ args, input, env }] = cli.calls;
    expect(args).toEqual(expect.arrayContaining(["--model", "claude-sonnet-5-5", "--effort", "low", "--max-budget-usd", "1", "--no-session-persistence", "--strict-mcp-config"]));
    expect(args.join(" ")).not.toContain("jerk");
    expect(input).toContain("[0:01.000] You're a jerk, Thom.");
    expect(env.ANTHROPIC_MODEL).toBeUndefined();

    const read = await call(scenes.GET, "film");
    expect(read).toEqual({ status: 200, body: { collectionId: "film", enabled: true, ready: true, media: [{ mediaId: FILM, state: "summarised", scenes: 1, message: null }], trouble: null, spentUsd: 0.07 } });

    // A restarted server finds it done, from its first request on.
    await restartApi();
    await call(scenes.GET, "film");
    await idle();
    expect((await call(scenes.GET, "film")).body.media[0].state).toBe("summarised");
    expect(cli.calls).toHaveLength(1);
  });

  it("has a video that could not be summarised tried again when the person asks", async () => {
    cli.usable = false;
    await filmInCollection();
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    await idle();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const made of [1, 2, 3]) {
        apiContext().scenes.wake();
        await idle();
        // The first look comes inside the wait after the first call, so it makes none; each later one comes after a wait.
        expect(cli.calls).toHaveLength(made);
        vi.setSystemTime(Date.now() + 3_600_000);
      }
    } finally {
      vi.useRealTimers();
    }
    expect((await call(scenes.GET, "film")).body.media).toEqual([{ mediaId: FILM, state: "attention", scenes: null, message: expect.stringMatching(/asked 3 times/) }]);
    expect(cli.calls).toHaveLength(3);
    cli.usable = true;
    expect(await call(scenes.POST, "film", { action: "retry" })).toMatchObject({ status: 202 });
    await idle();
    expect((await call(scenes.GET, "film")).body.media[0].state).toBe("summarised");
  });

  it("refuses anyone but a person, a request that is not a retry, and an unknown or malformed collection", async () => {
    await filmInCollection();
    await idle();
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const token = apiContext().authority.mintRunToken("prod-footage", "run-x");
    for (const body of [undefined, { action: "retry" }]) {
      const handler = body ? scenes.POST : scenes.GET;
      expect((await call(handler, "film", body, false)).status).toBe(401);
      expect((await call(handler, "film", body, false, token)).status).toBe(403);
      expect(await call(handler, "elsewhere", body)).toMatchObject({ status: 404, body: { error: { code: "collection_not_found" } } });
      expect(await call(handler, "Not An Id", body)).toMatchObject({ status: 400, body: { error: { code: "invalid_id" } } });
    }
    expect((await call(scenes.POST, "film", { action: "start" })).status).toBe(400);
    expect((await call(scenes.POST, "film", { capUsd: 2 })).status).toBe(400);
    expect(cli.calls).toHaveLength(1);
  });
});

describe("what the scenes' caller makes of how the CLI ended", () => {
  /** An answer with a cost and a result, which only how the process ended should keep from being used. */
  const ANSWER = { is_error: false, total_cost_usd: 0.05, structured_output: { scenes: [] } };
  const ends: [string, Partial<StructuredCliOutcome>, object | null, { status: string; costUsd: number | null; message: string }][] = [
    ["signed out", { exitCode: 1 }, { is_error: true, total_cost_usd: 0 }, { status: "failed", costUsd: 0, message: "the model call did not return a usable answer" }],
    ["out of its budget", { exitCode: 1 }, { is_error: true, subtype: "error_max_budget_usd", total_cost_usd: 1.03 }, { status: "failed", costUsd: 1.03, message: "the call reached its spending cap" }],
    ["without a cost", {}, { is_error: false, structured_output: { scenes: [] } }, { status: "uncertain", costUsd: null, message: "the Claude CLI reported no cost" }],
    ["past its deadline", { timedOut: true }, ANSWER, { status: "uncertain", costUsd: null, message: "the model call timed out" }],
    ["never started", { exitCode: null, startError: true }, null, { status: "failed", costUsd: 0, message: "the Claude CLI could not be started" }],
  ];

  it.each(ends)("%s", async (_name, ended, result, expected) => {
    const { claudeScenesCaller } = await import("@/lib/video/library/scene-run");
    cli.ends = { ...ended, stdout: result ? JSON.stringify(result) : "" };
    expect(await claudeScenesCaller()("dialogue", 1, new AbortController().signal)).toEqual(expected);
    expect(cli.calls[0].timeoutMs).toBe(15 * 60_000);
  });

  it("stopped with the server", async () => {
    const { claudeScenesCaller } = await import("@/lib/video/library/scene-run");
    const stopped = new AbortController();
    stopped.abort();
    cli.ends = { stdout: JSON.stringify(ANSWER) };
    expect(await claudeScenesCaller()("dialogue", 1, stopped.signal)).toEqual({ status: "cancelled", costUsd: null, message: "stopped" });
  });
});
