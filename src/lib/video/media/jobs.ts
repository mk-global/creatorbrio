/**
 * Durable media jobs (WS5 #82 slice, #140; analyses #417): for each media,
 * one job per kind of work derived from it. The preview files are one kind,
 * kept in `objects/<mediaId>/job.json` beside the original as before; each
 * analyser version is another, kept in `objects/<mediaId>/analysis-jobs/`.
 *
 *   queued ──▶ running ──▶ succeeded
 *                 │  ▲
 *                 │  └── transient failure, attempt < MAX_ATTEMPTS (after a pause)
 *                 └────▶ failed (transient after the last attempt, permanent, configuration)
 *
 * - One job runs at a time in a process, whatever its kind, and a `job.lock`
 *   file created exclusively keeps two processes from working on the same
 *   media at once. A lock whose process has stopped is taken over.
 * - Previews run ahead of queued analyses (a person is waiting for them; an
 *   analysis can take as long as the video plays), so a preview waits at most
 *   for the job already running.
 * - A job found `running` without a live owner was interrupted (the server
 *   stopped); `start()` queues it again. Nothing is ever half-published: the
 *   outputs are built in a scratch folder and moved into place only when all
 *   of them exist.
 * - A kind applies to some media only (analyses to imported videos), and a
 *   new kind, such as a new analyser version, is queued for every media it
 *   applies to at the next start, leaving the older version's files alone.
 * - A record from before #544 does not say which sound track is the film's. It
 *   is looked at once, at a start or before a job of it runs, and only one
 *   whose sound is not the file's first track has its preview and transcript
 *   made again. One that cannot be read now, as when its drive is away, stays
 *   as it is and is looked at again later. The record alone says what is left
 *   to do, so a stop at any point loses nothing.
 *   A job of one that fails for want of its drive waits in the same way.
 * - `retry()` is the operator's recovery for a failed job; it is refused while
 *   a job is queued or running and once it has succeeded.
 * - A job file keeps the last attempts' outcomes for investigation, and is
 *   always replaced by an atomic rename.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { ANALYSERS } from "../library/analysers";
import { currentProcess, ownerAlive, type ProcessOwner } from "../process-owner";
import { ioFailure } from "./io-failure";
import { buildDerived, ProxyFailure, type DerivedOutput, type FailureClass } from "./proxy";
import { soundChosen, SourceUnavailable, type DerivedFile, type MediaRecord, type MediaRegistry } from "./registry";
import { ToolError } from "./tools";

export const JOB_VERSION = 1;
export const MAX_ATTEMPTS = 3;
const HISTORY_KEPT = 20;
/** How long until the media that wait for their drive (#544) are looked at again. */
const LOOK_AGAIN_MS = 10 * 60_000;
/** The kind every media has: the preview files of #140. */
export const PREVIEW = "preview";

export type JobState = "queued" | "running" | "succeeded" | "failed";

export interface JobFailure {
  failureClass: FailureClass;
  code: string;
  message: string;
}

export interface MediaJob<Output = DerivedOutput> {
  version: typeof JOB_VERSION;
  mediaId: string;
  /** The job's kind; absent on the preview job, whose file predates kinds. */
  kind?: string;
  state: JobState;
  /** Attempts since the job was last queued by an import or a person. */
  attempts: number;
  updatedAt: string;
  owner?: ProcessOwner & { instance: string };
  failure?: JobFailure;
  output?: Output;
  history: { at: string; event: "queued" | "started" | "succeeded" | "failed" | "interrupted" | "retried"; code?: string }[];
}

/** Builds a kind's outputs into an empty scratch folder `dir`. */
export type Builder<Output = DerivedOutput> = (record: MediaRecord, original: string, dir: string, signal: AbortSignal) => Promise<Output>;

/** A kind of work derived from a media, run as a durable job per media. */
export interface JobKind<Output = unknown> {
  /** Stable for the kind's life: `preview`, or an analyser's `<id>@<version>`. */
  key: string;
  /** Whether a media gets this job at all. */
  applies(record: MediaRecord): boolean;
  build: Builder<Output>;
  /** Whether what a finished job made is still what the record asks for; it always is when absent. */
  fits?(record: MediaRecord, output: Output | undefined): boolean;
  /** Moves what `build` made in `dir` into place for the media. */
  publish(registry: MediaRegistry, record: MediaRecord, dir: string, output: Output): Promise<void>;
  classify(error: unknown): JobFailure;
}

