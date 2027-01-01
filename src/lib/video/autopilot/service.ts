/**
 * Production-service (#283, under #278): the narrow, in-process authority of
 * automatic production. It is never reachable over HTTP and holds no
 * credential; the controller is its only caller.
 *
 * It may only:
 * - read a production;
 * - begin its own short run (ids `svc-…`, which the person's run route never
 *   issues), commit change sets in it as the engine's `system` actor, and keep
 *   it; or keep one of its own runs a stopped process left open;
 * - add `auto-…` labels and remove only those its run record shows it created;
 * - register media a declared generator wrote;
 * - store and read the text of research sources (#343), content-addressed;
 * - store and read the word timings of narration takes (#348), by media id,
 *   and find a registered take's original to check it;
 * - read a registered video's picture size and find its preview file, to
 *   choose and frame a held frame (#513);
 * - measure how loud a stretch of a registered film is, to choose the steady
 *   sound under a passage (#582);
 * - read what a registered video is called, to tell which film a source's
 *   notes of what is seen are of (#537);
 * - compile a preview, request a render of a production document it loaded,
 *   and read or cancel a render by id. Render records do not say who asked
 *   for them, so callers pass only the ids of renders they requested.
 *
 * Undo, redo, label restore, recovery and discarding a run are deliberately
 * not here: those are the person's commands (a test asserts the absence).
 * Everything it commits still passes the engine's actor rules, scope guards
 * and admission, so this object adds no authority the engine does not grant.
 */
import { randomUUID } from "node:crypto";
import { access, readFile } from "node:fs/promises";

import { compile } from "@/lib/video/render/compile";
import type { CompileResult } from "@/lib/video/render/plan";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { displaySize, type Size } from "@/lib/video/render/placement";
import { profileFor } from "@/lib/video/render/profile";
import type { RenderJobs } from "@/lib/video/render/jobs";
import type { RenderJob } from "@/lib/video/render/render-record";
import type { GeneratedOrigin, ImportResult, MediaRegistry } from "@/lib/video/media/registry";
import { mediaLabel } from "@/lib/video/studio/media-labels";
import { AUTO_LABEL_PREFIX, type ProductionOp, type ScopeTarget } from "@/lib/video/production/changes";
import type { LoadResult, MutationResult, ProductionStore } from "@/lib/video/production/store/store";
import { hearClip } from "@/lib/video/library/dialogue-check";
import { measureLevels } from "./film-levels";
import { levelAt } from "./last-file";
import type { Heard } from "./room-tone";
import { measureLoudness, SHORTEST_MUSIC_US, type MusicPiece } from "./music";
import { filmHandles } from "@/lib/video/picture/handles";
import { readTranscript, takeWordsOf, writeTranscript } from "@/lib/video/narration/transcripts";
import type { MediaKind, Production, SourceRange, Transcript } from "@/types/production";

import { SERVICE_RUN_PREFIX, isServiceRunId } from "./run-ids";
import { readSourceText, writeSourceText } from "./source-files";

export { SERVICE_RUN_PREFIX };

export class ProductionService {
  // Truly private (#fields), so the store's history commands are unreachable
  // through this object at runtime, not only to the type checker.
  readonly #store: ProductionStore;
  readonly #media: MediaRegistry;
  readonly #renders: RenderJobs;
  readonly #now: () => string;
  readonly #loudness = new Map<string, number>();

  constructor(store: ProductionStore, media: MediaRegistry, renders: RenderJobs, now: () => string = () => new Date().toISOString()) {
    this.#store = store;
    this.#media = media;
    this.#renders = renders;
    this.#now = now;
  }

  get storeRoot(): string {
    return this.#store.root;
  }

  get generatedDir(): string {
    return this.#media.generatedDir;
  }

  load(productionId: string): Promise<LoadResult> {
    return this.#store.load(productionId);
  }

  /** The newest history command after a generation and whether content moved since (read-only). */
  historySince(productionId: string, afterGeneration: number) {
    return this.#store.historySince(productionId, afterGeneration);
  }

  newRunId(): string {
    return `${SERVICE_RUN_PREFIX}${randomUUID()}`;
  }

  static isServiceRun(runId: string | null | undefined): boolean {
    return isServiceRunId(runId);
  }

