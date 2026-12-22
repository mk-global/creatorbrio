/**
 * Summarising a collection's scenes (#419, F5 on #398): a person starts it,
 * with a cap on what scene summaries may ever spend in this installation.
 *
 * For each media of the collection, in order:
 * - a media whose analysis is not published yet is left `waiting`;
 * - one whose summaries fit its current transcript and shots is `summarised`
 *   already, and costs nothing: a second run over the same inputs makes no call;
 * - one with no words is summarised as one silent scene without a call;
 * - otherwise one model call is made, but only when the ledger's total plus
 *   the call's cap stays within the person's cap; when it would not, that media
 *   (and any after it that would need a call) is `over_cap` and no call is made.
 * Every call is reserved in the ledger, counted at its cap, before it is made,
 * and settled after: at its reported cost, or at its cap when the cost is
 * unknown. If the reservation cannot be written, no call is made, and any
 * ledger error ends the run at once. An answer that cannot be published fails
 * that media and the run goes on; nothing is retried by itself, so a person
 * decides whether to spend again.
 *
 * One run at a time per installation: the slot is claimed before the first
 * await, and `scene-run-lock.ts` keeps it across processes. A run a stopped
 * server left is simply started again: the media summarised before the stop are
 * not summarised twice, and a call it left unsettled stays counted at its cap
 * and is not made again by the run that finds it.
 */
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseStructuredResult, runStructuredClaude, structuredClaudeArgs } from "@/lib/structured-claude";
import { OVERRIDE_VARIABLES } from "@/lib/video/autopilot/runtime";
import { CollectionStore } from "../media/collections";
import type { MediaLocation, MediaRegistry } from "../media/registry";
import { analysisDir, analyserKey } from "./analysers";
import { readAnalysis } from "./snapshot";
import { SceneRunLock } from "./scene-run-lock";
import { isLedgerError, round, SceneSpendLedger, type SpendEntry } from "./scene-spend";
import {
  SCENES_CALL_CAP_USD,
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

/** The largest cap a person may set, in US dollars. */
export const MAX_SCENES_CAP_USD = 20;

export type CallOutcome =
  | { status: "succeeded"; output: unknown; costUsd: number }
  | { status: "failed"; costUsd: number; message: string }
  | { status: "uncertain" | "cancelled"; costUsd: null; message: string };

/** One structured model call: the Claude CLI by default, a stand-in in tests. */
export type ScenesCaller = (input: string, capUsd: number, signal: AbortSignal) => Promise<CallOutcome>;

export type MediaState = "waiting" | "summarised" | "pending" | "running" | "failed" | "over_cap";

export interface MediaProgress {
  mediaId: string;
  state: MediaState;
  /** Why it failed, for `failed`. */
  code?: "call_failed" | "call_uncertain" | "answer_refused" | "too_long" | "publish_failed" | "ledger_unwritable" | "stopped" | "internal_error";
  message?: string;
  costUsd?: number;
}

export interface SceneRun {
  collectionId: string;
  capUsd: number;
  state: "running" | "finished";
  startedAt: string;
  finishedAt?: string;
  media: MediaProgress[];
}

export class SceneRunRefused extends Error {
  constructor(
    readonly code: "invalid_cap" | "collection_not_found" | "run_in_progress" | "ledger_unreadable",
    message: string
  ) {
    super(message);
    this.name = "SceneRunRefused";
  }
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

export interface SceneRunsOptions {
  caller?: ScenesCaller;
  now?: () => string;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

/** The slot of the one run this process may have: claimed before anything is awaited, released when the run is over or was refused. */
interface Slot {
  controller: AbortController;
  finished: Promise<void>;
  release: () => void;
}

/** The scene summary runs of one installation. */
export class SceneRuns {
  private readonly ledger: SceneSpendLedger;
  private readonly lock: SceneRunLock;
  private readonly caller: ScenesCaller;
  private readonly now: () => string;
  private readonly log: (event: string, fields: Record<string, unknown>) => void;
  private readonly runs = new Map<string, SceneRun>();
  private slot: Slot | null = null;

  constructor(
    private readonly registry: MediaRegistry,
    options: SceneRunsOptions = {}
  ) {
    this.ledger = new SceneSpendLedger(registry);
    this.lock = new SceneRunLock(path.dirname(this.ledger.file));
    this.caller = options.caller ?? claudeScenesCaller();
    this.now = options.now ?? (() => new Date().toISOString());
    this.log = options.log ?? ((event, fields) => console.info(`[video library] ${event}`, fields));
  }

  /** What has been spent in all, in US dollars, every unsettled call counted at its cap. */
  spentUsd(): Promise<number> {
    return this.ledger.spentUsd();
  }

  /** What has been spent in all, and the media a call is reserved for and not settled. */
  spend(): Promise<{ spentUsd: number; unsettled: Set<string> }> {
    return this.ledger.spend();
  }

  /** The last run started for the collection in this process, if any. */
  lastRun(collectionId: string): SceneRun | null {
    return this.runs.get(collectionId) ?? null;
  }

  /** Starts a run over the collection; it goes on in the background. */
  async start(collectionId: string, capUsd: unknown): Promise<SceneRun> {
    if (typeof capUsd !== "number" || !Number.isFinite(capUsd) || capUsd < 0.01 || capUsd > MAX_SCENES_CAP_USD) {
      throw new SceneRunRefused("invalid_cap", `the cap must be a number of US dollars from 0.01 to ${MAX_SCENES_CAP_USD}`);
    }
    if (this.slot) throw new SceneRunRefused("run_in_progress", "a scene summary run is already going");
    // Claimed before the first await, so two starts at once never both run; every refusal below gives it back.
    const slot = this.claim();
    let locked = false;
    let launched = false;
    try {
      const collection = await new CollectionStore(this.registry).get(collectionId);
      if (!collection) throw new SceneRunRefused("collection_not_found", "no collection with this id");
      const taken = await this.lock.acquire().catch(() => {
        throw new SceneRunRefused("ledger_unreadable", "the scene summaries' spending ledger cannot be used, so no call is made until it is repaired");
      });
      if (taken === "held") throw new SceneRunRefused("run_in_progress", "a scene summary run is already going in another CreatorBrio process on this data folder, or its lock cannot be read");
      locked = true;
      // Only the run holding the lock reserves, so a reservation found now belongs to a run that stopped mid-call.
      // Only this collection's are recovered, so another collection's stay reserved, counted at their cap, until its own run shows them.
      const left = await this.ledger.recoverUnsettled(this.now(), collectionId).catch((error: unknown) => {
        if (isLedgerError(error)) throw new SceneRunRefused("ledger_unreadable", error.message);
        throw error;
      });
      for (const entry of left) this.log("scenes_call_unsettled", { collectionId: entry.collectionId, mediaId: entry.mediaId, costUsd: entry.costUsd });
      const run: SceneRun = { collectionId, capUsd: round(capUsd), state: "running", startedAt: this.now(), media: collection.mediaIds.map((mediaId) => ({ mediaId, state: "pending" })) };
      this.runs.set(collectionId, run);
      this.log("scenes_run_started", { collectionId, capUsd: run.capUsd, media: run.media.length });
      const unsettled = new Set(left.map((entry) => entry.mediaId));
      void this.execute(run, slot.controller.signal, unsettled)
        .catch((error: unknown) => this.log("scenes_run_error", { collectionId, error: (error as Error)?.name ?? "Error" }))
        .then(async () => {
          try {
            await this.unlock();
            run.state = "finished";
            run.finishedAt = this.now();
            this.log("scenes_run_finished", { collectionId, states: run.media.map((m) => m.state) });
          } finally {
            this.free(slot);
          }
        })
        // The slot is given back in every case, so a failed log line is all that can come of an error here.
        .catch(() => undefined);
      launched = true;
      return run;
    } finally {
      if (!launched) {
        if (locked) await this.unlock();
        this.free(slot);
      }
    }
  }

  /** Resolves when the running run, if any, has finished and given back its slot and lock. */
  async idle(): Promise<void> {
    while (this.slot) await this.slot.finished;
  }

  /** Stops the running run after its current call, which is counted as spent. */
  stop(): void {
    this.slot?.controller.abort();
  }

  private claim(): Slot {
    let release!: () => void;
    const finished = new Promise<void>((resolve) => (release = resolve));
    return (this.slot = { controller: new AbortController(), finished, release });
  }

  private free(slot: Slot): void {
    if (this.slot === slot) this.slot = null;
    slot.release();
  }

  private async unlock(): Promise<void> {
    await this.lock.release().catch((error: unknown) => this.log("scenes_lock_error", { error: (error as Error)?.name ?? "Error" }));
  }

  private async execute(run: SceneRun, signal: AbortSignal, unsettled: ReadonlySet<string>): Promise<void> {
    let ledgerFailed = false;
    for (const progress of run.media) {
      if (ledgerFailed) {
        if (progress.state === "pending") Object.assign(progress, { state: "failed", code: "ledger_unwritable", message: "the run stopped because the spending ledger could not be used" });
        continue;
      }
      if (signal.aborted) {
        if (progress.state === "pending") Object.assign(progress, { state: "failed", code: "stopped", message: "the run was stopped" });
        continue;
      }
      try {
        await this.summarise(run, progress, signal, unsettled);
      } catch (error) {
        if (isLedgerError(error)) {
          // Nothing more is called once a spend cannot be recorded; a call already paid for stays counted at its cap.
          ledgerFailed = true;
          const published = progress.state === "summarised";
          const called = published || progress.state === "running";
          Object.assign(progress, {
            state: "failed",
            code: "ledger_unwritable",
            message: published
              ? "its scenes were published, but the spending ledger could not be used, so the call stays counted at its cap and the run stopped"
              : called
                ? "the call was made, but the spending ledger could not record its outcome, so it stays counted at its cap and the run stopped"
                : "the spending ledger could not be used, so no call is made and the run stopped",
            ...(called && !published ? { costUsd: SCENES_CALL_CAP_USD } : {}),
          });
          this.log("scenes_ledger_error", { collectionId: run.collectionId, mediaId: progress.mediaId, error: error.name });
          continue;
        }
        Object.assign(progress, { state: "failed", code: "internal_error", message: "the scenes could not be written" });
        this.log("scenes_media_error", { collectionId: run.collectionId, mediaId: progress.mediaId, error: (error as Error)?.name ?? "Error" });
      }
    }
  }

  private async summarise(run: SceneRun, progress: MediaProgress, signal: AbortSignal, unsettled: ReadonlySet<string>): Promise<void> {
    const record = await this.registry.get(progress.mediaId);
    const analysis = await readAnalysis(this.registry, progress.mediaId);
    if (!record || !analysis) return void (progress.state = "waiting");
    if (analysis.analysers.scenes) return void (progress.state = "summarised");
    const inputs = { transcript: analysis.analysers.transcript, shots: analysis.analysers.shots };
    const identity = scenesIdentity(inputs.transcript, inputs.shots);
    const base = { promptVersion: SCENES_PROMPT_VERSION, model: SCENES_MODEL, effort: SCENES_EFFORT, inputs };
    if (analysis.transcript.words.length === 0) {
      await this.publish(record, analyserKey(identity), { ...base, costUsd: 0, droppedCharacters: 0, scenes: silentScenes(analysis.shots) });
      return void Object.assign(progress, { state: "summarised", costUsd: 0 });
    }
    const input = scenesInput(analysis.durationUs, analysis.shots, analysis.transcript);
    if (input.length > MAX_SCENES_INPUT_CHARS) {
      return void Object.assign(progress, { state: "failed", code: "too_long", message: "this media's shots and dialogue are longer than one summary call reads" });
    }
    if (unsettled.has(progress.mediaId)) {
      // A call a stopped server left may have been charged, and may still be going: it is not made again by this run.
      return void Object.assign(progress, { state: "failed", code: "call_uncertain", message: "a call for this media was left unfinished when the server stopped, so whether it was charged is not known; it stays counted at its cap and is not made again in this run", costUsd: SCENES_CALL_CAP_USD });
    }
    if ((await this.ledger.spentUsd()) + SCENES_CALL_CAP_USD > run.capUsd) return void (progress.state = "over_cap");

    // Reserved first, durably, at the call's cap: when this cannot be written no call is made.
    const reservation = await this.ledger.reserve({ at: this.now(), collectionId: run.collectionId, mediaId: progress.mediaId, capUsd: SCENES_CALL_CAP_USD });
    progress.state = "running";
    const outcome = await this.call(input, signal);
    const costUsd = round(outcome.costUsd ?? SCENES_CALL_CAP_USD);
    const settle = (result: Exclude<SpendEntry["outcome"], "reserved">) => this.ledger.settle(reservation, this.now(), result, outcome.costUsd === null ? null : round(outcome.costUsd));
    const failed = async (code: NonNullable<MediaProgress["code"]>, message: string, result: Exclude<SpendEntry["outcome"], "reserved" | "summarised">) => {
      await settle(result);
      Object.assign(progress, { state: "failed", code, message, costUsd });
      this.log("scenes_media_failed", { collectionId: run.collectionId, mediaId: progress.mediaId, code, costUsd });
    };
    if (outcome.status !== "succeeded") {
      if (outcome.status === "cancelled") return failed("stopped", outcome.message, "stopped");
      return failed(outcome.status === "uncertain" ? "call_uncertain" : "call_failed", outcome.message, outcome.status === "uncertain" ? "uncertain" : "failed");
    }
    let made: ReturnType<typeof scenesFromAnswer>;
    try {
      made = scenesFromAnswer(outcome.output, analysis.shots, analysis.transcript);
    } catch (error) {
      if (!(error instanceof ScenesRefused)) {
        await settle("failed");
        throw error;
      }
      return failed("answer_refused", error.message, "failed");
    }
    try {
      await this.publish(record, analyserKey(identity), { ...base, costUsd, ...made });
    } catch {
      return failed("publish_failed", "the answer was paid for but its scenes could not be written", "failed");
    }
    // Settled only now that the answer is published; if this write fails the reservation stays, counted at its cap.
    Object.assign(progress, { state: "summarised", costUsd });
    await settle("summarised");
    this.log("scenes_media_summarised", { collectionId: run.collectionId, mediaId: progress.mediaId, scenes: made.scenes.length, droppedCharacters: made.droppedCharacters, costUsd });
  }

  /** One call; a caller that throws is a call whose outcome is not known, which counts at its cap. */
  private async call(input: string, signal: AbortSignal): Promise<CallOutcome> {
    try {
      return await this.caller(input, SCENES_CALL_CAP_USD, signal);
    } catch {
      return { status: "uncertain", costUsd: null, message: "the model call ended unexpectedly" };
    }
  }

  /** Writes `scenes.json` in scratch beside the analyses, then moves the folder into place whole. */
  private async publish(record: MediaLocation, key: string, output: ScenesOutput): Promise<void> {
    const parent = path.join(/*turbopackIgnore: true*/ this.registry.filesDir(record), "analysis");
    await mkdir(parent, { recursive: true });
    const scratch = await mkdtemp(path.join(/*turbopackIgnore: true*/ parent, ".scenes-"));
    try {
      await writeFile(path.join(/*turbopackIgnore: true*/ scratch, SCENES_FILE), JSON.stringify(output) + "\n", { mode: 0o644 });
      const target = analysisDir(this.registry, record, key);
      await rm(target, { recursive: true, force: true });
      await rename(scratch, target);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}
