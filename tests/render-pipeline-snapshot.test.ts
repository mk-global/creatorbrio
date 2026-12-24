/**
 * The render pipeline compiles a render's snapshot in the current schema
 * (#374): it admits the stored document the way the store reads one, which
 * migrates an older schema, and fails a snapshot that cannot be admitted
 * without compiling it. Restart recovery runs the same pipeline.
 *
 * FFmpeg and Chromium never start: the executor is replaced by one that keeps
 * the plan it is given and stops the render. The registered migrations are
 * replaced by a stand-in only where a test says so.
 */
import { hostname, tmpdir } from "node:os";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { SourceUnavailable, type MediaRecord, type MediaRegistry } from "@/lib/video/media/registry";
import type { ProductionMigration } from "@/lib/video/production/admit";
import { compile } from "@/lib/video/render/compile";
import { RenderJobs } from "@/lib/video/render/jobs";
import { createRenderPipeline } from "@/lib/video/render/pipeline";
import type { RenderPlan } from "@/lib/video/render/plan";
import { INSTAGRAM_PROFILE } from "@/lib/video/render/profile";
import type { RenderJob, RenderRequest } from "@/lib/video/render/render-record";
import { PRODUCTION_SCHEMA_VERSION, type Production } from "@/types/production";
import { footageProduction, MEDIA } from "./helpers/production-fixtures";

const seen = vi.hoisted(() => ({ plans: [] as unknown[], tracks: [] as unknown[], migrations: null as unknown }));

vi.mock("@/lib/video/production/admit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/production/admit")>();
  const admitProduction: typeof actual.admitProduction = (input, options = {}) =>
    actual.admitProduction(input, seen.migrations ? { ...options, migrations: seen.migrations as ProductionMigration[] } : options);
  return { ...actual, admitProduction };
});
vi.mock("@/lib/video/render/compile", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/render/compile")>();
  return { ...actual, compile: vi.fn(actual.compile) };
});
vi.mock("@/lib/video/render/execute", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/render/execute")>();
  const executeRender: typeof actual.executeRender = async (options) => {
    seen.plans.push(options.plan);
    seen.tracks.push(...[...options.media.values()].map((m) => m.record.facts.audio?.track));
    throw new Error("the test stops the render before FFmpeg");
  };
  return { ...actual, executeRender };
});

const CURRENT = PRODUCTION_SCHEMA_VERSION;
const OLDER = PRODUCTION_SCHEMA_VERSION - 1;

/**
 * A stand-in for a migration that reshapes content: the older schema kept
 * the loudness target as `timeline.audio.targetLufs`, the current one as
 * `masterLufs`, which the compiler reads.
 */
const RESHAPING: ProductionMigration[] = [
  {
    from: OLDER,
    to: CURRENT,
    migrate(doc) {
      const timeline = doc.timeline as Record<string, unknown> & { audio: Record<string, unknown> };
      const { targetLufs, ...audio } = timeline.audio;
      return { ...doc, schemaVersion: CURRENT, timeline: { ...timeline, audio: { ...audio, masterLufs: targetLufs } } };
    },
  },
];

const RECORD: MediaRecord = {
  version: 2,
  mediaId: MEDIA.bRoll,
  kind: "video",
  originalName: "keyboard.mov",
  extension: ".mov",
  sizeBytes: 1,
  importedAt: "2026-11-06T00:00:00.000Z",
  facts: {
    kind: "video",
    container: "mov,mp4",
    durationUs: 10_000_000,
    video: {
      codec: "h264",
      width: 1080,
      height: 1920,
      rotation: 0,
      frameRate: { num: 30, den: 1 },
      variableFrameRate: false,
      pixelFormat: "yuv420p",
      bitDepth: 8,
      color: { primaries: "bt709", transfer: "bt709", matrix: "bt709", range: "tv" },
      dynamicRange: "sdr",
    },
    audio: { track: 0, codec: "aac", sampleRate: 48000, channels: 2 },
  },
  provenance: { origin: { kind: "local-file" }, rights: { status: "usable", basis: "person-supplied", licence: null, attribution: null, decidedBy: "person" } },
};
const media = { list: async () => [RECORD], assertOriginal: async () => undefined, chooseSound: async (record: MediaRecord) => record, originalPath: () => "/nonexistent/keyboard.mov" } as unknown as MediaRegistry;

