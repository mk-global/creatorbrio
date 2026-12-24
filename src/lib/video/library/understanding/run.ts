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
 * - A video that has an understanding is never watched again by itself.
 * - A person can pause it: the calls in hand are finished and kept, none is
 *   started, and it stays paused across restarts until they resume it. The
 *   videos of a folder they paused wait too.
 *
 * What it can spend is bounded by what goes wrong, not by a total: a cap on
 * each call; at most `MAX_CALLS` paid calls for the same part of a video,
 * counted in the durable ledger, after which that video is left for the
 * person; and after a call that cost nothing (Claude signed out, out of usage
 * or offline), or `FAILURES_IN_A_ROW` paid ones that gave nothing, no call at
 * all for a while, each wait twice the one before, from a minute to an hour.
 * Every call is reserved in the ledger at its cap before it is made and
 * settled after; when that cannot be written no call is made. One process at
 * a time works on a library (`scene-run-lock.ts`).
 */
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { MediaAnalysis } from "@/types/source-library";
import type { VideoStory } from "@/types/understanding";
import { CollectionStore } from "../../media/collections";
import type { MediaRecord, MediaRegistry } from "../../media/registry";
import { analyserKey, analysisDir } from "../analysers";
import { FAILURES_IN_A_ROW, MAX_CALLS, type CallOutcome } from "../scene-run";
import { SceneRunLock } from "../scene-run-lock";
import { isLedgerError, round, SceneSpendLedger } from "../scene-spend";
import { sentencesOf } from "../scenes";
import { readAnalysis } from "../snapshot";
import { AnswerRefused, jsonObject } from "./answer";
import { claudeUnderstandingCaller, type ContentBlock, type UnderstandingCaller, type UnderstandingRequest } from "./caller";
import { extractFrames, keepFrames } from "./frames";
import { knownPeople, storyFromAnswer, storyInput, STORY_SYSTEM_PROMPT } from "./story";
import { METHOD_VERSION, momentsFit, partsDir, readUnderstanding, STILLS, UNDERSTANDING_EFFORT, UNDERSTANDING_FILE, UNDERSTANDING_MODEL, understandingIdentity, type UnderstandingOutput } from "./store";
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
const defaultBackoff = (pauses: number) => Math.min(60, 2 ** (pauses - 1)) * 60_000;

export type UnderstandingState = "waiting" | "pending" | "running" | "understood" | "attention";

export interface MediaUnderstandingState {
  state: UnderstandingState;
  moments?: number;
  /** How much of a video under way has been watched, from 0 to 1. */
  watched?: number;
  /** Why it needs attention. */
  message?: string;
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
}

/** Whether videos are understood by themselves on this server: always, unless `CREATORBRIO_UNDERSTANDING=off`, as for tests and development over real footage. */
export const understandingEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.CREATORBRIO_UNDERSTANDING !== "off";

const CLAUDE_AWAY = "Claude did not answer; check that Claude Code is signed in and has usage left";
const UNUSABLE = "the last answers Claude was asked for could not be used";
const LEDGER_AWAY = "the record of what this costs cannot be read or written, so no call is made until it can";
const LOCKED_OUT = "another CreatorBrio is working on this library, or stopped and left its lock behind";
const FOLDER_AWAY = "a video's index folder cannot be read or written; check its drive and free space";

