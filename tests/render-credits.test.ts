/**
 * Credits and internal use in the export package (#430): which source
 * library collections a render credits, in what order, what `credits.txt`
 * says, and what the real render pipeline publishes for synthetic media in
 * synthetic collections.
 *
 * FFmpeg and Chromium never start: the executor is replaced by one that
 * writes a stand-in video, and verification by one that passes it.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CollectionStore, type StoredCollection } from "@/lib/video/media/collections";
import { MediaRegistry, type MediaRecord } from "@/lib/video/media/registry";
import { creditsFor, creditsText, INTERNAL_NOTICE, type RenderCredits } from "@/lib/video/render/credits";
import { buildManifest } from "@/lib/video/render/manifest";
import { createRenderPipeline } from "@/lib/video/render/pipeline";
import type { RenderPlan } from "@/lib/video/render/plan";
import type { RenderRequest } from "@/lib/video/render/render-record";
import type { AudioClip, Production, VideoClip } from "@/types/production";
import type { CollectionRights } from "@/types/source-library";
import { PASSING } from "./helpers/render-fixtures";
import { footageProduction } from "./helpers/production-fixtures";

const seen = vi.hoisted(() => ({ executed: 0 }));

vi.mock("@/lib/video/render/execute", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/render/execute")>();
  const executeRender: typeof actual.executeRender = async ({ workDir }) => {
    seen.executed++;
    const videoFile = path.join(workDir, "out.mp4");
    await writeFile(videoFile, "stand-in video");
    return {
      videoFile,
      overlayFramesCaptured: 0,
      overlayDigest: "0".repeat(64),
      loudness: { measured: null, normalisation: "no-audio" },
      tools: { ffmpeg: "test", chrome: "test", puppeteer: "test" },
      chromeArgsSha256: "0".repeat(64),
      workers: 1,
      timings: { overlayMs: 0, videoMs: 0, audioMs: 0, totalMs: 0 },
    } as Awaited<ReturnType<typeof actual.executeRender>>;
  };
  return { ...actual, executeRender };
});
vi.mock("@/lib/video/render/verify", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/render/verify")>();
  return { ...actual, verifyExport: async () => PASSING };
});

const hex = (name: string) => createHash("sha256").update(name).digest("hex");
const FILM = hex("an open film's picture");
const SCORE = hex("a no-derivatives soundtrack");
const OWN = hex("the person's own footage");

const OPEN: Omit<CollectionRights, "decidedBy" | "decidedAt"> = {
  basis: "open-licence",
  licence: "CC BY 3.0",
  credits: ["© copyright Example Foundation | example.org"],
  use: "publishable",
  note: null,
};
const INTERNAL: Omit<CollectionRights, "decidedBy" | "decidedAt"> = {
  basis: "open-licence",
  licence: "CC BY 3.0",
  credits: ["(CC) Example Foundation | example.net", "Soundtrack (C) A. Composer, CC BY-ND 3.0"],
  use: "internal-only",
  note: "The soundtrack is under a no-derivatives licence.",
};

const stored = (id: string, title: string, rights: Omit<CollectionRights, "decidedBy" | "decidedAt">): StoredCollection => ({
  id,
  title,
  rights: { ...rights, decidedBy: "person", decidedAt: "2026-12-17T00:00:00.000Z" },
  createdAt: "2026-12-17T00:00:00.000Z",
});
const record = (mediaId: string, collectionId: string | null): MediaRecord =>
  ({ mediaId, ...(collectionId ? { collection: { id: collectionId, at: "2026-12-17T00:00:00.000Z" } } : {}) }) as unknown as MediaRecord;
type Placed = { mediaId: string; startFrame: number };
const plan = (inputs: string[], video: Placed[], audio: Placed[] = []) =>
  ({ inputs: inputs.map((mediaId) => ({ mediaId })), video, audio }) as unknown as Pick<RenderPlan, "inputs" | "video" | "audio">;

describe("the collections a render credits", () => {
  const library = new Map([
    ["alpha", stored("alpha", "Alpha", OPEN)],
    ["beta", stored("beta", "Beta", INTERNAL)],
    ["gamma", stored("gamma", "Gamma", OPEN)],
  ]);
  const read = async (id: string) => library.get(id) ?? null;

  it("are in order of first use, picture and sound alike, and leave media in no collection out", async () => {
    const records = new Map([
      [FILM, record(FILM, "alpha")],
      [SCORE, record(SCORE, "beta")],
      [OWN, record(OWN, null)],
    ]);
    const credits = await creditsFor(plan([FILM, SCORE, OWN], [{ mediaId: OWN, startFrame: 0 }, { mediaId: FILM, startFrame: 48 }, { mediaId: FILM, startFrame: 12 }], [{ mediaId: SCORE, startFrame: 6 }]), records, read);
    expect(credits.collections.map((c) => c.id)).toEqual(["beta", "alpha"]);
    expect(credits.internalOnly).toBe(true);
  });

  it("break a tie of first use by collection id, and put a collection whose media are never placed last", async () => {
    const more = hex("another open film");
    const records = new Map([
      [FILM, record(FILM, "gamma")],
      [more, record(more, "alpha")],
      [SCORE, record(SCORE, "beta")],
    ]);
    const credits = await creditsFor(plan([SCORE, FILM, more], [{ mediaId: FILM, startFrame: 10 }, { mediaId: more, startFrame: 10 }]), records, read);
    expect(credits.collections.map((c) => c.id)).toEqual(["alpha", "gamma", "beta"]);
  });

  it("are none, and the render is not internal, when no media belongs to a collection", async () => {
    expect(await creditsFor(plan([OWN], [{ mediaId: OWN, startFrame: 0 }]), new Map([[OWN, record(OWN, null)]]), read)).toEqual({ collections: [], internalOnly: false });
  });

  it("are not internal when every collection is publishable, and carry each collection's rights apart from its credits", async () => {
    const credits = await creditsFor(plan([FILM], [{ mediaId: FILM, startFrame: 0 }]), new Map([[FILM, record(FILM, "alpha")]]), read);
    expect(credits).toEqual({ collections: [{ id: "alpha", title: "Alpha", basis: "open-licence", licence: "CC BY 3.0", use: "publishable", credits: OPEN.credits }], internalOnly: false });
    expect(credits.collections[0].credits).not.toBe(library.get("alpha")!.rights.credits);
  });

  it("fail the render permanently when a media's collection cannot be read, so nothing is published without its credits", async () => {
    const failure = await creditsFor(plan([FILM], [{ mediaId: FILM, startFrame: 0 }]), new Map([[FILM, record(FILM, "missing")]]), read).catch((e: unknown) => e);
    expect(failure).toMatchObject({ name: "RenderFailure", failureClass: "permanent", code: "collection_unreadable" });
  });
});

describe("credits.txt", () => {
  const credited = (collections: RenderCredits["collections"]): RenderCredits => ({ collections, internalOnly: collections.some((c) => c.use === "internal-only") });
  const alpha = { id: "alpha", title: "Alpha", basis: "open-licence" as const, licence: "CC BY 3.0", use: "publishable" as const, credits: ["Line one", "Line two"] };

  it("lists each collection's title, licence and credit lines in order", () => {
    const beta = { ...alpha, id: "beta", title: "Beta ٢٠٢٦ 東京", licence: "CC BY 4.0", credits: ["می‌خواهم"] };
    expect(creditsText(credited([alpha, beta]))).toBe("Credits\n\nAlpha\nLicence: CC BY 3.0\nLine one\nLine two\n\nBeta ٢٠٢٦ 東京\nLicence: CC BY 4.0\nمی‌خواهم\n");
  });

  it("opens with the internal notice, and marks each internal-only collection, when any is internal-only", () => {
    const beta = { ...alpha, id: "beta", title: "Beta", use: "internal-only" as const, credits: ["Soundtrack by C"] };
    const text = creditsText(credited([alpha, beta]));
    expect(text).toBe(`${INTERNAL_NOTICE}\n\nCredits\n\nAlpha\nLicence: CC BY 3.0\nLine one\nLine two\n\nBeta\nLicence: CC BY 3.0\nInternal use only\nSoundtrack by C\n`);
    expect(INTERNAL_NOTICE).toMatch(/^INTERNAL USE ONLY/);
    expect(text).not.toMatch(/—/);
  });

  it("names a copyright exception as the basis and never prints a licence recorded beside it (#438)", () => {
    const quoted = { ...alpha, id: "quoted", title: "Quoted", basis: "third-party-exception" as const, licence: "All rights reserved by its owner", credits: ["Clip courtesy of its owner"] };
    const text = creditsText(credited([quoted]));
    expect(text).toBe("Credits\n\nQuoted\nUsed under a copyright exception\nClip courtesy of its owner\n");
    expect(text).not.toContain("All rights reserved");
    expect(text).not.toMatch(/licen[cs]e/i);
  });
});

let root: string;
let dataDir: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-render-credits-")));
  dataDir = path.join(root, "data");
  seen.executed = 0;
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const VIDEO_FACTS = {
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
};
const AUDIO_FACTS = { kind: "audio", container: "mov,mp4", durationUs: 10_000_000, audio: { track: 0, codec: "aac", sampleRate: 48000, channels: 2 } };

/** Writes a local-file record as an import leaves it. */
async function imported(mediaId: string, kind: "video" | "audio"): Promise<void> {
  const dir = path.join(dataDir, "video-media", "objects", mediaId);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "record.json"),
    JSON.stringify({
      version: 2,
      mediaId,
      kind,
      originalName: `${kind}.mov`,
      extension: ".mov",
      sizeBytes: 1,
      importedAt: "2026-12-17T00:00:00.000Z",
      facts: kind === "video" ? VIDEO_FACTS : AUDIO_FACTS,
      provenance: { origin: { kind: "local-file" }, rights: { status: "usable", basis: "person-supplied", licence: null, attribution: null, decidedBy: "person" } },
    })
  );
}