export interface JobOptions {
  now?: () => string;
  /** The preview files' builder. */
  builder?: Builder;
  /** The analysis kinds; by default every analyser of `ANALYSERS`. Pass `[]` for previews only. */
  analysers?: readonly JobKind[];
  /** Milliseconds to wait before attempt n (n ≥ 2). */
  backoff?: (attempt: number) => number;
  /** Milliseconds until the media that wait for their drive are looked at again. */
  lookAgainMs?: number;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

export type RetryResult<Output = DerivedOutput> = { ok: true; job: MediaJob<Output> } | { ok: false; code: "not_found" | "not_failed"; job?: MediaJob<Output> };

/** What the system answers when a file or folder may not be read or written. */
const REFUSED = new Set(["EACCES", "EPERM"]);
const STATES = new Set<JobState>(["queued", "running", "succeeded", "failed"]);

/** Classifies an error from building derived files. */
export function classify(error: unknown): JobFailure {
  if (error instanceof ProxyFailure) return { failureClass: error.failureClass, code: error.code, message: error.message };
  if (error instanceof ToolError) {
    if (error.reason === "missing") return { failureClass: "configuration", code: "tool_missing", message: error.message };
    if (error.reason === "timeout") return { failureClass: "transient", code: "timeout", message: error.message };
    if (error.reason === "aborted") return { failureClass: "transient", code: "interrupted", message: error.message };
    return { failureClass: "permanent", code: "tool_failed", message: "FFmpeg could not make a preview of this file" };
  }
  const io = ioFailure(error);
  if (io) return io;
  return { failureClass: "permanent", code: "internal_error", message: "the preview could not be made" };
}

/** The preview files of #140, for every media. */
function previewKind(builder: Builder): JobKind<DerivedOutput> {
  return {
    key: PREVIEW,
    applies: () => true,
    async build(record, ...rest) {
      const output = await builder(record, ...rest);
      const track = record.facts.audio?.track;
      return track ? { ...output, track } : output;
    },
    fits: (record, output) => (output?.track ?? 0) === (record.facts.audio?.track ?? 0),
    async publish(registry, record, dir, output) {
      await mkdir(registry.filesDir(record), { recursive: true });
      for (const file of output.files) await rename(path.join(/*turbopackIgnore: true*/ dir, file), registry.derivedPath(record, file as DerivedFile));
    },
    classify,
  };
}

/** The file name a kind's job is kept under: its key, safe as one path segment. */
export function kindFileName(key: string): string {
  return `${encodeURIComponent(key)}.json`;
}

function jobFile(registry: MediaRegistry, mediaId: string, kind: string): string {
  const dir = registry.objectDir(mediaId);
  if (kind === PREVIEW) return path.join(/*turbopackIgnore: true*/ dir, "job.json");
  return path.join(/*turbopackIgnore: true*/ dir, "analysis-jobs", kindFileName(kind));
}

/** A media's job of one kind as its file says, or null when it has none. */
export async function readJob(registry: MediaRegistry, mediaId: string, kind: string): Promise<MediaJob<unknown> | null> {
  try {
    const job = JSON.parse(await readFile(jobFile(registry, mediaId, kind), "utf-8")) as MediaJob<unknown>;
    if (job.version !== JOB_VERSION || job.mediaId !== mediaId || !STATES.has(job.state) || !Array.isArray(job.history)) return null;
    if ((job.kind ?? PREVIEW) !== kind) return null;
    return job;
  } catch {
    return null;
  }
}

export class MediaJobs {
  readonly instance = randomUUID();
  private readonly registry: MediaRegistry;
  private readonly now: () => string;
  private readonly kinds: ReadonlyMap<string, JobKind>;
  private readonly backoff: (attempt: number) => number;
  private readonly log: (event: string, fields: Record<string, unknown>) => void;
  private readonly queue: Array<{ mediaId: string; kind: string }> = [];
  private draining: Promise<void> | null = null;
  private started: Promise<void> | null = null;
  private readonly controller = new AbortController();
  private readonly lookAgainMs: number;
  /** The media whose sound could not be looked at, or whose jobs for a later sound track wait for their drive. */
  private readonly waiting = new Set<string>();
  private lookingAgain: NodeJS.Timeout | null = null;
  /** Called after a media's preview or an analysis of it was published, or its sound chosen, e.g. to summarise its scenes or watch it. */
  onMade: ((mediaId: string) => void) | null = null;

