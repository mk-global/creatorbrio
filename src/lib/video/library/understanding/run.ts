/**
 * Understanding every collected video by itself (#534), as part of indexing:
 * once a video has its transcript and shots it is watched part by part, then
 * told as a whole, and what is learnt is kept beside its other analyses.
 *
 * - `LANES` videos at a time, in the order their collection lists them,
 *   beside the media jobs and the scene summaries and never in their way.
 *   A collection's first `FOUNDING` videos go one by one, because a video is
 *   told of the people the ones before it established.
 * - Every finished part is kept as it is made, so a stop, a crash or a pause
 *   loses at most the calls in hand, and nothing kept is asked for again.
 * - A video that has an understanding is never watched again by itself. One
 *   whose understanding cannot be read waits for its drive, and a damaged one
 *   is made again only when the person asks.
 * - A person can pause it: the calls in hand are finished and kept, none is
 *   started, and it stays paused across restarts until they resume it. The
 *   videos of a folder they paused wait too.
 *
 * What it can spend is bounded by what goes wrong, not by a total: a cap on
 * each call, and at most `MAX_CALLS` paid calls for the same part of a video,
 * whether or not their answers could be used and kept, counted in the durable
 * ledger, after which that video is left for the person. Every call is
 * reserved in the ledger at its cap before it is made and settled after its
 * answer is kept; when the ledger or the video's parts folder cannot be written
 * no call is made. One process at a time works on a library
 * (`scene-run-lock.ts`).
 *
 * A failure holds what it belongs to, each wait twice the one before, from a
 * minute to an hour:
 * - Claude's is everyone's. A call it did not answer (one that cost nothing and
 *   was not refused, or whose cost is unknown) makes everything wait at once,
 *   and so do `FAILURES_IN_A_ROW` calls in a row that gave nothing, a refused
 *   video counted once. The ledger and the lock hold everything too.
 * - A video's own (its folder, its pictures, or Claude refusing its request)
 *   makes only that video wait, by its own count. It is tried again by itself
 *   for as long as it takes; from the `SHOWN_AFTER`th time it is also shown as
 *   needing attention, until it succeeds.
 * - Videos that never failed go first, then the one that failed longest ago.
 */
import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { nodeFs } from "@/lib/video/production/store/fs";
import type { MediaAnalysis } from "@/types/source-library";
import type { VideoStory } from "@/types/understanding";
import { CollectionStore } from "../../media/collections";
import type { MediaRecord, MediaRegistry } from "../../media/registry";
import { analyserKey, analysisDir } from "../analysers";
import { FAILURES_IN_A_ROW, MAX_CALLS } from "../scene-run";
import { SceneRunLock } from "../scene-run-lock";
import { isLedgerError, round, SceneSpendLedger } from "../scene-spend";
import { sentencesOf } from "../scenes";
import { readAnalysis } from "../snapshot";
import { AnswerRefused, jsonObject } from "./answer";
import { claudeUnderstandingCaller, type ContentBlock, type UnderstandingCaller, type UnderstandingOutcome, type UnderstandingRequest } from "./caller";
import { extractFrames, keepFrames } from "./frames";
import { knownPeople, storyFromAnswer, storyInput, STORY_SYSTEM_PROMPT } from "./story";
import { damagedUnderstanding, METHOD_VERSION, momentsFit, partsDir, readUnderstanding, STILLS, storedUnderstanding, UNDERSTANDING_EFFORT, UNDERSTANDING_FILE, UNDERSTANDING_MODEL, understandingIdentity, type UnderstandingOutput } from "./store";
import { FRAME_WIDTH, partEnd, partFromAnswer, partInput, peopleMet, WATCH_SYSTEM_PROMPT, type WatchedPart } from "./watch";

/** Videos worked on at once. */
export const LANES = 2;
/** A collection's first videos, watched one after another so that its people are known to the rest. */
export const FOUNDING = 3;
/** What one call may spend: several times what one costs (about US$0.40 for a part, US$0.60 for the whole). */
export const CALL_CAP_USD = 3;
/** The width a moment's still is kept at. */
const STILL_WIDTH = 640;
const RECHECK_MS = 10 * 60_000;
/** A video is shown as needing attention from this many failures of its own. */
const SHOWN_AFTER = 3;
const defaultBackoff = (pauses: number) => Math.min(60, 2 ** (pauses - 1)) * 60_000;

