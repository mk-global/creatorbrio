/**
 * The autopilot controller (#283, under #278): one per data directory, kept
 * on `globalThis` so development reloads share it. It owns each production's
 * run lifecycle and schedules reconcile passes:
 *
 * - `start` creates the run record and runs the first pass;
 * - `notify` is called after a change set, history command or run end someone
 *   else applied. Edits are debounced up to a maximum wait; a history command
 *   asks for a pass at once. Passes are single-flight: notices arriving during
 *   a pass mark it dirty and cause exactly one more pass. The service's own
 *   commits never call it, so the controller cannot trigger itself;
 * - `stop` aborts the pass in flight (model call and render included) and
 *   leaves the ledger consistent;
 * - `resume` continues a stopped, failed, interrupted, budget-stopped or
 *   history-paused run. After a history command it is the person's Continue.
 *   Pressed while a pass runs, it is followed by one more pass that never
 *   revives how that pass ends (a take of unknown outcome stays unsent, #366);
 * - `setBudget` changes the cap; `setNarrationBudget` sets the narration cap
 *   in characters (#348), and a run that is idle or waiting narrates at once.
 *
 * Nothing resumes after a restart: a run whose record says `running` but has
 * no pass in this process reads as `interrupted` until the person resumes it,
 * so a restart never starts unattended spend.
 *
 * A run whose footage's own sound is still being heard (#544) waits and goes
 * on by itself: this process looks again until it can, and forgets it at a
 * restart, after which the person resumes it like any other.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";

import { getBrandById } from "@/lib/brand";
import { isClaudeAvailable } from "@/lib/claude-path";
import { engineFor, localVoiceList, narrationInstallation } from "@/lib/video/narration/config";
import type { Brand, BrandNarration } from "@/types/brand";
import { libraryGraphics } from "@/lib/video/motion/store";
import { whisperTranscriber } from "./narration-check";
import { configuredSearchProviders } from "@/lib/research/providers";
import type { ProductionStore } from "@/lib/video/production/store/store";
import type { MediaRegistry } from "@/lib/video/media/registry";
import type { RenderJobs } from "@/lib/video/render/jobs";
import { CollectionStore } from "@/lib/video/media/collections";
import { readLibrarySnapshot } from "@/lib/video/library/snapshot";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { hearsFilm } from "@/lib/video/library/analysers";
import { filmSoundOf, type FilmSound } from "@/lib/video/library/film-sound";
import type { FilmHearing } from "@/lib/video/media/film-hearing";
import { createFilmHearing } from "@/lib/video/media/film-listener";
import { scopeLibrary } from "@/lib/video/library/scoped";
import type { Production } from "@/types/production";
import type { SourceLibrary } from "@/types/source-library";
import { libraryOf } from "./film-words-read";
import { Ledger } from "./ledger";
import { LENGTH_WARNING } from "./narration-length";
import { Pass, type PassDeps } from "./pass";
import { loadRoutes, ModelRuntime, type ModelRole, type RoleRoute } from "./runtime";
import { isSeenSource, SeenNotes } from "./seen";
import { ProductionService } from "./service";
import { FOLLOWS_EDITS, type ReconcileReport, type ReportStep, type RunRecord, type StepKind } from "./types";
import { chunksByBlob, isTranscriptSource } from "./verification";
import type { DraftLook } from "@/lib/video/assistant/editor";
import type { DraftReview } from "@/lib/video/assistant/types";
import { DEFAULT_BUDGET_USD, MAX_BUDGET_USD, MAX_NARRATION_CHARACTERS } from "./budget-limits";

export { DEFAULT_BUDGET_USD, MAX_BUDGET_USD, MAX_NARRATION_CHARACTERS };
export const NOTIFY_DEBOUNCE_MS = 4_000;
/** How long after the last edit the finished video is made again (#556): a render of several minutes for every step of a conversation would hold up the next one. */
export const RENDER_IDLE_MS = 45_000;
/** A pass that makes the finished video once editing has stopped. */
const EDITING_STOPPED = "editing_stopped";
/**
 * The longest notices can keep postponing a pass: a stream of edits closer
 * together than the debounce delays it, never starves it.
 */
export const NOTIFY_MAX_WAIT_MS = 12_000;
/** Passes that restart because someone else changed the production in between. */
const MAX_RETRIES = 3;
/** Why a run waits when footage it draws on is referenced on a drive that is away (#505). */
const FOOTAGE_AWAY = "footage this video is made from cannot be reached; connect its drive and check that CreatorBrio may read it, then Resume";
/** Why a run waits while the film's own sound of footage it draws on is still being transcribed (#544). */
const SOUND_HEARING = "CreatorBrio is still transcribing the film's own sound of footage this video is made from; the video goes on by itself when that is done, or press Resume if CreatorBrio was restarted since";
/** Why it waits when that sound cannot be read, or its speech could not be transcribed: only a person can help. */
const SOUND_UNREADABLE = (name: string) => `the sound of "${name}" cannot be read; check that the file plays and that CreatorBrio may read it, then Resume, or start a new video without it`;
const SOUND_UNHEARD = (name: string) => `the speech in "${name}" could not be transcribed; press Try again on its card in the Media Library, then Resume, or start a new video without it`;
/** How often a run that waits for its footage's sound looks again. */
const SOUND_POLL_MS = 30_000;

/** Only the person's Start and Resume run a pass on a run that is not listening, so a take whose outcome is unknown is never sent again unasked (#348). */
const REVIVES = new Set(["start", "resume"]);
/**
 * What a Resume pressed while a pass runs asks for: one more pass, which goes
 * on only if the running pass leaves the run listening. That Resume was of
 * the run as it was then, so it never revives the failure, budget stop or
 * stop that pass ends in, and a take still out then is not sent again until
 * the person presses Resume after it (#366).
 */