/** One second of b-roll at a loudness target of `lufs`: a production that compiles. */
function renderable(lufs = -14): Production {
  const base = footageProduction();
  return {
    ...base,
    script: null,
    storyboard: null,
    review: { comments: [] },
    media: [{ mediaId: MEDIA.bRoll, role: "b-roll", label: "Keyboard" }],
    timeline: {
      tracks: [
        {
          id: "t-broll",
          kind: "video",
          role: "b-roll",
          hidden: false,
          clips: [{ kind: "video", id: "b1", start: 0, duration: 30, source: { mediaId: MEDIA.bRoll, inUs: 0, outUs: 1_000_000 }, provenance: { by: "user", changeSetId: "cs-1" } }],
        },
      ],
      captions: { presetId: null, hidden: false },
      audio: { ...base.timeline.audio, masterLufs: lufs },
      markers: [],
    },
  };
}

/** The same production as the older schema stored it. */
function older(lufs: number): Production {
  const current = renderable(lufs);
  const { masterLufs, ...audio } = current.timeline.audio;
  return { ...current, schemaVersion: OLDER, timeline: { ...current.timeline, audio: { ...audio, targetLufs: masterLufs } } } as unknown as Production;
}

/** What the compiler makes of a document as it is given. */
function planOf(production: Production): RenderPlan {
  const compiled = compile(production, new Map([[RECORD.mediaId, RECORD]]), { profile: INSTAGRAM_PROFILE, catalog: DEFAULT_CATALOG });
  if (!compiled.ok) throw new Error(`expected a plan, got ${JSON.stringify(compiled.issues)}`);
  return compiled.plan;
}

let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-render-snapshot-")));
  seen.plans.length = 0;
  seen.tracks.length = 0;
  seen.migrations = null;
  vi.mocked(compile).mockClear();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Runs the real pipeline on `production` as a render's stored snapshot. */
async function run(production: Production, registry = media): Promise<unknown> {
  const request: RenderRequest = {
    version: 1,
    renderId: "render-0000000000-00000000",
    productionId: production.id,
    revision: production.revision,
    profileId: "instagram",
    requestedAt: "2026-12-08T00:00:00.000Z",
    production,
  };
  const workDir = await mkdtemp(path.join(root, "work-"));
  return createRenderPipeline({ media: registry }).run({ request, workDir, signal: new AbortController().signal, onProgress: () => undefined }).catch((error: unknown) => error);
}