export type UnderstandingState = "waiting" | "pending" | "running" | "understood" | "attention";

export interface MediaUnderstandingState {
  state: UnderstandingState;
  moments?: number;
  /** How much of a video under way has been watched, from 0 to 1. */
  watched?: number;
  /** Why it needs attention. */
  message?: string;
  /** It is shown as needing attention and is still tried by itself. */
  retrying?: true;
}

export interface UnderstandingOptions {
  caller?: UnderstandingCaller;
  /** Writes the frames at some times of a preview copy; a stand-in in tests that have no video. */
  frames?: typeof extractFrames;
  now?: () => string;
  log?: (event: string, fields: Record<string, unknown>) => void;
  enabled?: boolean;
  /** The media whose folder the person paused. */
  held?: () => Promise<ReadonlySet<string>>;
  backoff?: (pauses: number) => number;
  lanes?: number;
  /** How long until it looks again when nothing else says when. */
  recheckMs?: number;
}

/** Whether videos are understood by themselves on this server: always, unless `CREATORBRIO_UNDERSTANDING=off`, as for tests and development over real footage. */
export const understandingEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.CREATORBRIO_UNDERSTANDING !== "off";

const CLAUDE_AWAY = "Claude did not answer; check that Claude Code is signed in and has usage left";
const UNUSABLE = "the last answers Claude was asked for could not be used";
const REFUSING = "Claude refused the last requests; check that Claude Code is signed in and has usage left";
const LEDGER_AWAY = "the record of what this costs cannot be read or written, so no call is made until it can";
const LOCKED_OUT = "another CreatorBrio is working on this library, or stopped and left its lock behind";
const NO_FOLDER = "its index folder cannot be read or written; check its drive and free space";
const NO_PICTURES = "its pictures could not be made; check that FFmpeg works; its preview copy may be damaged";
const REFUSED = "Claude refused its pictures or words";
const USED_UP = `Claude was asked ${MAX_CALLS} times about the same part and no answer could be used or kept`;
const NO_PREVIEW = "its preview copy is missing";
const DAMAGED = "its stored moments and story are damaged; Try now makes them again";

const CALL_TROUBLE = { away: CLAUDE_AWAY, refused: REFUSING, unusable: UNUSABLE };

/** A call gave nothing that can be used: Claude did not answer, refused this very request, or what it answered cannot be used. */
class CallFailed extends Error {
  constructor(readonly kind: keyof typeof CALL_TROUBLE) {
    super(CALL_TROUBLE[kind]);
  }
}
/** This video goes no further until the person asks for it again; the message says why. */
class NeedsPerson extends Error {}
class Stopped extends Error {}
/** A video's pictures could not be made although its preview copy can be read. */
class PicturesFailed extends Error {}

/** One thing asked of the model: what it is about and where its answer goes, what it is shown, and how the answer is read and kept. */
interface Asked<T, K> {
  version: string;
  what: string;
  dir: string;
  request: () => Promise<UnderstandingRequest>;
  read: (answer: Record<string, unknown>) => T;
  keep: (made: T, costUsd: number) => Promise<K>;
}

/** A finished part as its file holds it. */
interface KeptPart extends WatchedPart {
  from: number;
  costUsd: number;
}

export class Understandings {
  readonly enabled: boolean;
  private readonly ledger: SceneSpendLedger;
  private readonly lock: SceneRunLock;
  private readonly caller: UnderstandingCaller;
  private readonly frames: typeof extractFrames;
  private readonly now: () => string;
  private readonly log: (event: string, fields: Record<string, unknown>) => void;
  private readonly held: () => Promise<ReadonlySet<string>>;
  private readonly backoff: (pauses: number) => number;
  private readonly lanes: number;
  private readonly recheckMs: number;
  /** When it was last looked at which video could go on. */
  private lookedAt = 0;
  private readonly pauseFile: string;