  constructor(registry: MediaRegistry, options: JobOptions = {}) {
    this.registry = registry;
    this.now = options.now ?? (() => new Date().toISOString());
    const kinds: JobKind[] = [previewKind(options.builder ?? buildDerived) as JobKind, ...(options.analysers ?? ANALYSERS)];
    this.kinds = new Map(kinds.map((kind) => [kind.key, kind]));
    if (this.kinds.size !== kinds.length) throw new Error("two media job kinds share a key");
    this.backoff = options.backoff ?? ((attempt) => 2000 * 2 ** (attempt - 2));
    this.lookAgainMs = options.lookAgainMs ?? LOOK_AGAIN_MS;
    this.log = options.log ?? ((event, fields) => console.info(`[video media] ${event}`, fields));
  }

  private lockFile(mediaId: string): string {
    return path.join(/*turbopackIgnore: true*/ this.registry.objectDir(mediaId), "job.lock");
  }

  /** The keys of every kind this runner runs, the preview's first. */
  kindKeys(): string[] {
    return [...this.kinds.keys()];
  }

  /** The keys of the kinds other than the preview that apply to a media, in the runner's order. */
  analysesFor(record: MediaRecord): string[] {
    return [...this.kinds.values()].filter((kind) => kind.key !== PREVIEW && kind.applies(record)).map((kind) => kind.key);
  }

  /** A media's job of one kind (the preview's by default), or null when it has none. */
  async read(mediaId: string): Promise<MediaJob | null>;
  async read(mediaId: string, kind: string): Promise<MediaJob<unknown> | null>;
  async read(mediaId: string, kind: string = PREVIEW): Promise<MediaJob<unknown> | null> {
    return this.kinds.has(kind) ? readJob(this.registry, mediaId, kind) : null;
  }

  private async write(job: MediaJob<unknown>): Promise<void> {
    job.history = job.history.slice(-HISTORY_KEPT);
    const file = jobFile(this.registry, job.mediaId, job.kind ?? PREVIEW);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(job, null, 2) + "\n", { mode: 0o644 });
    await rename(tmp, file);
  }

  /**
   * Queues every job that is missing, queued or interrupted, for every media
   * and every kind that applies to it. Safe to call more than once; later
   * calls wait for the first.
   */
  start(): Promise<void> {
    this.started ??= (async () => {
      const records = await this.registry.list();
      // Those still to be looked at come last: a slow drive holds up no other media.
      for (const record of [...records.filter(soundChosen), ...records.filter((r) => !soundChosen(r))]) {
        if (this.controller.signal.aborted) return;
        await this.queueJobs(await this.withSound(record));
      }
    })();
    return this.started;
  }

  /** Queues a newly imported media's jobs. */
  async enqueue(mediaId: string): Promise<void> {
    const record = await this.registry.get(mediaId);
    if (record) await this.queueJobs(await this.withSound(record));
  }

  /** Queues a media's jobs that are missing, queued, interrupted or made from another sound track than its record names. */
  private async queueJobs(record: MediaRecord): Promise<void> {
    const { mediaId } = record;
    for (const kind of this.kinds.values()) {
      if (this.controller.signal.aborted) return;
      if (!kind.applies(record)) continue;
      const job = await this.read(mediaId, kind.key);
      if (this.controller.signal.aborted) return;
      if (!job) {
        await this.queueNew(mediaId, kind.key);
      } else if (job.state === "queued") {
        this.push(mediaId, kind.key);
      } else if (job.state === "running" && !this.ownerRunning(job)) {
        job.state = "queued";
        job.updatedAt = this.now();
        delete job.owner;
        job.history.push({ at: job.updatedAt, event: "interrupted" });
        await this.write(job);
        this.log("job_interrupted", { mediaId, kind: kind.key });
        this.push(mediaId, kind.key);
      } else if (job.state === "succeeded" && kind.fits && !kind.fits(record, job.output)) {
        job.state = "queued";
        job.attempts = 0;
        job.updatedAt = this.now();
        delete job.output;
        job.history.push({ at: job.updatedAt, event: "queued", code: "sound_track_changed" });
        await this.write(job);
        this.log("job_outdated", { mediaId, kind: kind.key });
        this.push(mediaId, kind.key);
      }
    }
  }

  /** The record with its sound chosen (#544), or as it is while its original cannot be read, to be looked at again later. */
  private async withSound(record: MediaRecord): Promise<MediaRecord> {
    if (soundChosen(record)) return record;
    try {
      const chosen = await this.registry.chooseSound(record, this.controller.signal);
      this.log("sound_chosen", { mediaId: record.mediaId, track: chosen.facts.audio?.track });
      this.onMade?.(record.mediaId);
      return chosen;
    } catch {
      this.lookLater(record.mediaId);
      return record;
    }
  }

  private lookLater(mediaId: string): void {
    this.waiting.add(mediaId);
    if (!this.controller.signal.aborted) this.lookingAgain ??= setTimeout(() => void this.lookAgain(), this.lookAgainMs).unref();
  }

