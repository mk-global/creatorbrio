/**
 * Summarising scenes as a standard part of indexing (#419; automatic since
 * #519, the decision register's FD-Y).
 *
 * Every video of every collection gets its scene summaries by itself: one
 * whose analyses finish, one put in a collection, and, when the server starts,
 * every one that has none yet. Nobody starts it, and there is no budget to
 * enter: adding footage to a collection is the decision to process it.
 *
 * - One call at a time, beside the media jobs and never in their way, so
 *   indexing goes on and a video can be used before it is summarised.
 * - Summaries that fit a video's current transcript and shots are kept: no
 *   call is made for them again. A video with no words needs no call.
 * - The videos of a folder the person paused wait until it is resumed.
 *
 * What it can spend is bounded by what goes wrong, not by a total:
 * - a call may spend `callCapUsd`, several times what one normally costs, and
 *   more for a longer video;
 * - a video is called for at most `MAX_CALLS` times for the same inputs,
 *   whether or not a call's cost was reported, and as often in a day whatever
 *   its inputs, counted in the durable ledger, so neither a restart nor inputs
 *   that keep changing buy it without end. Then it is left for the person,
 *   whose `retry` allows as many again;
 * - once `FAILURES_IN_A_ROW` different videos got no summary, with none
 *   succeeding between, it waits and then makes one call at a time until one
 *   succeeds: a fault that every video would meet costs one call an hour;
 * - while fewer have failed and no other video can be called, only those that
 *   failed wait: one that becomes ready is called at once.
 * Each wait since a summary is twice the one before, from a minute to an hour.
 * A call that cost nothing (Claude signed out, out of usage, or offline) is
 * never held against its video: it is tried again after the wait. A stored
 * analysis that cannot be read is no failure of Claude's: that video alone is
 * left for the person.
 *
 * Every call is reserved in the ledger, counted at its cap, before it is made,
 * and settled after; when that cannot be written no call is made.
 * `scene-run-lock.ts` keeps two processes from working at once; while the lock
 * is another's, that is said and it is tried again.
 */
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseStructuredResult, runStructuredClaude, structuredClaudeArgs } from "@/lib/structured-claude";
import { OVERRIDE_VARIABLES } from "@/lib/video/autopilot/runtime";
import { CollectionStore } from "../media/collections";
import { soundChosen, type MediaLocation, type MediaRegistry } from "../media/registry";
import { analysisDir, analyserKey } from "./analysers";
import { readAnalysis } from "./snapshot";
import { SceneRunLock } from "./scene-run-lock";
import { isLedgerError, round, SceneSpendLedger, type SpendEntry } from "./scene-spend";
import {
  callCapUsd,
  SCENES_EFFORT,
  SCENES_FILE,
  SCENES_MODEL,
  SCENES_PROMPT_VERSION,
  SCENES_SCHEMA,
  SCENES_SYSTEM_PROMPT,
  SCENES_TIMEOUT_MS,
  MAX_SCENES_INPUT_CHARS,
  scenesFromAnswer,
  scenesIdentity,
  scenesInput,
  ScenesRefused,
  silentScenes,
  type ScenesOutput,
} from "./scenes";

/** The calls that may be charged for one video and the same inputs, and for one video in a day. */
export const MAX_CALLS = 3;
/** After this many different videos got no summary, with none succeeding between, no call is made for a while. */
export const FAILURES_IN_A_ROW = 3;
const DAY_MS = 24 * 60 * 60_000;
/** How often what is left is looked at again when nothing else asks for it, such as after a drive came back. */
const RECHECK_MS = 10 * 60_000;
/** The wait after the nth pause since a success: 1, 2, 4 minutes and so on, at most an hour. */
const defaultBackoff = (pauses: number) => Math.min(60, 2 ** (pauses - 1)) * 60_000;

export type CallOutcome =
  | { status: "succeeded"; output: unknown; costUsd: number }
  | { status: "failed"; costUsd: number; message: string }
  | { status: "uncertain" | "cancelled"; costUsd: null; message: string };

/** One structured model call: the Claude CLI by default, a stand-in in tests. */
export type ScenesCaller = (input: string, capUsd: number, signal: AbortSignal) => Promise<CallOutcome>;

