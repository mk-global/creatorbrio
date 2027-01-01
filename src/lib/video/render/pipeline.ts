/**
 * The real render pipeline (#144): what one attempt of a render job does with
 * the request snapshot, in order:
 *
 *   1. admit the snapshot with `admitProduction()`, as the store reads a
 *      stored document, which migrates one of an older schema to the current
 *      schema (#374), and read the media records it can reference from the
 *      registry; a snapshot that cannot be admitted fails permanently as
 *      `snapshot_invalid` and is never compiled;
 *   2. `compile` the snapshot against them and the export profile; a snapshot
 *      that no longer compiles (a media record gone, a capability this build
 *      does not know) fails permanently as `snapshot_invalid`;
 *   3. `buildOverlay` for the export target with the bundled fonts; for a
 *      draft (#603, `draft.ts`) the plan is then drawn smaller and encoded
 *      quickly, with the same overlay laid out at the export's size;
 *   4. `executeRender` with the originals, in a sub-folder of the work folder
 *      (it starts the overlay browsers and FFmpeg, and stops them when the
 *      job's signal aborts);
 *   5. `verifyExport` against the plan, the profile and the production's
 *      `format.maxDurationMs`;
 *   6. the SRT and WebVTT sidecars from the plan's caption cues, and
 *      `credits.txt` when the plan's media belong to source library
 *      collections, whose credits are read right after compiling, before any
 *      work, so a collection that cannot be read fails the render at once as
 *      `collection_unreadable` (#430);
 *   7. `buildManifest` with the credits and the SHA-256 of every output.
 *
 * It leaves `PIPELINE_FILES`, and `credits.txt` when the manifest credits a
 * collection, in the work folder and returns the manifest and the
 * verification report; render jobs decide whether the render succeeded and
 * publish it.
 */
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Production } from "@/types/production";
import { DEFAULT_CATALOG } from "../capabilities/catalog";
import type { CapabilityCatalog } from "../capabilities/types";
import { MOTION_CAPABILITY } from "../motion/capability";
import { CollectionStore } from "../media/collections";
import { hashFile, SourceUnavailable, type MediaRecord, type MediaRegistry } from "../media/registry";
import { takeWordsOf } from "../narration/transcripts";
import { admitProduction } from "../production/admit";
import { filmHandles } from "../picture/handles";
import { compile, COMPILER_VERSION } from "./compile";
import { creditsFor, creditsText } from "./credits";
import { executeRender } from "./execute";
import { RenderFailure, type ExecuteOptions } from "./execute-types";
import { draftPlan, draftProfile } from "./draft";
import { buildManifest, type RenderOutput } from "./manifest";
import { buildOverlay, overlayFonts } from "./overlay";
import { loadPictures, picturesOf } from "./pictures";
import { EXPORT_PROFILES } from "./profile";
import { CREDITS_FILE, PIPELINE_FILES, type RenderPipeline } from "./render-record";
import { toSrt, toVtt } from "./sidecars";
import { verifyExport } from "./verify";

/** Overlay browsers per render (ADR decision 3 default). */
export const OVERLAY_WORKERS = 4;

export interface PipelineOptions {
  media: MediaRegistry;
  /** The production store's folder, where narration transcripts are kept; without it no narration take is heard (#348). */
  storeRoot?: string;
  catalog?: CapabilityCatalog;
  workers?: number;
  now?: () => string;
}

/** Every registered record by media id: what the snapshot is compiled against, as the request handler compiled it. */
async function registeredMedia(registry: MediaRegistry): Promise<Map<string, MediaRecord>> {
  return new Map((await registry.list()).map((record) => [record.mediaId, record]));
}

/**
 * The snapshot in the current schema: admitted as the store reads a stored
 * document, so a snapshot of an older schema is migrated by the store's own
 * migrations, and one that cannot be admitted is never compiled.
 */
function currentSnapshot(snapshot: Production): Production {
  const admitted = admitProduction(snapshot);
  if (admitted.ok) return admitted.production;
  const codes = [...new Set(admitted.issues.map((issue) => issue.code))];
  const message = codes.includes("schema_version_too_new")
    ? "the production snapshot was written by a newer CreatorBrio"
    : `the production snapshot is not an admissible production (${codes.join(", ")})`;
  throw new RenderFailure("permanent", "snapshot_invalid", message);
}

/**
 * The record of an original that is there, with its sound chosen (#544). A referenced original whose drive is away fails the
 * render as something the person can put right, before anything is made (#505).
 */
async function originalAt(registry: MediaRegistry, record: MediaRecord, signal: AbortSignal): Promise<MediaRecord> {
  try {
    await registry.assertOriginal(record);
    return await registry.chooseSound(record, signal);
  } catch (error) {
    if (error instanceof SourceUnavailable) throw new RenderFailure("configuration", error.code, error.message);
    throw error;
  }
}