const system = { by: "user", changeSetId: "cs-1" } as const;
const videoClip = (id: string, start: number, mediaId: string): VideoClip => ({ kind: "video", id, start, duration: 30, source: { mediaId, inUs: 0, outUs: 1_000_000 }, provenance: system });
const audioClip = (id: string, start: number, mediaId: string): AudioClip => ({ kind: "audio", id, start, duration: 60, source: { mediaId, inUs: 0, outUs: 2_000_000 }, gainDb: [], provenance: system });

/** Two seconds: the person's own footage, then the open film's picture at frame 30, under the internal-only soundtrack from frame 0. */
function production(withScore = true, withFilm = true): Production {
  const base = footageProduction();
  return {
    ...base,
    script: null,
    storyboard: null,
    review: { comments: [] },
    media: [
      { mediaId: OWN, role: "b-roll", label: "Own" },
      ...(withFilm ? [{ mediaId: FILM, role: "b-roll" as const, label: "Film" }] : []),
      ...(withScore ? [{ mediaId: SCORE, role: "music" as const, label: "Score" }] : []),
    ],
    timeline: {
      tracks: [
        { id: "t-picture", kind: "video", role: "b-roll", hidden: false, clips: [videoClip("own", 0, OWN), ...(withFilm ? [videoClip("film", 30, FILM)] : [])] },
        ...(withScore ? [{ id: "t-score", kind: "audio" as const, role: "music" as const, muted: false, clips: [audioClip("score", 0, SCORE)] }] : []),
      ],
      captions: { presetId: null, hidden: false },
      audio: base.timeline.audio,
      markers: [],
    },
  } as Production;
}

