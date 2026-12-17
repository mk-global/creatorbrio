/**
 * `/api/video/library/collections/:id/scenes` (#419): a person starts a scene
 * summary run under a cap and follows it. The Claude CLI is replaced at its
 * launch, so the real caller's arguments, environment and answer reading are
 * what is tested, and no call leaves the test.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { restartApi } from "./helpers/api-contexts";

const cli = vi.hoisted(() => ({ calls: [] as { args: string[]; input: string; env: NodeJS.ProcessEnv }[], cost: 0.07 }));
vi.mock("@/lib/structured-claude", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/structured-claude")>();
  const runStructuredClaude: typeof actual.runStructuredClaude = async (args, _cwd, input, _timeout, _signal, env) => {
    cli.calls.push({ args, input, env: env ?? process.env });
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
});

function call(handler: Handler, collectionId: string | null, body?: unknown, human = true) {
  const headers: Record<string, string> = { host: "127.0.0.1:3000", "content-type": "application/json" };
  if (human) headers["x-creatorbrio-human-key"] = humanKey;
  const request = new Request("http://127.0.0.1:3000/api/video/library/collections", { method: body === undefined ? "GET" : "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return handler(request, collectionId === null ? undefined : { params: Promise.resolve({ id: collectionId }) }).then(async (res) => ({ status: res.status, body: await res.json() }));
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
    expect(read.body.media).toEqual([{ mediaId: FILM, analysed: true, scenes: 1, analyser: { id: "creatorbrio.scenes", version: expect.stringMatching(/^1\./) } }]);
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
});
