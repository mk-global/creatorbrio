/**
 * What a finished video, or one on this computer, is to making a thumbnail
 * (#614): its newest export and never a draft of it, the footage behind each
 * moment, its words; and the export itself asking for a thumbnail to be
 * prepared. The pictures are small ones FFmpeg makes. Making stands in, with no
 * browser and nothing that looks, and each test waits for it to end.
 */
import { copyFile, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const rendered = vi.hoisted(() => ({ video: null as ((draft: boolean, workDir: string) => Promise<void>) | null }));
vi.mock("@/lib/video/render/pipeline", async () => {
  const { fakeManifest, PASSING, writeOutputs } = await import("./helpers/render-fixtures");
  return {
    createRenderPipeline: () => ({
      async run(input: Parameters<import("@/lib/video/render/render-record").RenderPipeline["run"]>[0]) {
        await writeOutputs(input.workDir);
        await rendered.video?.(input.request.draft === true, input.workDir);
        return { manifest: fakeManifest(input, PASSING), verification: PASSING };
      },
    }),
  };
});
vi.mock("@/lib/video/thumbnails/make/begin", async (original) => {
  const actual = await original<typeof import("@/lib/video/thumbnails/make/begin")>();
  return { ...actual, prepareFor: vi.fn(actual.prepareFor) };
});

vi.mock("@/lib/video/thumbnails/make/paint", async (original) => ({
  ...(await original<typeof import("@/lib/video/thumbnails/make/paint")>()),
  paint: async (_design: unknown, { width, format }: { width: number; format: "jpeg" | "png" }) => sharp({ create: { width, height: (width * 9) / 16, channels: 3, background: "#204060" } }).toFormat(format).toBuffer(),
  fitWords: async (design: unknown) => ({ design, measured: [] }),
}));
vi.mock("@/lib/vision/vision", async (original) => ({ ...(await original<typeof import("@/lib/vision/vision")>()), visionReady: async () => false, see: async (pictures: unknown[]) => pictures.map(() => null) }));

import { createBrand } from "@/lib/brand";
import { runTool } from "@/lib/video/media/tools";
import { apiContext } from "@/lib/video/production/api/handlers";
import { newEditProduction } from "@/lib/video/production/new-production";
import { prepareFor } from "@/lib/video/thumbnails/make/begin";
import { Maker, makeWith } from "@/lib/video/thumbnails/make/maker";
import { sourcesOf, wordsOf } from "@/lib/video/thumbnails/make/sources";
import { listProjects, type StoredProject } from "@/lib/video/thumbnails/make/store";
import type { Production } from "@/types/production";
import { restartApi } from "./helpers/api-contexts";
import { FFMPEG_MISSING, makeMedia } from "./helpers/media-fixtures";
import { footageProduction } from "./helpers/production-fixtures";
import { director, noVideo } from "./helpers/thumbnail-making";

const AT = "2026-01-01T00:00:00.000Z";
let workdir: string;
let before: string;
let maker: Maker;

const exported = async (production: Production) => {
  const ctx = apiContext();
  expect((await ctx.store.create(production)).status).toBe("applied");
  const loaded = await ctx.store.load(production.id);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return async (draft: boolean) => {
    const asked = vi.mocked(prepareFor).mock.calls.length;
    await ctx.renders.request(loaded.state.history.current, "instagram", draft);
    await ctx.renders.idle();
    // What the export asks for comes a moment after it.
    if (!draft) await vi.waitFor(() => expect(vi.mocked(prepareFor).mock.calls.length).toBeGreaterThan(asked));
  };
};
const project = (brief: Partial<StoredProject["brief"]>, videoPath: string | null = null) => ({ brief: { script: "", productionId: null, collectionId: null, ...brief }, videoPath }) as StoredProject;

beforeAll(async () => {
  before = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-thumbnail-sources-")));
  process.chdir(workdir);
  vi.stubEnv("CREATORBRIO_SCENE_SUMMARIES", "off");
  vi.stubEnv("CREATORBRIO_UNDERSTANDING", "off");
  vi.stubEnv("CREATORBRIO_WHISPER_MODEL", "");
  vi.spyOn(console, "info").mockImplementation(() => {});
});
beforeEach(async () => {
  await restartApi();
  await rm(path.join(workdir, "data"), { recursive: true, force: true });
  rendered.video = null;
  vi.mocked(prepareFor).mockClear();
  makeWith((maker = new Maker({ caller: director().call, sources: async () => noVideo(), pictures: async () => null })));
});
// Making goes on after the export: none of it is left for when the data is taken away, or the folder is given back.
afterEach(async () => {
  await Promise.all(vi.mocked(prepareFor).mock.results.map((r) => r.value));
  await maker.idle();
});
afterAll(async () => {
  await restartApi();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.chdir(before);
  await rm(workdir, { recursive: true, force: true });
});

describe("what a video says", () => {
  it("is its name, what it was made to do and its lines, those of the film in quotation marks", () => {
    const production = footageProduction();
    const [first] = production.script!.sections[0].lines;
    const words = wordsOf(production);
    expect(words).toContain('"Agents plan, then act"');
    expect(words).toContain("Made to: Explain how an AI agent plans its work");
    expect(words).toContain(`"${first.text}"`);
    expect(words).toContain("It plans, acts, checks the result, and plans again.");
  });
});

describe("a video that is finished", () => {
  it("has a thumbnail prepared when it is exported, and not for a draft of it", async () => {
    const brand = await createBrand({ name: "Even Channel", thumbnails: { automatic: true } });
    const render = await exported(newEditProduction({ id: "prod-1", name: "The Bearing", at: AT, brandId: brand.id }));
    await render(true);
    await render(false);
    await vi.waitFor(async () => expect(await listProjects()).toEqual([expect.objectContaining({ productionId: "prod-1", name: "The Bearing" })]));
    expect(vi.mocked(prepareFor).mock.calls).toEqual([["prod-1"]]);
  });
});

describe.skipIf(FFMPEG_MISSING !== null)("what a video is to a thumbnail", () => {
  it("is a finished production's newest export, never a draft, with the footage behind each moment", async () => {
    const clip = await makeMedia(path.join(workdir, "clips"), "video");
    // The draft's own picture: smaller and shorter, as a draft is.
    const small = path.join(workdir, "clips", "small.mp4");
    await runTool("ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", small], { timeoutMs: 60_000 });
    const ctx = apiContext();
    const { record } = await ctx.media.importPath(clip);
    const production = newEditProduction({ id: "prod-1", name: "The Bearing", at: AT });
    production.media = [{ mediaId: record.mediaId, role: "a-roll", label: "clip" }];
    production.timeline.tracks[0] = { ...production.timeline.tracks[0], clips: [{ kind: "video", id: "clip-1", start: 0, duration: 60, source: { mediaId: record.mediaId, inUs: 0, outUs: 2_000_000 }, provenance: { by: "user", changeSetId: "cs-1" } }] } as Production["timeline"]["tracks"][number];
    // The draft is made after the export, so it is the newer render of the two.
    rendered.video = async (draft, workDir) => copyFile(draft ? small : clip, path.join(workDir, "video.mp4"));
    const render = await exported(production);
    await render(false);
    await render(true);

    const sources = await sourcesOf(project({ productionId: "prod-1" }));
    expect([sources.notes, sources.away]).toEqual([[], undefined]);
    expect(sources.film).toMatchObject({ name: "The Bearing", video: { width: 1280, height: 720 } });
    expect(await sources.words(AbortSignal.timeout(5_000))).toContain('"The Bearing"');
    const behind = await sources.film!.clean!(500_000, AbortSignal.timeout(30_000));
    expect(behind).toMatchObject({ mediaId: record.mediaId, frameUs: 500_000 });
    expect(behind!.bytes.length).toBeGreaterThan(100);
  });

  it("is a video on this computer as it stands, and says when what is said in it could not be heard", async () => {
    const clip = await makeMedia(path.join(workdir, "clips"), "video");
    const sources = await sourcesOf(project({}, clip));
    expect(sources.film).toMatchObject({ path: await realpath(clip), name: "clip.mp4" });
    expect(sources.film!.durationUs / 1e6).toBeCloseTo(2, 0);
    expect(await sources.words(AbortSignal.timeout(5_000))).toBe("");
    expect(sources.notes).toEqual(["What is said in the video was not heard, because speech recognition is not set up. Paste its script to help."]);
    const scripted = await sourcesOf(project({ script: "Pasted." }, clip));
    expect([await scripted.words(AbortSignal.timeout(5_000)), scripted.notes]).toEqual(["Pasted.", []]);
  });
});
