/**
 * Requests to the motion designer (#528), worked on in the background: the
 * person can leave the page, ask for several, and use everything else
 * meanwhile. One that fails says why and stops nothing else.
 *
 * - `AT_ONCE` are worked on together and at most `WAITING` wait; beyond that a
 *   new one is refused, so a mistake or a loop cannot start calls without end.
 *   Each makes a bounded number of calls on the person's Claude subscription
 *   (`assistant.ts`); there is no total and no budget to set. What each used,
 *   and each month's sum, is kept with the jobs and shown.
 * - Two changes to one graphic are made one after the other, each from what the
 *   one before left.
 * - The graphic is saved as soon as it can be drawn (`onDraft`) and put right
 *   in place afterwards, unless the person has changed it since.
 * - `data/motion-jobs.json` keeps the latest ones. One whose server stopped is
 *   told as that, and can be asked for again; nothing is sent again by itself.
 */
import { randomUUID } from "node:crypto";
import { getBrandById } from "@/lib/brand";
import { DataFileCorruptError, mutateData, readDataSafe, setAsideData } from "@/lib/data";
import { makeGraphic, MotionFailure, type CallUsage, type MakerOptions, type MotionResult } from "./assistant";
import { carryContent } from "./design";
import type { JobKind, JobStage, LibraryGraphic, MonthUsage, MotionContent, MotionJob, MotionUsage } from "./library-types";
import { createGraphic, getGraphic, GraphicNotFound, polishContent, saveContent } from "./store";

const FILE = "motion-jobs.json";
const AT_ONCE = 2;
const WAITING = 10;
const KEPT = 30;
/** Longer than any job can take, waiting included: one still running then was left by a server that is gone, even when its process id is in use again. */
const LOST_MS = 3 * 3_600_000;