/** A call gave nothing that can be used. `free` when it cost nothing, which is never held against the video. */
class CallFailed extends Error {
  constructor(readonly free: boolean) {
    super(free ? CLAUDE_AWAY : UNUSABLE);
  }
}
class TriesUsed extends Error {}
class Stopped extends Error {}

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
  private readonly pauseFile: string;

  private readonly media = new Map<string, MediaUnderstandingState>();
  private readonly changed = new Set<string>();
  private readonly failures = new Map<string, number>();
  private readonly retriedAt = new Map<string, string>();
  private surveyed = false;
  private streak = 0;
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
  }

  spentUsd(): Promise<number> {
    return this.ledger.spentUsd();
  }

  get ready(): boolean {
    return this.surveyed;
  }

  of(mediaId: string): MediaUnderstandingState {
    return this.media.get(mediaId) ?? { state: "waiting" };
  }

  /** Why no call is made for now; null when nothing is in the way. */
  trouble(): { message: string; nextAttemptAt: string } | null {
    return this.wait && { message: this.wait.message, nextAttemptAt: new Date(this.wait.until).toISOString() };
  }

  paused(): Promise<boolean> {
    return readFile(this.pauseFile).then(() => true, () => false);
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
      if (this.media.get(mediaId)?.state !== "attention") continue;
      this.retriedAt.set(mediaId, this.now());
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
    this.timer = setTimeout(() => this.wake(), this.wait ? Math.max(0, Math.min(this.wait.until - Date.now(), 60 * 60_000)) : RECHECK_MS);
    this.timer.unref?.();
  }

  private startOver(): void {
    this.streak = 0;
    this.pauses = 0;
    this.wait = null;
  }

  private hold(message: string): void {
    const waitMs = this.backoff(++this.pauses);
    this.wait = { message, until: Date.now() + waitMs };
    this.streak = 0;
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
      if (known && known.state !== "waiting" && !this.changed.has(mediaId)) continue;
      this.changed.delete(mediaId);
      const record = await this.registry.get(mediaId);
      const analysis = record && (await readAnalysis(this.registry, mediaId).catch(() => null));
      const understood = analysis && (await readUnderstanding(this.registry, record, analysis));
      this.media.set(mediaId, !analysis ? { state: "waiting" } : understood ? { state: "understood", moments: understood.moments.length } : { state: "pending" });
    }
    this.surveyed = true;
    return collections;
  }

  /** The next video a lane may take, or null: in collection order, those that failed last; one at a time until a collection's first few are done. */
  private next(collections: readonly string[][], held: ReadonlySet<string>): string | null {
    let retry: string | null = null;
    for (const mediaIds of collections) {
      const done = mediaIds.filter((id) => this.of(id).state === "understood").length;
      if (done < FOUNDING && mediaIds.some((id) => this.of(id).state === "running")) continue;
      for (const id of mediaIds) {
        if (this.of(id).state !== "pending" || held.has(id)) continue;
        if (!this.failures.has(id)) return id;
        retry ??= id;
      }
    }
    return retry;
  }

  private async workThrough(collections: readonly string[][]): Promise<void> {
    if (![...this.media.values()].some((m) => m.state === "pending")) {
      this.wait = null;
      return;
    }
    if (this.waits() || (await this.paused())) return;
    if ((await this.lock.acquire()) === "held") {
      this.wait = { message: LOCKED_OUT, until: Date.now() + RECHECK_MS };
      return this.log("understanding_lock_held", {});
    }
    this.wait = null;
    try {
      for (const left of await this.ledger.recoverUnsettled(this.now())) this.log("understanding_call_unsettled", { mediaId: left.mediaId, costUsd: left.costUsd });
      const running = new Set<Promise<void>>();
      let fault: unknown = null;
      while (!this.stopped && !fault) {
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
            .finally(() => running.delete(lane));
          running.add(lane);
        } else if (running.size > 0) await Promise.race(running);
        else break;
      }
      await Promise.all(running);
      if (fault) throw fault;
    } finally {
      await this.lock.release().catch((error: unknown) => this.log("understanding_lock_error", { error: (error as Error)?.name ?? "Error" }));
    }
  }

  /** Works on one video until it is understood or cannot go on; throws only the ledger's errors. */
  private async understand(mediaId: string, collection: readonly string[]): Promise<void> {
    try {
      const moments = await this.make(mediaId, collection);
      this.failures.delete(mediaId);
      this.media.set(mediaId, moments === null ? { state: "waiting" } : { state: "understood", moments });
    } catch (error) {
      if (isLedgerError(error)) throw error;
      if (error instanceof Stopped || this.stopped) return void this.media.set(mediaId, { state: "pending" });
      if (error instanceof TriesUsed) return void this.media.set(mediaId, { state: "attention", message: `Claude was asked ${MAX_CALLS} times about the same part and gave no answer that could be used` });
      this.failures.set(mediaId, (this.failures.get(mediaId) ?? 0) + 1);
      this.media.set(mediaId, { state: "pending" });
      this.log("understanding_media_failed", { mediaId, error: (error as Error)?.name ?? "Error", free: error instanceof CallFailed && error.free });
      if (!(error instanceof CallFailed)) this.hold(FOLDER_AWAY);
      else if (error.free || ++this.streak >= FAILURES_IN_A_ROW) this.hold(error.message);
    }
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
    await mkdir(kept, { recursive: true });
    const parts = await readParts(kept, shots.length);
    const told = await readTold(kept, analysis);
    if (told) return this.publish(record, analysis, told, kept);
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
        const { made, costUsd } = await this.ask(record, by.version, `part-${from}`, async () => ({ system: WATCH_SYSTEM_PROMPT, content: await this.pictured(record, partInput(shots, from, end, sentences, people, before), scratch), capUsd: CALL_CAP_USD }), (answer) =>
          partFromAnswer(answer, shots, from, end)
        );
        const part: KeptPart = { ...made, from, costUsd };
        await writeWhole(path.join(/*turbopackIgnore: true*/ kept, `part-${from}.json`), part);
        parts.push(part);
        // The next part waits for the person when they paused it meanwhile.
        if (await this.paused()) throw new Stopped();
      }
      this.media.set(mediaId, { state: "running", watched: 1 });
      const watched = parts.flatMap((p) => p.moments);
      const { made, costUsd } = await this.ask(
        record,
        by.version,
        "whole",
        async () => ({ system: STORY_SYSTEM_PROMPT, content: [{ type: "text", text: storyInput(shots, watched, peopleMet(parts), known, sentences) }], capUsd: CALL_CAP_USD }),
        (answer) => storyFromAnswer(answer, shots, watched)
      );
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
      // The story is kept before its stills are made, so a drive that fails now costs no second call: it is the parts folder that is published.
      await writeWhole(path.join(/*turbopackIgnore: true*/ kept, UNDERSTANDING_FILE), output);
      await this.publish(record, analysis, output, kept);
      this.streak = 0;
      this.pauses = 0;
      this.log("understanding_made", { mediaId, moments: output.moments.length, parts: parts.length, corrected: made.corrected, costUsd: output.costUsd });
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

  /** A part's input with its frames read from the preview copy. */
  private async pictured(record: MediaRecord, items: ReturnType<typeof partInput>, scratch: string): Promise<ContentBlock[]> {
    const times = items.flatMap((i) => ("frameUs" in i ? [i.frameUs] : []));
    const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ scratch, "part-"));
    const files = await this.frames(this.registry.derivedPath(record, "proxy.mp4"), times, FRAME_WIDTH, dir, this.controller.signal);
    const content: ContentBlock[] = [];
    let next = 0;
    for (const item of items) {
      if ("text" in item) content.push({ type: "text", text: item.text });
      else content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: (await readFile(files[next++])).toString("base64") } });
    }
    await rm(dir, { recursive: true, force: true });
    return content;
  }

  /** One answer, read by `read`: reserved before it is asked for and settled after, whatever comes of it. */
  private async ask<T>(record: MediaRecord, version: string, what: string, request: () => Promise<UnderstandingRequest>, read: (answer: Record<string, unknown>) => T): Promise<{ made: T; costUsd: number }> {
    const analyser = `${version}#${what}`;
    const since = this.retriedAt.get(record.mediaId) ?? "";
    const paid = (await this.ledger.entries()).filter((e) => e.mediaId === record.mediaId && e.analyser === analyser && e.costUsd > 0 && e.at >= since && e.outcome !== "summarised" && e.outcome !== "stopped");
    if (paid.length >= MAX_CALLS) throw new TriesUsed();
    // Everything that can fail for want of a file fails before anything is reserved.
    const made = await request();
    if (this.stopped) throw new Stopped();
    const reservation = await this.ledger.reserve({ at: this.now(), collectionId: record.collection?.id ?? "", mediaId: record.mediaId, analyser, capUsd: made.capUsd });
    let outcome: CallOutcome;
    try {
      outcome = await this.caller(made, this.controller.signal);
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
    await this.ledger.settle(reservation, this.now(), outcome.status === "cancelled" ? "stopped" : answer !== null ? "summarised" : outcome.status === "uncertain" ? "uncertain" : "failed", costUsd);
    if (outcome.status === "cancelled") throw new Stopped();
    if (answer === null) throw new CallFailed(costUsd === 0);
    this.streak = 0;
    return { made: answer, costUsd: costUsd ?? made.capUsd };
  }

  /** Adds a still of each moment, then moves the whole folder into place; the number of moments. */
  private async publish(record: MediaRecord, analysis: MediaAnalysis, output: UnderstandingOutput, kept: string): Promise<number> {
    const scratch = await mkdtemp(path.join(tmpdir(), "creatorbrio-stills-"));
    try {
      const files = await this.frames(this.registry.derivedPath(record, "proxy.mp4"), output.moments.map((m) => m.still.atUs), STILL_WIDTH, scratch, this.controller.signal);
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

/** A whole understanding kept beside its parts, whose stills could not be made or moved when it was; null when there is none. */
async function readTold(dir: string, analysis: MediaAnalysis): Promise<UnderstandingOutput | null> {
  const output = await readFile(path.join(/*turbopackIgnore: true*/ dir, UNDERSTANDING_FILE), "utf-8").then((raw) => JSON.parse(raw) as UnderstandingOutput).catch(() => null);
  return output && momentsFit(output.moments, analysis.shots) ? output : null;
}

/** The parts already watched, in order, as far as they follow one another. */
async function readParts(dir: string, shots: number): Promise<KeptPart[]> {
  const files = new Map<number, string>();
  for (const name of await readdir(dir)) {
    const from = /^part-(\d+)\.json$/.exec(name)?.[1];
    if (from !== undefined) files.set(Number(from), name);
  }
  const parts: KeptPart[] = [];
  for (let at = 0; at < shots; ) {
    const name = files.get(at);
    const part = name && (await readFile(path.join(/*turbopackIgnore: true*/ dir, name), "utf-8").then((raw) => JSON.parse(raw) as KeptPart).catch(() => null));
    if (!part || part.from !== at || !(part.next > at) || part.next > shots || !Array.isArray(part.moments) || !Array.isArray(part.people)) break;
    parts.push(part);
    at = part.next;
  }
  return parts;
}

/** Writes JSON so that a file by this name is always whole. */
async function writeWhole(file: string, value: unknown): Promise<void> {
  await writeFile(`${file}.tmp`, `${JSON.stringify(value)}\n`, { mode: 0o644 });
  await rename(`${file}.tmp`, file);
}
