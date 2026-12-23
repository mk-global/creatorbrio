/**
 * `GET /api/video/productions/[id]/usage` through its real route module
 * (#514): the current revision measured on the plan its export renders, with
 * the transcripts of the film it plays and no others, the collections' rights
 * apart from the numbers, the compiler's issues when it cannot be exported,
 * and people only.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as snapshot from "@/lib/video/library/snapshot";
import { SHOTS, SHOTS_FILE, SPEECH, TRANSCRIPT_FILE } from "@/lib/video/library/analysers";
import { MediaRegistry } from "@/lib/video/media/registry";
import { compileForExport } from "@/lib/video/production/api/compiled";
import { StudioApi } from "@/lib/video/studio/api";
import { usageMedia } from "@/lib/video/usage/read";
import type { Production, StillClip, VideoClip } from "@/types/production";
import { restartApi } from "./helpers/api-contexts";
import { footageProduction } from "./helpers/production-fixtures";
import { routeFetch } from "./helpers/studio-routes";

vi.mock("@/lib/video/library/snapshot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/library/snapshot")>();
  return { ...actual, readAnalysis: vi.fn(actual.readAnalysis) };
});

const ID = "usage-video";
const PLAYED = "a".repeat(64);
const MUTED = "b".repeat(64);
const UNUSED = "c".repeat(64);
const S = 1_000_000;
const AT = "2026-12-24T00:00:00.000Z";

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
let workdir: string;
let dataDir: string;
let originalCwd: string;
let humanKey: string;
let usageRoute: Record<string, Handler | undefined>;
let handlers: typeof import("@/lib/video/production/api/handlers");

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-usage-api-")));
  dataDir = path.join(workdir, "data");
  process.chdir(workdir);
  vi.stubEnv("CREATORBRIO_SCENE_SUMMARIES", "off");
  usageRoute = (await import("@/app/api/video/productions/[id]/usage/route")) as unknown as typeof usageRoute;
  handlers = await import("@/lib/video/production/api/handlers");
  humanKey = await handlers.apiContext().authority.humanKey();
});

afterAll(async () => {
  await restartApi();
  vi.unstubAllEnvs();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});

beforeEach(async () => {
  await restartApi();
  for (const dir of ["video", "video-media", "video-renders"]) await rm(path.join(dataDir, dir), { recursive: true, force: true });
});
afterEach(() => vi.mocked(snapshot.readAnalysis).mockClear());

const json = async (file: string, value: unknown) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value));
};

/** A film of the test collection with a picture and sound, its preview done and, unless told otherwise, listened to: a word each half second. */
async function film(mediaId: string, transcript = true): Promise<void> {
  const dir = path.join(dataDir, "video-media", "objects", mediaId);
  const video = { codec: "h264", codedWidth: 1080, codedHeight: 1920, width: 1080, height: 1920, rotation: 0, frameRate: 30, variableFrameRate: false, pixelFormat: "yuv420p", bitDepth: 8, color: {}, dynamicRange: "sdr" };
  await json(path.join(dir, "record.json"), {
    version: 2,
    mediaId,
    kind: "video",
    originalName: "example-film.mp4",
    extension: ".mp4",
    sizeBytes: 1,
    importedAt: AT,
    facts: { kind: "video", container: "mp4", durationUs: 100 * S, video, audio: { codec: "aac", sampleRate: 48_000, channels: 2 } },
    provenance: { origin: { kind: "local-file" }, rights: { status: "usable", basis: "open-licence", licence: "CC BY 4.0", attribution: null, decidedBy: "person" } },
    collection: { id: "example-films", at: AT },
  });
  await json(path.join(dir, "job.json"), { version: 1, mediaId, state: "succeeded", attempts: 1, updatedAt: AT, output: { files: [], color: "none" }, history: [] });
  if (!transcript) return;
  const words = Array.from({ length: 200 }, (_, i) => ({ id: `w${i}`, text: "word", startUs: (i * S) / 2, endUs: ((i + 1) * S) / 2, kind: "word" }));
  const analysis = (id: { id: string; version: string }) => path.join(dir, "analysis", encodeURIComponent(`${id.id}@${id.version}`));
  await json(path.join(analysis(SPEECH), TRANSCRIPT_FILE), { transcript: { mediaId, engine: "test", language: "en", words, utterances: [{ id: "s1", wordIds: words.map((w) => w.id) }], corrections: [] } });
  await json(path.join(analysis(SHOTS), SHOTS_FILE), { shots: [{ id: "shot1", startUs: 0, endUs: 100 * S }] });
}

