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
 * - A study (#529) reads one animation in a reference video. A search looks
 *   through a whole video and then studies and makes each graphic it found, one
 *   after the other, keeping what is done with the reference: asked again after
 *   it stopped, it goes on and repeats no call whose result was kept.
 * - `data/motion-jobs.json` keeps the latest ones. One whose server stopped is
 *   told as that, and can be asked for again; nothing is sent again by itself.
 */
import { randomUUID } from "node:crypto";
import { getBrandById } from "@/lib/brand";
import { DataFileCorruptError, mutateData, readDataSafe, setAsideData } from "@/lib/data";
import { claudeMotionCaller, makeGraphic, MotionFailure, type CallUsage, type MakerOptions, type MotionCaller, type MotionReferenceRequest, type MotionResult } from "./assistant";
import { carryContent } from "./design";
import type { JobKind, JobStage, LibraryGraphic, MakeKind, MonthUsage, MotionContent, MotionJob, MotionUsage } from "./library-types";
import { comparisonSheet, ReferenceFailure } from "./reference";
import { addAnimations, animationOf, changeAnimation, changeReference, getReference, newAnimation, ReferenceNotFound, type StoredReference } from "./reference-store";
import type { LearnedFrom, LeftOut, Technique } from "./reference-types";
import { findGraphics, studyTechnique } from "./technique";
import { createGraphic, getGraphic, GraphicNotFound, polishContent, saveContent } from "./store";

const FILE = "motion-jobs.json";
const AT_ONCE = 2;
const WAITING = 10;
const KEPT = 30;
/** Longer than any job can take, waiting included: one still running then was left by a server that is gone, even when its process id is in use again. */
const LOST_MS = 3 * 3_600_000;

/** The technique as it stood when a graphic was asked for: correcting it later, or forgetting the video, does not change what is being made. */
interface Learning {
  technique: Technique;
  leftOut: LeftOut;
  from: LearnedFrom;
}
type StoredJob = MotionJob & { pid: number; learning?: Learning };
interface Stored {
  jobs: StoredJob[];
  /** Every month's sum, the oldest first; it outlives the jobs it counts. */
  usage?: MonthUsage[];
}
const monthNow = () => new Date().toISOString().slice(0, 7);

/** A video is looked through by one search at a time: two would pay for the same work. */
export class BeingSearched extends Error {
  constructor() {
    super("this video is being looked through already");
  }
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
  reference?: MotionJob["reference"];
}

/** Failures that would meet every further call too: a search stops at them and can go on later. */
const STOPS: readonly MotionFailure["code"][] = ["assistant_unavailable", "no_subscription", "paid_usage", "plan_limit", "pictures_refused", "cancelled"];

export class MotionJobs {
  /** The jobs of this process, by id. */
  private readonly live = new Map<string, AbortController>();
  /** The video each search of this process is for, by the job's id. */
  private readonly searches = new Map<string, string>();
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

  /** `prepare` writes what the request needs, once it is certain to be taken: a refused one leaves everything as it was. */
  async start(request: JobRequest, prepare?: () => Promise<unknown>): Promise<MotionJob> {
    // Its place is taken before anything is awaited, so requests sent together are counted too.
    if (this.live.size >= AT_ONCE + WAITING) throw new TooManyJobs();
    const searched = request.kind === "search" ? request.reference!.id : null;
    if (searched && [...this.searches.values()].includes(searched)) throw new BeingSearched();
    const at = new Date().toISOString();
    const job: StoredJob = { id: `job-${randomUUID()}`, ...request, status: "running", stage: "waiting", resultId: null, error: null, note: null, createdAt: at, updatedAt: at, pid: process.pid };
    this.live.set(job.id, new AbortController());
    if (searched) this.searches.set(job.id, searched);
    try {
      await prepare?.();
      // Read now, so a graphic that is not there is refused rather than failing later.
      const from = request.graphicId ? await getGraphic(request.graphicId) : null;
      const learning = request.kind === "create" && request.reference?.animationId ? await learningOf(request.reference.id, request.reference.animationId) : from?.learnedFrom ? await learningOf(from.learnedFrom.referenceId, from.learnedFrom.animationId).catch(() => undefined) : undefined;
      if (learning) job.learning = learning;
      if (learning && from) job.compared = true;
      await this.edit((stored) => {
        const running = stored.jobs.filter((j) => j.status === "running");
        stored.jobs = [...stored.jobs.filter((j) => j.status !== "running").slice(-KEPT), ...running, job];
      });
    } catch (error) {
      this.release(job.id);
      throw error;
    }
    this.queue.push({ id: job.id, changes: job.kind === "change" ? job.graphicId : null });
    this.next();
    return viewOf(job);
  }

  private release(id: string): void {
    this.live.delete(id);
    this.searches.delete(id);
  }

  /** Stops a job; a graphic it already saved stays. */
  async cancel(id: string): Promise<boolean> {
    const controller = this.live.get(id);
    if (!controller) return false;
    controller.abort();
    const waiting = this.queue.findIndex((place) => place.id === id);
    if (waiting !== -1) {
      this.queue.splice(waiting, 1);
      this.release(id);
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

  /** Whether a search of this video is waiting or being worked on. */
  async searching(referenceId: string): Promise<boolean> {
    return [...this.searches.values()].includes(referenceId) || (await this.list()).some((job) => job.kind === "search" && job.status === "running" && job.reference?.id === referenceId);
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
          this.release(id);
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
    const { reference } = job;
    try {
      if (reference && (job.kind === "study" || job.kind === "search")) {
        const note = job.kind === "study" ? await this.study(job, reference.id, reference.animationId!, signal) : await this.search(job, reference.id, signal);
        await this.update(id, { status: "done", note });
        console.info("[video motion] job_done", { jobId: id, kind: job.kind, ms: Date.now() - started });
        return;
      }
      const brand = job.brandId ? await getBrandById(job.brandId) : null;
      const from = job.graphicId ? await getGraphic(job.graphicId) : null;
      saved.from = from;
      const result = await makeGraphic(
        { kind: job.kind as MakeKind, instruction: job.instruction, brand, from: from && { name: from.name, content: from.content }, ...(job.learning ? { reference: await comparing(job.learning) } : {}) },
        {
          signal,
          onStage: (stage: JobStage) => void this.update(id, { stage }).catch(() => undefined),
          onDraft: async (draft) => {
            await this.save(job, draft, saved);
            await this.update(id, { resultId: saved.graphic!.id, note: draft.note || null });
            if (job.kind === "create" && job.learning) await made(job.learning.from, saved.graphic!.id);
          },
          onCall: (usage) => this.used(id, usage),
        },
        this.options
      );
      await this.update(id, { status: "done", note: [result.unseen, result.note].filter(Boolean).join(" ") || null });
      console.info("[video motion] job_done", { jobId: id, kind: job.kind, graphicId: saved.graphic?.id, ms: Date.now() - started });
    } catch (error) {
      const why = signal.aborted ? "cancelled" : error instanceof MotionFailure || error instanceof ReferenceFailure ? error.code : error instanceof ReferenceNotFound ? "reference_not_found" : "internal_error";
      console.warn("[video motion] job_failed", { jobId: id, kind: job.kind, code: why, name: (error as Error)?.name, ms: Date.now() - started });
      const message = error instanceof MotionFailure || error instanceof ReferenceFailure ? error.message : error instanceof ReferenceNotFound ? "The video was removed from the ones studied while this was being done." : error instanceof GraphicNotFound ? "The graphic was deleted while this was being made." : "Something went wrong while this was being made. Try again.";
      await this.update(id, signal.aborted ? { status: saved.graphic ? "done" : "cancelled" } : settled({ ...job, resultId: saved.graphic?.id ?? null }, { code: why, message }));
    }
  }

  /** A record that cannot be written costs the count, never the work. */
  private used(id: string, usage: CallUsage): Promise<void> {
    return this.record(id, usage).catch((error: unknown) => console.error("[video motion] usage_not_recorded", { jobId: id, name: (error as Error)?.name }));
  }

  /** The caller for looking at a video, with what each call used recorded. */
  private looking(id: string): MotionCaller {
    const caller = this.options.caller ?? claudeMotionCaller();
    return async (call) => {
      const said: CallUsage[] = [];
      try {
        return await caller({ ...call, used: (usage) => void said.push(usage) });
      } finally {
        for (const usage of said) await this.used(id, usage);
      }
    };
  }

  /** Studies one animation and keeps what was read; what it could not read is an answer too. */
  private async study(job: StoredJob, referenceId: string, animationId: string, signal: AbortSignal): Promise<string | null> {
    const { file, animations, search } = await getReference(referenceId);
    const animation = animations.find((a) => a.id === animationId);
    if (!animation) throw new ReferenceNotFound();
    await this.update(job.id, { stage: "studying" });
    const ask = job.kind === "search" ? (search?.ask ?? "") : job.instruction;
    const study = await studyTechnique(file, animation, { ask, seen: animation.why }, this.looking(job.id), signal);
    await changeAnimation(referenceId, animationId, (a) => {
      // What the person wrote meanwhile stays.
      if (a.revision !== animation.revision) return;
      a.revision += 1;
      a.problem = study.ok ? null : { code: study.code, message: study.message };
      a.technique = study.ok ? study.technique : null;
      if (study.ok) a.leftOut = study.leftOut;
    });
    return study.ok ? null : study.message;
  }

  /** Finds the best graphics of a whole video, then studies and makes each. What is done already is not done again. */
  private async search(job: StoredJob, referenceId: string, signal: AbortSignal): Promise<string> {
    let reference = await getReference(referenceId);
    if (!reference.search) throw new ReferenceNotFound();
    if (!reference.search.looked) {
      await this.update(job.id, { stage: "finding" });
      const found = await findGraphics(reference.file, { ...reference.search, looked: reference.seen }, this.looking(job.id), signal, (seen) => changeReference(referenceId, (r) => void (r.seen = [...(r.seen ?? []), seen])));
      reference = await changeReference(referenceId, (r) => {
        const added = found.map((f) => newAnimation(f, f.why));
        addAnimations(r, added);
        r.search = { ...r.search!, looked: true, found: added.map((a) => a.id) };
        delete r.seen;
        return structuredClone(r);
      });
      console.info("[video motion] search_found", { jobId: job.id, count: found.length });
    }
    const { ask, count: wanted, found = [] } = reference.search!;
    if (found.length === 0) return ask ? "I looked through the whole video and did not find what you described. Go to its moment and study that instead." : "I looked through the whole video and found no motion graphic worth learning from.";
    let finished = 0;
    let count = 0;
    let unseen = 0;
    for (const animationId of found) {
      await this.update(job.id, { progress: { done: finished, total: found.length } });
      const made = await this.learn(job, referenceId, animationId, signal);
      if (made) count++;
      if (made === "unseen") unseen++;
      finished++;
    }
    await this.update(job.id, { progress: { done: finished, total: found.length } });
    return [
      count === 0 ? "I found graphics, but none could be made. Each says why." : `${count === 1 ? "One graphic is" : `${count} graphics are`} ready${count < found.length ? `, and ${found.length - count === 1 ? "one" : found.length - count} could not be made` : ""}.`,
      ...(found.length < wanted ? [ask ? "I found no more of what you described in this video." : "I found no more worth learning from in this video."] : []),
      ...(unseen > 0 ? [`${unseen === 1 ? "One" : unseen} could not be looked at after being made, so check ${unseen === 1 ? "it" : "them"} yourself.`] : []),
    ].join(" ");
  }

  /** One graphic of a search: whether there is one in the end, and whether it was looked at. A failure that is only its own is kept with it and stops nothing. */
  private async learn(job: StoredJob, referenceId: string, animationId: string, signal: AbortSignal): Promise<boolean | "unseen"> {
    try {
      const before = (await getReference(referenceId)).animations.find((a) => a.id === animationId);
      if (!before || before.problem) return false;
      if (before.graphicId) return true;
      if (!before.technique && (await this.study(job, referenceId, animationId, signal)) !== null) return false;
      const learning = await learningOf(referenceId, animationId);
      const one: StoredJob = { ...job, kind: "create", instruction: "Make a reusable graphic with this technique.", learning };
      const saved: Saved = { graphic: null, from: null, now: null };
      const brand = job.brandId ? await getBrandById(job.brandId) : null;
      const { unseen } = await makeGraphic(
        { kind: "create", instruction: one.instruction, brand, from: null, reference: await comparing(learning) },
        {
          signal,
          onStage: (stage) => void this.update(job.id, { stage }).catch(() => undefined),
          onDraft: async (draft) => {
            await this.save(one, draft, saved);
            await made(learning.from, saved.graphic!.id);
          },
          onCall: (usage) => this.used(job.id, usage),
        },
        this.options
      );
      // Stopped while it was being looked at once more: it is there, and nothing further is begun.
      if (signal.aborted) throw new MotionFailure("cancelled", "Stopped.");
      return unseen ? "unseen" : true;
    } catch (error) {
      if (signal.aborted || error instanceof ReferenceNotFound || (error instanceof ReferenceFailure && error.code !== "unreadable_stretch") || (error instanceof MotionFailure && STOPS.includes(error.code))) throw error;
      const known = error instanceof MotionFailure || error instanceof ReferenceFailure;
      console.warn("[video motion] find_failed", { jobId: job.id, code: known ? error.code : "internal_error", name: (error as Error)?.name });
      await changeAnimation(referenceId, animationId, (a) => void (a.problem = { code: "failed", message: known ? error.message : "Something went wrong while this was being made. Try again." }));
      return false;
    }
  }

  /** The first draft makes the graphic, or its new version; a later one takes the draft's place. */
  private async save(job: StoredJob, draft: MotionResult, saved: Saved): Promise<void> {
    const { name, description, category, tags, editorial } = draft;
    const from = saved.from?.content;
    const over = (now: MotionContent): MotionContent => {
      saved.now = now;
      return carryContent(draft, from!, now);
    };
    const content: MotionContent = from ? carryContent(draft, from, saved.now ?? from) : { design: draft.design, values: {}, style: {}, speed: 1 };
    if (saved.graphic) {
      saved.graphic = (await polishContent(saved.graphic.id, saved.graphic.revision, content)) ?? saved.graphic;
    } else if (job.kind === "change" && saved.from) {
      saved.graphic = await saveContent(saved.from.id, over, { note: job.instruction, by: "assistant" }, undefined, { editorial });
    } else {
      saved.graphic = await createGraphic({
        name, description, category, tags, editorial, content, brandId: job.brandId,
        parentId: job.kind === "variation" ? job.graphicId : null, origin: job.kind === "variation" ? "variation" : "created", collection: saved.from?.collection ?? null,
        ...(job.kind === "create" && job.learning ? { learnedFrom: job.learning.from } : saved.from?.learnedFrom ? { learnedFrom: saved.from.learnedFrom } : {}),
      });
    }
    console.info("[video motion] draft_saved", { jobId: job.id, graphicId: saved.graphic.id, revision: saved.graphic.revision });
  }

  private async edit(change: (stored: Stored) => void): Promise<void> {
    const write = () =>
      mutateData<Stored, void>(FILE, () => ({ jobs: [] }), (stored) => {
        change(stored);
        // What was read in a video is kept with the video, and forgotten with it: a request that is over has no use for it.
        for (const job of stored.jobs) if (job.status !== "running") delete job.learning;
      });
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
  const { pid, learning, ...view } = job;
  void [pid, learning];
  return view;
};

/** The technique of an animation as it stands now, for one graphic. */
async function learningOf(referenceId: string, animationId: string): Promise<Learning> {
  const reference = await getReference(referenceId);
  const { technique, leftOut, startUs, endUs } = animationOf(reference, animationId);
  if (!technique) throw new NotStudied();
  return { technique, leftOut, from: { referenceId, animationId, name: reference.file.name, startUs, endUs, technique: technique.name } };
}
export class NotStudied extends Error {
  constructor() {
    super("this animation has not been studied yet");
  }
}

/** What the designer is given of a reference; without its video, the description alone. */
async function comparing({ technique, leftOut, from }: Learning): Promise<MotionReferenceRequest> {
  const reference: StoredReference | null = await getReference(from.referenceId).catch(() => null);
  return { technique, leftOut, sheet: async (design, moments, signal) => reference && comparisonSheet(reference.file, from.startUs, technique, design, moments, signal) };
}

/** Notes the graphic with the animation it was learned from; a reference forgotten meanwhile is no reason to fail. */
const made = (from: LearnedFrom, graphicId: string): Promise<unknown> =>
  changeAnimation(from.referenceId, from.animationId, (a) => Object.assign(a, { graphicId, problem: null })).catch((error: unknown) => {
    if (!(error instanceof ReferenceNotFound)) throw error;
  });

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