  private async lookAgain(): Promise<void> {
    this.lookingAgain = null;
    const waiting = [...this.waiting];
    this.waiting.clear();
    this.log("sound_looked_again", { media: waiting.length });
    for (const mediaId of waiting) {
      if (this.controller.signal.aborted) return;
      try {
        const record = await this.registry.get(mediaId);
        const chosen = record && (await this.withSound(record));
        if (!chosen || !soundChosen(chosen)) continue;
        // A render or a run may have chosen it since, which tells no one.
        if (chosen === record) this.onMade?.(mediaId);
        await this.queueJobs(chosen);
      } catch (error) {
        this.log("job_error", { mediaId, name: (error as Error)?.name, code: (error as NodeJS.ErrnoException)?.code });
      }
    }
  }

  /** A person asks for a failed job (the preview's by default) to run again. */
  async retry(mediaId: string): Promise<RetryResult>;
  async retry(mediaId: string, kind: string): Promise<RetryResult<unknown>>;
  async retry(mediaId: string, kind: string = PREVIEW): Promise<RetryResult<unknown>> {
    const record = await this.registry.get(mediaId);
    const runs = this.kinds.get(kind);
    if (!record || !runs || !runs.applies(record)) return { ok: false, code: "not_found" };
    const job = await this.read(mediaId, kind);
    if (job && job.state !== "failed") return { ok: false, code: "not_failed", job };
    const next: MediaJob<unknown> = job ?? this.fresh(mediaId, kind);
    next.state = "queued";
    next.attempts = 0;
    next.updatedAt = this.now();
    delete next.failure;
    delete next.owner;
    next.history.push({ at: next.updatedAt, event: "retried" });
    await this.write(next);
    this.log("job_retried", { mediaId, kind });
    this.push(mediaId, kind);
    return { ok: true, job: next };
  }

  /** Resolves when the startup scan has finished and nothing is queued or running in this process. */
  async idle(): Promise<void> {
    await this.started?.catch(() => undefined);
    while (this.draining) await this.draining;
  }

  /**
   * Stops the running job; it stays `running` on disk and the next start queues it again.
   * A startup scan still in progress writes and queues nothing more.
   */
  stop(): void {
    this.controller.abort();
    if (this.lookingAgain) clearTimeout(this.lookingAgain);
  }

  private fresh(mediaId: string, kind: string): MediaJob<unknown> {
    const job: MediaJob<unknown> = { version: JOB_VERSION, mediaId, state: "queued", attempts: 0, updatedAt: this.now(), history: [] };
    if (kind !== PREVIEW) job.kind = kind;
    return job;
  }

  private async queueNew(mediaId: string, kind: string): Promise<void> {
    const job = this.fresh(mediaId, kind);
    job.history.push({ at: job.updatedAt, event: "queued" });
    await this.write(job);
    this.push(mediaId, kind);
  }

  private ownerRunning(job: MediaJob<unknown>): boolean {
    if (!job.owner) return false;
    if (job.owner.instance === this.instance) return true;
    return job.owner.pid !== process.pid && ownerAlive(job.owner) !== false;
  }

  /**
   * Queues a job once. A preview goes ahead of every queued analysis, after the
   * previews already queued, so a person waiting for one waits at most for the
   * job that is running; analyses keep the order they were queued in. Jobs are
   * not run in two lanes: the media's lock would make a preview treat this
   * process's own running analysis as a live holder and skip it.
   */
  private push(mediaId: string, kind: string): void {
    if (this.controller.signal.aborted || this.queue.some((q) => q.mediaId === mediaId && q.kind === kind)) return;
    if (kind === PREVIEW) {
      const firstAnalysis = this.queue.findIndex((q) => q.kind !== PREVIEW);
      this.queue.splice(firstAnalysis < 0 ? this.queue.length : firstAnalysis, 0, { mediaId, kind });
    } else {
      this.queue.push({ mediaId, kind });
    }
    this.draining ??= this.drain().finally(() => {
      this.draining = null;
    });
  }