  private readonly media = new Map<string, MediaUnderstandingState>();
  private readonly changed = new Set<string>();
  /** The videos that failed, the one that failed longest ago first: how often each failed by its own trouble, until when it waits for that, and why. */
  private readonly failures = new Map<string, { times: number; until: number; message?: string }>();
  private readonly retriedAt = new Map<string, string>();
  /** The videos the person asked for again, whose damaged understanding may be made anew. */
  private readonly remake = new Set<string>();
  private surveyed = false;
  /** The calls in a row that gave nothing: each unusable answer, and the first refusal of each video. */
  private readonly streak = new Set<CallFailed>();
  private pauses = 0;
  private wait: { message: string; until: number } | null = null;
  private working: Promise<void> | null = null;
  private again = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly controller = new AbortController();

  constructor(
    private readonly registry: MediaRegistry,
    options: UnderstandingOptions = {}
  ) {
    this.ledger = new SceneSpendLedger(registry, "understanding");
    this.lock = new SceneRunLock(path.dirname(this.ledger.file));
    this.pauseFile = path.join(/*turbopackIgnore: true*/ path.dirname(this.ledger.file), "paused");
    this.enabled = options.enabled ?? understandingEnabled();
    this.caller = options.caller ?? claudeUnderstandingCaller();
    this.frames = options.frames ?? extractFrames;
    this.now = options.now ?? (() => new Date().toISOString());
    this.log = options.log ?? ((event, fields) => console.info(`[video library] ${event}`, fields));
    this.held = options.held ?? (async () => new Set());
    this.backoff = options.backoff ?? defaultBackoff;
    this.lanes = options.lanes ?? LANES;
    this.recheckMs = options.recheckMs ?? RECHECK_MS;
  }

  spentUsd(): Promise<number> {
    return this.ledger.spentUsd();
  }

  get ready(): boolean {
    return this.surveyed;
  }

  of(mediaId: string): MediaUnderstandingState {
    const known = this.media.get(mediaId) ?? { state: "waiting" };
    const failed = this.failures.get(mediaId);
    // Only how it is shown, and only while it waits for that reason: it is still pending, and is tried again at its own pace.
    if (known.state !== "pending" || !failed || failed.times < SHOWN_AFTER || Date.now() >= failed.until) return known;
    return { state: "attention", message: failed.message, retrying: true };
  }

  /** Why no call is made for now; null when nothing is in the way. */
  trouble(): { message: string; nextAttemptAt: string } | null {
    return this.waits() ? { message: this.wait!.message, nextAttemptAt: new Date(this.wait!.until).toISOString() } : null;
  }

  /** Paused unless the mark is known to be missing: one that cannot be read is no resume. */
  paused(): Promise<boolean> {
    return readFile(this.pauseFile).then(() => true, (error: NodeJS.ErrnoException) => error.code !== "ENOENT");
  }

  /** The person pauses it: the calls in hand are finished and kept, and none is started, whatever restarts, until they resume. */
  async pause(): Promise<void> {
    await mkdir(path.dirname(this.pauseFile), { recursive: true });
    await writeFile(this.pauseFile, `${this.now()}\n`);
  }

  async resume(): Promise<void> {
    await rm(this.pauseFile, { force: true });
    this.startOver();
    this.wake();
  }

  /** Looks for videos to work on, now or once what is under way is done. `changedId` names one whose analyses changed. */
  wake(changedId?: string): void {
    if (this.controller.signal.aborted) return;
    if (changedId) this.changed.add(changedId);
    this.again = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.working ??= this.work().finally(() => {
      this.working = null;
      if (this.again) this.wake();
      else this.checkLater();
    });
  }

  /** The person asks for these again: their tries start over, and nothing waits any longer. */
  retry(mediaIds: readonly string[]): void {
    for (const mediaId of mediaIds) {
      if (this.of(mediaId).state !== "attention") continue;
      this.retriedAt.set(mediaId, this.now());
      this.remake.add(mediaId);
      this.failures.delete(mediaId);
      this.changed.add(mediaId);
    }
    this.startOver();
    this.wake();
  }

  async idle(): Promise<void> {
    while (this.working) await this.working;
  }

  stop(): void {
    this.controller.abort();
    if (this.timer) clearTimeout(this.timer);
  }

