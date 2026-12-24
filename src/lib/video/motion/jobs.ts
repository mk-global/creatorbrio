/**
 * Requests to the motion designer (#528), worked on in the background: the
 * person can leave the page, ask for several, and use everything else
 * meanwhile. One that fails says why and stops nothing else.
 *
 * - `AT_ONCE` are worked on together and at most `WAITING` wait; beyond that a
 *   new one is refused, so a mistake or a loop cannot start calls without end.
 *   Each makes a bounded number of calls (`assistant.ts`); there is no budget
 *   to set.
 * - The graphic is saved as soon as it can be drawn (`onDraft`) and put right
 *   in place afterwards, unless the person has changed it since.
 * - `data/motion-jobs.json` keeps the latest ones. One whose server stopped is
 *   told as that, and can be asked for again; nothing is sent again by itself.
 */
import { randomUUID } from "node:crypto";
import { getBrandById } from "@/lib/brand";
import { mutateData, readDataSafe } from "@/lib/data";
import { makeGraphic, MotionFailure, type MakerOptions, type MotionResult } from "./assistant";
import { keepValues } from "./design";
import type { JobKind, JobStage, LibraryGraphic, MotionContent, MotionJob } from "./library-types";
import { createGraphic, getGraphic, polishContent, saveContent } from "./store";

const FILE = "motion-jobs.json";
const AT_ONCE = 2;
const WAITING = 10;
const KEPT = 30;

type StoredJob = MotionJob & { pid: number };
interface Stored {
  jobs: StoredJob[];
}

export class TooManyJobs extends Error {
  constructor() {
    super("several graphics are already being made; try again when one is done");
  }
}

export interface JobRequest {
  kind: JobKind;
  instruction: string;
  brandId: string | null;
  graphicId: string | null;
}

export class MotionJobs {
  /** The jobs of this process, by id. */
  private readonly live = new Map<string, AbortController>();
  private readonly queue: string[] = [];
  private working = 0;

  constructor(private readonly options: MakerOptions = {}) {}

  /** The latest jobs, the newest first; one left by a server that stopped is settled on the way. */
  async list(): Promise<MotionJob[]> {
    const { jobs } = await readDataSafe<Stored>(FILE, { jobs: [] });
    if (jobs.some((job) => this.abandoned(job))) {
      await this.edit((stored) => {
        for (const job of stored.jobs) if (this.abandoned(job)) Object.assign(job, settled(job, { code: "interrupted", message: "CreatorBrio was restarted while this was being made. Ask again to make it." }));
        jobs.splice(0, jobs.length, ...stored.jobs);
      });
    }
    return jobs.map(viewOf).reverse();
  }

  private abandoned(job: StoredJob): boolean {
    return job.status === "running" && !this.live.has(job.id) && (job.pid === process.pid || !alive(job.pid));
  }

  async start(request: JobRequest): Promise<MotionJob> {
    if (this.queue.length >= WAITING) throw new TooManyJobs();
    // Read now, so a graphic or a brand that is not there is refused rather than failing later.
    if (request.graphicId) await getGraphic(request.graphicId);
    const at = new Date().toISOString();
    const job: StoredJob = { id: `job-${randomUUID()}`, ...request, status: "running", stage: "waiting", resultId: null, error: null, note: null, createdAt: at, updatedAt: at, pid: process.pid };
    this.live.set(job.id, new AbortController());
    try {
      await this.edit((stored) => {
        const running = stored.jobs.filter((j) => j.status === "running");
        stored.jobs = [...stored.jobs.filter((j) => j.status !== "running").slice(-KEPT), ...running, job];
      });
    } catch (error) {
      this.live.delete(job.id);
      throw error;
    }
    this.queue.push(job.id);
    this.next();
    return viewOf(job);
  }

  /** Stops a job; a graphic it already saved stays. */
  async cancel(id: string): Promise<boolean> {
    const controller = this.live.get(id);
    if (!controller) return false;
    controller.abort();
    const waiting = this.queue.indexOf(id);
    if (waiting !== -1) {
      this.queue.splice(waiting, 1);
      this.live.delete(id);
      await this.update(id, { status: "cancelled" });
    }
    return true;
  }

  /** Forgets a finished job, so the page stops telling about it. */
  async dismiss(id: string): Promise<void> {
    await this.edit((stored) => {
      stored.jobs = stored.jobs.filter((j) => j.id !== id || j.status === "running");
    });
  }

