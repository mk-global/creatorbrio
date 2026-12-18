/**
 * `/api/video/library/media/:id` through its real route modules (#422): a
 * person reads a media's source library analyses and retries a failed one;
 * agents and callers without a credential are refused, and no response holds
 * an analysis's content, a path or an owner.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { restartApi } from "./helpers/api-contexts";
import { registerMedia } from "./helpers/media-fixtures";

const run = promisify(execFile);
const ORIGIN = "http://127.0.0.1:3000";
const SCRIPT = path.resolve(__dirname, "../scripts/studio-pair.mjs");
const VIDEO = "a".repeat(64);
const AUDIO = "b".repeat(64);
const SUBTITLES = "creatorbrio.subtitles@1";
const SHOTS = "creatorbrio.shots@1";
const SPEECH = "creatorbrio.speech@1";

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Module = Record<string, Handler>;
let workdir: string;
let dataDir: string;
let originalCwd: string;
let humanKey: string;
let analyses: Module, retry: Module, session: Module;

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-library-api-")));
  dataDir = path.join(workdir, "data");
  process.chdir(workdir);
  analyses = (await import("@/app/api/video/library/media/[id]/route")) as unknown as Module;
  retry = (await import("@/app/api/video/library/media/[id]/retry/route")) as unknown as Module;
  session = (await import("@/app/api/video/session/route")) as unknown as Module;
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
  for (const dir of ["video", "video-media", "video-auth"]) await rm(path.join(dataDir, dir), { recursive: true, force: true });
});

interface Req {
  body?: unknown;
  human?: boolean;
  token?: string;
  cookie?: string;
  studioHeader?: boolean;
  fetchSite?: string;
  contentType?: string;
}

function request(url: string, r: Req = {}): Request {
  const method = r.body !== undefined ? "POST" : "GET";
  const headers: Record<string, string> = { host: "127.0.0.1:3000" };
  if (r.human) headers["x-creatorbrio-human-key"] = humanKey;
  if (r.token) headers.authorization = `Bearer ${r.token}`;
  if (r.cookie) headers.cookie = r.cookie;
  if (r.studioHeader) headers["x-creatorbrio-request"] = "studio";
  if (r.fetchSite) headers["sec-fetch-site"] = r.fetchSite;
  if (method === "POST") headers.origin = ORIGIN;
  let body: string | undefined;
  if (r.body !== undefined) {
    body = JSON.stringify(r.body);
    headers["content-type"] = r.contentType ?? "application/json";
  }
  return new Request(`${ORIGIN}${url}`, { method, headers, body });
}

async function send(handler: Handler, r: Req, id: string) {
  const res = await handler(request(`/api/video/library/media/${id}`, r), { params: Promise.resolve({ id }) });
  const text = await res.text();
  return { status: res.status, text, body: text ? JSON.parse(text) : null };
}

async function pairedCookie(): Promise<string> {
  const { stdout } = await run(process.execPath, [SCRIPT, "--data-dir", dataDir, "--no-tty-check"]);
  const code = /\b([0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5})\b/.exec(stdout)![1];
  const res = await session.POST(request("/api/video/session", { body: { code }, studioHeader: true, fetchSite: "same-origin" }));
  expect(res.status).toBe(201);
  return res.headers.get("set-cookie")!.split(";")[0];
}

/** An analysis job as the runner writes it, so these tests need no FFmpeg. */
async function writeAnalysisJob(mediaId: string, key: string, job: Record<string, unknown>): Promise<void> {
  const dir = path.join(dataDir, "video-media", "objects", mediaId, "analysis-jobs");
  await mkdir(dir, { recursive: true });
  const base = { version: 1, mediaId, kind: key, attempts: 1, updatedAt: "2026-12-16T00:00:00.000Z", history: [] };
  await writeFile(path.join(dir, `${encodeURIComponent(key)}.json`), JSON.stringify({ ...base, ...job }));
}

/** A video whose subtitles analysis succeeded, whose shots analysis failed and whose speech was not transcribed because it has subtitles, and a sound file. */
async function library(): Promise<void> {
  await registerMedia(dataDir, [
    { mediaId: VIDEO, kind: "video" },
    { mediaId: AUDIO, kind: "audio" },
  ]);
  await writeAnalysisJob(VIDEO, SUBTITLES, { state: "succeeded", output: { analyser: SUBTITLES, words: 412, sentences: 57, none: null } });
  await writeAnalysisJob(VIDEO, SHOTS, {
    state: "failed",
    attempts: 3,
    failure: { failureClass: "permanent", code: "tool_failed", message: "FFmpeg could not read this file's shots" },
  });
  await writeAnalysisJob(VIDEO, SPEECH, { state: "succeeded", output: { analyser: SPEECH, words: 0, sentences: 0, none: "has-text-subtitles" } });
}

