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
 * - A search for every graphic of a video (#606) has no total: it looks through
 *   the video in as many parts as it is long, and makes each technique that the
 *   library does not have yet. `ROW` failures one after the other stop it.
 * - A public video on the web (#530) is studied and searched the same way, with
 *   Gemini watching it (`gemini.ts`). That can take long, so requests that wait
 *   for it are worked on one at a time and never hold back the others.
 * - A research (#530) finds videos on a subject, looks through each, chooses the
 *   techniques worth having and makes each, and goes on like a search does.
 * - `data/motion-jobs.json` keeps the latest ones. One whose server stopped is
 *   told as that, and can be asked for again; nothing is sent again by itself.
 */
import { randomUUID } from "node:crypto";
import { getBrandById } from "@/lib/brand";
import { DataFileCorruptError, mutateData, readDataSafe, setAsideData } from "@/lib/data";
import { claudeMotionCaller, makeGraphic, MotionFailure, type CallUsage, type MakerOptions, type MotionCaller, type MotionReferenceRequest, type MotionResult } from "./assistant";
import { carryContent } from "./design";
import { geminiWatcher, WATCH_STOPS, WatchFailure, type WatchCode, type Watcher } from "./gemini";
import type { JobKind, JobStage, LibraryGraphic, MakeKind, MonthUsage, MotionContent, MotionJob, MotionUsage } from "./library-types";
import { comparisonSheet, ReferenceFailure } from "./reference";
import { addAnimations, animationOf, changeAnimation, changeReference, createReference, getReference, newAnimation, ReferenceNotFound, webReference, type StoredReference } from "./reference-store";
import { foundReport, REFERENCE_LIMITS } from "./reference-types";
import { chooseTechniques, findVideos } from "./research";
import { changeResearch, getResearch, ResearchNotFound, type StoredResearch } from "./research-store";
import { nothingMade, type ResearchPick } from "./research-types";
import type { LearnedFrom, LeftOut, Technique } from "./reference-types";
import { type Seen, bestOf, coveredBy, everyOf, findEvery, findGraphics, isOwnFailure, lookThroughWeb, stretchAround, studyTechnique, studyWebTechnique, WEB_LOOK_SECONDS, type Found, type Watching } from "./technique";
import { createGraphic, getGraphic, GraphicNotFound, libraryGraphics, listGraphics, polishContent, saveContent } from "./store";
import { publicVideo, WebVideoFailure, type WebVideo } from "./youtube";

const FILE = "motion-jobs.json";
const AT_ONCE = 2;
const WAITING = 10;
const KEPT = 30;
/** Longer than any step of a job takes: one that got no further for so long was left by a server that is gone, even when its process id is in use again. */
const LOST_MS = 3 * 3_600_000;
/** Graphics in a row that fail for no reason of their own before a search for all of them stops: more would only fail the same way. */
const ROW = 3;

/** The technique as it stood when a graphic was asked for: correcting it later, or forgetting the video, does not change what is being made. */
interface Learning {
  technique: Technique;
  leftOut: LeftOut;
  from: LearnedFrom;
  /** The collection its graphic is filed in. */
  collection?: string;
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
  researchId?: string;
  /** A search for every graphic of the video. */
  all?: true;
}

/** Failures that would meet every further call too: a search stops at them and can go on later. */
const STOPS: readonly (MotionFailure["code"] | WatchCode)[] = ["assistant_unavailable", "no_subscription", "paid_usage", "plan_limit", "pictures_refused", "web_search_refused", "cancelled", ...WATCH_STOPS];

/** Failures that say in words for the person what happened. */
type Told = MotionFailure | ReferenceFailure | WatchFailure | WebVideoFailure;
const isTold = (error: unknown): error is Told => error instanceof MotionFailure || error instanceof ReferenceFailure || error instanceof WatchFailure || error instanceof WebVideoFailure;

export interface JobOptions extends MakerOptions {
  /** Stand-ins for tests. */
  watcher?: Watcher;
  publicVideo?: (videoId: string, signal: AbortSignal) => Promise<WebVideo>;
}

export class MotionJobs {
  /** The jobs of this process, by id. */
  private readonly live = new Map<string, AbortController>();
  /** The video each search of this process is for, or the research, by the job's id. */
  private readonly searches = new Map<string, string>();
  /** Waiting ones, with the graphic a change is for. */
  private readonly queue: Place[] = [];
  private readonly working: Place[] = [];

  constructor(private readonly options: JobOptions = {}) {}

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
    await this.edit((stored) => {
      const add = (to: MotionUsage) => {
        to.calls++;
        if (outside) to.outside = (to.outside ?? 0) + 1;
        if (estimatedUsd === null) to.unpriced++;
        else to.estimatedUsd = Math.round((to.estimatedUsd + estimatedUsd) * 1e6) / 1e6;
      };
      const sum = monthOf(stored);
      const job = stored.jobs.find((j) => j.id === id);
      if (!job?.usage) sum.requests++;
      add(sum);
      if (job) add((job.usage ??= { calls: 0, estimatedUsd: 0, unpriced: 0 }));
    });
  }

  private abandoned(job: StoredJob): boolean {
    return job.status === "running" && !this.live.has(job.id) && (job.pid === process.pid || !alive(job.pid) || Date.now() - Date.parse(job.updatedAt) > LOST_MS);
  }

  /** `prepare` writes what the request needs, once it is certain to be taken: a refused one leaves everything as it was. */
  async start(request: JobRequest, prepare?: () => Promise<unknown>): Promise<MotionJob> {
    // Its place is taken before anything is awaited, so requests sent together are counted too.
    if (this.live.size >= AT_ONCE + WAITING) throw new TooManyJobs();
    const searched = request.kind === "search" ? request.reference!.id : request.kind === "research" ? request.researchId! : null;
    if (searched && [...this.searches.values()].includes(searched)) throw new BeingSearched();
    const at = new Date().toISOString();
    const job: StoredJob = { id: `job-${randomUUID()}`, ...request, status: "running", stage: "waiting", resultId: null, error: null, note: null, createdAt: at, updatedAt: at, pid: process.pid };
    this.live.set(job.id, new AbortController());
    if (searched) this.searches.set(job.id, searched);
    try {
      await prepare?.();
      // Read now, so a graphic that is not there is refused rather than failing later.
      const from = request.graphicId ? await getGraphic(request.graphicId) : null;
      if (request.kind === "research" || (request.reference && (await getReference(request.reference.id)).web)) job.web = true;
      const learning = request.kind === "create" && request.reference?.animationId ? await learningOf(request.reference.id, request.reference.animationId) : from?.learnedFrom ? await learningOf(from.learnedFrom.referenceId, from.learnedFrom.animationId).catch(() => undefined) : undefined;
      if (learning) job.learning = learning;
      if (learning && from && !learning.from.web) job.compared = true;
      await this.edit((stored) => {
        const running = stored.jobs.filter((j) => j.status === "running");
        stored.jobs = [...stored.jobs.filter((j) => j.status !== "running").slice(-KEPT), ...running, job];
      });
    } catch (error) {
      this.release(job.id);
      throw error;
    }
    this.queue.push({ id: job.id, changes: job.kind === "change" ? job.graphicId : null, web: job.web === true && job.kind !== "create" });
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

  /** Whether a search of this video, or this research, is waiting or being worked on. */
  async searching(id: string): Promise<boolean> {
    return [...this.searches.values()].includes(id) || (await this.list()).some((job) => job.status === "running" && ((job.kind === "search" && job.reference?.id === id) || (job.kind === "research" && job.researchId === id)));
  }

  /** Resolves when nothing is being made; for tests. */
  async idle(): Promise<void> {
    while (this.live.size > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  }

  private next(): void {
    while (this.working.length < AT_ONCE) {
      const at = this.queue.findIndex(({ changes, web }) => (changes === null || !this.working.some((w) => w.changes === changes)) && !(web && this.working.some((w) => w.web)));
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
      if (job.kind === "research") {
        const note = await this.research(job, job.researchId!, signal);
        await this.update(id, { status: "done", note });
        console.info("[video motion] job_done", { jobId: id, kind: job.kind, ms: Date.now() - started });
        return;
      }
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
      const why = signal.aborted ? "cancelled" : isTold(error) ? error.code : error instanceof ReferenceNotFound ? "reference_not_found" : error instanceof ResearchNotFound ? "research_not_found" : "internal_error";
      console.warn("[video motion] job_failed", { jobId: id, kind: job.kind, code: why, name: (error as Error)?.name, ms: Date.now() - started });
      const message = isTold(error) ? error.message : error instanceof ResearchNotFound ? "This research was removed while it was being worked on." : error instanceof ReferenceNotFound ? "The video was removed from the ones studied while this was being done." : error instanceof GraphicNotFound ? "The graphic was deleted while this was being made." : "Something went wrong while this was being made. Try again.";
      await this.update(id, signal.aborted ? { status: saved.graphic ? "done" : "cancelled" } : settled({ ...job, resultId: saved.graphic?.id ?? null }, { code: why, message }));
    }
  }

  /** Counts a request to Gemini, with the job and with the month. */
  private watched(id: string): Promise<void> {
    return this.edit((stored) => {
      const sum = monthOf(stored);
      sum.watched = (sum.watched ?? 0) + 1;
      const job = stored.jobs.find((j) => j.id === id);
      if (!job) return;
      if (!job.usage) sum.requests++;
      const usage = (job.usage ??= { calls: 0, estimatedUsd: 0, unpriced: 0 });
      usage.watched = (usage.watched ?? 0) + 1;
    });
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

  /** What a request to Gemini tells of itself: that it was sent, and when Gemini is waited for. */
  private watching(id: string, signal: AbortSignal): Watching {
    const stage = (stage: JobStage) => void this.update(id, { stage }).catch(() => undefined);
    stage("watching");
    return { signal, sent: () => void this.watched(id).catch((error: unknown) => console.error("[video motion] usage_not_recorded", { jobId: id, name: (error as Error)?.name })), waiting: (waits) => stage(waits ? "overloaded" : "watching") };
  }
  private get watcher(): Watcher {
    return this.options.watcher ?? geminiWatcher();
  }

  /** Studies one animation and keeps what was read; what it could not read is an answer too. */
  private async study(job: StoredJob, referenceId: string, animationId: string, signal: AbortSignal): Promise<string | null> {
    const { file, web, animations, search } = await getReference(referenceId);
    const animation = animations.find((a) => a.id === animationId);
    if (!animation) throw new ReferenceNotFound();
    await this.update(job.id, { stage: "studying" });
    // The subject of a research is not said to the one who watches: only the person's words about this video are.
    const ask = job.kind === "research" ? "" : job.kind === "search" ? (search?.ask ?? "") : job.instruction;
    const about = { ask, seen: animation.why, only: job.all === true };
    const study = file ? await studyTechnique(file, animation, about, this.looking(job.id), signal) : await studyWebTechnique(web!, animation, about, this.watcher, this.watching(job.id, signal));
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
      const { file, web, search, seen: looked } = reference;
      let found: Found[];
      if (file && search.count === null) {
        found = await findEvery(file, { ask: search.ask, looked }, this.looking(job.id), signal, {
          keep: (seen, missed) =>
            changeReference(referenceId, (r) => {
              r.seen = [...(r.seen ?? []), seen];
              if (missed) r.search!.missed = [...(r.search!.missed ?? []), missed];
            }),
          giveBack: () =>
            changeReference(referenceId, (r) => {
              const { missed = [] } = r.search!;
              const at = missed.at(-1)!.startUs;
              // Once for each part, so that going on always gets further.
              if (r.givenBackUs === at) return;
              r.givenBackUs = at;
              r.seen = r.seen!.slice(0, -1);
              r.search!.missed = missed.slice(0, -1);
            }),
          onPart: (done, total) => this.update(job.id, { progress: { done, total, of: "parts" } }),
        });
      } else if (file) found = await findGraphics(file, { ask: search.ask, count: search.count!, looked }, this.looking(job.id), signal, (seen) => changeReference(referenceId, (r) => void (r.seen = [...(r.seen ?? []), seen])));
      else {
        const look = await lookThroughWeb(web!, search, this.watcher, this.watching(job.id, signal));
        await changeReference(referenceId, (r) => void (r.web!.durationUs = look.durationUs));
        found = search.count === null ? everyOf([look.seen], WEB_LOOK_SECONDS, look.durationUs) : bestOf(look.seen, WEB_LOOK_SECONDS, look.durationUs, search.count);
      }
      reference = await changeReference(referenceId, (r) => {
        const added = found.map((f) => ({ ...newAnimation(f, f.why), ...(r.search!.count === null ? { ofAll: true as const } : {}) }));
        addAnimations(r, added);
        r.search = { ...r.search!, looked: true, found: added.map((a) => a.id) };
        delete r.seen;
        delete r.givenBackUs;
        return structuredClone(r);
      });
      console.info("[video motion] search_found", { jobId: job.id, count: found.length });
    }
    const { ask, count: wanted, found = [] } = reference.search!;
    if (wanted === null) return this.makeAll(job, referenceId, found, signal);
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

  /** Studies every graphic that was found and makes those the library does not have, then says what came of all of them. */
  private async makeAll(job: StoredJob, referenceId: string, found: readonly string[], signal: AbortSignal): Promise<string> {
    let row: string[] = [];
    for (const [done, animationId] of found.entries()) {
      await this.update(job.id, { progress: { done, total: found.length } });
      let failure: unknown = null;
      const made = await this.learn(job, referenceId, animationId, signal, { compare: true, onFailed: (error) => (failure = error) });
      if (made === "unseen") await changeAnimation(referenceId, animationId, (a) => void (a.unseen = true));
      // A fault of ours says nothing of the graphic either, and would meet every other one.
      row = failure !== null && (isOwnFailure(failure) || !isTold(failure)) ? [...row, animationId] : [];
      if (row.length < ROW) continue;
      // It was not about these graphics, so they are left to be made when the search goes on; once, so that it always gets further.
      await changeReference(referenceId, (r) => r.animations.filter((a) => row.includes(a.id) && !a.again).forEach((a) => Object.assign(a, { problem: null, again: true })));
      throw failure;
    }
    await this.update(job.id, { progress: { done: found.length, total: found.length } });
    const { search, animations } = await getReference(referenceId);
    return foundReport(search!, animations);
  }

  /** Whether the library already has what was read of an animation, which is then noted with it. A comparison that fails is no reason not to make it. */
  private async covered(job: StoredJob, referenceId: string, animationId: string, signal: AbortSignal): Promise<boolean> {
    await this.update(job.id, { stage: "comparing" });
    const { technique } = animationOf(await getReference(referenceId), animationId);
    if (!technique) return false;
    const graphics = (await libraryGraphics()).filter((g) => g.brandId === null || g.brandId === job.brandId);
    // What was read in a video, this one or another, says more of how its graphic moves than the graphic's own few words, as long as nobody changed it.
    const videos = new Set(graphics.flatMap((g) => (g.learnedFrom && g.revision === 1 ? [g.learnedFrom.referenceId] : [])));
    const unchanged = new Set(graphics.filter((g) => g.revision === 1).map((g) => g.id));
    const read = new Map<string, string>();
    for (const video of videos) {
      const from = await getReference(video).catch((error: unknown) => {
        if (error instanceof ReferenceNotFound) return null;
        throw error;
      });
      for (const a of from?.animations ?? []) if (a.graphicId && a.technique && unchanged.has(a.graphicId)) read.set(a.graphicId, `${a.technique.summary} ${a.technique.look}`);
    }
    const theirs = graphics.map(({ id, name, description }) => ({ id, name, description: [description, read.get(id)].filter(Boolean).join(" ") }));
    const there = await coveredBy(technique, theirs, this.looking(job.id), signal).catch((error: unknown) => {
      if (signal.aborted || !isOwnFailure(error)) throw error;
      console.warn("[video motion] not_compared", { jobId: job.id, code: error.code });
      return null;
    });
    if (there) await changeAnimation(referenceId, animationId, (a) => void (a.covered = { graphicId: there.id, name: there.name }));
    return there !== null;
  }

  /** Researches a subject, a step at a time. What is done already is not done again. */
  private async research(job: StoredJob, id: string, signal: AbortSignal): Promise<string> {
    let research = await getResearch(id);
    if (!research.videos) {
      await this.update(job.id, { stage: "searching" });
      const found = await findVideos(research.subject, this.looking(job.id), this.options.publicVideo ?? publicVideo, signal);
      const videos: NonNullable<StoredResearch["videos"]> = [];
      for (const { video, channelWhy, why } of found) videos.push({ videoId: video.videoId, title: video.title, channel: video.channel, channelWhy, why, referenceId: (await webReference(video.videoId)) ?? (await createReference({ web: video })).id, seen: null, problem: null });
      research = await changeResearch(id, (r) => void (r.videos = videos));
      console.info("[video motion] research_videos", { jobId: job.id, count: videos.length });
    }
    const videos = research.videos!;
    if (videos.length === 0) return nothingMade(research)!;
    if (!research.picks) {
      for (const [at, video] of videos.entries()) {
        await this.update(job.id, { progress: { done: at, total: videos.length, of: "videos" }, reference: { id: video.referenceId, animationId: null } });
        if (video.seen === null && !video.problem) research = await this.lookAt(job, id, video.referenceId, signal);
      }
      if (research.videos!.every((v) => v.seen === null) && research.videos!.some((v) => v.again)) {
        // Not one gave an answer: that is no finding about them, so they are left to be asked for again.
        await changeResearch(id, (r) => r.videos!.filter((v) => v.again).forEach((v) => Object.assign(v, { problem: null, again: undefined })));
        throw new WatchFailure("watch_failed");
      }
      await this.update(job.id, { stage: "choosing", progress: { done: videos.length, total: videos.length, of: "videos" }, reference: undefined });
      const { graphics } = await listGraphics();
      const theirs = graphics.filter((g) => g.brandId === null || g.brandId === research.brandId);
      const chosen = await chooseTechniques(research.subject, videos.map(({ referenceId }) => ({ referenceId, found: research.looks[referenceId] ?? [] })), theirs, research.count, this.looking(job.id), signal);
      const lengths = new Map(await Promise.all(videos.map(async ({ referenceId }) => [referenceId, (await getReference(referenceId).catch(() => null))?.web?.durationUs ?? Number.MAX_SAFE_INTEGER] as const)));
      const picks = chosen.map(({ best, same, kind, why }): ResearchPick => {
        const stretch = stretchAround(best.seen, WEB_LOOK_SECONDS, lengths.get(best.referenceId)!);
        return { animationId: newAnimation(stretch, null).id, referenceId: best.referenceId, ...stretch, kind, seen: best.seen.why, why, alsoIn: same.map((s) => ({ referenceId: s.referenceId, atUs: Math.round(s.seen.first * 1e6) })), graphicId: null, problem: null, verdict: null };
      });
      research = await changeResearch(id, (r) => void (r.picks = picks));
      console.info("[video motion] research_chosen", { jobId: job.id, count: picks.length });
    }
    const picks = research.picks!;
    if (picks.length === 0) return nothingMade(research)!;
    for (const [at, pick] of picks.entries()) {
      if (pick.graphicId || pick.problem) continue;
      // What it works on is said, so nobody asks for the same work beside it.
      await this.update(job.id, { progress: { done: at, total: picks.length }, reference: { id: pick.referenceId, animationId: pick.animationId } });
      const change = (to: Partial<ResearchPick>) => changeResearch(id, (r) => void Object.assign(r.picks!.find((p) => p.animationId === pick.animationId)!, to));
      let ready = false;
      try {
        // Its place in the video is noted here, so a video that is studied meanwhile, or forgotten and named again, loses nothing.
        await changeReference(pick.referenceId, (r) => {
          if (!r.animations.some((a) => a.id === pick.animationId)) addAnimations(r, [{ ...newAnimation(pick, pick.seen), id: pick.animationId }]);
        });
        // The graphic is noted as soon as it is in the library, so a stop while it is looked at once more leaves it to be decided about.
        ready = (await this.learn(job, pick.referenceId, pick.animationId, signal, { collection: research.subject.slice(0, 60), onMade: (graphicId) => change({ graphicId, problem: null }) })) !== false;
      } catch (error) {
        if (!(error instanceof ReferenceNotFound)) throw error;
      }
      if (ready) continue;
      const animation = (await getReference(pick.referenceId).catch(() => null))?.animations.find((a) => a.id === pick.animationId);
      await changeResearch(id, (r) => {
        const kept = r.picks!.find((p) => p.animationId === pick.animationId)!;
        if (!kept.graphicId) kept.problem = animation?.problem?.message ?? "The video was removed from the ones studied.";
      });
    }
    research = await getResearch(id);
    await this.update(job.id, { progress: { done: picks.length, total: picks.length }, reference: undefined });
    const ready = research.picks!.filter((p) => p.graphicId).length;
    const failed = picks.length - ready;
    return ready === 0 ? "I found techniques worth having, but none could be made. Each says why." : `${ready === 1 ? "One graphic is" : `${ready} graphics are`} ready for you to keep or discard${failed > 0 ? `, and ${failed === 1 ? "one" : failed} could not be made` : ""}.`;
  }

  /** Looks through one video of a research. One that cannot be opened is told as that and stops nothing. */
  private async lookAt(job: StoredJob, id: string, referenceId: string, signal: AbortSignal): Promise<StoredResearch> {
    let seen: Seen[] | null = null;
    let problem: string | null = null;
    let again: true | undefined;
    try {
      const { web } = await getReference(referenceId);
      const look = await lookThroughWeb(web!, { count: REFERENCE_LIMITS.finds, ask: "" }, this.watcher, this.watching(job.id, signal));
      await changeReference(referenceId, (r) => void (r.web!.durationUs = look.durationUs));
      ({ seen } = look);
    } catch (error) {
      if (signal.aborted || !(error instanceof ReferenceNotFound || error instanceof WatchFailure) || (error instanceof WatchFailure && STOPS.includes(error.code))) throw error;
      problem = error instanceof WatchFailure ? error.message : "This video was removed from the ones studied.";
      if (error instanceof WatchFailure && error.code === "watch_failed") again = true;
    }
    return changeResearch(id, (r) => {
      const video = r.videos!.find((v) => v.referenceId === referenceId)!;
      Object.assign(video, { seen: seen?.length ?? null, problem, again });
      if (seen) r.looks[referenceId] = seen;
    });
  }

  /** One graphic of a search: whether there is one in the end, and whether it was looked at. A failure that is only its own is kept with it and stops nothing. */
  private async learn(job: StoredJob, referenceId: string, animationId: string, signal: AbortSignal, { collection, onMade, compare, onFailed }: { collection?: string; onMade?: (graphicId: string) => Promise<unknown>; /** Not when the library has it already. */ compare?: true; onFailed?: (error: unknown) => void } = {}): Promise<boolean | "unseen"> {
    try {
      const before = (await getReference(referenceId)).animations.find((a) => a.id === animationId);
      if (!before || before.problem || before.covered) return false;
      if (before.graphicId) {
        await onMade?.(before.graphicId);
        return true;
      }
      if (!before.technique && (await this.study(job, referenceId, animationId, signal)) !== null) return false;
      if (compare && (await this.covered(job, referenceId, animationId, signal))) return false;
      const learning: Learning = { ...(await learningOf(referenceId, animationId)), ...(collection ? { collection } : {}) };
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
            await onMade?.(saved.graphic!.id);
          },
          onCall: (usage) => this.used(job.id, usage),
        },
        this.options
      );
      // Stopped while it was being looked at once more: it is there, and nothing further is begun.
      if (signal.aborted) throw new MotionFailure("cancelled", "Stopped.");
      return unseen ? "unseen" : true;
    } catch (error) {
      if (signal.aborted || error instanceof ReferenceNotFound || (error instanceof ReferenceFailure && error.code !== "unreadable_stretch") || ((error instanceof MotionFailure || error instanceof WatchFailure) && STOPS.includes(error.code))) throw error;
      onFailed?.(error);
      const known = isTold(error);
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
        parentId: job.kind === "variation" ? job.graphicId : null, origin: job.kind === "variation" ? "variation" : "created", collection: job.learning?.collection ?? saved.from?.collection ?? null,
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

/** This month's sum, begun when it is not there. */
function monthOf(stored: Stored): MonthUsage {
  const month = monthNow();
  const all = (stored.usage ??= []);
  let sum = all.find((u) => u.month === month);
  if (!sum) all.push((sum = { month, requests: 0, calls: 0, estimatedUsd: 0, unpriced: 0 }));
  return sum;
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
  return { technique, leftOut, from: { referenceId, animationId, ...(reference.file ? { name: reference.file.name } : { name: reference.web!.title, web: { videoId: reference.web!.videoId, channel: reference.web!.channel } }), startUs, endUs, technique: technique.name } };
}
export class NotStudied extends Error {
  constructor() {
    super("this animation has not been studied yet");
  }
}

/** What the designer is given of a reference; without its video, the description alone. */
async function comparing({ technique, leftOut, from }: Learning): Promise<MotionReferenceRequest> {
  const reference: StoredReference | null = await getReference(from.referenceId).catch(() => null);
  return { technique, leftOut, sheet: async (design, moments, signal) => (reference?.file ? comparisonSheet(reference.file, from.startUs, technique, design, moments, signal) : null) };
}

/** Notes the graphic with the animation it was learned from; a reference forgotten meanwhile is no reason to fail. */
const made = (from: LearnedFrom, graphicId: string): Promise<unknown> =>
  changeAnimation(from.referenceId, from.animationId, (a) => Object.assign(a, { graphicId, problem: null, unseen: undefined })).catch((error: unknown) => {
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
  /** It waits for Gemini. */
  web: boolean;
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