  private async drain(): Promise<void> {
    for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
      try {
        await this.runJob(next.mediaId, next.kind);
      } catch (error) {
        this.log("job_error", { mediaId: next.mediaId, kind: next.kind, name: (error as Error)?.name, code: (error as NodeJS.ErrnoException)?.code });
      }
      if (this.controller.signal.aborted) return;
    }
  }

  /** Takes the cross-process lock, or returns false when a live process holds it. */
  private async lock(mediaId: string): Promise<boolean> {
    const file = this.lockFile(mediaId);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const handle = await open(file, "wx", 0o644);
        await handle.writeFile(JSON.stringify({ ...currentProcess(), instance: this.instance }));
        await handle.close();
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const holder = await readFile(file, "utf-8").then((t) => JSON.parse(t) as ProcessOwner & { instance: string }, () => null);
        if (holder && (holder.instance === this.instance || ownerAlive(holder) !== false)) return false;
        await rm(file, { force: true });
      }
    }
    return false;
  }

  private async runJob(mediaId: string, key: string): Promise<void> {
    const kind = this.kinds.get(key);
    const found = await this.registry.get(mediaId);
    if (!kind || !found) return;
    const record = await this.withSound(found);
    // Its sound was chosen just now, which can ask for another transcript than the one queued.
    if (record !== found) await this.queueJobs(record);
    const queued = await this.read(mediaId, key);
    if (!kind.applies(record) || !queued || queued.state !== "queued") return;
    if (!(await this.lock(mediaId))) return;
    try {
      let job = queued;
      for (;;) {
        job = { ...job, state: "running", attempts: job.attempts + 1, updatedAt: this.now(), owner: { ...currentProcess(), instance: this.instance } };
        delete job.failure;
        job.history.push({ at: job.updatedAt, event: "started" });
        await this.write(job);
        this.log("job_started", { mediaId, kind: key, attempt: job.attempts });

        const outcome = await this.attempt(kind, record);
        if (this.controller.signal.aborted) return;
        job = { ...job, updatedAt: this.now() };
        delete job.owner;
        if (outcome.ok) {
          job.state = "succeeded";
          job.output = outcome.output;
          job.history.push({ at: job.updatedAt, event: "succeeded" });
          await this.write(job);
          this.log("job_succeeded", { mediaId, kind: key, attempt: job.attempts });
          this.onMade?.(mediaId);
          return;
        }
        const failure = outcome.failure;
        if (failure.code === "source_unavailable" && (!soundChosen(record) || (record.facts.audio?.track ?? 0) > 0)) {
          // What a choice of sound asks for is made again by itself (#544), so it waits for its drive and not for a person.
          job.state = "queued";
          job.attempts = 0;
          job.history.push({ at: job.updatedAt, event: "interrupted", code: failure.code });
          await this.write(job);
          this.log("job_waiting", { mediaId, kind: key, code: failure.code });
          this.lookLater(mediaId);
          return;
        }
        if (failure.failureClass === "transient" && job.attempts < MAX_ATTEMPTS) {
          job.state = "queued";
          job.failure = failure;
          job.history.push({ at: job.updatedAt, event: "failed", code: failure.code });
          await this.write(job);
          this.log("job_retrying", { mediaId, kind: key, attempt: job.attempts, code: failure.code });
          await new Promise((resolve) => setTimeout(resolve, this.backoff(job.attempts + 1)));
          if (this.controller.signal.aborted) return;
          continue;
        }
        job.state = "failed";
        job.failure = failure;
        job.history.push({ at: job.updatedAt, event: "failed", code: failure.code });
        await this.write(job);
        this.log("job_failed", { mediaId, kind: key, attempt: job.attempts, failureClass: failure.failureClass, code: failure.code });
        return;
      }
    } finally {
      await rm(this.lockFile(mediaId), { force: true });
    }
  }

  /** One attempt: build into scratch, then publish every output. */
  private async attempt(kind: JobKind, record: MediaRecord): Promise<{ ok: true; output: unknown } | { ok: false; failure: JobFailure }> {
    let scratch: string | null = null;
    try {
      await this.registry.assertOriginal(record);
      // Nothing is made from a track that was not chosen, so one that still cannot be read fails here, as its job would.
      record = await this.registry.chooseSound(record, this.controller.signal);
      scratch = await this.registry.scratch(record);
      const output = await kind.build(record, this.registry.originalPath(record), scratch, this.controller.signal);
      await kind.publish(this.registry, record, scratch, output);
      return { ok: true, output };
    } catch (error) {
      // A tool that failed because the drive went away mid-job says only that it could not read the file, so the original is checked again.
      const gone = await this.registry.assertOriginal(record).then(() => null, (e: unknown) => (e instanceof SourceUnavailable ? e : null));
      // A drive can also answer and refuse its files, in the working folder too.
      const refused = record.source && REFUSED.has((error as NodeJS.ErrnoException)?.code ?? "") ? new SourceUnavailable() : null;
      const away = gone ?? refused;
      if (away) return { ok: false, failure: { failureClass: "configuration", code: away.code, message: away.message } };
      return { ok: false, failure: kind.classify(error) };
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