const RESUME_WHILE_RUNNING = "resume_while_running";

export interface BrandFacts {
  name: string;
  colors: { primary?: string; secondary?: string } | null;
  /** The brand's narration default, fixed into a production with no complete voice of its own before its first take (#348). */
  narration?: BrandNarration;
  /** The look motion graphics take when they are chosen (#531). */
  look?: Pick<Brand, "colors" | "fonts">;
}

export interface ControllerOptions {
  dataDir: string;
  store: ProductionStore;
  media: MediaRegistry;
  renders: RenderJobs;
  now?: () => string;
  /** The brand's name and colours; defaults to the app's brand storage. */
  brand?: (brandId: string) => Promise<BrandFacts | null>;
  /** Model routes; defaults to `data/video-models.json` or the shipped defaults. */
  routes?: () => Promise<{ ok: true; routes: Record<ModelRole, RoleRoute> } | { ok: false; message: string }>;
  debounceMs?: number;
  maxWaitMs?: number;
  /**
   * How long after an edit the finished video waits to be made (#556): meanwhile passes leave it, and an edit made while
   * a pass is rendering ends that render, so the edit is dealt with at once. Absent or 0: every pass renders and waits.
   */
  renderIdleMs?: number;
  pollMs?: number;
  /** Milliseconds between looks at the footage a run waits for (#544). */
  soundPollMs?: number;
  /** Replaces the FFmpeg probe of rendered files (tests without FFmpeg). */
  checkRender?: PassDeps["checkRender"];
  /** The web searches research tries; defaults to the configured providers (Brave with a key, then Claude's). */
  search?: PassDeps["search"];
  /** Reads research pages; defaults to the source-retrieval boundary. */
  retrieve?: PassDeps["retrieve"];
  /** Watches a finished draft and improves it (#584): the assistant's review. Absent, a video is done once it is rendered. */
  watchDraft?: (productionId: string, look: DraftLook, signal: AbortSignal) => Promise<DraftReview>;
  /** Listens to the films and reads their subtitles (#600); defaults to this computer's tools. */
  hearing?: FilmHearing;
  /** Says in the conversation what was measured on the finished video (#603). */
  tellMeasured?: (productionId: string, facts: readonly string[]) => Promise<void>;
  /** Narration engines and the narration check; defaults to the installation's (#348). Tests pass stand-ins. */
  narration?: () => NonNullable<PassDeps["narration"]>;
  /**
   * Reads the source library a run made from a collection researches (#471),
   * once before each of its passes; defaults to that collection as the media
   * registry holds it now. Null when it cannot be read: the pass then stops
   * for want of a library and buys nothing. `startedAt` is when the production
   * was made: scene summaries written later are left out, because they arrive by
   * themselves and would change what its claims were checked against. Tests
   * pass a fixture library.
   */
  library?: (collectionId: string, startedAt?: string) => Promise<SourceLibrary | null>;
  /** What the library has seen of its videos, to choose footage by (#536); absent, footage is taken near each scene's evidence. */
  moments?: PassDeps["moments"];
  /** The motion graphics a run may choose from (#531); defaults to the person's library. */
  graphics?: PassDeps["graphics"];
}

export interface RunStatus {
  run: RunRecord;
  /** Whether a pass is running in this process now. */
  active: boolean;
  report: ReconcileReport | null;
  /** While a pass runs: when it started, the steps it has run so far, in order, and the phase it is in, named by its kind of step (#498). */
  progress?: { startedAt: string; steps: ReportStep[]; current: StepKind | null } | null;
}

/**
 * When a waiting pass should run after another notice (pure, for tests). An
 * edit notice postpones a pass only edits asked for, which is the debounce,
 * up to the deadline; a pass asked for at once (delay 0: a history command,
 * Resume, a follow-up pass) is never postponed, and any notice can bring a
 * pass forward.
 */
export function planTimer(pending: { fireAt: number; urgent: boolean } | null, now: number, delayMs: number, deadline: number): "keep" | { fireAt: number; urgent: boolean } {
  const fireAt = Math.min(now + delayMs, deadline);
  const urgent = delayMs === 0;
  if (pending && pending.urgent && pending.fireAt <= fireAt) return "keep";
  return { fireAt, urgent: urgent || (pending !== null && pending.urgent) };
}

interface Entry {
  running: Promise<void> | null;
  /** The pass running now, so the run's status can say what it has done so far (#498). */
  pass?: Pass | null;
  dirty: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** When the pending timer must fire at the latest (epoch ms), however many notices arrive. */
  deadline: number | null;
  /** When the pending timer fires (epoch ms). */
  fireAt: number | null;
  /** Whether the pending timer was asked for at once (history, Resume, a follow-up pass): never postponed. */
  urgent: boolean;
  abort: AbortController | null;
  /** What asked for the pending timer; the pass is labelled with it. */
  trigger: string;
  /** What asked for the pass that follows the running one; anything but an edit outranks an edit. */
  followUp: string | null;
  /** Stops in progress: until each has written `stopped`, nothing schedules a pass. */
  stopping: number;
  /** The tail of this production's Stops and Resumes, which run one at a time in the order they were pressed. */
  control: Promise<void>;
  /** Stops and Resumes queued or running on `control`. */
  queued: number;
}

export type ControlResult = { ok: true; status: RunStatus } | { ok: false; code: "not_found" | "no_run" | "already_started" | "invalid_budget" | "nothing_to_retry"; message: string };

function log(event: string, fields: Record<string, unknown>): void {
  console.info(JSON.stringify({ component: "video-autopilot", event, ...fields }));
}