  private get stopped(): boolean {
    return this.controller.signal.aborted;
  }

  private checkLater(): void {
    if (this.stopped) return;
    const left = !this.surveyed || [...this.media.values()].some((m) => m.state === "waiting" || (m.state === "pending" && this.enabled));
    if (!left) return;
    const now = Date.now();
    // The wait for everything; else a while, or until a video's own wait is over if that is sooner. A wait counts when it still
    // ran at the last look, also if it has ended since. One that was over by then is no reason to look again at once: what did
    // not go on then, being paused say, would be looked at for ever.
    const own = [...this.failures.values()].filter((f) => f.until > this.lookedAt).map((f) => f.until - now);
    const wait = this.wait && this.wait.until > this.lookedAt ? this.wait.until - now : Math.min(this.recheckMs, ...own);
    this.timer = setTimeout(() => this.wake(), Math.max(0, wait));
    this.timer.unref?.();
  }

  /** The person lets it go on: nothing waits, for everything or for one video. */
  private startOver(): void {
    this.streak.clear();
    this.pauses = 0;
    this.wait = null;
    for (const failed of this.failures.values()) failed.until = 0;
  }

  private hold(message: string): void {
    // Two lanes that meet the same trouble are one wait.
    const waitMs = this.backoff(this.waits() ? this.pauses : ++this.pauses);
    this.wait = { message, until: Date.now() + waitMs };
    this.streak.clear();
    this.log("understanding_waiting", { pauses: this.pauses, waitMs });
  }

  private waits(): boolean {
    return this.wait !== null && Date.now() < this.wait.until;
  }

  private async work(): Promise<void> {
    while (this.again && !this.stopped) {
      this.again = false;
      try {
        const collections = await this.survey();
        if (this.enabled) await this.workThrough(collections);
      } catch (error) {
        if (isLedgerError(error)) this.hold(LEDGER_AWAY);
        this.log("understanding_error", { error: (error as Error)?.name ?? "Error" });
      }
    }
  }

  /** Reads what each collected video has; one already known is not asked again. */
  private async survey(): Promise<string[][]> {
    const collections = (await new CollectionStore(this.registry).list()).map((c) => c.mediaIds);
    for (const mediaId of collections.flat()) {
      if (this.stopped) return collections;
      const known = this.media.get(mediaId);
      // A video in hand is its lane's to say: a change to it keeps its mark and is looked at once that lane ends.
      if (known && (known.state === "running" || (known.state !== "waiting" && !this.changed.has(mediaId)))) continue;
      this.changed.delete(mediaId);
      const record = await this.registry.get(mediaId);
      const analysis = record && (await readAnalysis(this.registry, mediaId).catch(() => null));
      const understood = analysis && (await readUnderstanding(this.registry, record, analysis));
      this.media.set(mediaId, !analysis ? { state: "waiting" } : understood ? { state: "understood", moments: understood.moments.length } : { state: "pending" });
    }
    this.surveyed = true;
    return collections;
  }

  /**
   * The next video a lane may take, or null: those that never failed in
   * collection order, then the one that failed longest ago, none while its own
   * wait runs; one at a time until a collection's first few are done.
   */
  private next(collections: readonly string[][], held: ReadonlySet<string>): string | null {
    const again = new Set<string>();
    for (const mediaIds of collections) {
      const done = mediaIds.filter((id) => this.of(id).state === "understood").length;
      if (done < FOUNDING && mediaIds.some((id) => this.of(id).state === "running")) continue;
      for (const id of mediaIds) {
        const failed = this.failures.get(id);
        if (this.media.get(id)?.state !== "pending" || held.has(id) || (failed && Date.now() < failed.until)) continue;
        if (!failed) return id;
        again.add(id);
      }
    }
    return [...this.failures.keys()].find((id) => again.has(id)) ?? null;
  }