export function createRenderPipeline(options: PipelineOptions): RenderPipeline {
  const catalog = options.catalog ?? DEFAULT_CATALOG;
  const workers = options.workers ?? OVERLAY_WORKERS;
  const now = options.now ?? (() => new Date().toISOString());
  return {
    async run({ request, workDir, signal, onProgress }) {
      const exported = EXPORT_PROFILES[request.profileId];
      const production = currentSnapshot(request.production);
      const records = await registeredMedia(options.media);
      const narration = options.storeRoot ? await takeWordsOf(options.storeRoot, production) : undefined;
      const compiled = compile(production, records, { profile: exported, catalog, handles: await filmHandles(production, records, options.media), ...(narration ? { narration } : {}) });
      if (!compiled.ok) {
        const codes = [...new Set(compiled.issues.map((issue) => issue.code))];
        const message = codes.includes("media_not_registered")
          ? "a media this production uses is no longer registered"
          : `the production snapshot no longer compiles (${codes.join(", ")})`;
        throw new RenderFailure("permanent", "snapshot_invalid", message);
      }
      // A draft (#603) is the same plan and overlay, drawn at a third of the size and encoded quickly.
      const [plan, profile] = request.draft ? [draftPlan(compiled.plan), draftProfile(exported, request.anyLoudness)] : [compiled.plan, exported];
      const { width, height } = compiled.plan.canvas;
      const small = request.draft
        ? { overlayLayout: { width, height } }
        : { overlayDrawAlways: plan.graphics.filter((g) => g.capability.id === MOTION_CAPABILITY.id).map((g) => ({ startFrame: g.startFrame, endFrame: g.startFrame + g.durationFrames })) };
      for (const input of plan.inputs) {
        const record = records.get(input.mediaId);
        if (record) records.set(input.mediaId, await originalAt(options.media, record, signal));
      }
      // The store is opened only when a media names a collection, so a render of no collection's media reads nothing more.
      let collections: CollectionStore | null = null;
      const credits = await creditsFor(plan, records, (id) => (collections ??= new CollectionStore(options.media)).read(id));
      const fonts = await overlayFonts(compiled.plan, catalog);
      const overlay = buildOverlay(compiled.plan, { catalog, fonts, target: "export", pictures: await loadPictures(options.media, records, picturesOf(plan), "export", signal) });
      const media: ExecuteOptions["media"] = new Map(
        plan.inputs.map((input) => {
          const record = records.get(input.mediaId);
          if (!record) throw new RenderFailure("permanent", "internal_error", "the plan reads a media the compiler was not given");
          return [input.mediaId, { record, originalPath: options.media.originalPath(record) }];
        })
      );

      // The executor's scratch files live apart from the outputs, and go as soon as the video is out.
      const executeDir = path.join(/*turbopackIgnore: true*/ workDir, "execute");
      await mkdir(executeDir);
      const execution = await executeRender({ plan, profile, overlay, ...small, fonts, media, workDir: executeDir, workers, signal, onProgress });
      const video = path.join(/*turbopackIgnore: true*/ workDir, "video.mp4");
      await rename(execution.videoFile, video);
      await rm(executeDir, { recursive: true, force: true });

      const verifyStarted = Date.now();
      const verification = await verifyExport(video, plan, profile, execution.loudness, { maxDurationMs: production.format.maxDurationMs, signal });
      const verifyMs = Date.now() - verifyStarted;

      await writeFile(path.join(/*turbopackIgnore: true*/ workDir, "captions.srt"), toSrt(plan.captions, plan.canvas.fps), { mode: 0o644 });
      await writeFile(path.join(/*turbopackIgnore: true*/ workDir, "captions.vtt"), toVtt(plan.captions, plan.canvas.fps), { mode: 0o644 });
      const credited = credits.collections.length > 0;
      if (credited) await writeFile(path.join(/*turbopackIgnore: true*/ workDir, CREDITS_FILE), creditsText(credits), { mode: 0o644 });
      const outputs: RenderOutput[] = [];
      for (const name of [...PIPELINE_FILES, ...(credited ? [CREDITS_FILE] : [])]) {
        const { sha256, size } = await hashFile(path.join(/*turbopackIgnore: true*/ workDir, name));
        outputs.push({ name, sha256, bytes: size });
      }
      const manifest = buildManifest({
        renderId: request.renderId,
        plan,
        profile,
        compilerVersion: COMPILER_VERSION,
        fonts,
        overlay,
        execution,
        verification,
        outputs,
        credits,
        verifyMs,
        createdAt: now(),
      });
      return { manifest, verification };
    },
  };
}
