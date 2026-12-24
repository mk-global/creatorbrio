/**
 * The pictures motion graphics show (#528), made ready for the overlay
 * document: an image of the media registry, or the frame of a video that is
 * on screen at a moment, found by the rule a held frame of the timeline uses
 * (#513). An export reads the originals; a preview reads the registry's
 * preview files, as the rest of the preview does, or an image's original until
 * its preview file is made.
 *
 * Previews are asked for on every edit, so a small number of finished
 * pictures is kept in memory, by content hash and size. Export pictures are not.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { MediaPicture } from "../capabilities/types";
import type { MediaRecord, MediaRegistry } from "../media/registry";
import { fileUrl, runTool } from "../media/tools";
import type { OverlayPicture } from "./execute-types";
import { RenderFailure } from "./execute-types";
import { momentInput } from "./ffmpeg-graph";
import type { RenderPlan } from "./plan";

export const pictureKey = (ref: MediaPicture): string => `${ref.mediaId}@${ref.frameUs ?? ""}`;

type Quality = "export" | "preview";
/** The longest side: enough to fill a 1920-pixel canvas and move a little closer, or for a preview on the page. */
const LONGEST: Record<Quality, number> = { export: 2_400, preview: 960 };
const KEPT = 60;
const kept = new Map<string, Promise<OverlayPicture>>();

/** Every picture the plan's graphics show, each once. */
export function picturesOf(plan: Pick<RenderPlan, "graphics">): MediaPicture[] {
  const found = new Map<string, MediaPicture>();
  for (const graphic of plan.graphics) for (const picture of graphic.pictures ?? []) found.set(pictureKey(picture), picture);
  return [...found.values()];
}

export async function loadPictures(registry: MediaRegistry, records: ReadonlyMap<string, MediaRecord>, pictures: readonly MediaPicture[], quality: Quality, signal: AbortSignal = AbortSignal.timeout(60_000)): Promise<OverlayPicture[]> {
  const loaded: OverlayPicture[] = [];
  // One after another: each may start an FFmpeg.
  for (const picture of pictures) {
    const record = records.get(picture.mediaId);
    if (!record) throw new RenderFailure("permanent", "internal_error", "a motion graphic shows a media the compiler was not given");
    if (quality === "export") {
      loaded.push(await make(registry, record, picture, quality, signal));
      continue;
    }
    const key = pictureKey(picture);
    let one = kept.get(key);
    kept.delete(key);
    if (!one) {
      one = make(registry, record, picture, quality, signal);
      one.catch(() => kept.delete(key));
    }
    kept.set(key, one);
    if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
    loaded.push(await one);
  }
  return loaded;
}

/** The pictures of a preview that can be shown; one still being prepared, or on a drive that is away, is left out and drawn as a stand-in. */
export async function previewPictures(registry: MediaRegistry, records: ReadonlyMap<string, MediaRecord>, pictures: readonly MediaPicture[]): Promise<OverlayPicture[]> {
  const loaded: OverlayPicture[] = [];
  for (const picture of pictures) {
    try {
      loaded.push(...(await loadPictures(registry, records, [picture], "preview")));
    } catch (error) {
      console.warn("[video preview] picture_unavailable", { mediaId: picture.mediaId, kind: (error as Error).name });
    }
  }
  return loaded;
}

async function make(registry: MediaRegistry, record: MediaRecord, picture: MediaPicture, quality: Quality, signal: AbortSignal): Promise<OverlayPicture> {
  const facts = record.facts.video;
  if (!facts) throw new RenderFailure("permanent", "internal_error", "a motion graphic's picture has no picture in its media");
  const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "creatorbrio-picture-"));
  try {
    const out = path.join(/*turbopackIgnore: true*/ dir, "picture.png");
    const side = LONGEST[quality];
    const fit = `scale=w='min(iw,${side})':h='min(ih,${side})':force_original_aspect_ratio=decrease:flags=lanczos+accurate_rnd+full_chroma_int`;
    if (record.kind === "video") {
      if (picture.frameUs === undefined) throw new RenderFailure("permanent", "internal_error", "a motion graphic names a video without a moment");
      const turned = facts.rotation === 90 || facts.rotation === 270;
      const display = turned ? { width: facts.height, height: facts.width } : { width: facts.width, height: facts.height };
      // The proxy is upright SDR already, whatever the original was.
      const source = quality === "export" ? { dynamicRange: facts.dynamicRange, rotation: facts.rotation, display } : { dynamicRange: "sdr" as const, rotation: 0 as const, display };
      const { options, steps } = momentInput(source, picture.frameUs, 30);
      const file = quality === "export" ? registry.originalPath(record) : registry.derivedPath(record, "proxy.mp4");
      const colour = ["out_color_matrix=bt709:out_range=tv", "format=yuv444p", "scale=in_color_matrix=bt709:in_range=tv:out_range=pc", "format=rgb24"];
      await runTool("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-y", ...options, "-i", fileUrl(file), "-map", "0:v:0", "-an", "-vf", [...steps, `${fit}:${colour[0]}`, ...colour.slice(1)].join(","), "-frames:v", "1", "-update", "1", fileUrl(out)], { timeoutMs: 60_000, signal });
    } else {
      const proxy = registry.derivedPath(record, "proxy.png");
      // A picture just added is shown at once, although its preview file may wait behind a long queue.
      const file = quality === "export" || !(await stat(proxy).catch(() => null)) ? registry.originalPath(record) : proxy;
      await runTool("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-y", "-i", fileUrl(file), "-frames:v", "1", "-vf", `${fit},format=rgba`, "-map_metadata", "-1", "-update", "1", fileUrl(out)], { timeoutMs: 60_000, signal });
    }
    // A picture that is partly transparent keeps being so; any other is far smaller as a JPEG.
    const image = sharp(out);
    const opaque = (await image.stats()).isOpaque;
    const bytes = opaque ? await image.jpeg({ quality: quality === "export" ? 93 : 82, chromaSubsampling: "4:4:4" }).toBuffer() : await image.png().toBuffer();
    return { ...picture, type: opaque ? "image/jpeg" : "image/png", bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