export class AutopilotController {
  readonly instance = randomUUID();
  readonly service: ProductionService;
  private readonly entries = new Map<string, Entry>();
  /** Notices still reading the run record, per production; `idle()` waits for them. */
  private readonly reading = new Map<string, number>();
  /** Set by `shutdown()`: from then on nothing schedules a pass. */
  private closed = false;
  /** The runs waiting for their footage's sound, by production, each with its next look (#544). */
  private readonly listening = new Map<string, ReturnType<typeof setTimeout>>();
  /** The productions whose finished video waits until editing stops, each with when that is (#556). */
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly now: () => string;
  private readonly brand: (brandId: string) => Promise<BrandFacts | null>;
  private readonly routes: NonNullable<ControllerOptions["routes"]>;

  // Only what the controller needs, in true private fields: it never keeps the
  // store itself, so the store's history commands are not reachable through it.
  readonly #tuning: Pick<ControllerOptions, "debounceMs" | "maxWaitMs" | "renderIdleMs" | "pollMs" | "soundPollMs" | "checkRender" | "search" | "retrieve" | "narration" | "moments" | "graphics" | "watchDraft" | "hearing" | "tellMeasured">;
  readonly #library: (collectionId: string, startedAt?: string) => Promise<SourceLibrary | null>;
  readonly #unreachable: (mediaIds: readonly string[]) => Promise<Set<string>>;
  readonly #media: Pick<MediaRegistry, "get">;
  readonly #filmSound: (mediaId: string, signal?: AbortSignal) => Promise<FilmSound>;

  constructor(options: ControllerOptions) {
    this.#tuning = { debounceMs: options.debounceMs, maxWaitMs: options.maxWaitMs, renderIdleMs: options.renderIdleMs, pollMs: options.pollMs, soundPollMs: options.soundPollMs, checkRender: options.checkRender, search: options.search, retrieve: options.retrieve, narration: options.narration, moments: options.moments, graphics: options.graphics, watchDraft: options.watchDraft, hearing: options.hearing ?? createFilmHearing(options.media), tellMeasured: options.tellMeasured };
    this.now = options.now ?? (() => new Date().toISOString());
    this.#library = options.library ?? ((collectionId, startedAt) => readCollectionLibrary(options.media, collectionId, startedAt));
    this.#unreachable = (mediaIds) => options.media.unreachable(mediaIds);
    this.#media = options.media;
    this.#filmSound = (mediaId, signal) => filmSoundOf(options.media, mediaId, signal);
    this.service = new ProductionService(options.store, options.media, options.renders, this.now);
    this.brand =
      options.brand ??
      (async (brandId) => {
        const brand = await getBrandById(brandId);
        return brand ? { name: brand.name, colors: brand.colors, ...(brand.narration ? { narration: brand.narration } : {}), look: { colors: brand.colors, fonts: brand.fonts } } : null;
      });
    this.routes = options.routes ?? (() => loadRoutes(options.dataDir));
  }

  private ledger(productionId: string): Ledger {
    return new Ledger(this.service.storeRoot, productionId, this.instance);
  }

  private entry(productionId: string): Entry {
    let e = this.entries.get(productionId);
    if (!e) {
      e = { running: null, dirty: false, timer: null, deadline: null, fireAt: null, urgent: false, abort: null, trigger: "start", followUp: null, stopping: 0, control: Promise.resolve(), queued: 0 };
      this.entries.set(productionId, e);
    }
    return e;
  }