const collection = (use: "publishable" | "internal-only" = "publishable") =>
  json(path.join(dataDir, "video-media", "collections", "example-films.json"), {
    id: "example-films",
    title: "Example Films",
    rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Example Films, CC BY 4.0"], use, note: null, decidedBy: "person", decidedAt: AT },
    createdAt: AT,
  });

const provenance = { by: "user" as const, changeSetId: "cs-1" };
const clip = (id: string, mediaId: string, start: number, duration: number, inUs: number, extra: Partial<VideoClip> = {}): VideoClip => ({
  kind: "video", id, start, duration, source: { mediaId, inUs, outUs: inUs + (duration * S) / 30 }, provenance, ...extra,
});
const hold: StillClip = { kind: "still", id: "held", start: 240, duration: 60, mediaId: MUTED, frameUs: 14 * S, provenance };

/** Two seconds of film saying its words, six of muted film and a frame of it held for two. */
function production(clips: Array<VideoClip | StillClip> = [clip("said", PLAYED, 0, 60, 0), clip("shown", MUTED, 60, 180, 8 * S, { audio: { gainDb: [{ frame: 0, value: -96 }] } }), hold]): Production {
  const base = footageProduction();
  return {
    ...base,
    id: ID,
    workflow: "hybrid",
    brief: { ...base.brief, playbook: { mix: { dialogueSeconds: 30, breathingSeconds: 15 } } },
    script: null,
    storyboard: null,
    research: null,
    review: { comments: [] },
    media: [PLAYED, MUTED].map((mediaId, i) => ({ mediaId, role: "a-roll" as const, label: `Film ${i + 1}` })),
    timeline: { tracks: [{ id: "t-footage", kind: "video", role: "a-roll", hidden: false, clips }], captions: null, audio: base.timeline.audio, markers: [] },
  };
}

const client = () => new StudioApi(routeFetch());
async function create(doc: Production = production()): Promise<void> {
  const loaded = await client().createProduction(doc);
  expect(loaded.status).toBe("created");
}

function ask(headers: Record<string, string>): Promise<Response> {
  const request = new Request(`http://127.0.0.1:3000/api/video/productions/${ID}/usage`, { headers: { host: "127.0.0.1:3000", ...headers } });
  return usageRoute.GET!(request, { params: Promise.resolve({ id: ID }) });
}