  private async workThrough(collections: readonly string[][]): Promise<void> {
    if (![...this.media.values()].some((m) => m.state === "pending")) {
      this.wait = null;
      return;
    }
    this.lookedAt = Date.now();
    if (this.waits() || (await this.paused())) return;
    const lock = await this.lock.acquire().catch((error: unknown) => {
      // Its folder is the ledger's: where neither can be written, no call may be made.
      this.log("understanding_lock_error", { error: (error as Error)?.name ?? "Error" });
      return this.hold(LEDGER_AWAY);
    });
    if (!lock) return;
    if (lock === "held") {
      this.wait = { message: LOCKED_OUT, until: Date.now() + this.recheckMs };
      return this.log("understanding_lock_held", {});
    }
    this.wait = null;
    const running = new Set<Promise<void>>();
    try {
      for (const left of await this.ledger.recoverUnsettled(this.now())) this.log("understanding_call_unsettled", { mediaId: left.mediaId, costUsd: left.costUsd });
      let fault: unknown = null;
      while (!this.stopped && !fault) {
        this.lookedAt = Date.now();
        // A video just indexed is counted before the next one is chosen; the lanes under way go on.
        if (this.again) {
          this.again = false;
          collections = await this.survey();
        }
        const free = running.size < this.lanes && !this.waits() && !(await this.paused());
        const mediaId = free ? this.next(collections, await this.held()) : null;
        if (mediaId) {
          this.media.set(mediaId, { state: "running", watched: 0 });
          const lane = this.understand(mediaId, collections.find((c) => c.includes(mediaId)) ?? [])
            .catch((error: unknown) => {
              fault = error;
              if (this.of(mediaId).state === "running") this.media.set(mediaId, { state: "pending" });
            })
            .finally(() => {
              running.delete(lane);
              if (this.changed.has(mediaId)) this.again = true;
            });
          running.add(lane);
        } else if (running.size > 0) {
          // A lane left free by a wait is looked at again when a while has passed, not only when the other ends.
          let look: NodeJS.Timeout | undefined;
          await Promise.race([...running, new Promise((done) => (look = setTimeout(done, this.recheckMs)))]);
          clearTimeout(look);
        } else break;
      }
      await Promise.all(running);
      if (fault) throw fault;
    } finally {
      // Whatever ended the loop, no call is under way once another server can take the lock.
      await Promise.allSettled(running);
      await this.lock.release().catch((error: unknown) => this.log("understanding_lock_error", { error: (error as Error)?.name ?? "Error" }));
    }
  }

  /** Works on one video until it is understood or cannot go on; throws only the ledger's errors. */
  private async understand(mediaId: string, collection: readonly string[]): Promise<void> {
    try {
      const moments = await this.make(mediaId, collection);
      this.failures.delete(mediaId);
      this.remake.delete(mediaId);
      this.media.set(mediaId, moments === null ? { state: "waiting" } : { state: "understood", moments });
    } catch (error) {
      if (isLedgerError(error)) throw error;
      if (error instanceof Stopped || this.stopped) return void this.media.set(mediaId, { state: "pending" });
      if (error instanceof NeedsPerson) return void this.media.set(mediaId, { state: "attention", message: error.message });
      this.media.set(mediaId, { state: "pending" });
      this.failed(mediaId, error);
    }
  }

  /** A video that failed goes to the back; whose trouble it was says what waits. */
  private failed(mediaId: string, error: unknown): void {
    const call = error instanceof CallFailed ? error : null;
    const failed = this.failures.get(mediaId) ?? { times: 0, until: 0 };
    this.failures.delete(mediaId);
    this.failures.set(mediaId, failed);
    this.log("understanding_media_failed", { mediaId, error: (error as Error)?.name ?? "Error", call: call?.kind });
    // The video's own trouble: it waits alone.
    if (!call || call.kind === "refused") {
      failed.message = call ? REFUSED : error instanceof PicturesFailed ? NO_PICTURES : NO_FOLDER;
      failed.until = Date.now() + this.backoff(++failed.times);
    }
    if (!call) return;
    // Claude's is everyone's: at once when it did not answer, else after several calls in a row gave nothing.
    // A video refused again says nothing new about the rest.
    if (call.kind === "unusable" || (call.kind === "refused" && failed.times === 1)) this.streak.add(call);
    if (call.kind === "away" || this.streak.size >= FAILURES_IN_A_ROW) this.hold(call.message);
  }