describe("the render pipeline's snapshot (#374)", () => {
  it("compiles a snapshot of an older schema as the current schema reads it", async () => {
    seen.migrations = RESHAPING;
    expect(await run(older(-16))).toMatchObject({ message: "the test stops the render before FFmpeg" });
    expect(seen.plans).toHaveLength(1);
    const plan = seen.plans[0] as RenderPlan;
    expect(plan.loudness).toEqual({ targetLufs: -16 });
    expect(plan).toEqual(planOf(renderable(-16)));
  });

  it.each([
    ["the current schema", () => renderable()],
    ["schema 3, which the registered migrations only renumber (#342)", () => ({ ...renderable(), schemaVersion: 3 }) as unknown as Production],
  ])("compiles a snapshot of %s to the plan it compiled to before", async (_, snapshot) => {
    expect(await run(snapshot())).toMatchObject({ message: "the test stops the render before FFmpeg" });
    expect(seen.plans).toEqual([planOf(snapshot())]);
  });

  it.each([
    ["is newer than this CreatorBrio", () => ({ ...renderable(), schemaVersion: CURRENT + 1 }) as unknown as Production, /newer CreatorBrio/],
    ["is not an admissible production", () => ({ ...renderable(), timeline: { ...renderable().timeline, tracks: "none" } }) as unknown as Production, /not an admissible production \(/],
    ["is of an older schema whose migration does not yield an admissible production", () => ({ ...renderable(), schemaVersion: OLDER }) as unknown as Production, /not an admissible production \(/],
  ])("fails a snapshot that %s as snapshot_invalid without compiling it", async (_, snapshot, message) => {
    seen.migrations = RESHAPING;
    const failure = await run(snapshot());
    expect(failure).toMatchObject({ name: "RenderFailure", failureClass: "permanent", code: "snapshot_invalid", message: expect.stringMatching(message) });
    expect((failure as Error).message).not.toContain(renderable().name);
    expect(compile).not.toHaveBeenCalled();
    expect(seen.plans).toEqual([]);
  });

  it("fails a render whose referenced original cannot be reached as something the person can put right, before FFmpeg starts (#505)", async () => {
    const away = { ...media, assertOriginal: () => Promise.reject(new SourceUnavailable()) } as unknown as MediaRegistry;
    expect(await run(renderable(), away)).toMatchObject({ name: "RenderFailure", failureClass: "configuration", code: "source_unavailable", message: expect.stringMatching(/drive/) });
    expect(seen.plans).toEqual([]);
  });

  it("renders with the sound chosen for a media whose record did not say which track is the film's yet (#544)", async () => {
    const chosen: MediaRecord = { ...RECORD, facts: { ...RECORD.facts, audio: { track: 1, codec: "ac3", sampleRate: 48_000, channels: 6 } } };
    await run(renderable(), { ...media, chooseSound: async () => chosen } as unknown as MediaRegistry);
    expect(seen.tracks).toEqual([1]);
  });

  it("is what restart recovery runs: a render left running from before the upgrade compiles its migrated snapshot, and one that cannot be admitted fails", async () => {
    seen.migrations = RESHAPING;
    const renders = path.join(root, "video-renders");
    const parked = new RenderJobs({ root: renders, pipeline: { run: () => new Promise(() => undefined) }, log: () => undefined });
    parked.stop();
    const { job: left } = await parked.request(older(-16), "instagram");
    const { job: tooNew } = await parked.request({ ...renderable(), schemaVersion: CURRENT + 1 } as unknown as Production, "instagram");
    const dir = parked.renderDir(left.productionId, left.renderId);
    const running: RenderJob = { ...left, state: "running", attempts: 1, owner: { pid: 2 ** 22 + 12345, host: hostname(), instance: "gone" } };
    await writeFile(path.join(dir, "job.json"), JSON.stringify(running));

    const events: { event: string; fields: Record<string, unknown> }[] = [];
    const runner = new RenderJobs({ root: renders, pipeline: createRenderPipeline({ media }), backoff: () => 1, log: (event, fields) => events.push({ event, fields }) });
    try {
      await runner.start();
      await runner.idle();
    } finally {
      runner.stop();
      await runner.idle();
    }

    expect(seen.plans).toEqual([planOf(renderable(-16))]);
    expect(await runner.read(tooNew.productionId, tooNew.renderId)).toMatchObject({ state: "failed", attempts: 1, failure: { failureClass: "permanent", code: "snapshot_invalid" } });
    expect(events).toContainEqual({ event: "render_failed", fields: { productionId: tooNew.productionId, renderId: tooNew.renderId, attempt: 1, failureClass: "permanent", code: "snapshot_invalid", message: "the production snapshot was written by a newer CreatorBrio" } });
    // The snapshot itself is kept as it was requested.
    expect(JSON.parse(await readFile(path.join(dir, "request.json"), "utf-8")).production).toEqual(JSON.parse(JSON.stringify(older(-16))));
  });
});
