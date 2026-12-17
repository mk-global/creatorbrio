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
 *   the call's cap stays within the person's cap; when it would not, the media
 *   and every one after it are `over_cap` and no call is made.
 * Every call is recorded in the ledger as soon as it ends, at its reported cost
 * or, when the cost is unknown, at its cap. An answer that cannot be published
 * fails that media and the run goes on; nothing is retried by itself, so a
 * person decides whether to spend again.
 *
 * One run at a time per installation, kept in this process: a run a stopped
 * server left is simply started again, and the media summarised before the
 * stop are not summarised twice.
 */
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseStructuredResult, runStructuredClaude, structuredClaudeArgs } from "@/lib/structured-claude";
import { OVERRIDE_VARIABLES } from "@/lib/video/autopilot/runtime";
import { CollectionStore } from "../media/collections";
import type { MediaRegistry } from "../media/registry";
import { analysisDir, analyserKey } from "./analysers";
import { readAnalysis } from "./snapshot";
import { round, SceneSpendLedger, type SpendEntry } from "./scene-spend";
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
  code?: "call_failed" | "call_uncertain" | "answer_refused" | "too_long" | "stopped" | "internal_error";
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

/** The scene summary runs of one installation. */
export class SceneRuns {
  private readonly ledger: SceneSpendLedger;
  private readonly caller: ScenesCaller;
  private readonly now: () => string;
  private readonly log: (event: string, fields: Record<string, unknown>) => void;
  private readonly runs = new Map<string, SceneRun>();
  private active: { run: SceneRun; done: Promise<void>; controller: AbortController } | null = null;

  constructor(
    private readonly registry: MediaRegistry,
    options: SceneRunsOptions = {}
  ) {
    this.ledger = new SceneSpendLedger(registry);
    this.caller = options.caller ?? claudeScenesCaller();
    this.now = options.now ?? (() => new Date().toISOString());
    this.log = options.log ?? ((event, fields) => console.info(`[video library] ${event}`, fields));
  }

  /** What has been spent in all, in US dollars. */
  spentUsd(): Promise<number> {
    return this.ledger.spentUsd();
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
    if (this.active?.run.state === "running") throw new SceneRunRefused("run_in_progress", "a scene summary run is already going");
    const collection = await new CollectionStore(this.registry).get(collectionId);
    if (!collection) throw new SceneRunRefused("collection_not_found", "no collection with this id");
    await this.ledger.spentUsd().catch(() => {
      throw new SceneRunRefused("ledger_unreadable", "the scene summaries' spending ledger cannot be read, so no call is made until it is repaired");
    });
    const run: SceneRun = { collectionId, capUsd: round(capUsd), state: "running", startedAt: this.now(), media: collection.mediaIds.map((mediaId) => ({ mediaId, state: "pending" })) };
    const controller = new AbortController();
    this.runs.set(collectionId, run);
    this.log("scenes_run_started", { collectionId, capUsd: run.capUsd, media: run.media.length });
    const done = this.execute(run, controller.signal).finally(() => {
      run.state = "finished";
      run.finishedAt = this.now();
      this.log("scenes_run_finished", { collectionId, states: run.media.map((m) => m.state) });
    });
    this.active = { run, done, controller };
    return run;
  }

  /** Resolves when the running run, if any, has finished. */
  async idle(): Promise<void> {
    await this.active?.done;
  }

  /** Stops the running run after its current call, which is counted as spent. */
  stop(): void {
    this.active?.controller.abort();
  }

  private async execute(run: SceneRun, signal: AbortSignal): Promise<void> {
    for (const progress of run.media) {
      if (signal.aborted) {
        if (progress.state === "pending") Object.assign(progress, { state: "failed", code: "stopped", message: "the run was stopped" });
        continue;
      }
      try {
        await this.summarise(run, progress, signal);
      } catch (error) {
        Object.assign(progress, { state: "failed", code: "internal_error", message: "the scenes could not be written" });
        this.log("scenes_media_error", { collectionId: run.collectionId, mediaId: progress.mediaId, error: (error as Error)?.name ?? "Error" });
      }
    }
  }