/**
 * `waiting`: its transcript or shots are not there yet, or its drive is away;
 * `pending`: it will be summarised by itself; `attention`: it will not be
 * until the person tries again or its transcript or shots change (one held by
 * calls made for earlier inputs is taken up once they are a day old).
 */
export type SceneState = "waiting" | "pending" | "running" | "summarised" | "attention";

export interface MediaScenes {
  state: SceneState;
  /** How many scenes it has, once summarised. */
  scenes?: number;
  /** Why it needs attention. */
  code?: "tries_used" | "too_long" | "unreadable";
  message?: string;
  /** The inputs' version its tries were counted for. */
  analyser?: string;
}

/** Why calls are waited for, all or some videos', and when one is tried again. */
export interface ScenesTrouble {
  message: string;
  nextAttemptAt: string;
}

/** The Claude CLI as the scenes' caller: the pinned model and effort, nothing from the person's settings. */
export function claudeScenesCaller(): ScenesCaller {
  return async (input, capUsd, signal) => {
    const workDir = await mkdtemp(path.join(tmpdir(), "creatorbrio-scenes-"));
    try {
      const args = [
        ...structuredClaudeArgs(workDir, { systemPrompt: SCENES_SYSTEM_PROMPT, schema: SCENES_SCHEMA, budgetUsd: capUsd }),
        "--model",
        SCENES_MODEL,
        "--effort",
        SCENES_EFFORT,
      ];
      const env = { ...process.env };
      for (const name of OVERRIDE_VARIABLES) delete env[name];
      const outcome = await runStructuredClaude(args, workDir, input, SCENES_TIMEOUT_MS, signal, env);
      const result = outcome.stdout ? parseStructuredResult(outcome.stdout) : null;
      const reported = typeof result?.total_cost_usd === "number" && Number.isFinite(result.total_cost_usd) && result.total_cost_usd >= 0 ? result.total_cost_usd : null;
      if (outcome.startError) return { status: "failed", costUsd: 0, message: "the Claude CLI could not be started" };
      if (outcome.cancelled) return { status: "cancelled", costUsd: null, message: "stopped" };
      if (outcome.timedOut) return { status: "uncertain", costUsd: null, message: "the model call timed out" };
      if (!result || reported === null) return { status: "uncertain", costUsd: null, message: "the Claude CLI reported no cost" };
      if (outcome.exitCode === 0 && !result.is_error && result.structured_output !== undefined) return { status: "succeeded", output: result.structured_output, costUsd: reported };
      return { status: "failed", costUsd: reported, message: result.subtype === "error_max_budget_usd" ? "the call reached its spending cap" : "the model call did not return a usable answer" };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  };
}

export interface SceneSummariesOptions {
  caller?: ScenesCaller;
  now?: () => string;
  log?: (event: string, fields: Record<string, unknown>) => void;
  /** Whether calls are made at all; without them what each video has is still read. */
  enabled?: boolean;
  /** The media whose folder the person paused. */
  paused?: () => Promise<ReadonlySet<string>>;
  /** The wait after the nth pause in a row, in milliseconds. */
  backoff?: (pauses: number) => number;
}

/** Whether summaries are written by themselves on this server: always, unless `CREATORBRIO_SCENE_SUMMARIES=off`, as for tests and development over a copy of real footage. */
export const scenesEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.CREATORBRIO_SCENE_SUMMARIES !== "off";

const SCRATCH = ".scenes-";
const CLAUDE_AWAY = "Claude did not answer; check that Claude Code is signed in and has usage left";
const LEDGER_AWAY = "the record of what summaries cost cannot be read or written, so none is made until it can";
const FOLDER_AWAY = "a video's index folder cannot be written; check its drive and free space";
const UNREADABLE = "its stored transcript or shots cannot be read";
const LOCKED_OUT = "another CreatorBrio is writing summaries for this library, or stopped and left its lock behind";

/** The scene summaries of one installation. */
export class SceneSummaries {
  readonly enabled: boolean;
  private readonly ledger: SceneSpendLedger;
  private readonly lock: SceneRunLock;
  private readonly caller: ScenesCaller;
  private readonly now: () => string;
  private readonly log: (event: string, fields: Record<string, unknown>) => void;
  private readonly paused: () => Promise<ReadonlySet<string>>;
  private readonly backoff: (pauses: number) => number;

  /** What is known of each collected media; the files and the ledger are the durable copy. */
  private readonly media = new Map<string, MediaScenes>();
  /** The media whose analyses changed since they were last read. */
  private readonly changed = new Set<string>();
  /** The media that failed in this process, so that the others go first. */
  private readonly failures = new Map<string, number>();
  /** When the person asked for a media again: only calls after it count against it. */
  private readonly retriedAt = new Map<string, string>();
  private surveyed = false;
  /** The videos that got no summary since one last succeeded. */
  private readonly streak = new Set<string>();
  /** The pauses since then; each wait is longer than the one before. */
  private pauses = 0;
  /** No call is made until `until`: for the videos in `only`, or for any when it is null. */
  private pause: { message: string; until: number; only: ReadonlySet<string> | null } | null = null;
  /** When the lock, last found to be another's, is tried again by itself. */
  private lockedUntil: number | null = null;
  private working: Promise<void> | null = null;
  private again = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly controller = new AbortController();

  constructor(
    private readonly registry: MediaRegistry,
    options: SceneSummariesOptions = {}
  ) {
    this.ledger = new SceneSpendLedger(registry);
    this.lock = new SceneRunLock(path.dirname(this.ledger.file));
    this.enabled = options.enabled ?? scenesEnabled();
    this.caller = options.caller ?? claudeScenesCaller();
    this.now = options.now ?? (() => new Date().toISOString());
    this.log = options.log ?? ((event, fields) => console.info(`[video library] ${event}`, fields));
    this.paused = options.paused ?? (async () => new Set());
    this.backoff = options.backoff ?? defaultBackoff;
  }

  /** What has been spent in all, in US dollars, every unsettled call counted at its cap. */
  spentUsd(): Promise<number> {
    return this.ledger.spentUsd();
  }

  /** Whether every collected media has been looked at since the server started. */
  get ready(): boolean {
    return this.surveyed;
  }

  /** What is known of a media: `waiting` until it was looked at. */
  of(mediaId: string): MediaScenes {
    return this.media.get(mediaId) ?? { state: "waiting" };
  }

  /** Why calls are waited for; null when none is. */
  trouble(): ScenesTrouble | null {
    const why = this.lockedUntil === null ? this.pause : { message: LOCKED_OUT, until: this.lockedUntil };
    return why && { message: why.message, nextAttemptAt: new Date(why.until).toISOString() };
  }

  /** Looks for media to summarise, now or once the call under way is done. `changedId` names one whose analyses changed. */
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

  /** The person asks for these media again: their tries start over, and nothing waits any longer. */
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

  /** Resolves when nothing is being looked at or summarised. */
  async idle(): Promise<void> {
    while (this.working) await this.working;
  }

  /** The server is stopping: the call under way is ended and counted as spent, and no other is made. */
  stop(): void {
    this.controller.abort();
    if (this.timer) clearTimeout(this.timer);
  }

  private checkLater(): void {
    if (this.controller.signal.aborted) return;
    // A first look that did not complete is made again by itself.
    const left = !this.surveyed || [...this.media.values()].some((m) => m.state === "waiting" || (m.state === "pending" && this.enabled) || m.code === "tries_used");
    if (!left) return;
    const rest = this.pause ? this.pause.until - Date.now() : 0;
    // A wait for every video is slept out; one for some of them puts off no look at the others.
    const delay = rest <= 0 ? RECHECK_MS : this.pause!.only ? Math.min(rest, RECHECK_MS) : rest;
    this.timer = setTimeout(() => this.wake(), delay);
    this.timer.unref?.();
  }

  private async work(): Promise<void> {
    while (this.again && !this.controller.signal.aborted) {
      this.again = false;
      try {
        await this.survey();
        if (this.enabled) await this.summariseAll();
      } catch (error) {
        if (isLedgerError(error)) this.hold(LEDGER_AWAY);
        this.log("scenes_error", { error: (error as Error)?.name ?? "Error" });
      }
    }
  }

  /** Reads what each collected media has, without asking again about those already known. */
  private async survey(): Promise<void> {
    const collected = (await new CollectionStore(this.registry).list()).flatMap((c) => c.mediaIds);
    for (const mediaId of collected) {
      if (this.controller.signal.aborted) return;
      const known = this.media.get(mediaId);
      if (known && known.state !== "waiting" && !this.changed.has(mediaId)) {
        // Calls for other inputs stop counting after a day, so a video held only by those is taken up again.
        if (known.code === "tries_used" && !(await this.triesUsed(mediaId, known.analyser!))) this.media.set(mediaId, { state: "pending" });
        continue;
      }
      // Dropped only as it is read, so a look that does not complete forgets no change.
      this.changed.delete(mediaId);
      const record = await this.registry.get(mediaId);
      const analysis = await readAnalysis(this.registry, mediaId).catch(() => null);
      if (analysis?.analysers.scenes) this.media.set(mediaId, { state: "summarised", scenes: analysis.scenes.length });
      // Nothing is paid for before its sound is known to be the film's (#544); the media jobs say when it is.
      else this.media.set(mediaId, { state: record && analysis && soundChosen(record) ? "pending" : "waiting" });
    }
    this.surveyed = true;
  }

  private pending(): string[] {
    return [...this.media].filter(([, m]) => m.state === "pending").map(([mediaId]) => mediaId);
  }

  /** Summarises what is pending, those that never failed first, until something new asks to be looked at. */
  private async summariseAll(): Promise<void> {
    const next = this.pending().sort((a, b) => (this.failures.get(a) ?? 0) - (this.failures.get(b) ?? 0));
    if (next.length === 0) {
      this.pause = null;
      this.lockedUntil = null;
      return;
    }
    if (this.waits()) return;
    const taken = await this.lock.acquire().catch(() => "failed" as const);
    if (taken === "failed") return this.hold(LEDGER_AWAY);
    if (taken === "held") {
      // Another CreatorBrio on this data folder is writing them, or left its lock: it is never broken, only tried again.
      this.lockedUntil = Date.now() + RECHECK_MS;
      return this.log("scenes_lock_held", {});
    }
    this.lockedUntil = null;
    try {
      // Only the process holding the lock reserves, so a reservation found now belongs to a server that stopped mid-call.
      for (const left of await this.ledger.recoverUnsettled(this.now())) this.log("scenes_call_unsettled", { collectionId: left.collectionId, mediaId: left.mediaId, costUsd: left.costUsd });
      for (const mediaId of next) {
        if (this.controller.signal.aborted || this.waits()) return;
        if (this.waits(mediaId) || (await this.paused()).has(mediaId)) continue;
        const why = await this.summarise(mediaId).catch((error: unknown) => {
          if (isLedgerError(error)) throw error;
          // Its stored analysis is not what it should be: no call can be made of it, and the others go on.
          this.log("scenes_media_error", { mediaId, error: (error as Error)?.name ?? "Error" });
          this.media.set(mediaId, { state: "attention", code: "unreadable", message: UNREADABLE });
          return undefined;
        });
        if (why) await this.failed(mediaId, why);
        // A video that just finished indexing is counted, and a new pause heeded, before the next call.
        if (this.again) return;
      }
    } finally {
      await this.lock.release().catch((error: unknown) => this.log("scenes_lock_error", { error: (error as Error)?.name ?? "Error" }));
    }
  }

  /** Whether a wait is on for this video; asked of none, whether one is on for every video. */
  private waits(mediaId?: string): boolean {
    if (!this.pause || Date.now() >= this.pause.until) return false;
    return !this.pause.only || (mediaId !== undefined && this.pause.only.has(mediaId));
  }

  /** Makes no call for a while, longer each time: for the videos in `only`, or for every one. */
  private hold(message: string, only: ReadonlySet<string> | null = null): void {
    const wait = this.backoff(++this.pauses);
    this.pause = { message, until: Date.now() + wait, only };
    this.lockedUntil = null;
    this.log("scenes_paused", { videos: only?.size ?? "all", pauses: this.pauses, waitMs: wait });
  }

  /** After a summary, or the person's retry: nothing waits, and what failed is counted afresh. */
  private startOver(): void {
    this.streak.clear();
    this.pauses = 0;
    this.pause = null;
  }

  /**
   * Whether a video may not be called for again: as many calls as allowed were made for these inputs or, whatever the
   * inputs, in the last day. A call that may have been charged counts for good for its inputs, whether its cost was
   * reported or not (a timeout, a server that stopped); one that cost nothing never counts.
   */
  private async triesUsed(mediaId: string, analyser: string): Promise<boolean> {
    const since = this.retriedAt.get(mediaId) ?? "";
    const dayAgo = new Date(Date.parse(this.now()) - DAY_MS).toISOString();
    const calls = (await this.ledger.entries()).filter((e) => e.mediaId === mediaId && e.costUsd > 0 && e.at >= since && (e.analyser === analyser || e.at > dayAgo));
    return calls.length >= MAX_CALLS;
  }

  /** Summarises one video; resolves with why, when it was tried and got no summary. */
  private async summarise(mediaId: string): Promise<string | undefined> {
    const record = await this.registry.get(mediaId);
    const analysis = await readAnalysis(this.registry, mediaId);
    if (!record || !analysis) return void this.media.set(mediaId, { state: "waiting" });
    if (analysis.analysers.scenes) return void this.media.set(mediaId, { state: "summarised", scenes: analysis.scenes.length });
    const inputs = { transcript: analysis.analysers.transcript, shots: analysis.analysers.shots };
    const analyser = analyserKey(scenesIdentity(inputs.transcript, inputs.shots));
    const base = { promptVersion: SCENES_PROMPT_VERSION, model: SCENES_MODEL, effort: SCENES_EFFORT, inputs };
    // Made before anything is written, so shots that cannot be read are told as that and not as a folder that cannot be written.
    const quiet = analysis.transcript.words.length === 0 ? silentScenes(analysis.shots) : null;
    const input = quiet ? "" : scenesInput(analysis.durationUs, analysis.shots, analysis.transcript);
    if (input.length > MAX_SCENES_INPUT_CHARS) {
      return void this.media.set(mediaId, { state: "attention", code: "too_long", message: "its dialogue and shots are more than one summary can read" });
    }
    if (!quiet && (await this.triesUsed(mediaId, analyser))) return void this.usedUp(mediaId, analyser);

    // Where the summaries go is made before anything is paid for, so a drive that is full or read-only costs nothing.
    let scratch: string;
    try {
      scratch = await this.scratch(record);
    } catch {
      return FOLDER_AWAY;
    }
    try {
      if (quiet) {
        await this.publish(record, analyser, scratch, { ...base, writtenAt: this.now(), costUsd: 0, droppedCharacters: 0, scenes: quiet });
        return void this.media.set(mediaId, { state: "summarised", scenes: quiet.length });
      }
      const capUsd = callCapUsd(analysis.durationUs);
      const reservation = await this.ledger.reserve({ at: this.now(), collectionId: record.collection?.id ?? "", mediaId, analyser, capUsd });
      this.media.set(mediaId, { state: "running" });
      const outcome = await this.call(input, capUsd);
      const settle = (result: Exclude<SpendEntry["outcome"], "reserved">) => this.ledger.settle(reservation, this.now(), result, outcome.costUsd === null ? null : round(outcome.costUsd));
      const costUsd = round(outcome.costUsd ?? capUsd);
      if (outcome.status === "cancelled") {
        await settle("stopped");
        return void this.media.set(mediaId, { state: "pending" });
      }
      let made: ReturnType<typeof scenesFromAnswer> | null = null;
      let code = outcome.status === "uncertain" ? "call_uncertain" : "call_failed";
      if (outcome.status === "succeeded") {
        try {
          made = scenesFromAnswer(outcome.output, analysis.shots, analysis.transcript);
          await this.publish(record, analyser, scratch, { ...base, writtenAt: this.now(), costUsd, ...made });
        } catch (error) {
          code = error instanceof ScenesRefused ? "answer_refused" : made ? "publish_failed" : "internal_error";
          made = null;
        }
      }
      if (!made) {
        await settle(outcome.status === "uncertain" ? "uncertain" : "failed");
        this.log("scenes_media_failed", { collectionId: record.collection?.id, mediaId, code, costUsd });
        if (costUsd > 0 && (await this.triesUsed(mediaId, analyser))) this.usedUp(mediaId, analyser);
        return costUsd === 0 ? CLAUDE_AWAY : code === "publish_failed" ? FOLDER_AWAY : "the last summaries Claude was asked for could not be used";
      }
      this.media.set(mediaId, { state: "summarised", scenes: made.scenes.length });
      this.failures.delete(mediaId);
      this.startOver();
      await settle("summarised");
      this.log("scenes_media_summarised", { collectionId: record.collection?.id, mediaId, scenes: made.scenes.length, droppedCharacters: made.droppedCharacters, costUsd });
    } catch (error) {
      // The ledger failed around the call: whatever was published is kept, and the reservation stays counted at its cap.
      if (this.media.get(mediaId)?.state === "running") this.media.set(mediaId, { state: "pending" });
      if (isLedgerError(error)) throw error;
      this.log("scenes_media_error", { mediaId, error: (error as Error)?.name ?? "Error" });
      return FOLDER_AWAY;
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private usedUp(mediaId: string, analyser: string): void {
    this.media.set(mediaId, { state: "attention", code: "tries_used", analyser, message: `Claude was asked ${MAX_CALLS} times and gave no summary that could be used` });
    this.log("scenes_media_held", { mediaId });
  }

  /**
   * A video got no summary, so the others go first. Once `FAILURES_IN_A_ROW` different videos did and none has
   * succeeded since, nothing is called for a while; before that, when every video that could be called is one
   * that failed, those alone wait. A video whose folder the person paused cannot be called.
   */
  private async failed(mediaId: string, message: string): Promise<void> {
    if (this.media.get(mediaId)?.state !== "attention") this.media.set(mediaId, { state: "pending" });
    this.failures.set(mediaId, (this.failures.get(mediaId) ?? 0) + 1);
    this.streak.add(mediaId);
    if (this.streak.size >= FAILURES_IN_A_ROW) return this.hold(message);
    const held = await this.paused();
    const callable = this.pending().filter((id) => !held.has(id));
    if (callable.length === 0) this.pause = null;
    else if (callable.every((id) => this.streak.has(id))) this.hold(message, new Set(this.streak));
  }

  /** One call; a caller that throws is a call whose outcome is not known, which counts at its cap. */
  private async call(input: string, capUsd: number): Promise<CallOutcome> {
    try {
      return await this.caller(input, capUsd, this.controller.signal);
    } catch {
      return { status: "uncertain", costUsd: null, message: "the model call ended unexpectedly" };
    }
  }

  /** An empty folder beside the media's analyses, on the same drive. */
  private async scratch(record: MediaLocation): Promise<string> {
    const parent = path.join(/*turbopackIgnore: true*/ this.registry.filesDir(record), "analysis");
    await mkdir(parent, { recursive: true });
    // Only one summary is written at a time, so one found here was left by a server that stopped.
    for (const name of await readdir(parent)) if (name.startsWith(SCRATCH)) await rm(path.join(/*turbopackIgnore: true*/ parent, name), { recursive: true, force: true });
    const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ parent, SCRATCH));
    await writeFile(path.join(/*turbopackIgnore: true*/ dir, SCENES_FILE), "", { mode: 0o644 });
    return dir;
  }

  /** Writes `scenes.json` in the scratch folder, then moves the folder into place whole. */
  private async publish(record: MediaLocation, key: string, scratch: string, output: ScenesOutput): Promise<void> {
    await writeFile(path.join(/*turbopackIgnore: true*/ scratch, SCENES_FILE), JSON.stringify(output) + "\n", { mode: 0o644 });
    const target = analysisDir(this.registry, record, key);
    await rm(target, { recursive: true, force: true });
    await rename(scratch, target);
  }
}
