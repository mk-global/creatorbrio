import { readFile } from "node:fs/promises";

import { hearClip } from "@/lib/video/library/hear-clip";
import type { GeneratedOrigin, ImportResult, MediaRegistry } from "@/lib/video/media/registry";
import { readTranscript, writeTranscript } from "@/lib/video/narration/transcripts";
import type { RenderJobs } from "@/lib/video/render/jobs";
import { profileFor } from "@/lib/video/render/profile";
import type { RenderJob } from "@/lib/video/render/render-record";
import type { Production, SourceRange, Transcript } from "@/types/production";
import { measureLoudness } from "./loudness";

/** What Claude's tools may do with a video's files: its takes and their words, what it made for it, and its renders. */
export class VideoFiles {
  readonly #root: string;
  readonly #media: MediaRegistry;
  readonly #renders: RenderJobs;
  readonly #loudness = new Map<string, number>();

  constructor(storeRoot: string, media: MediaRegistry, renders: RenderJobs) {
    this.#root = storeRoot;
    this.#media = media;
    this.#renders = renders;
  }

  get generatedDir(): string {
    return this.#media.generatedDir;
  }

  /** Stores a narration take's word timings beside the production, under its media id (#348). */
  writeTranscript(productionId: string, transcript: Transcript): Promise<void> {
    return writeTranscript(this.#root, productionId, transcript);
  }

  /** A narration take's word timings, or null when none are kept for it. */
  readTranscript(productionId: string, mediaId: string): Promise<Transcript | null> {
    return readTranscript(this.#root, productionId, mediaId);
  }

  /** A narration take's audio, or null when it is not there to read (#554). */
  async narrationAudio(mediaId: string): Promise<Buffer | null> {
    const record = await this.#media.get(mediaId);
    if (record?.provenance.origin.kind !== "generated") return null;
    return readFile(this.#media.originalPath(record)).catch(() => null);
  }

  /** How loud a registered sound is, in LUFS, measured once while the server runs; null when it cannot be measured here. */
  async loudness(mediaId: string): Promise<number | null> {
    const known = this.#loudness.get(mediaId);
    if (known !== undefined) return known;
    const record = await this.#media.get(mediaId);
    const lufs = record ? await measureLoudness(this.#media.originalPath(record)).catch(() => null) : null;
    if (lufs !== null) this.#loudness.set(mediaId, lufs);
    return lufs;
  }

  /** The words heard in a clip of a registered film (#603), or null when nothing here can hear them. */
  async clipWords(range: SourceRange, signal?: AbortSignal): Promise<string[] | null> {
    const record = await this.#media.get(range.mediaId);
    return record?.facts.audio ? hearClip(this.#media.originalPath(record), record.facts.audio, range, signal) : null;
  }

  registerGenerated(file: string, origin: GeneratedOrigin): Promise<ImportResult> {
    return this.#media.registerGenerated(file, origin);
  }

  /** `draft` asks for the small, quick one a review looks at (#603), which is never the video itself; `anyLoudness`, for one that is made whatever loudness it comes out at (#622). */
  requestRender(production: Production, draft = false, anyLoudness = false): Promise<{ created: boolean; job: RenderJob }> {
    return this.#renders.request(production, profileFor(production.format).id, draft, anyLoudness);
  }

  /** The finished render of exactly this document, when there is one (#556). */
  finishedRender(production: Production, draft = false): Promise<RenderJob | null> {
    return this.#renders.finished(production, profileFor(production.format).id, draft);
  }

  /** Whether someone else asked for this render too, as with Export (#556). */
  renderAskedAgain(renderId: string): boolean {
    return this.#renders.askedAgain(renderId);
  }

  readRender(productionId: string, renderId: string): Promise<RenderJob | null> {
    return this.#renders.read(productionId, renderId);
  }

  async cancelRender(productionId: string, renderId: string): Promise<void> {
    await this.#renders.cancel(productionId, renderId);
  }

  renderFile(productionId: string, renderId: string, name: "video.mp4" | "manifest.json"): string {
    return this.#renders.filePath(productionId, renderId, name);
  }
}