type StoredJob = MotionJob & { pid: number };
interface Stored {
  jobs: StoredJob[];
  /** Every month's sum, the oldest first; it outlives the jobs it counts. */
  usage?: MonthUsage[];
}
const monthNow = () => new Date().toISOString().slice(0, 7);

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
  /** Waiting ones, with the graphic a change is for. */
  private readonly queue: Place[] = [];
  private readonly working: Place[] = [];

  constructor(private readonly options: MakerOptions = {}) {}

  /** The latest jobs, the newest first; one left by a server that stopped is settled on the way. */
  async list(): Promise<MotionJob[]> {
    const { jobs } = await readDataSafe<Stored>(FILE, { jobs: [] }).catch((error: unknown) => {
      if (!(error instanceof DataFileCorruptError)) throw error;
      // The library is worth more than the record of what was asked for.
      console.error("[video motion] jobs_unreadable");
      return { jobs: [] } as Stored;
    });
    if (jobs.some((job) => this.abandoned(job))) {
      await this.edit((stored) => {
        for (const job of stored.jobs) if (this.abandoned(job)) Object.assign(job, settled(job, { code: "interrupted", message: "CreatorBrio was restarted while this was being made. Ask again to make it." }));
        jobs.splice(0, jobs.length, ...stored.jobs);
      });
    }
    return jobs.map(viewOf).reverse();
  }

  /** What this month's requests used. */
  async usage(): Promise<MonthUsage> {
    const month = monthNow();
    const stored = await readDataSafe<Stored>(FILE, { jobs: [] }).catch(() => ({ jobs: [] }) as Stored);
    return stored.usage?.find((u) => u.month === month) ?? { month, requests: 0, calls: 0, estimatedUsd: 0, unpriced: 0 };
  }

  private async record(id: string, { estimatedUsd, outside }: CallUsage): Promise<void> {
    console.info("[video motion] call_made", { jobId: id, estimatedUsd, ...(outside ? { outside } : {}) });
    const month = monthNow();
    await this.edit((stored) => {
      const add = (to: MotionUsage) => {
        to.calls++;
        if (outside) to.outside = (to.outside ?? 0) + 1;
        if (estimatedUsd === null) to.unpriced++;
        else to.estimatedUsd = Math.round((to.estimatedUsd + estimatedUsd) * 1e6) / 1e6;
      };
      const all = (stored.usage ??= []);
      let sum = all.find((u) => u.month === month);
      if (!sum) all.push((sum = { month, requests: 0, calls: 0, estimatedUsd: 0, unpriced: 0 }));
      const job = stored.jobs.find((j) => j.id === id);
      if (!job?.usage) sum.requests++;
      add(sum);
      if (job) add((job.usage ??= { calls: 0, estimatedUsd: 0, unpriced: 0 }));
    });
  }

  private abandoned(job: StoredJob): boolean {
    return job.status === "running" && !this.live.has(job.id) && (job.pid === process.pid || !alive(job.pid) || Date.now() - Date.parse(job.createdAt) > LOST_MS);
  }

  async start(request: JobRequest): Promise<MotionJob> {
    // Its place is taken before anything is awaited, so requests sent together are counted too.
    if (this.live.size >= AT_ONCE + WAITING) throw new TooManyJobs();
    const at = new Date().toISOString();
    const job: StoredJob = { id: `job-${randomUUID()}`, ...request, status: "running", stage: "waiting", resultId: null, error: null, note: null, createdAt: at, updatedAt: at, pid: process.pid };
    this.live.set(job.id, new AbortController());
    try {
      // Read now, so a graphic that is not there is refused rather than failing later.
      if (request.graphicId) await getGraphic(request.graphicId);
      await this.edit((stored) => {
        const running = stored.jobs.filter((j) => j.status === "running");
        stored.jobs = [...stored.jobs.filter((j) => j.status !== "running").slice(-KEPT), ...running, job];
      });
    } catch (error) {
      this.live.delete(job.id);
      throw error;
    }
    this.queue.push({ id: job.id, changes: job.kind === "change" ? job.graphicId : null });
    this.next();
    return viewOf(job);
  }

  /** Stops a job; a graphic it already saved stays. */
  async cancel(id: string): Promise<boolean> {
    const controller = this.live.get(id);
    if (!controller) return false;
    controller.abort();
    const waiting = this.queue.findIndex((place) => place.id === id);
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
    while (this.working.length < AT_ONCE) {
      const at = this.queue.findIndex(({ changes }) => changes === null || !this.working.some((w) => w.changes === changes));
      if (at === -1) return;
      const [place] = this.queue.splice(at, 1);
      const { id } = place;
      this.working.push(place);
      void this.work(id)
        .catch((error: unknown) => console.error("[video motion] job_error", { jobId: id, name: (error as Error)?.name }))
        .finally(() => {
          this.working.splice(this.working.indexOf(place), 1);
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
    const saved: Saved = { graphic: null, from: null, now: null };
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
          // A record that cannot be written costs the count, never the graphic.
          onCall: (usage) => this.record(id, usage).catch((error: unknown) => console.error("[video motion] usage_not_recorded", { jobId: id, name: (error as Error)?.name })),
        },
        this.options
      );
      await this.update(id, { status: "done", note: result.note || null });
      console.info("[video motion] job_done", { jobId: id, kind: job.kind, graphicId: saved.graphic?.id, ms: Date.now() - started });
    } catch (error) {
      const why = signal.aborted ? "cancelled" : error instanceof MotionFailure ? error.code : "internal_error";
      console.warn("[video motion] job_failed", { jobId: id, kind: job.kind, code: why, name: (error as Error)?.name, ms: Date.now() - started });
      const message = error instanceof MotionFailure ? error.message : error instanceof GraphicNotFound ? "The graphic was deleted while this was being made." : "Something went wrong while this was being made. Try again.";
      await this.update(id, signal.aborted ? { status: saved.graphic ? "done" : "cancelled" } : settled({ ...job, resultId: saved.graphic?.id ?? null }, { code: why, message }));
    }
  }

  /** The first draft makes the graphic, or its new version; a later one takes the draft's place. */
  private async save(job: StoredJob, draft: MotionResult, saved: Saved): Promise<void> {
    const { design, name, description, category, tags, editorial } = draft;
    const from = saved.from?.content;
    const over = (now: MotionContent): MotionContent => {
      saved.now = now;
      return carryContent(design, from!, now);
    };
    const content: MotionContent = from ? carryContent(design, from, saved.now ?? from) : { design, values: {}, style: {}, speed: 1 };
    if (saved.graphic) {
      saved.graphic = (await polishContent(saved.graphic.id, saved.graphic.revision, content)) ?? saved.graphic;
    } else if (job.kind === "change" && saved.from) {
      saved.graphic = await saveContent(saved.from.id, over, { note: job.instruction, by: "assistant" }, undefined, { description, editorial });
    } else {
      saved.graphic = await createGraphic({
        name, description, category, tags, editorial, content, brandId: job.brandId,
        parentId: job.kind === "variation" ? job.graphicId : null, origin: job.kind === "variation" ? "variation" : "created", collection: saved.from?.collection ?? null,
      });
    }
    console.info("[video motion] draft_saved", { jobId: job.id, graphicId: saved.graphic.id, revision: saved.graphic.revision });
  }

  private async edit(change: (stored: Stored) => void): Promise<void> {
    const write = () => mutateData<Stored, void>(FILE, () => ({ jobs: [] }), change);
    try {
      await write();
    } catch (error) {
      if (!(error instanceof DataFileCorruptError)) throw error;
      // A damaged record of what was asked for must not stop the next request; it is kept beside the new one.
      await setAsideData(FILE);
      await write();
    }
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
  /** The graphic as the designer was shown it, and what it held when the first draft was saved over it. */
  from: LibraryGraphic | null;
  now: MotionContent | null;
}
interface Place {
  id: string;
  changes: string | null;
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