/** The library: the open film and the internal-only soundtrack in their own collections, and the person's footage in none. */
async function library(): Promise<CollectionStore> {
  await Promise.all([imported(FILM, "video"), imported(SCORE, "audio"), imported(OWN, "video")]);
  const collections = new CollectionStore(new MediaRegistry({ dataDir }));
  await collections.create({ id: "open-film", title: "An Open Film", rights: OPEN });
  await collections.create({ id: "soundtrack", title: "A Soundtrack", rights: INTERNAL });
  await collections.addMedia("open-film", FILM);
  await collections.addMedia("soundtrack", SCORE);
  return collections;
}

async function run(snapshot: Production) {
  const request: RenderRequest = { version: 1, renderId: "render-0000000000-00000000", productionId: snapshot.id, revision: snapshot.revision, profileId: "instagram", requestedAt: "2026-12-17T00:00:00.000Z", production: snapshot };
  const workDir = await mkdtemp(path.join(root, "work-"));
  const result = await createRenderPipeline({ media: new MediaRegistry({ dataDir }), workers: 1 })
    .run({ request, workDir, signal: new AbortController().signal, onProgress: () => undefined })
    .catch((error: unknown) => error);
  return { result, workDir };
}

describe("the render pipeline's export package (#430)", () => {
  it("credits both collections in order of first use, marks the render internal, and hashes credits.txt", async () => {
    await library();
    const { result, workDir } = await run(production());
    const { manifest } = result as { manifest: ReturnType<typeof buildManifest> };
    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.collections.map((c) => [c.id, c.title, c.use])).toEqual([
      ["soundtrack", "A Soundtrack", "internal-only"],
      ["open-film", "An Open Film", "publishable"],
    ]);
    expect(manifest.collections[0]).toEqual({ id: "soundtrack", title: "A Soundtrack", basis: "open-licence", licence: "CC BY 3.0", use: "internal-only", credits: INTERNAL.credits });
    expect(manifest.internalOnly).toBe(true);
    expect(JSON.stringify(manifest)).not.toContain(INTERNAL.note!);

    const text = await readFile(path.join(workDir, "credits.txt"), "utf-8");
    expect(text).toBe(
      `${INTERNAL_NOTICE}\n\nCredits\n\nA Soundtrack\nLicence: CC BY 3.0\nInternal use only\n${INTERNAL.credits.join("\n")}\n\nAn Open Film\nLicence: CC BY 3.0\n${OPEN.credits.join("\n")}\n`
    );
    const sha256 = createHash("sha256").update(text).digest("hex");
    expect(manifest.outputs.map((o) => o.name)).toEqual(["video.mp4", "captions.srt", "captions.vtt", "credits.txt"]);
    expect(manifest.outputs[3]).toEqual({ name: "credits.txt", sha256, bytes: Buffer.byteLength(text) });
  });

  it("credits a publishable collection alone without marking the render internal", async () => {
    await library();
    const { result, workDir } = await run(production(false));
    const { manifest } = result as { manifest: ReturnType<typeof buildManifest> };
    expect(manifest.collections.map((c) => c.id)).toEqual(["open-film"]);
    expect(manifest.internalOnly).toBe(false);
    expect(await readFile(path.join(workDir, "credits.txt"), "utf-8")).not.toContain("INTERNAL");
  });

  it("credits a film used only as one held frame, and keeps it internal (#513)", async () => {
    await library();
    const collections = new CollectionStore(new MediaRegistry({ dataDir }));
    const HELD = hex("a film under an internal-only licence");
    await imported(HELD, "video");
    await collections.addMedia("soundtrack", HELD);
    const doc = production(false, false);
    doc.media.push({ mediaId: HELD, role: "b-roll", label: "Held" });
    (doc.timeline.tracks[0].clips as unknown[]).push({ kind: "still", id: "held", start: 30, duration: 45, mediaId: HELD, frameUs: 4_000_000, framing: [{ frame: 0, value: { x: 270, y: 480, width: 540, height: 960 } }], provenance: system });
    const { result, workDir } = await run(doc);
    const { manifest } = result as { manifest: ReturnType<typeof buildManifest> };
    expect(manifest.collections.map((c) => [c.id, c.use])).toEqual([["soundtrack", "internal-only"]]);
    expect(manifest.internalOnly).toBe(true);
    expect(manifest.inputs.map((i) => i.mediaId)).toContain(HELD);
    const text = await readFile(path.join(workDir, "credits.txt"), "utf-8");
    expect(text.startsWith(INTERNAL_NOTICE)).toBe(true);
    for (const line of INTERNAL.credits) expect(text).toContain(line);
  });

  it("leaves a render of no collection's media without credits and otherwise as before", async () => {
    await imported(OWN, "video");
    const { result, workDir } = await run(production(false, false));
    const { manifest } = result as { manifest: ReturnType<typeof buildManifest> };
    expect(manifest).toMatchObject({ schemaVersion: 2, collections: [], internalOnly: false });
    expect(manifest.outputs.map((o) => o.name)).toEqual(["video.mp4", "captions.srt", "captions.vtt"]);
    expect((await readdir(workDir)).sort()).toEqual(["captions.srt", "captions.vtt", "video.mp4"]);
    expect(await readdir(dataDir + "/video-media")).not.toContain("collections");
  });

  it("fails as collection_unreadable before any work when a media's collection cannot be read", async () => {
    await library();
    await rm(path.join(dataDir, "video-media", "collections", "soundtrack.json"));
    const { result, workDir } = await run(production());
    expect(result).toMatchObject({ name: "RenderFailure", failureClass: "permanent", code: "collection_unreadable" });
    expect(seen.executed).toBe(0);
    expect(await readdir(workDir)).toEqual([]);
  });
});
