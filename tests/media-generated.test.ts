/**
 * Generated media, origin and rights (#282, under #278).
 *
 * A media's provenance is two separate facts: its origin (a person's local
 * file, or a declared CreatorBrio generator) and its usage rights. Generated
 * origin never implies usable rights by itself: only a generator that
 * declares no third-party input and no model makes usable media, on the basis
 * of the brand's own material, and the caller can never state rights.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Where FFmpeg is missing (CI, #142), ffprobe is stood in for on PNG stills
// only (helpers/probe-stand-in.ts), so registration runs there too; the last
// test here pins the stand-in to real ffprobe wherever FFmpeg exists.
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { generatedRights, GENERATORS, ImportFailure, LOCAL_FILE_PROVENANCE, MediaRegistry, MEDIA_RECORD_VERSION } from "@/lib/video/media/registry";
import { admitProduction } from "@/lib/video/production";
import { newEditProduction } from "@/lib/video/production/new-production";
import { INSTAGRAM_PROFILE, profileFor, YOUTUBE_PROFILE } from "@/lib/video/render/profile";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";

const INPUT = "c".repeat(64);
const BACKGROUND = { generator: "creatorbrio.brand-background", generatorVersion: "1", model: null, inputSha256: INPUT };

let workdir: string;
let dataDir: string;

beforeEach(async () => {
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-generated-")));
  dataDir = path.join(workdir, "data");
  await mkdir(dataDir, { recursive: true });
});

afterEach(async () => {
  await rm(workdir, { recursive: true, force: true });
});

async function png(dir: string, name = "background.png"): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await sharp({ create: { width: 64, height: 36, channels: 3, background: { r: 20, g: 40, b: 90 } } }).png().toFile(file);
  return file;
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ImportFailure) return error.code;
    throw error;
  }
  return "none";
}

// Every refusal here happens before the file is probed, so these run without FFmpeg, in CI too.
describe("what generated media may never be", () => {
  it("refuses files outside the generated area, undeclared generators and malformed origins", async () => {
    const registry = new MediaRegistry({ dataDir });
    const outside = await png(path.join(workdir, "elsewhere"));
    expect(await code(registry.registerGenerated(outside, BACKGROUND))).toBe("outside_generated_area");
    const elsewhereInData = await png(path.join(dataDir, "uploads"));
    expect(await code(registry.registerGenerated(elsewhereInData, BACKGROUND))).toBe("outside_generated_area");
    const inside = await png(registry.generatedDir);
    expect(await code(registry.registerGenerated(inside, { ...BACKGROUND, generator: "someone.else" }))).toBe("unknown_generator");
    expect(await code(registry.registerGenerated(inside, { ...BACKGROUND, generatorVersion: "9" }))).toBe("unknown_generator");
    expect(await code(registry.registerGenerated(inside, { ...BACKGROUND, inputSha256: "nope" }))).toBe("unknown_generator");
    for (const inherited of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      expect(await code(registry.registerGenerated(inside, { ...BACKGROUND, generator: inherited }))).toBe("unknown_generator");
    }
    expect((await registry.list()).length).toBe(0);
  });

  it("refuses links that lead out of the generated area, however they are placed", async () => {
    const registry = new MediaRegistry({ dataDir });
    const outside = await png(path.join(workdir, "personal"));
    await mkdir(registry.generatedDir, { recursive: true });
    // A folder inside the area that links to a person's files.
    await symlink(path.dirname(outside), path.join(registry.generatedDir, "link"));
    expect(await code(registry.registerGenerated(path.join(registry.generatedDir, "link", path.basename(outside)), BACKGROUND))).toBe("outside_generated_area");
    // A file inside the area that links out.
    await symlink(outside, path.join(registry.generatedDir, "file.png"));
    expect(await code(registry.registerGenerated(path.join(registry.generatedDir, "file.png"), BACKGROUND))).toBe("not_a_file");
    // A path that climbs out, and a sibling folder whose name only starts the same.
    expect(await code(registry.registerGenerated(path.join(registry.generatedDir, "..", "..", "..", path.relative(path.dirname(dataDir), outside)), BACKGROUND))).toBe("outside_generated_area");
    const sibling = await png(registry.generatedDir + "-evil");
    expect(await code(registry.registerGenerated(sibling, BACKGROUND))).toBe("outside_generated_area");
    expect((await registry.list()).length).toBe(0);
  });

  it("refuses everything when the generated area itself is a link", async () => {
    const registry = new MediaRegistry({ dataDir });
    const target = path.join(workdir, "anything");
    const file = await png(target);
    await mkdir(path.dirname(registry.generatedDir), { recursive: true });
    await symlink(target, registry.generatedDir);
    expect(await code(registry.registerGenerated(path.join(registry.generatedDir, path.basename(file)), BACKGROUND))).toBe("outside_generated_area");
    expect((await registry.list()).length).toBe(0);
  });

});

describe("registering generated media", () => {
  it("registers a declared generator's file from the generated area with its origin and declared rights", async () => {
    const registry = new MediaRegistry({ dataDir });
    const file = await png(registry.generatedDir);
    const { record, created } = await registry.registerGenerated(file, BACKGROUND);
    expect(created).toBe(true);
    expect(record.version).toBe(MEDIA_RECORD_VERSION);
    expect(record.kind).toBe("image");
    expect(record.provenance).toEqual({
      origin: { kind: "generated", generator: "creatorbrio.brand-background", generatorVersion: "1", model: null, inputSha256: INPUT },
      rights: { status: "usable", basis: "brand-material", licence: null, attribution: null, decidedBy: "generator-declaration" },
    });
    // Stored, content-addressed and in the ledger productions are admitted against.
    expect((await registry.ledger()).get(record.mediaId)).toEqual({ kind: "image" });
    const reread = new MediaRegistry({ dataDir });
    expect((await reread.get(record.mediaId))?.provenance).toEqual(record.provenance);
  });

  it("never gives usable rights to model output, even from a declared generator", async () => {
    const registry = new MediaRegistry({ dataDir });
    const file = await png(registry.generatedDir);
    const { record } = await registry.registerGenerated(file, { ...BACKGROUND, model: "some-image-model" });
    expect(record.provenance.origin).toMatchObject({ kind: "generated", model: "some-image-model" });
    expect(record.provenance.rights).toEqual({ status: "unknown", basis: "none", licence: null, attribution: null, decidedBy: "none" });
  });

  it("keeps refusing a person's import of anything inside the data folder, generated files included", async () => {
    const registry = new MediaRegistry({ dataDir });
    const file = await png(registry.generatedDir);
    expect(await code(registry.importPath(file))).toBe("inside_data_directory");
    const own = await png(path.join(workdir, "mine"));
    const { record } = await registry.importPath(own);
    expect(record.provenance).toEqual(LOCAL_FILE_PROVENANCE);
  });
});

describe("rights derive from a generator's declaration, never from its origin alone", () => {
  it("is usable only for a declared generator with no third-party input and no model", () => {
    expect(generatedRights(BACKGROUND).status).toBe("usable");
    expect(generatedRights({ ...BACKGROUND, generator: "unknown.generator" }).status).toBe("unknown");
    expect(generatedRights({ ...BACKGROUND, model: "m" }).status).toBe("unknown");
    for (const inherited of ["constructor", "toString", "hasOwnProperty", "__proto__"]) expect(generatedRights({ ...BACKGROUND, generator: inherited }).status).toBe("unknown");
    for (const declared of Object.values(GENERATORS)) expect(declared.versions.length).toBeGreaterThan(0);
  });
});

describe("stored records", () => {
  async function writeRecord(registry: MediaRegistry, mediaId: string, record: Record<string, unknown>) {
    await mkdir(registry.objectDir(mediaId), { recursive: true });
    await writeFile(path.join(registry.objectDir(mediaId), "record.json"), JSON.stringify(record));
  }
  const base = (mediaId: string) => ({
    mediaId,
    kind: "image",
    originalName: "logo.png",
    extension: ".png",
    sizeBytes: 4,
    importedAt: "2026-11-06T00:00:00.000Z",
    facts: { kind: "image", container: "png_pipe" },
  });

  it("reads a version 1 record as a person's local file", async () => {
    const registry = new MediaRegistry({ dataDir });
    const id = "1".repeat(64);
    await writeRecord(registry, id, { ...base(id), version: 1, provenance: { source: "local-file", rights: "user-supplied" } });
    const record = await registry.get(id);
    expect(record?.version).toBe(MEDIA_RECORD_VERSION);
    expect(record?.provenance).toEqual(LOCAL_FILE_PROVENANCE);
    // The stored file itself is never rewritten.
    expect(JSON.parse(await readFile(path.join(registry.objectDir(id), "record.json"), "utf-8")).version).toBe(1);
  });

  it("ignores records whose provenance is malformed or claims usable rights without a basis", async () => {
    const registry = new MediaRegistry({ dataDir });
    const bad: Array<[string, unknown, number]> = [
      ["2", { origin: { kind: "generated", generator: "g", generatorVersion: "1", model: null, inputSha256: INPUT }, rights: { status: "usable", basis: "none", licence: null, attribution: null, decidedBy: "none" } }, 2],
      ["3", { origin: { kind: "local-file", extra: 1 }, rights: LOCAL_FILE_PROVENANCE.rights }, 2],
      ["4", { source: "local-file", rights: "user-supplied" }, 2],
      ["5", { origin: { kind: "local-file" }, rights: LOCAL_FILE_PROVENANCE.rights }, 1],
      ["6", { origin: { kind: "local-file" }, rights: { ...LOCAL_FILE_PROVENANCE.rights, status: "cleared-forever" } }, 2],
    ];
    for (const [digit, provenance, version] of bad) await writeRecord(registry, digit.repeat(64), { ...base(digit.repeat(64)), version, provenance });
    const good = "7".repeat(64);
    await writeRecord(registry, good, { ...base(good), version: 2, provenance: LOCAL_FILE_PROVENANCE });
    expect((await registry.list()).map((r) => r.mediaId)).toEqual([good]);
  });
});

describe("16:9 productions and their export profile", () => {
  it("picks the profile by canvas", () => {
    expect(profileFor({ width: 1920, height: 1080 })).toBe(YOUTUBE_PROFILE);
    expect(profileFor({ width: 1080, height: 1920 })).toBe(INSTAGRAM_PROFILE);
    expect(profileFor({ width: 1080, height: 1080 })).toBe(INSTAGRAM_PROFILE);
    expect(profileFor({ width: 1280, height: 720 })).toBe(INSTAGRAM_PROFILE);
    expect(YOUTUBE_PROFILE.video).toEqual(INSTAGRAM_PROFILE.video);
    // Equal settings, never shared objects: a change to one platform's
    // settings must not silently change the other's deliverables.
    for (const key of ["video", "audio", "loudness", "container", "frameRates"] as const) expect(YOUTUBE_PROFILE[key]).not.toBe(INSTAGRAM_PROFILE[key]);
  });

  it("makes a new YouTube 16:9 production that is admitted, and keeps the Reel the default", () => {
    const at = "2026-11-30T10:00:00.000Z";
    const wide = newEditProduction({ id: "prod-wide", name: "Wide", at, format: "youtube", brandId: "brand-2" });
    expect(wide.format).toEqual({ width: 1920, height: 1080, fps: 30, maxDurationMs: 3_600_000, platform: "youtube" });
    expect(wide.brandId).toBe("brand-2");
    expect(wide.deliverables[0].format).toEqual(wide.format);
    expect(admitProduction(wide).ok).toBe(true);
    const reel = newEditProduction({ id: "prod-reel", name: "Reel", at });
    expect(reel.format).toMatchObject({ width: 1080, height: 1920, platform: "instagram-reel" });
    expect(reel.brandId).toBe("default");
    expect(admitProduction(reel).ok).toBe(true);
  });
});

describe.skipIf(FFMPEG_MISSING)(`the ffprobe stand-in${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  it("reports exactly what ffprobe reports for the stills this suite registers", async () => {
    const { probeFile } = await vi.importActual<typeof import("@/lib/video/media/facts")>("@/lib/video/media/facts");
    const { probePngStill } = await import("./helpers/probe-stand-in");
    const file = await png(path.join(workdir, "pin"));
    expect(await probePngStill(file)).toEqual(await probeFile(file));
    const rgba = path.join(workdir, "pin", "alpha.png");
    await sharp({ create: { width: 64, height: 36, channels: 4, background: { r: 20, g: 40, b: 90, alpha: 0.5 } } }).png().toFile(rgba);
    expect(await probePngStill(rgba)).toEqual(await probeFile(rgba));
    // What it is not pinned against, it refuses.
    const palette = path.join(workdir, "pin", "palette.png");
    await sharp({ create: { width: 64, height: 36, channels: 3, background: { r: 20, g: 40, b: 90 } } }).png({ palette: true }).toFile(palette);
    await expect(probePngStill(palette)).rejects.toThrow(/8-bit RGB or RGBA/);
  });
});