  /** Resolves when nothing is being made; for tests. */
  async idle(): Promise<void> {
    while (this.live.size > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  }

  private next(): void {
    while (this.working < AT_ONCE && this.queue.length > 0) {
      const id = this.queue.shift()!;
      this.working++;
      void this.work(id)
        .catch((error: unknown) => console.error("[video motion] job_error", { jobId: id, name: (error as Error)?.name }))
        .finally(() => {
          this.working--;
          this.live.delete(id);
          this.next();
        });
    }
  }

  private async work(id: string): Promise<void> {
    const { signal } = this.live.get(id)!;
    const job = (await readDataSafe<Stored>(FILE, { jobs: [] })).jobs.find((j) => j.id === id);
    if (!job) return;
    const started = Date.now();
    console.info("[video motion] job_started", { jobId: id, kind: job.kind });
    const saved: Saved = { graphic: null, from: null };
    try {
      const brand = job.brandId ? await getBrandById(job.brandId) : null;
      const from = job.graphicId ? await getGraphic(job.graphicId) : null;
      saved.from = from;
      const result = await makeGraphic(
        { kind: job.kind, instruction: job.instruction, brand, from: from && { name: from.name, content: from.content } },
        {
          signal,
          onStage: (stage: JobStage) => void this.update(id, { stage }).catch(() => undefined),
          onDraft: async (draft) => {
            await this.save(job, draft, saved);
            await this.update(id, { resultId: saved.graphic!.id, note: draft.note || null });
          },
        },
        this.options
      );
      await this.update(id, { status: "done", note: result.note || null });
      console.info("[video motion] job_done", { jobId: id, kind: job.kind, graphicId: saved.graphic?.id, ms: Date.now() - started });
    } catch (error) {
      const why = signal.aborted ? "cancelled" : error instanceof MotionFailure ? error.code : "internal_error";
      console.warn("[video motion] job_failed", { jobId: id, kind: job.kind, code: why, name: (error as Error)?.name, ms: Date.now() - started });
      const message = error instanceof MotionFailure ? error.message : "Something went wrong while this was being made. Try again.";
      await this.update(id, signal.aborted ? { status: saved.graphic ? "done" : "cancelled" } : settled({ ...job, resultId: saved.graphic?.id ?? null }, { code: why, message }));
    }
  }

  /** The first draft makes the graphic, or its new version; a later one takes the draft's place. */
  private async save(job: StoredJob, draft: MotionResult, saved: Saved): Promise<void> {
    const { design, name, description, category, tags, editorial } = draft;
    const before = saved.from?.content;
    // It was written in the colours and type the graphic had, so its words, pictures and pace are what is carried over.
    const content: MotionContent = { design, values: before ? keepValues(design, before.values) : {}, style: {}, speed: before?.speed ?? 1 };
    if (saved.graphic) {
      saved.graphic = (await polishContent(saved.graphic.id, saved.graphic.revision, content)) ?? saved.graphic;
    } else if (job.kind === "change" && saved.from) {
      saved.graphic = await saveContent(saved.from.id, content, { note: job.instruction, by: "assistant" }, undefined, { description, editorial });
    } else {
      saved.graphic = await createGraphic({
        name, description, category, tags, editorial, content, brandId: job.brandId,
        parentId: job.kind === "variation" ? job.graphicId : null, origin: job.kind === "variation" ? "variation" : "created", collection: saved.from?.collection ?? null,
      });
    }
    console.info("[video motion] draft_saved", { jobId: job.id, graphicId: saved.graphic.id, revision: saved.graphic.revision });
  }

  private edit(change: (stored: Stored) => void): Promise<void> {
    return mutateData<Stored, void>(FILE, () => ({ jobs: [] }), change);
  }

  private update(id: string, fields: Partial<MotionJob>): Promise<void> {
    return this.edit((stored) => {
      const job = stored.jobs.find((j) => j.id === id);
      // A stage told late never reopens a job that is over.
      if (job && job.status === "running") Object.assign(job, fields, { updatedAt: new Date().toISOString() });
    });
  }
}

const viewOf = (job: StoredJob): MotionJob => {
  const { pid, ...view } = job;
  void pid;
  return view;
};

interface Saved {
  graphic: LibraryGraphic | null;
  from: LibraryGraphic | null;
}

/** How a job that stopped early ends: done when it had already saved something usable, else failed with why. */
const settled = (job: Pick<MotionJob, "resultId">, error: MotionJob["error"]): Partial<MotionJob> => (job.resultId ? { status: "done", updatedAt: new Date().toISOString() } : { status: "failed", error, updatedAt: new Date().toISOString() });

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const shared = globalThis as { __creatorbrioMotionJobs?: MotionJobs };
/** The jobs of this server, kept across development reloads. */
export const motionJobs = (): MotionJobs => (shared.__creatorbrioMotionJobs ??= new MotionJobs());