describe("the usage of a production", () => {
  it("measures the current revision, and keeps rights apart", async () => {
    await Promise.all([film(PLAYED), film(MUTED), film(UNUSED), collection("internal-only")]);
    await create();
    const answer = await client().getUsage(ID);
    expect(answer).toMatchObject({ productionId: ID, usage: { ok: true } });
    if (!answer.usage.ok) return;
    const { report, rights } = answer.usage;
    expect(report.durationFrames).toBe(300);
    expect(report.sound).toMatchObject({ dialogue: { frames: 60, basis: "measured" }, none: { frames: 240 }, otherSource: { frames: 0 } });
    expect(report.picture).toMatchObject({ dialogue: { frames: 60 }, moving: { frames: 180 }, stills: { frames: 60 } });
    expect(report.sourcePicture.frames).toBe(300);
    // The hold pauses the muted passage where it stopped, so it is part of it.
    expect(report.excerpts).toMatchObject({ count: 2, longest: { startFrame: 60, endFrame: 300, clipId: "shown" } });
    expect(report.targets).toEqual({ sound: { narrator: 85, dialogue: 10, withoutSpeech: 5 } });
    expect(rights).toEqual({ ok: true, internalOnly: true, collections: [expect.objectContaining({ id: "example-films", credits: ["Example Films, CC BY 4.0"], use: "internal-only" })] });
    const text = await (await ask({ "x-creatorbrio-human-key": humanKey })).text();
    expect(text).not.toContain(workdir);
  });

  it("reads the transcript of the film it plays, and no other, however many the collection holds", async () => {
    await Promise.all([film(PLAYED), film(MUTED), film(UNUSED), collection()]);
    // A registry of its own: the server also reads analyses, for scene summaries.
    const registry = new MediaRegistry({ dataDir });
    const { compiled, media, narration } = await compileForExport({ media: registry, store: { root: path.join(dataDir, "video") } as never }, production());
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    const known = await usageMedia(registry, compiled.plan, production(), media, narration);
    expect(vi.mocked(snapshot.readAnalysis).mock.calls.filter(([r]) => r === registry).map(([, id]) => id)).toEqual([PLAYED]);
    expect([...known].map(([id, m]) => [id, m.origin, m.speech?.words.length])).toEqual([[PLAYED, "source", 200], [MUTED, "source", undefined]]);
  });

  it("takes the background CreatorBrio draws as filling the frame, and a person's picture saved the same way as maybe see-through", async () => {
    const saved = (origin: unknown, rights: unknown) => ({ originalName: "picture.png", facts: { video: { pixelFormat: "rgba" } }, provenance: { origin, rights } });
    const records = new Map([
      [PLAYED, saved({ kind: "generated", generator: "creatorbrio.brand-background" }, { status: "usable" })],
      [MUTED, saved({ kind: "local-file" }, { status: "usable", basis: "person-supplied" })],
    ]);
    const known = await usageMedia({} as never, { inputs: [{ mediaId: PLAYED }, { mediaId: MUTED }] as never, audio: [] }, production(), records as never, new Map());
    expect([...known.values()].map((m) => [m.origin, m.seeThrough ?? false])).toEqual([["graphic", false], ["own", true]]);
  });

  it("follows an edit", async () => {
    await Promise.all([film(PLAYED), film(MUTED), collection()]);
    await create();
    const { revision } = await client().getUsage(ID);
    await client().change(ID, { baseRevision: revision, summary: "Drop the held frame", ops: [{ op: "removeClip", clipId: "held", ripple: false }] });
    const after = await client().getUsage(ID);
    expect(after.revision).toBe(revision + 1);
    expect(after.usage).toMatchObject({ ok: true, report: { durationFrames: 240, picture: { stills: { frames: 0 } } }, rights: { internalOnly: false } });
  });

  it("estimates film with no transcript, and still measures when its collection cannot be read", async () => {
    await Promise.all([film(PLAYED, false), film(MUTED)]);
    await create();
    const { usage } = await client().getUsage(ID);
    expect(usage).toMatchObject({ ok: true, report: { sound: { otherSource: { frames: 60, basis: "estimated" } }, notes: [{ kind: "no_transcript", labels: ["example film"] }] }, rights: { ok: false } });
  });

  it("carries the compiler's issues when the revision cannot be exported", async () => {
    await Promise.all([film(PLAYED), film(MUTED), collection()]);
    await create(production([clip("fast", PLAYED, 0, 60, 0, { effects: [{ id: "fx", capability: { id: "effects.test", version: "1.0.0", params: {} } }] })]));
    expect((await client().getUsage(ID)).usage).toEqual({ ok: false, issues: [expect.objectContaining({ code: "unsupported_feature", clipId: "fast" })] });
  });

  it("is for people only", async () => {
    await Promise.all([film(PLAYED), film(MUTED), collection()]);
    await create();
    const token = handlers.apiContext().authority.mintRunToken(ID, "run-x");
    expect((await ask({ authorization: `Bearer ${token}` })).status).toBe(403);
    expect((await ask({})).status).toBe(401);
    expect((await ask({ "x-creatorbrio-human-key": humanKey })).status).toBe(200);
    expect(usageRoute.POST).toBeUndefined();
  });

  it("answers 404 for a production that does not exist", async () => {
    expect((await ask({ "x-creatorbrio-human-key": humanKey })).status).toBe(404);
  });
});