  /** Goes no further with a video in hand on a shutdown, a pause, its folder held or a wait after failures. */
  private async goOn(mediaId: string): Promise<void> {
    if ((await this.paused()) || (await this.held()).has(mediaId) || this.stopped || this.waits()) throw new Stopped();
  }

  /** Watches what is left of a video, tells it as a whole and publishes; the number of moments, or null when its analyses are not there. */
  private async make(mediaId: string, collection: readonly string[]): Promise<number | null> {
    const record = await this.registry.get(mediaId);
    const analysis = record && (await readAnalysis(this.registry, mediaId));
    if (!record || !analysis) return null;
    const already = await readUnderstanding(this.registry, record, analysis);
    if (already) return already.moments.length;
    const { shots } = analysis;
    const by = understandingIdentity(analysis.analysers);
    const kept = partsDir(this.registry, record, by);
    // One that is there was paid for: what cannot be read is thrown and waited for, what is damaged waits for the person.
    const damaged = await damagedUnderstanding(this.registry, record);
    const told = await readTold(kept, analysis);
    if ((damaged || told === "damaged") && !this.remake.has(mediaId)) throw new NeedsPerson(DAMAGED);
    // Without its preview copy there is nothing to watch, which is this video's trouble alone; a folder that cannot be listed is thrown.
    if (!(await readdir(this.registry.filesDir(record))).includes("proxy.mp4")) throw new NeedsPerson(NO_PREVIEW);
    await mkdir(kept, { recursive: true });
    const parts = await readParts(kept, shots.length);
    if (told && told !== "damaged") return this.publish(record, analysis, told, kept);
    const known = knownPeople(await this.storiesOf(collection.filter((id) => id !== mediaId)));
    const sentences = sentencesOf(analysis.transcript);
    const scratch = await mkdtemp(path.join(tmpdir(), "creatorbrio-frames-"));
    try {
      while ((parts.at(-1)?.next ?? 0) < shots.length) {
        const from = parts.at(-1)?.next ?? 0;
        this.media.set(mediaId, { state: "running", watched: from / shots.length });
        const end = partEnd(shots, from);
        const met = peopleMet(parts);
        const names = new Set(met.map((p) => p.who));
        const people = [...known.filter((p) => !names.has(p.who)), ...met];
        const before = parts.flatMap((p) => p.moments).slice(-3).map((m) => m.seen);
        const part = await this.ask(record, {
          version: by.version,
          what: `part-${from}`,
          dir: kept,
          request: async () => ({ system: WATCH_SYSTEM_PROMPT, content: await this.pictured(record, partInput(shots, from, end, sentences, people, before), scratch, shots[from].startUs), capUsd: CALL_CAP_USD }),
          read: (answer) => partFromAnswer(answer, shots, from, end),
          keep: async (made, costUsd) => {
            const part: KeptPart = { ...made, from, costUsd };
            await writeWhole(path.join(/*turbopackIgnore: true*/ kept, `part-${from}.json`), part);
            return part;
          },
        });
        parts.push(part);
      }
      this.media.set(mediaId, { state: "running", watched: 1 });
      const watched = parts.flatMap((p) => p.moments);
      const { output, corrected } = await this.ask(record, {
        version: by.version,
        what: "whole",
        dir: kept,
        request: async () => ({ system: STORY_SYSTEM_PROMPT, content: [{ type: "text", text: storyInput(shots, watched, peopleMet(parts), known, sentences) }], capUsd: CALL_CAP_USD }),
        read: (answer) => storyFromAnswer(answer, shots, watched),
        // Kept before its stills are made too, so a drive that fails then costs no second call: it is the parts folder that is published.
        keep: async (made, costUsd) => {
          const output: UnderstandingOutput = {
            method: METHOD_VERSION,
            model: UNDERSTANDING_MODEL,
            effort: UNDERSTANDING_EFFORT,
            inputs: { transcript: analysis.analysers.transcript, shots: analysis.analysers.shots },
            writtenAt: this.now(),
            costUsd: round(parts.reduce((sum, p) => sum + p.costUsd, costUsd)),
            told: known.map((p) => p.who),
            moments: made.moments,
            story: made.story,
          };
          await writeWhole(path.join(/*turbopackIgnore: true*/ kept, UNDERSTANDING_FILE), output);
          return { output, corrected: made.corrected };
        },
      });
      await this.publish(record, analysis, output, kept);
      this.streak.clear();
      this.pauses = 0;
      this.log("understanding_made", { mediaId, moments: output.moments.length, parts: parts.length, corrected, costUsd: output.costUsd });
      return output.moments.length;
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** The stories other videos of the collection have, for the people they establish. */
  private async storiesOf(mediaIds: readonly string[]): Promise<VideoStory[]> {
    const stories: VideoStory[] = [];
    for (const id of mediaIds) {
      if (this.of(id).state !== "understood") continue;
      const record = await this.registry.get(id);
      const analysis = record && (await readAnalysis(this.registry, id).catch(() => null));
      const understood = analysis && (await readUnderstanding(this.registry, record, analysis));
      if (understood) stories.push(understood.story);
    }
    return stories;
  }

  /**
   * Frames of a video's preview copy. When they cannot be made although the copy can be read, that is this video's
   * own trouble (`PicturesFailed`); a copy that cannot be read throws its own error, and is waited for as its drive is.
   */
  private async framesOf(record: MediaRecord, timesUs: readonly number[], width: number, dir: string, sinceUs: number): Promise<string[]> {
    const preview = this.registry.derivedPath(record, "proxy.mp4");
    try {
      return await this.frames(preview, timesUs, width, dir, this.controller.signal, sinceUs);
    } catch {
      if (this.stopped) throw new Stopped();
      const copy = await open(preview);
      try {
        await copy.read(Buffer.alloc(1));
      } finally {
        await copy.close();
      }
      throw new PicturesFailed();
    }
  }

  /** A part's input with its frames read from the preview copy, from where its first shot starts. */
  private async pictured(record: MediaRecord, items: ReturnType<typeof partInput>, scratch: string, sinceUs: number): Promise<ContentBlock[]> {
    const times = items.flatMap((i) => ("frameUs" in i ? [i.frameUs] : []));
    const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ scratch, "part-"));
    const files = await this.framesOf(record, times, FRAME_WIDTH, dir, sinceUs);
    const content: ContentBlock[] = [];
    let next = 0;
    for (const item of items) {
      if ("text" in item) content.push({ type: "text", text: item.text });
      else content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: (await readFile(files[next++])).toString("base64") } });
    }
    await rm(dir, { recursive: true, force: true });
    return content;
  }

  /**
   * One answer, read and kept: reserved before it is asked for and settled after, whatever comes of it. It is kept
   * before the call is settled, so a ledger that fails then does not throw away what was paid for.
   */
  private async ask<T, K>(record: MediaRecord, { version, what, dir, request, read, keep }: Asked<T, K>): Promise<K> {
    const analyser = `${version}#${what}`;
    const since = this.retriedAt.get(record.mediaId) ?? "";
    // Every call that may have been charged counts, whether or not its answer could be used and kept.
    const paid = (await this.ledger.entries()).filter((e) => e.mediaId === record.mediaId && e.analyser === analyser && e.costUsd > 0 && e.at >= since && e.outcome !== "stopped");
    if (paid.length >= MAX_CALLS) throw new NeedsPerson(USED_UP);
    await this.goOn(record.mediaId);
    // Everything that can fail for want of a file fails before anything is reserved, the keeping of the answer too,
    // which is tried before the pictures are made as well: they take minutes of work.
    await probe(dir);
    const input = await request();
    await probe(dir);
    await this.goOn(record.mediaId);
    const reservation = await this.ledger.reserve({ at: this.now(), collectionId: record.collection?.id ?? "", mediaId: record.mediaId, analyser, capUsd: input.capUsd });
    let outcome: UnderstandingOutcome;
    try {
      outcome = await this.caller(input, this.controller.signal);
    } catch {
      outcome = { status: "uncertain", costUsd: null, message: "the model call ended unexpectedly" };
    }
    const costUsd = outcome.costUsd === null ? null : round(outcome.costUsd);
    let answer: T | null = null;
    if (outcome.status === "succeeded") {
      try {
        answer = read(jsonObject(String(outcome.output)));
      } catch (error) {
        // Whatever is wrong with an answer, it was paid for and is settled below.
        this.log("understanding_answer_refused", { mediaId: record.mediaId, what, reason: error instanceof AnswerRefused ? error.message : "internal_error" });
      }
    }
    const keeping = answer === null ? null : keep(answer, costUsd ?? input.capUsd);
    // A keeping that failed is told below, once its call is settled.
    await keeping?.catch(() => undefined);
    await this.ledger.settle(reservation, this.now(), outcome.status === "cancelled" ? "stopped" : keeping ? "summarised" : outcome.status === "uncertain" ? "uncertain" : "failed", costUsd);
    if (outcome.status === "cancelled") throw new Stopped();
    if (!keeping) throw new CallFailed(outcome.status === "failed" && outcome.refused ? "refused" : outcome.status === "uncertain" || costUsd === 0 ? "away" : "unusable");
    this.streak.clear();
    return keeping;
  }

  /** Adds a still of each moment, then moves the whole folder into place; the number of moments. */
  private async publish(record: MediaRecord, analysis: MediaAnalysis, output: UnderstandingOutput, kept: string): Promise<number> {
    const scratch = await mkdtemp(path.join(tmpdir(), "creatorbrio-stills-"));
    try {
      const files = await this.framesOf(record, output.moments.map((m) => m.still.atUs), STILL_WIDTH, scratch, output.moments[0].startUs);
      await keepFrames(files, output.moments.map((m) => `${m.id}.jpg`), path.join(/*turbopackIgnore: true*/ kept, STILLS));
      const target = analysisDir(this.registry, record, analyserKey(understandingIdentity(analysis.analysers)));
      await rm(target, { recursive: true, force: true });
      await rename(kept, target);
      return output.moments.length;
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** A whole understanding kept beside its parts, whose stills could not be made or moved when it was; null when there is none for these shots. */
async function readTold(dir: string, analysis: MediaAnalysis): Promise<UnderstandingOutput | "damaged" | null> {
  const output = await storedUnderstanding(path.join(/*turbopackIgnore: true*/ dir, UNDERSTANDING_FILE));
  return output === "damaged" || (output && momentsFit(output.moments, analysis.shots)) ? output : null;
}

/** The parts already watched, in order, as far as they follow one another. */
async function readParts(dir: string, shots: number): Promise<KeptPart[]> {
  const files = new Map<number, string>();
  // A part that cannot be read is thrown and waited for; only a damaged one is asked for again.
  const parsed = (raw: string): KeptPart | null => {
    try {
      return JSON.parse(raw) as KeptPart;
    } catch {
      return null;
    }
  };
  for (const name of await readdir(dir)) {
    const from = /^part-(\d+)\.json$/.exec(name)?.[1];
    if (from !== undefined) files.set(Number(from), name);
  }
  const parts: KeptPart[] = [];
  for (let at = 0; at < shots; ) {
    const name = files.get(at);
    const part = name ? parsed(await readFile(path.join(/*turbopackIgnore: true*/ dir, name), "utf-8")) : null;
    if (!part || part.from !== at || !(part.next > at) || part.next > shots || !Array.isArray(part.moments) || !Array.isArray(part.people)) break;
    parts.push(part);
    at = part.next;
  }
  return parts;
}

/** Writes a file and syncs it, in place of any by this name. */
async function writeSynced(file: string, data: string): Promise<void> {
  await rm(file, { force: true });
  await nodeFs.writeNewFileDurable(file, data);
}

/** Nothing is paid for that could not be kept: a file about the size of an answer is written, synced and removed. */
async function probe(dir: string): Promise<void> {
  const file = path.join(/*turbopackIgnore: true*/ dir, ".probe");
  await writeSynced(file, " ".repeat(64 * 1024));
  await rm(file);
}

/** Writes JSON so that a file by this name is always whole, also after the power goes. */
async function writeWhole(file: string, value: unknown): Promise<void> {
  await writeSynced(`${file}.tmp`, `${JSON.stringify(value)}\n`);
  await rename(`${file}.tmp`, file);
  // A drive that cannot sync a folder still has the file.
  await nodeFs.syncDir(path.dirname(file)).catch(() => undefined);
}