  /** The run as a person should see it; a `running` record with no pass here reads as interrupted. */
  async status(productionId: string): Promise<RunStatus | null> {
    const ledger = this.ledger(productionId);
    const run = await ledger.readRun();
    if (!run) return null;
    const e = this.entries.get(productionId);
    // A pass is active while it runs or is about to: a scheduled timer counts.
    const active = e?.running != null || e?.timer != null;
    // The wait for editing to stop is lost with the server; the finished video it was for is still due.
    if (run.state === "idle" && run.renderDue && !active && this.#tuning.renderIdleMs && !this.settling.has(productionId)) this.settle(productionId);
    const shown = run.state === "running" && !active ? { ...run, state: "interrupted" as const, reason: "the server stopped while this run was working; press Resume to go on" } : run;
    return { run: shown, active, report: await ledger.latestReport(), progress: e?.pass ? e.pass.progress() : null };
  }

  /** Creates the run for a production that has none and starts its first pass. */
  async start(productionId: string, capUsd = DEFAULT_BUDGET_USD, options: { pipeline?: "narrated"; choosesGraphics?: true; directs?: true; watches?: true; narrationCapCharacters?: number; source?: { collectionId: string; mediaIds?: string[]; choosesFootage?: true; readsSeen?: true; treats?: true; correctsOnly?: true; steadySound?: true; craft?: true } } = {}): Promise<ControlResult> {
    if (!validBudget(capUsd)) return { ok: false, code: "invalid_budget", message: `the budget must be more than $0 and at most $${MAX_BUDGET_USD}` };
    const narrationCap = options.narrationCapCharacters;
    if (narrationCap !== undefined && !validNarrationCap(narrationCap)) return { ok: false, code: "invalid_budget", message: NARRATION_CAP_RULE };
    const loaded = await this.service.load(productionId);
    if (loaded.status !== "ok") return { ok: false, code: "not_found", message: "no such production" };
    const ledger = this.ledger(productionId);
    if (await ledger.readRun()) return { ok: false, code: "already_started", message: "this production already has an automatic run" };
    const run = ledger.newRun(capUsd, this.now(), narrationCap ?? 0);
    run.continuedAtGeneration = loaded.state.generation;
    run.state = "running";
    if (options.pipeline === "narrated") run.pipeline = "narrated";
    if (options.choosesGraphics) run.choosesGraphics = true;
    if (options.directs) run.directs = true;
    if (options.watches) run.watches = true;
    // Kept for the run's life, like the pipeline (#471).
    if (options.source) run.source = { collectionId: options.source.collectionId, ...(options.source.mediaIds ? { mediaIds: [...options.source.mediaIds] } : {}), ...(options.source.choosesFootage ? { choosesFootage: true } : {}), ...(options.source.readsSeen ? { readsSeen: true } : {}), ...(options.source.treats ? { treats: true } : {}), ...(options.source.correctsOnly ? { correctsOnly: true } : {}), ...(options.source.steadySound ? { steadySound: true } : {}), ...(options.source.craft ? { craft: true } : {}) };
    await ledger.writeRun(run);
    log("run_started", { productionId, capUsd, narrationCapCharacters: narrationCap ?? null, pipeline: run.pipeline ?? "outline", collectionId: run.source?.collectionId ?? null, scopedMedia: run.source?.mediaIds?.length ?? null });
    this.schedule(productionId, "start", 0);
    return { ok: true, status: (await this.status(productionId))! };
  }

  /**
   * After a change set, history command or run end someone else applied: one
   * coalesced pass. Edits are debounced; a history command asks for a pass at
   * once, because its pause depends on a pass seeing it.
   */
  notify(productionId: string, cause: "edit" | "history" = "edit", options: { soon?: boolean } = {}): void {
    if (this.closed) return;
    this.reading.set(productionId, (this.reading.get(productionId) ?? 0) + 1);
    void (async () => {
      const run = await this.ledger(productionId).readRun();
      if (!run || !FOLLOWS_EDITS.has(run.state)) return;
      if (run.state === "running" && this.entries.get(productionId)?.running == null) return; // interrupted: waits for Resume
      this.schedule(productionId, cause, cause === "history" || options.soon ? 0 : this.#tuning.debounceMs ?? NOTIFY_DEBOUNCE_MS);
    })()
      .catch((error) => log("notify_failed", { productionId, name: (error as Error)?.name }))
      .finally(() => {
        const left = (this.reading.get(productionId) ?? 1) - 1;
        if (left > 0) this.reading.set(productionId, left);
        else this.reading.delete(productionId);
      });
  }

  /**
   * Stops the run: no pass is scheduled from the moment Stop is pressed until
   * it has written `stopped`, so a notice during its wait cannot start one, and
   * a pass that was about to start finds the run stopped (see `drive`).
   */
  async stop(productionId: string): Promise<ControlResult> {
    const e = this.entry(productionId);
    // Counted at once, before Stop waits its turn, so no pass is scheduled from the moment it is pressed.
    e.stopping++;
    let found: boolean;
    try {
      found = await this.inTurn(e, () => this.halt(productionId, e));
    } finally {
      e.stopping--;
      this.release(productionId, e);
    }
    if (!found) return { ok: false, code: "no_run", message: "this production has no automatic run" };
    log("run_stopped", { productionId });
    return { ok: true, status: (await this.status(productionId))! };
  }

  /** Runs a Stop's or a Resume's work after every one pressed before it on this production, so the later press wins. */
  private inTurn<T>(e: Entry, work: () => Promise<T>): Promise<T> {
    e.queued++;
    const result = e.control.then(work);
    e.control = result.then(
      () => undefined,
      () => undefined
    );
    return result.finally(() => {
      e.queued--;
    });
  }

  /** Forgets a production's entry once nothing is pending, queued or running for it, so a Stop or Resume of a production without a run leaves nothing behind. */
  private release(productionId: string, e: Entry): void {
    if (e.stopping === 0 && e.queued === 0 && !e.running && !e.timer && this.entries.get(productionId) === e) this.entries.delete(productionId);
  }

  /** Stop's work: false when the production has no run. */
  private async halt(productionId: string, e: Entry): Promise<boolean> {
    const ledger = this.ledger(productionId);
    if (!(await ledger.readRun())) return false;
    this.cancelPending(e);
    e.abort?.abort();
    if (e.running) await e.running;
    this.stopListening(productionId);
    this.stopSettling(productionId);
    await ledger.updateRun((latest) => (latest!.state === "stopped" ? latest! : { ...latest!, state: "stopped", reason: null, updatedAt: this.now() }));
    return true;
  }

  /** Drops a pending timer and any follow-up pass. */
  private cancelPending(e: Entry): void {
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
    e.deadline = null;
    e.fireAt = null;
    e.urgent = false;
    e.followUp = null;
    e.dirty = false;
  }

  /**
   * Resume, or Continue after a history command: go on from the production as
   * it is now, whose generation becomes the run's starting point. Pressed while
   * a pass is pending or running, it is recorded all the same; the running pass
   * adopts it when it next saves, and one more pass follows, which goes on only
   * if the running pass left the run listening: a failure, budget stop or stop
   * that pass ends in waits for a Resume pressed after it (#366). Stops and
   * Resumes of one production take turns in the order they were pressed, so
   * the later press wins. A warning that the narration is expected to miss
   * the brief's length is accepted when the latest report is the pass's that
   * gave it and shows it, so the next pass narrates those scenes as they are
   * (#402); a warning no report has shown yet (a pass still running, or one a
   * restart interrupted) is not, and waits for a Resume after it is shown.
   */
  async resume(productionId: string): Promise<ControlResult> {
    const e = this.entry(productionId);
    try {
      return await this.inTurn(e, () => this.resumeNow(productionId));
    } finally {
      this.release(productionId, e);
    }
  }

  private async resumeNow(productionId: string): Promise<ControlResult> {
    const ledger = this.ledger(productionId);
    const status = await this.status(productionId);
    // Every state can be resumed: a `running` record with no pass here reads as interrupted.
    if (!status) return { ok: false, code: "no_run", message: "this production has no automatic run" };
    const loaded = await this.service.load(productionId);
    if (loaded.status !== "ok") return { ok: false, code: "not_found", message: "no such production" };
    const active = status.active;
    // The person accepts the length warning only by a Resume after its report shows it (#402).
    const shown = status.report?.findings.some((f) => f.code === LENGTH_WARNING) ? status.report.pass : null;
    await ledger.updateRun((run) => ({
      ...run!,
      ...(active ? {} : { state: "running" as const, reason: null }),
      continuedAtGeneration: Math.max(run!.continuedAtGeneration, loaded.state.generation),
      historyHold: null,
      ...(run!.lengthWarning && run!.lengthWarning.pass === shown ? { lengthWarning: { ...run!.lengthWarning, accepted: true } } : {}),
      updatedAt: this.now(),
    }));
    log("run_resumed", { productionId, from: status.run.state });
    this.schedule(productionId, "resume", 0);
    return { ok: true, status: (await this.status(productionId))! };
  }

  /**
   * The person's "Try once more" for a scene whose take the narration engine
   * charged for and did not deliver (#366): grants the next pass one more
   * send of that exact request, kept beside any other scene's, then resumes
   * the run as Resume does. Refused when the scene's latest take did not fail
   * that way, or was tried once more, which the pass records before it sends,
   * so a second press while it is out is refused too. The pass checks the
   * narration budget before sending, as for any take. Only a person may call this.
   */
  async retryNarration(productionId: string, sceneId: string): Promise<ControlResult> {
    const e = this.entry(productionId);
    try {
      return await this.inTurn(e, async () => {
        const ledger = this.ledger(productionId);
        if (!(await ledger.readRun())) return { ok: false, code: "no_run", message: "this production has no automatic run" };
        const latest = (await ledger.listSteps()).filter((r) => r.kind === "narrate" && r.unit === sceneId).sort((a, b) => a.at.localeCompare(b.at)).pop();
        const retryable = latest?.status === "failed" && latest.outputs.possiblyCharged !== "true" && Number(latest.outputs.charged ?? "0") > 0 && latest.outputs.retried !== "true";
        if (!retryable) return { ok: false, code: "nothing_to_retry", message: "this scene has no narration the engine charged for and did not deliver that can be tried once more" };
        await ledger.updateRun((run) => ({ ...run!, narrationRetries: { ...run!.narrationRetries, [sceneId]: latest.fingerprint }, updatedAt: this.now() }));
        log("narration_retry_granted", { productionId, sceneId });
        return this.resumeNow(productionId);
      });
    } finally {
      this.release(productionId, e);
    }
  }

  /** The person asked for a change after being told the length it comes to and that these scenes are spoken again (#556): a length warning for buying them with these `words`, and nothing else, is accepted as it is found. */
  async acceptLength(productionId: string, words: Readonly<Record<string, string>>): Promise<void> {
    const ledger = this.ledger(productionId);
    if (await ledger.readRun()) await ledger.updateRun((r) => ({ ...r!, lengthGranted: { id: randomUUID(), words: { ...r!.lengthGranted?.words, ...words } }, updatedAt: this.now() }));
  }

  /** Whether a forward edit is followed by itself in this state; anything else waits for the person's Resume. */
  static follows(state: RunRecord["state"]): boolean {
    return FOLLOWS_EDITS.has(state);
  }

  async setBudget(productionId: string, capUsd: number): Promise<ControlResult> {
    if (!validBudget(capUsd)) return { ok: false, code: "invalid_budget", message: `the budget must be more than $0 and at most $${MAX_BUDGET_USD}` };
    const ledger = this.ledger(productionId);
    const run = await ledger.readRun();
    if (!run) return { ok: false, code: "no_run", message: "this production has no automatic run" };
    await ledger.updateRun((onDisk) => {
      const latest = onDisk ?? run;
      return { ...latest, budget: { ...latest.budget, capUsd }, updatedAt: this.now() };
    });
    log("budget_changed", { productionId, capUsd });
    return { ok: true, status: (await this.status(productionId))! };
  }

  /**
   * Sets the run's narration cap, in characters (#348). A run that is idle
   * or waiting narrates at once (with no cap it made the silent version, the
   * person's choice until now); a pass running now reads the cap from disk
   * before each take and is followed by one more pass, so a cap set while it
   * ran is acted on unless that pass failed or stopped at a cap; such a run,
   * like one stopped for any reason, goes on only when the person presses
   * Resume, as for the dollar cap.
   */
  async setNarrationBudget(productionId: string, characters: number): Promise<ControlResult> {
    if (!validNarrationCap(characters)) return { ok: false, code: "invalid_budget", message: NARRATION_CAP_RULE };
    const ledger = this.ledger(productionId);
    const run = await ledger.readRun();
    if (!run) return { ok: false, code: "no_run", message: "this production has no automatic run" };
    const saved = await ledger.updateRun((onDisk) => {
      const latest = onDisk ?? run;
      return { ...latest, budget: { ...latest.budget, narrationCapCharacters: characters }, updatedAt: this.now() };
    });
    log("narration_budget_changed", { productionId, narrationCapCharacters: characters });
    // A record that says running with no pass in this process is an interrupted run, which only Resume continues.
    const running = saved.state === "running" && this.entries.get(productionId)?.running;
    if (saved.state === "idle" || saved.state === "waiting" || running) this.schedule(productionId, "narration_budget", 0);
    return { ok: true, status: (await this.status(productionId))! };
  }

  /**
   * Aborts every pass in this process and waits for them (test restarts); a
   * pass aborted this way records its run as stopped. The controller is closed
   * for good: a notice still reading the run, or arriving later, starts nothing.
   */
  async shutdown(): Promise<void> {
    this.closed = true;
    for (const e of this.entries.values()) {
      this.cancelPending(e);
      e.abort?.abort();
    }
    await Promise.all([...this.entries.values()].map((e) => e.running));
    for (const productionId of [...this.listening.keys()]) this.stopListening(productionId);
    for (const productionId of [...this.settling.keys()]) this.stopSettling(productionId);
    this.entries.clear();
  }

  /** Resolves once no notice is being read and no pass is scheduled or running for the production (tests and shutdown). */
  async idle(productionId: string): Promise<void> {
    for (;;) {
      const e = this.entries.get(productionId);
      const reading = (this.reading.get(productionId) ?? 0) > 0;
      if (!reading && (!e || (!e.running && !e.timer))) return;
      if (e?.running) await e.running;
      else await new Promise((r) => setTimeout(r, 20));
    }
  }

  private schedule(productionId: string, trigger: string, delayMs: number): void {
    if (this.closed) return;
    const e = this.entry(productionId);
    if (e.stopping > 0) return;
    this.stopSettling(productionId);
    if (e.running) {
      const follow = trigger === "resume" ? RESUME_WHILE_RUNNING : trigger;
      if (e.followUp === null || e.followUp === "edit" || REVIVES.has(follow)) e.followUp = follow;
      e.dirty = true;
      return;
    }
    const now = Date.now();
    e.deadline ??= now + (this.#tuning.maxWaitMs ?? NOTIFY_MAX_WAIT_MS);
    const plan = planTimer(e.timer && e.fireAt !== null ? { fireAt: e.fireAt, urgent: e.urgent } : null, now, delayMs, e.deadline);
    if (plan === "keep") {
      if (REVIVES.has(trigger)) e.trigger = trigger;
      return;
    }
    if (e.timer) clearTimeout(e.timer);
    e.trigger = trigger;
    e.fireAt = plan.fireAt;
    e.urgent = plan.urgent;
    e.timer = setTimeout(() => {
      e.timer = null;
      e.deadline = null;
      e.fireAt = null;
      e.urgent = false;
      if (this.closed || e.stopping > 0) return;
      // The label is fixed when the timer fires, so a later notice cannot relabel this pass.
      const firedBy = e.trigger;
      // The abort handle exists before any await, so a Stop at any moment reaches the pass.
      e.abort = new AbortController();
      // A pass that fails even to record its failure (its run record cannot be
      // written) is logged here, never left as an unhandled rejection; the run
      // then reads as interrupted and resumes when the person asks.
      e.running = this.drive(productionId, firedBy, e.abort.signal)
        .catch((error: unknown) => log("pass_crashed", { productionId, name: error instanceof Error ? error.name : "unknown" }))
        .finally(() => {
        e.running = null;
        e.abort = null;
        if (e.dirty) {
          e.dirty = false;
          const followUp = e.followUp ?? "edit";
          e.followUp = null;
          this.schedule(productionId, followUp, 0);
        }
      });
    }, Math.max(0, plan.fireAt - now));
  }

  /** The run's collection as the library holds it now, or null when it cannot be read; the failure is logged by name only. */
  private async readLibrary(productionId: string, collectionId: string, startedAt?: string): Promise<SourceLibrary | null> {
    try {
      return await this.#library(collectionId, startedAt);
    } catch (error) {
      log("library_unreadable", { productionId, collectionId, name: error instanceof Error ? error.name : "unknown" });
      return null;
    }
  }

  /**
   * The media the production draws on. `needed`: its own media and, while it cannot be told which footage it rests on
   * (its sources are not there yet, or one is in nothing that can be read now), everything research would read. `read`:
   * the media its sources were read from. A source is told by what can still be read: its transcript is one of the
   * collection's, or, for notes of what is seen (#537), each passage quoted from them is in the note of one of its videos.
   * A video read before its drive went `away` may still be known, so its notes do not count.
   */
  private async drawnOn(source: NonNullable<RunRecord["source"]>, library: SourceLibrary, production: Production, away: ReadonlySet<string> = new Set()): Promise<{ needed: string[]; read: string[] }> {
    const own = production.media.map((m) => m.mediaId);
    const collection = source.mediaIds ?? library.collection(source.collectionId)?.mediaIds ?? [];
    const sources = production.research?.sources ?? [];
    const chunks = chunksByBlob(library, source.collectionId);
    const from = sources.filter(isTranscriptSource).map((s) => chunks.get(s.blob)?.mediaId);
    const seen = new Map(sources.filter(isSeenSource).map((s) => [s.id, s.title]));
    if (seen.size > 0) {
      const held = await this.#tuning.moments?.holds(collection);
      const notes = new SeenNotes((held?.watched ?? []).filter((u) => !away.has(u.mediaId)), held?.nameOf ?? (() => ""));
      for (const claim of production.research?.claims ?? [])
        for (const e of claim.evidence ?? []) if (seen.has(e.sourceId)) from.push(notes.of(e.quote, seen.get(e.sourceId)!)?.mediaId);
    }
    const read = new Set(from.filter((mediaId): mediaId is string => mediaId !== undefined));
    const known = sources.some((s) => isTranscriptSource(s) || isSeenSource(s)) && !from.includes(undefined);
    return { needed: [...new Set(known ? own : [...collection, ...own])], read: [...read] };
  }

  /**
   * Whether footage the production draws on is on a drive that is away (#505).
   * Its analyses are away with it, and to a pass that looks like a transcript
   * that no longer says what was quoted: claims would lose their support,
   * lines would be rewritten at a cost, and scenes would lose their footage.
   * So no pass runs until the drive is back. Media of the collection the
   * production does not draw on never hold it: what counts is its own media,
   * the footage its sources were read from, and, before there are any,
   * everything research would read (`drawnOn`).
   */
  private async footageAway(source: NonNullable<RunRecord["source"]>, library: SourceLibrary, production: Production): Promise<boolean> {
    const collection = source.mediaIds ?? library.collection(source.collectionId)?.mediaIds ?? [];
    const away = await this.#unreachable([...new Set([...collection, ...production.media.map((m) => m.mediaId)])]);
    return away.size > 0 && (await this.drawnOn(source, library, production, away)).needed.some((mediaId) => away.has(mediaId));
  }

  /**
   * Why the run must wait for the sound of footage it draws on (#544), or null. Until the film's own sound is chosen and
   * heard, the library may hold the words of a commentary, which research would pay to read, or none, which would cost
   * claims their support. What a person must do is said before what only takes time.
   */
  private async soundHold(mediaIds: readonly string[], library: SourceLibrary | null, signal?: AbortSignal): Promise<string | null> {
    let hearing = false;
    for (const mediaId of mediaIds) {
      if (signal?.aborted) return null;
      const sound = await this.#filmSound(mediaId, signal);
      const record = await this.#media.get(mediaId);
      if (sound === "unreadable") return SOUND_UNREADABLE(record?.originalName ?? "a video");
      if (sound === "unheard") return SOUND_UNHEARD(record?.originalName ?? "a video");
      // The library in hand can have been read just before the sound was chosen or its transcript was there.
      const held = library?.analysis(mediaId);
      const stale = library !== null && !!record?.facts.audio?.track && !(held && hearsFilm(held.analysers.transcript, record));
      hearing ||= sound === "hearing" || stale;
    }
    return hearing ? SOUND_HEARING : null;
  }

  /** Looks at the footage a run waits for until what it waits for changes, then asks for a pass, which goes on or says what is wrong now. */
  private listen(productionId: string, mediaIds: readonly string[], reason: string): void {
    this.stopListening(productionId);
    if (this.closed) return;
    const timer = setTimeout(() => {
      void this.soundHold(mediaIds, null)
        .catch(() => reason)
        .then((now) => {
          // Stopped, resumed or passed over since.
          if (this.listening.get(productionId) !== timer) return;
          if (now === reason) return this.listen(productionId, mediaIds, reason);
          this.stopListening(productionId);
          this.schedule(productionId, "footage_sound", 0);
        });
    }, this.#tuning.soundPollMs ?? SOUND_POLL_MS);
    timer.unref?.();
    this.listening.set(productionId, timer);
  }

  /** Makes the finished video once no edit has come for a while (#556). Lost with the server, and begun again when the run is next read (`status`). */
  private settle(productionId: string): void {
    this.stopSettling(productionId);
    if (this.closed) return;
    const timer = setTimeout(() => {
      this.settling.delete(productionId);
      this.schedule(productionId, EDITING_STOPPED, 0);
    }, this.#tuning.renderIdleMs ?? 0);
    timer.unref?.();
    this.settling.set(productionId, timer);
  }

  private stopSettling(productionId: string): void {
    clearTimeout(this.settling.get(productionId));
    this.settling.delete(productionId);
  }

  private stopListening(productionId: string): void {
    clearTimeout(this.listening.get(productionId));
    this.listening.delete(productionId);
  }

  /** Whether an edit or a history command waits for the running pass to end. */
  private editWaits(productionId: string): boolean {
    const e = this.entries.get(productionId);
    return e !== undefined && e.dirty && (e.followUp === "edit" || e.followUp === "history");
  }

  /** Runs passes until one ends without a concurrent change, holding the production's lease. */
  private async drive(productionId: string, trigger: string, signal: AbortSignal): Promise<void> {
    const ledger = this.ledger(productionId);
    if (!(await ledger.acquire())) {
      log("lease_held", { productionId });
      return;
    }
    this.stopListening(productionId);
    try {
      let firedBy = trigger;
      // What this drive follows: once a draft was looked at, no longer the edit that began it (#584).
      let follows = trigger;
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        const onDisk = await ledger.readRun();
        if (!onDisk || signal.aborted) return;
        // Stop is checked inside the record's own update, so a Stop written in between is never overwritten.
        const run = await ledger.updateRun((r) => (r!.state === "stopped" || (!REVIVES.has(trigger) && !FOLLOWS_EDITS.has(r!.state)) ? r! : { ...r!, state: "running", reason: null, ...(follows === "edit" ? { editOpen: true as const } : {}) }));
        if (run.state !== "running") return;
        const routes = await this.routes();
        if (!routes.ok) {
          await ledger.updateRun((r) => ({ ...r!, state: "failed", reason: `the model configuration is not valid: ${routes.message}`, updatedAt: this.now() }));
          return;
        }
        const loaded = await this.service.load(productionId);
        const brandId = loaded.status === "ok" ? loaded.state.history.current.brandId : "default";
        const brand = (await this.brand(brandId)) ?? { name: "Brand", colors: null };
        // A run made from a collection reads it once per pass, so a pass never sees two versions of it; a run without one reads nothing.
        const read = run.source ? await this.readLibrary(productionId, run.source.collectionId, loaded.status === "ok" ? loaded.state.history.current.createdAt : undefined) : null;
        // A run scoped to some media reads the collection narrowed to them (#498), so every stage sees only those.
        const library = read && run.source?.mediaIds ? scopeLibrary(read, run.source.collectionId, run.source.mediaIds) : read;
        // As this video reads it (#600): its sources are the documents its films' own subtitles made.
        const corrected = library && (await libraryOf(run, library, ledger, productionId));
        if (run.source && corrected && loaded.status === "ok" && (await this.footageAway(run.source, corrected, loaded.state.history.current))) {
          log("footage_away", { productionId, collectionId: run.source.collectionId });
          await ledger.updateRun((r) => (r!.state === "stopped" ? r! : { ...r!, state: "waiting", reason: FOOTAGE_AWAY, updatedAt: this.now() }));
          return;
        }
        if (run.source && library && loaded.status === "ok") {
          const { needed, read: cited } = await this.drawnOn(run.source, corrected ?? library, loaded.state.history.current);
          // Only the collection's footage is read, so other media the production uses hold nothing here.
          const inCollection = new Set(library.collection(run.source.collectionId)?.mediaIds ?? []);
          const mediaIds = [...new Set([...needed, ...cited])].filter((mediaId) => inCollection.has(mediaId));
          const hold = await this.soundHold(mediaIds, library, signal);
          if (hold !== null && !signal.aborted) {
            log("footage_sound_waits", { productionId, collectionId: run.source.collectionId });
            await ledger.updateRun((r) => (r!.state === "stopped" ? r! : { ...r!, state: "waiting", reason: hold, updatedAt: this.now() }));
            this.listen(productionId, mediaIds, hold);
            return;
          }
        }
        const pass = new Pass(
          {
            service: this.service,
            ledger,
            runtime: new ModelRuntime(routes.routes),
            brand,
            signal,
            now: this.now,
            log,
            pollMs: this.#tuning.pollMs,
            checkRender: this.#tuning.checkRender,
            search: this.#tuning.search ?? (() => configuredSearchProviders({ claudeAvailable: isClaudeAvailable() })),
            retrieve: this.#tuning.retrieve,
            narration: (this.#tuning.narration ?? defaultNarration)(),
            ...(library ? { library } : {}),
            ...(this.#tuning.hearing ? { hearing: this.#tuning.hearing } : {}),
            ...(this.#tuning.moments ? { moments: this.#tuning.moments } : {}),
            graphics: this.#tuning.graphics ?? libraryGraphics,
            // A later pass that finishes what an edit asked for (after Resume, or once editing stopped) belongs to that edit too;
            // what the person asks for otherwise, as narration by its budget, is a step of its own.
            followsEdit: (last) => follows === "edit" || this.editWaits(productionId) || (last === "person" && (follows === "history" || (run.editOpen === true && follows !== "start" && follows !== "narration_budget"))),
            ...(this.#tuning.tellMeasured ? { tellMeasured: (facts) => this.#tuning.tellMeasured!(productionId, facts) } : {}),
            ...(this.#tuning.watchDraft ? { watchDraft: (look, stop) => this.#tuning.watchDraft!(productionId, look, stop) } : {}),
            ...(this.#tuning.renderIdleMs ? { deferRender: trigger === "edit" || trigger === "history", superseded: () => this.editWaits(productionId) } : {}),
          },
          run,
          productionId,
          firedBy
        );
        const entry = this.entries.get(productionId);
        if (entry) entry.pass = pass;
        let outcome: Awaited<ReturnType<Pass["execute"]>>;
        try {
          outcome = await pass.execute();
        } finally {
          if (entry && entry.pass === pass) entry.pass = null;
        }
        log("pass_finished", { productionId, pass: outcome.report.pass, state: outcome.run.state, ran: outcome.report.steps.filter((s) => s.outcome === "ran").length, costUsd: outcome.report.costUsd });
        firedBy = outcome.again ? "draft" : "retry";
        // Watching the draft goes round a few times, counted by the run itself: none of them is a failed try.
        if (outcome.again) {
          follows = firedBy;
          attempt = -1;
          continue;
        }
        if (!outcome.retry) {
          if (this.#tuning.renderIdleMs && outcome.run.renderDue && outcome.run.state === "idle" && !this.editWaits(productionId)) this.settle(productionId);
          return;
        }
      }
      await ledger.updateRun((r) => ({ ...r!, state: "waiting", reason: "the production kept changing; the next edit tries again", updatedAt: this.now() }));
    } finally {
      await ledger.release();
    }
  }
}

/** The libraries in use, by what they hold: the runs and reviews of one collection read the same one. */
const inUse = new Map<string, WeakRef<SourceLibrary>>();

/** The source library holding one collection as the registry has it now (#471): the collection's record and its media's analyses. A collection no longer stored reads as an empty library, which research reports in its own words. With `startedAt`, without the scene summaries written after it. */
export async function readCollectionLibrary(media: MediaRegistry, collectionId: string, startedAt?: string): Promise<SourceLibrary> {
  const collection = await new CollectionStore(media).get(collectionId);
  const read = createSourceLibrary(await readLibrarySnapshot(media, collection ? [collection] : [], startedAt));
  for (const [version, held] of inUse) if (!held.deref()) inUse.delete(version);
  const same = inUse.get(read.version)?.deref();
  if (!same) inUse.set(read.version, new WeakRef(read));
  return same ?? read;
}

const NARRATION_CAP_RULE = `the narration cap must be a whole number of characters from 1 to ${MAX_NARRATION_CHARACTERS}`;

function validNarrationCap(characters: number): boolean {
  return Number.isSafeInteger(characters) && characters >= 1 && characters <= MAX_NARRATION_CHARACTERS;
}

/** The installation's narration: its engines from the server environment (the key never leaves the server), and whisper.cpp for the check. */
export function defaultNarration(): NonNullable<PassDeps["narration"]> {
  return { installation: narrationInstallation(), engine: (name) => engineFor(name), transcriber: whisperTranscriber(), draftVoice: async () => (await localVoiceList())?.[0] ?? null };
}

function validBudget(capUsd: number): boolean {
  return typeof capUsd === "number" && Number.isFinite(capUsd) && capUsd > 0 && capUsd <= MAX_BUDGET_USD;
}

const controllers: Map<string, AutopilotController> = ((globalThis as { __creatorbrioAutopilot?: Map<string, AutopilotController> }).__creatorbrioAutopilot ??= new Map());

/** The one controller for a data directory. */
export function autopilotController(options: ControllerOptions): AutopilotController {
  const key = path.resolve(/*turbopackIgnore: true*/ options.dataDir);
  let controller = controllers.get(key);
  if (!controller) {
    controller = new AutopilotController(options);
    controllers.set(key, controller);
  }
  return controller;
}