describe("reading a media's analyses", () => {
  it("lists each analyser that applies with its state, attempts, failure and counts", async () => {
    await library();
    const res = await send(analyses.GET, { human: true }, VIDEO);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      mediaId: VIDEO,
      analyses: [
        { analyser: SUBTITLES, state: "succeeded", attempts: 1, updatedAt: "2026-12-16T00:00:00.000Z", counts: { words: 412, sentences: 57 } },
        {
          analyser: SHOTS,
          state: "failed",
          attempts: 3,
          updatedAt: "2026-12-16T00:00:00.000Z",
          failure: { failureClass: "permanent", code: "tool_failed", message: "FFmpeg could not read this file's shots" },
        },
        { analyser: SPEECH, state: "succeeded", attempts: 1, updatedAt: "2026-12-16T00:00:00.000Z", counts: { words: 0, sentences: 0, none: "has-text-subtitles" } },
      ],
    });
    expect(res.text).not.toContain(dataDir);
  });

  it("shows a paired browser the same, and a sound file has nothing to analyse", async () => {
    await library();
    const cookie = await pairedCookie();
    const res = await send(analyses.GET, { cookie, studioHeader: true, fetchSite: "same-origin" }, VIDEO);
    expect(res.status).toBe(200);
    expect(res.body.analyses.map((a: { analyser: string }) => a.analyser)).toEqual([SUBTITLES, SHOTS, SPEECH]);
    expect((await send(analyses.GET, { human: true }, AUDIO)).body).toEqual({ mediaId: AUDIO, analyses: [] });
  });

  it("shows an analysis the runner has not finished by its state", async () => {
    await registerMedia(dataDir, [{ mediaId: VIDEO, kind: "video" }]);
    await writeAnalysisJob(VIDEO, SUBTITLES, { state: "succeeded", output: { analyser: SUBTITLES, none: "no-text-subtitles" } });
    const res = await send(analyses.GET, { human: true }, VIDEO);
    expect(res.body.analyses[0]).toMatchObject({ analyser: SUBTITLES, state: "succeeded", counts: { none: "no-text-subtitles" } });
    // The runner queues the missing shots job at startup and may already have tried it on this one-byte file.
    expect(res.body.analyses[1].analyser).toBe(SHOTS);
    expect(["queued", "running", "failed"]).toContain(res.body.analyses[1].state);
  });

  it("refuses an unknown media and a malformed id", async () => {
    const unknown = await send(analyses.GET, { human: true }, "0".repeat(64));
    expect([unknown.status, unknown.body.error.code]).toEqual([404, "media_not_found"]);
    const malformed = await send(analyses.GET, { human: true }, "../etc");
    expect([malformed.status, malformed.body.error.code]).toEqual([400, "invalid_id"]);
  });
});

describe("retrying an analysis", () => {
  it("queues a failed analysis again", async () => {
    await library();
    const res = await send(retry.POST, { human: true, body: { analyser: SHOTS } }, VIDEO);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: "queued", analysis: { analyser: SHOTS, state: "queued", attempts: 0 } });
    expect(res.body.analysis.failure).toBeUndefined();
  });

  it("refuses an analysis that has not failed, one that does not apply and one that does not exist", async () => {
    await library();
    const done = await send(retry.POST, { human: true, body: { analyser: SUBTITLES } }, VIDEO);
    expect([done.status, done.body.error.code, done.body.error.analysis.state]).toEqual([409, "job_not_failed", "succeeded"]);
    const sound = await send(retry.POST, { human: true, body: { analyser: SHOTS } }, AUDIO);
    expect([sound.status, sound.body.error.code]).toEqual([404, "analysis_not_found"]);
    const absent = await send(retry.POST, { human: true, body: { analyser: "creatorbrio.scenes@1" } }, VIDEO);
    expect([absent.status, absent.body.error.code]).toEqual([404, "analysis_not_found"]);
    const media = await send(retry.POST, { human: true, body: { analyser: SHOTS } }, "0".repeat(64));
    expect([media.status, media.body.error.code]).toEqual([404, "media_not_found"]);
  });

  it("refuses a malformed request", async () => {
    await library();
    for (const body of [{ analyser: "../preview" }, { analyser: 1 }, { analyser: "preview" }, {}]) {
      const res = await send(retry.POST, { human: true, body }, VIDEO);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await send(retry.POST, { human: true, body: { analyser: SHOTS, force: true } }, VIDEO)).status).toBe(400);
    expect((await send(retry.POST, { human: true, body: { analyser: SHOTS }, contentType: "text/plain" }, VIDEO)).status).toBe(415);
  });
});

describe("authority", () => {
  it("refuses callers without a credential and agents", async () => {
    await library();
    expect((await send(analyses.GET, {}, VIDEO)).status).toBe(401);
    expect((await send(retry.POST, { body: { analyser: SHOTS } }, VIDEO)).status).toBe(401);
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const token = apiContext().authority.mintRunToken("prod-footage", "run-x");
    expect((await send(analyses.GET, { token }, VIDEO)).status).toBe(403);
    expect((await send(retry.POST, { token, body: { analyser: SHOTS } }, VIDEO)).status).toBe(403);
  });
});