  beginRun(productionId: string, runId: string, scope: readonly ScopeTarget[] | null, expectedGeneration: number): Promise<MutationResult> {
    if (!ProductionService.isServiceRun(runId)) throw new Error("not a service run id");
    return this.#store.beginRun(productionId, scope ? { runId, scope } : { runId }, { expectedGeneration });
  }

  /** Commits one change set as the `system` actor in the service's open run. */
  apply(productionId: string, args: { runId: string; changeSetId: string; baseRevision: number; summary: string; ops: ProductionOp[]; scope?: { sceneIds?: string[]; targets?: ScopeTarget[] } }): Promise<MutationResult> {
    if (!ProductionService.isServiceRun(args.runId)) throw new Error("not a service run id");
    return this.#store.apply(productionId, {
      id: args.changeSetId,
      baseRevision: args.baseRevision,
      at: this.#now(),
      by: "system",
      runId: args.runId,
      summary: args.summary,
      ops: args.ops,
      ...(args.scope ? { scope: args.scope } : {}),
    });
  }

  /** Keeps the service's own run as one undo step, or, with `fold`, as part of the edit it followed (#556). */
  keepRun(productionId: string, runId: string, fold = false): Promise<MutationResult> {
    if (!ProductionService.isServiceRun(runId)) throw new Error("not a service run id");
    return this.#store.endRun(productionId, { runId, decision: "keep", changeSetId: `keep-${randomUUID()}`, at: this.#now(), ...(fold ? { fold } : {}) });
  }

  /**
   * Keeps one of the service's own runs that a stopped process left open.
   * Its change sets each passed the engine as complete steps, so keeping
   * them is consistent; it is refused while the owning process still lives.
   */
  async keepInterruptedRun(productionId: string, runId: string): Promise<MutationResult | { status: "owner_alive" }> {
    if (!ProductionService.isServiceRun(runId)) throw new Error("not a service run id");
    const loaded = await this.#store.load(productionId);
    if (loaded.status === "ok" && loaded.state.run?.runId === runId && loaded.state.run.ownerAlive !== false) return { status: "owner_alive" };
    return this.#store.resolveInterruptedRun(productionId, { runId, decision: "keep", changeSetId: `keep-${randomUUID()}`, at: this.#now() });
  }

  /** Labels the current revision, only if nothing was committed since `expectedGeneration`. */
  label(productionId: string, name: string, expectedGeneration: number): Promise<MutationResult> {
    if (!name.startsWith(AUTO_LABEL_PREFIX)) throw new Error("the service only writes auto- labels");
    return this.#store.label(productionId, name, { expectedGeneration });
  }

  /** Removes labels the service created; `created` is its run record's list, so a person's label is never pruned. */
  removeOwnLabels(productionId: string, names: readonly string[], created: readonly string[], expectedGeneration: number): Promise<MutationResult> {
    const own = new Set(created);
    const refused = names.filter((n) => !own.has(n) || !n.startsWith(AUTO_LABEL_PREFIX));
    if (refused.length > 0) throw new Error("the service only removes labels it created");
    return this.#store.removeLabels(productionId, names, { expectedGeneration });
  }

  /** Stores a research source's text beside the production and returns its hash, the source's `blob`. */
  writeSourceText(productionId: string, text: string): Promise<string> {
    return writeSourceText(this.#store.root, productionId, text);
  }

  /** A research source's stored text, or null when it is missing or does not match its hash. */
  readSourceText(productionId: string, blob: string): Promise<string | null> {
    return readSourceText(this.#store.root, productionId, blob);
  }

  /** Stores a narration take's word timings beside the production, under its media id (#348). */
  writeTranscript(productionId: string, transcript: Transcript): Promise<void> {
    return writeTranscript(this.#store.root, productionId, transcript);
  }

  /** A narration take's word timings, or null when none are kept for it. */
  readTranscript(productionId: string, mediaId: string): Promise<Transcript | null> {
    return readTranscript(this.#store.root, productionId, mediaId);
  }

  /** The kind of a registered media (video, audio or image), or null when it is not registered: what a quoted line may anchor to (#477). */
  async mediaKind(mediaId: string): Promise<MediaKind | null> {
    return (await this.#media.get(mediaId))?.kind ?? null;
  }

  /** What a registered media is called where the library names its films (as `MomentFinder` does), or null when it is not registered (#537). */
  async footageName(mediaId: string): Promise<string | null> {
    const record = await this.#media.get(mediaId);
    if (!record) return null;
    const { episode, title } = mediaLabel(record.originalName);
    return [...new Set([episode, title])].filter(Boolean).join(" ");
  }

  /** The name a registered media's file had when it was imported, or null when it is not registered: what an episode label is read from (#587). */
  async originalName(mediaId: string): Promise<string | null> {
    return (await this.#media.get(mediaId))?.originalName ?? null;
  }

  /** The stored original of a registered media, to read it (the narration check, #348); null when it is not registered. */
  async mediaFile(mediaId: string): Promise<string | null> {
    const record = await this.#media.get(mediaId);
    return record ? this.#media.originalPath(record) : null;
  }

  /** A registered video's preview file once it is made, to measure its frames (#513); null while it is not there or its drive is away. */
  async previewFile(mediaId: string): Promise<string | null> {
    const record = await this.#media.get(mediaId);
    if (record?.kind !== "video") return null;
    const file = this.#media.derivedPath(record, "proxy.mp4");
    return access(file).then(() => file, () => null);
  }

  /** A narration take's audio, or null when it is not there to read (#554). */
  async narrationAudio(mediaId: string): Promise<Buffer | null> {
    const record = await this.#media.get(mediaId);
    if (record?.provenance.origin.kind !== "generated") return null;
    return readFile(this.#media.originalPath(record)).catch(() => null);
  }

  /**
   * A sound file the creator brought, to play under a video (#559), or null when it cannot be: it is not registered, its
   * use is not on record, or it is too short to carry one.
   */
  async musicPiece(mediaId: string): Promise<(MusicPiece & { name: string }) | null> {
    const record = await this.#media.get(mediaId);
    if (record?.kind !== "audio" || record.provenance.origin.kind !== "local-file" || record.provenance.rights.status !== "usable") return null;
    const durationUs = record.facts.durationUs ?? 0;
    if (durationUs < SHORTEST_MUSIC_US) return null;
    return { mediaId, durationUs, lufs: await this.loudness(mediaId), name: record.originalName };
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

  /** How loud and how tonal a stretch of a registered film is over time (#582), empty when it has no sound; null when it cannot be read now. */
  async filmLevels(range: SourceRange, signal?: AbortSignal): Promise<Heard | null> {
    const record = await this.#media.get(range.mediaId);
    if (!record) return null;
    if (!record.facts.audio) return { levels: [], tones: [], beeps: [] };
    return measureLevels(this.#media.originalPath(record), record.facts.audio, range, signal).catch(() => null);
  }

  /** How loud a short stretch of a registered sound is on the whole, in dBFS (#603), or null when it cannot be read now. */
  async levelAt(range: SourceRange, signal?: AbortSignal): Promise<number | null> {
    const record = await this.#media.get(range.mediaId);
    return record?.facts.audio ? levelAt(this.#media.originalPath(record), record.facts.audio, range, signal).catch(() => null) : null;
  }

  /** The words heard in a clip of a registered film (#603), or null when nothing here can hear them. */
  async clipWords(range: SourceRange, signal?: AbortSignal): Promise<string[] | null> {
    const record = await this.#media.get(range.mediaId);
    return record?.facts.audio ? hearClip(this.#media.originalPath(record), record.facts.audio, range, signal) : null;
  }

  /** The upright size of a registered video's picture, which a held frame is framed in (#513); null when it has none on record. */
  async pictureSize(mediaId: string): Promise<Size | null> {
    const record = await this.#media.get(mediaId);
    return record?.kind === "video" && record.facts.video ? displaySize(record.facts.video) : null;
  }

  registerGenerated(file: string, origin: GeneratedOrigin): Promise<ImportResult> {
    return this.#media.registerGenerated(file, origin);
  }

  /** Compiles the production as a render request would, with what each narration take says. */
  async preview(production: Production): Promise<CompileResult> {
    const media = new Map((await this.#media.list()).map((record) => [record.mediaId, record]));
    return compile(production, media, { profile: profileFor(production.format), catalog: DEFAULT_CATALOG, narration: await takeWordsOf(this.#store.root, production), handles: await filmHandles(production, media, this.#media) });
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