  private async summarise(run: SceneRun, progress: MediaProgress, signal: AbortSignal): Promise<void> {
    const analysis = await readAnalysis(this.registry, progress.mediaId);
    if (!analysis) return void (progress.state = "waiting");
    if (analysis.analysers.scenes) return void (progress.state = "summarised");
    const inputs = { transcript: analysis.analysers.transcript, shots: analysis.analysers.shots };
    const identity = scenesIdentity(inputs.transcript, inputs.shots);
    const base = { promptVersion: SCENES_PROMPT_VERSION, model: SCENES_MODEL, inputs };
    if (analysis.transcript.words.length === 0) {
      await this.publish(progress.mediaId, analyserKey(identity), { ...base, costUsd: 0, droppedCharacters: 0, scenes: silentScenes(analysis.shots) });
      return void Object.assign(progress, { state: "summarised", costUsd: 0 });
    }
    const input = scenesInput(analysis.durationUs, analysis.shots, analysis.transcript);
    if (input.length > MAX_SCENES_INPUT_CHARS) {
      return void Object.assign(progress, { state: "failed", code: "too_long", message: "this media's shots and dialogue are longer than one summary call reads" });
    }
    if ((await this.ledger.spentUsd()) + SCENES_CALL_CAP_USD > run.capUsd) return void (progress.state = "over_cap");

    progress.state = "running";
    const outcome = await this.caller(input, SCENES_CALL_CAP_USD, signal);
    const costUsd = round(outcome.costUsd ?? SCENES_CALL_CAP_USD);
    const counted: SpendEntry["counted"] = outcome.costUsd === null ? "cap" : "reported";
    const entry = (result: SpendEntry["outcome"]): SpendEntry => ({ at: this.now(), collectionId: run.collectionId, mediaId: progress.mediaId, costUsd, counted, outcome: result });
    if (outcome.status !== "succeeded") {
      await this.ledger.record(entry(outcome.status === "cancelled" ? "stopped" : outcome.status === "uncertain" ? "uncertain" : "failed"));
      const code = outcome.status === "cancelled" ? "stopped" : outcome.status === "uncertain" ? "call_uncertain" : "call_failed";
      return void Object.assign(progress, { state: "failed", code, message: outcome.message, costUsd });
    }
    let made: ReturnType<typeof scenesFromAnswer>;
    try {
      made = scenesFromAnswer(outcome.output, analysis.shots, analysis.transcript);
    } catch (error) {
      await this.ledger.record(entry("failed"));
      if (!(error instanceof ScenesRefused)) throw error;
      return void Object.assign(progress, { state: "failed", code: "answer_refused", message: error.message, costUsd });
    }
    await this.ledger.record(entry("summarised"));
    await this.publish(progress.mediaId, analyserKey(identity), { ...base, costUsd, ...made });
    Object.assign(progress, { state: "summarised", costUsd });
    this.log("scenes_media_summarised", { collectionId: run.collectionId, mediaId: progress.mediaId, scenes: made.scenes.length, droppedCharacters: made.droppedCharacters, costUsd });
  }

  /** Writes `scenes.json` in scratch beside the analyses, then moves the folder into place whole. */
  private async publish(mediaId: string, key: string, output: ScenesOutput): Promise<void> {
    const parent = path.join(/*turbopackIgnore: true*/ this.registry.objectDir(mediaId), "analysis");
    await mkdir(parent, { recursive: true });
    const scratch = await mkdtemp(path.join(/*turbopackIgnore: true*/ parent, ".scenes-"));
    try {
      await writeFile(path.join(/*turbopackIgnore: true*/ scratch, SCENES_FILE), JSON.stringify(output) + "\n", { mode: 0o644 });
      const target = analysisDir(this.registry, mediaId, key);
      await rm(target, { recursive: true, force: true });
      await rename(scratch, target);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}
