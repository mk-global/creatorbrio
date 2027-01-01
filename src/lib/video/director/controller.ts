/**
 * Keeps Claude at work on a video (#622). It decides nothing about the video:
 * it starts the session, goes on with it when there is something to go on
 * with, and stops it when the person, the plan or the allowance says so.
 *
 * Every stretch ends in one of a few states the person can read and act on,
 * and nothing is lost between them: the video is the production, and the
 * conversation, notebook and accounts are the director's record.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";

import { currentProcess, ownerAlive } from "@/lib/video/process-owner";
import { MAX_BUDGET_USD } from "@/lib/video/autopilot/budget-limits";
import { unrecorded } from "./checks";
import { videoInWords } from "./describe";
import { Desk, type DirectorDeps } from "./desk";
import type { CallTool } from "./mcp";
import { briefInWords, GO_ON, handover, NOT_FINISHED, WAIT } from "./prompt";
import { ToolRefusal } from "./read";
import { runStretch, type RunStretch, type StretchEnd } from "./session";
import { Repeating, takeMessages, Toolbox } from "./tools";
import { DIRECTOR_LIMITS, type DirectedState, type DirectorBrief, type DirectorMessage, type DirectorRecord, type DirectorView, type HeldCode } from "./types";
import { Narrator } from "./voice";

/** How often Claude is told that the video is not finished, while it changes nothing. */
const NUDGES = 2;
/** What broke is tried again after these waits; then the person is asked. */
const RETRY_WAITS_MS = [20_000, 120_000, 600_000];
/** The plan's own clock may be a little behind. */
const AFTER_RESET_MS = 60_000;
/** Less than this is not worth a stretch. */
const LEAST_CAP_USD = 0.5;

const HELD: Record<HeldCode, string> = {
  plan_limit: "Your Claude plan's limit is reached. Claude goes on by itself when it resets, while CreatorBrio runs.",
  paid_usage: "Your Claude plan is at or near its limit, and what follows would be paid extra usage, which CreatorBrio never uses. Continue when the plan has reset, or turn extra usage off in your claude.ai settings.",
  no_subscription: "Claude Code is not signed in with a Claude plan on this computer. Sign in, then continue.",
  unavailable: "Claude Code could not be asked on this computer. Check that it is installed and signed in, then continue.",
  allowance: "This video has used what it may use of your Claude plan. Everything made so far is here. Continue to allow it more.",
  repeating: "Claude was going round in circles, so the work was stopped. Say what you would like, or continue.",
  failed: "Claude could not be reached several times. Everything made so far is here. Continue to try again.",
  interrupted: "CreatorBrio was closed while Claude worked. Everything made so far is here. Continue when you like.",
};

export type DirectorRefusalCode = "not_directed" | "already_directed" | "elsewhere" | "nothing_to_continue" | "invalid";
export class DirectorRefused extends Error {
  constructor(
    readonly code: DirectorRefusalCode,
    message: string
  ) {
    super(message);
  }
}

export interface DirectorOptions extends DirectorDeps {
  /** Claude itself; a stand-in in tests. */
  run?: RunStretch;
  retryWaitsMs?: readonly number[];
}

interface Work {
  stop: AbortController;
  /** Why it was stopped from in here, when it was not the person. */
  held: HeldCode | null;
  done: Promise<void>;
}

interface Grant {
  productionId: string;
  call: CallTool;
}

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export class Directors {
  private readonly instance = randomUUID();
  private readonly working = new Map<string, Work>();
  private readonly grants = new Map<string, Grant>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly run: RunStretch;
  private readonly waits: readonly number[];

  constructor(private readonly deps: DirectorOptions) {
    this.run = deps.run ?? runStretch;
    this.waits = deps.retryWaitsMs ?? RETRY_WAITS_MS;
  }

  /** Takes up the waits for the plan that a restart broke off. */
  async start(): Promise<void> {
    for (const id of await this.deps.files.list()) {
      const record = await this.deps.files.read(id).catch(() => null);
      if (record?.state === "held" && record.held?.code === "plan_limit") this.resumeAt(record);
    }
  }

  // -- What the person does --------------------------------------------------

  /** Gives a video to Claude. For a video made by hand nothing happens until the person says something. */
  async begin(productionId: string, brief: DirectorBrief, settings: { allowanceUsd: number; narrationCharacters: number; origin: string }): Promise<void> {
    const { files, store, now } = this.deps;
    if (await files.read(productionId)) throw new DirectorRefused("already_directed", "Claude works on this video already.");
    const loaded = await store.load(productionId);
    if (loaded.status !== "ok") throw new DirectorRefused("not_directed", "The video cannot be read.");
    const at = now();
    await files.create({
      format: 1,
      productionId,
      createdAt: at,
      updatedAt: at,
      brief,
      state: "waiting",
      held: null,
      owner: null,
      session: { id: randomUUID(), started: false, usdBefore: 0, usd: 0 },
      spent: { usd: 0, allowanceUsd: settings.allowanceUsd },
      narration: { cap: settings.narrationCharacters, used: 0, uncertain: 0, reserved: {} },
      messages: [],
      notes: "",
      facts: [],
      findings: null,
      accepted: [],
      render: null,
      whole: null,
      watched: null,
      factsChecked: null,
      finished: null,
      seenGeneration: loaded.state.generation,
      origin: settings.origin,
    });
    if (brief.task === "make") await this.go(productionId);
  }

  /** What the person says reaches Claude with its next tool's answer, or wakes it. */
  async say(productionId: string, text: string, context: DirectorMessage["context"], origin: string): Promise<void> {
    const record = await this.mine(productionId);
    const message: DirectorMessage = { id: randomUUID(), from: "person", text, at: this.deps.now(), ...(context && Object.keys(context).length > 0 ? { context } : {}), waiting: true };
    await this.deps.files.update(productionId, (r) => {
      r.messages.push(message);
      r.origin = origin;
    });
    if (this.working.has(productionId)) return;
    // What holds the work is not lifted by words: the message waits with it.
    if (record.state === "held" && (record.held?.code === "plan_limit" || record.held?.code === "allowance")) return;
    await this.go(productionId);
  }

  async stop(productionId: string): Promise<void> {
    await this.mine(productionId);
    this.forgetTimer(productionId);
    const work = this.working.get(productionId);
    work?.stop.abort();
    await work?.done;
    await this.deps.files.update(productionId, (r) => {
      if (r.state !== "working" && r.held?.code !== "plan_limit") return false;
      r.state = "stopped";
      r.held = null;
      r.owner = null;
    });
  }

  /** Goes on after a stop, a hold or an interruption; `allowanceUsd` and `narrationCharacters` are the whole new amounts. */
  async goOn(productionId: string, origin: string, more: { allowanceUsd?: number; narrationCharacters?: number } = {}): Promise<void> {
    const record = await this.mine(productionId);
    if (more.allowanceUsd !== undefined && (!Number.isFinite(more.allowanceUsd) || more.allowanceUsd <= record.spent.usd || more.allowanceUsd > MAX_BUDGET_USD)) throw new DirectorRefused("invalid", `The allowance must be more than what is used and at most $${MAX_BUDGET_USD}.`);
    await this.deps.files.update(productionId, (r) => {
      r.origin = origin;
      if (more.allowanceUsd !== undefined) r.spent.allowanceUsd = more.allowanceUsd;
      if (more.narrationCharacters !== undefined) r.narration.cap = more.narrationCharacters;
    });
    if (this.working.has(productionId)) return;
    if (record.state === "held" && record.held?.code === "allowance" && (more.allowanceUsd ?? record.spent.allowanceUsd) - record.spent.usd < LEAST_CAP_USD) throw new DirectorRefused("invalid", "Allow this video more first.");
    await this.go(productionId);
  }

  async view(productionId: string): Promise<DirectorView | null> {
    const { files, store, media } = this.deps;
    const record = await files.read(productionId);
    if (!record) return null;
    const working = this.working.has(productionId);
    const lost = record.state === "working" && !working && !this.elsewhere(record);
    const loaded = await store.load(productionId);
    const doc = loaded.status === "ok" ? loaded.state.history.current : null;
    const voices = doc ? [...new Set(doc.timeline.tracks.flatMap((t) => (t.kind === "audio" && t.role === "voice" ? t.clips.map((c) => c.source.mediaId) : [])))] : [];
    const takes = new Map((await Promise.all(voices.map((id) => media.get(id).catch(() => null)))).flatMap((r) => (r ? [[r.mediaId, r] as const] : [])));
    const accepted = new Map(record.accepted.map((a) => [a.id, a.reason]));
    return {
      revision: doc?.revision ?? null,
      state: lost ? "held" : record.state,
      held: lost ? { code: "interrupted", message: HELD.interrupted, until: null } : record.held,
      working: working || (record.state === "working" && !lost),
      brief: { task: record.brief.task, instruction: record.brief.instruction, length: record.brief.length, narrated: record.brief.narrated, source: record.brief.source, rules: record.brief.rules },
      messages: record.messages,
      activity: (await files.activity(productionId)).slice(-120),
      notes: record.notes,
      findings: (record.findings?.list ?? []).map((f) => ({ ...f, ...(accepted.has(f.id) ? { accepted: accepted.get(f.id)! } : {}) })),
      findingsCurrent: record.findings !== null && record.findings.revision === doc?.revision,
      facts: record.facts,
      spent: record.spent,
      narration: record.brief.narrated ? { cap: record.narration.cap, used: record.narration.used, uncertain: record.narration.uncertain } : null,
      draftParts: doc ? unrecorded(doc, takes, await new Narrator(new Desk(this.deps, productionId, new AbortController().signal)).ownVoice(doc)).length : 0,
      whole: record.whole,
      finished: record.finished,
    };
  }

  /** How every video stands, for the list of videos. */
  async states(): Promise<Record<string, DirectedState>> {
    const all = await Promise.all((await this.deps.files.list()).map(async (id) => [id, await this.deps.files.read(id).catch(() => null)] as const));
    return Object.fromEntries(
      all.flatMap(([id, r]) => {
        if (!r) return [];
        const lost = r.state === "working" && !this.working.has(id) && !this.elsewhere(r);
        return [[id, { task: r.brief.task, state: lost ? "held" : r.state, working: r.state === "working" && !lost, finished: r.finished?.revision ?? null, collectionId: r.brief.source?.collectionId ?? null }]];
      })
    );
  }

  /** The tools a token opens, while the stretch it was made for lasts. */
  toolsOf(token: string): CallTool | null {
    return this.grants.get(digest(token))?.call ?? null;
  }

  /** For tests and shutdown: until nothing is at work. */
  async settled(productionId: string): Promise<void> {
    await this.working.get(productionId)?.done;
  }

  /** Stops everything at work and waits for it. */
  async shutdown(): Promise<void> {
    for (const id of this.timers.keys()) this.forgetTimer(id);
    await Promise.all([...this.working.keys()].map((id) => this.stop(id)));
  }

  // -- Keeping it going ------------------------------------------------------

  private elsewhere(record: DirectorRecord): boolean {
    return record.owner !== null && record.owner.instance !== this.instance && ownerAlive(record.owner) !== false;
  }

  private async mine(productionId: string): Promise<DirectorRecord> {
    const record = await this.deps.files.read(productionId);
    if (!record) throw new DirectorRefused("not_directed", "Claude does not work on this video.");
    if (record.state === "working" && !this.working.has(productionId) && this.elsewhere(record)) throw new DirectorRefused("elsewhere", "Another CreatorBrio on this computer works on this video. Use that one, or close it.");
    return record;
  }

  private async go(productionId: string): Promise<void> {
    if (this.working.has(productionId)) return;
    this.forgetTimer(productionId);
    let settle = () => {};
    const work: Work = { stop: new AbortController(), held: null, done: new Promise((resolve) => (settle = resolve)) };
    // Taken before anything is awaited, so two requests cannot both start it.
    this.working.set(productionId, work);
    try {
      await this.deps.files.update(productionId, (r) => {
        r.state = "working";
        r.held = null;
        r.owner = { ...currentProcess(), instance: this.instance };
      });
    } catch (error) {
      this.working.delete(productionId);
      settle();
      throw error;
    }
    void this.work(productionId, work)
      .catch(async (error: unknown) => {
        console.error("[video director] work_failed", { productionId, error: error instanceof Error ? error.name : "unknown", code: (error as NodeJS.ErrnoException)?.code ?? null });
        await this.end(productionId, "held", "failed").catch(() => undefined);
      })
      .finally(() => {
        this.working.delete(productionId);
        settle();
        // Something said in the very last moment wakes it again.
        void this.deps.files.read(productionId).then((r) => (r && (r.state === "waiting" || r.state === "finished") && r.messages.some((m) => m.waiting) ? this.go(productionId) : undefined)).catch(() => undefined);
      });
  }

  private async work(productionId: string, work: Work): Promise<void> {
    const { files } = this.deps;
    const signal = work.stop.signal;
    await new Narrator(new Desk(this.deps, productionId, signal)).settleReservations();
    let nudges = 0;
    let broken = 0;
    let brokeAt = -1;
    let revision = -1;
    let input: string | null = null;
    while (!signal.aborted) {
      const desk = new Desk(this.deps, productionId, signal);
      const record = await desk.record();
      const left = record.spent.allowanceUsd - record.spent.usd;
      if (left < LEAST_CAP_USD) return this.end(productionId, "held", "allowance");
      const resume = record.session.started;
      const said = await takeMessages(desk);
      const first = resume ? (said?.text ?? input ?? GO_ON) : [await this.opening(desk, record), ...(said ? [said.text] : [])].join("\n\n---\n\n");
      // What others changed while nobody was at work comes with the first tool's answer.
      const ended = await this.stretch(desk, record, work, first, left);
      await this.account(productionId, ended, said?.ids ?? new Set());
      input = null;
      if (work.held) return this.end(productionId, "held", work.held);
      if (ended.how === "stopped" || signal.aborted) return;
      if (ended.how === "cap") continue; // What is left says whether it goes on.
      if (ended.how === "refused") return this.end(productionId, "held", ended.code);
      if (ended.how === "plan_limit") return this.end(productionId, "held", "plan_limit", ended.until);
      if (ended.how === "broke") {
        const { generation } = await desk.loaded();
        if (generation !== brokeAt) broken = 0;
        brokeAt = generation;
        if (broken >= this.waits.length) return this.end(productionId, "held", "failed");
        // The last try is a new session that is told what was done: the old one may be what cannot be gone on with.
        if (broken === this.waits.length - 1) await this.replaceSession(productionId);
        await this.pause(this.waits[broken++], signal);
        continue;
      }
      broken = 0;
      const after = await desk.record();
      const now = (await desk.doc()).revision;
      const waits = ended.text.replace(/[^A-Za-z]/g, "") === WAIT;
      if (ended.text && !waits) await files.update(productionId, (r) => void r.messages.push({ id: randomUUID(), from: "claude", text: ended.text.slice(0, DIRECTOR_LIMITS.message), at: this.deps.now() }));
      if (after.messages.some((m) => m.waiting)) continue;
      const unfinished = after.brief.task === "make" && after.finished === null;
      if (!unfinished || waits) return this.end(productionId, after.finished ? "finished" : "waiting");
      if (now !== revision) nudges = 0;
      revision = now;
      if (++nudges > NUDGES) return this.end(productionId, "waiting");
      input = NOT_FINISHED;
    }
  }

  private async opening(desk: Desk, record: DirectorRecord): Promise<string> {
    const begun = record.notes !== "" || record.session.usdBefore > 0 || record.messages.some((m) => m.from === "claude");
    if (begun) return handover(record, videoInWords(await desk.doc()));
    return `${briefInWords(record)}\n\nBegin with studio_overview.`;
  }

  private async stretch(desk: Desk, record: DirectorRecord, work: Work, input: string, capUsd: number): Promise<StretchEnd> {
    const { files } = this.deps;
    const { productionId } = desk;
    const tools = new Toolbox(desk);
    let busy = 0;
    const halt = (code: HeldCode) => {
      work.held ??= code;
      work.stop.abort();
    };
    const call: CallTool = async (name, args) => {
      busy++;
      try {
        const answer = await tools.call(name, args);
        // What critics and searches used counts at once, not only when the stretch ends.
        const { spent } = await desk.record();
        if (spent.usd >= spent.allowanceUsd) halt("allowance");
        return answer;
      } catch (error) {
        if (error instanceof Repeating) halt("repeating");
        else if (error instanceof ToolRefusal) return { content: error.message, refused: true };
        else console.error("[video director] call_failed", { productionId, tool: name, error: error instanceof Error ? error.name : "unknown" });
        throw error;
      } finally {
        busy--;
      }
    };
    const token = randomBytes(32).toString("base64url");
    this.grants.set(digest(token), { productionId, call });
    const workDir = files.dir(productionId, "work");
    await mkdir(workDir, { recursive: true });
    try {
      return await this.run({
        origin: record.origin,
        workDir,
        token,
        sessionId: record.session.id,
        resume: record.session.started,
        input,
        capUsd,
        signal: desk.signal,
        toolsAtWork: () => busy,
        onThought: (text) => void files.note(productionId, "thought", text).catch(() => undefined),
      });
    } finally {
      this.grants.delete(digest(token));
    }
  }

  /**
   * What the session says it used is the whole of it, earlier stretches
   * included. A stretch Claude never answered in leaves nothing behind: what
   * it was given is given again, to a new session when this was its first.
   */
  private async account(productionId: string, ended: StretchEnd, given: ReadonlySet<string>): Promise<void> {
    await this.deps.files.update(productionId, (r) => {
      if (ended.begun) r.session.started = true;
      else {
        for (const m of r.messages) if (given.has(m.id)) m.waiting = true;
        if (!r.session.started) r.session.id = randomUUID();
      }
      if (ended.usd === null) return;
      if (ended.usd < r.session.usd) r.session.usdBefore += r.session.usd; // It counts from nothing again.
      r.session.usd = ended.usd;
      r.spent.usd = r.session.usdBefore + ended.usd;
    });
  }

  private async replaceSession(productionId: string): Promise<void> {
    await this.deps.files.update(productionId, (r) => void (r.session = { id: randomUUID(), started: false, usdBefore: r.session.usdBefore + r.session.usd, usd: 0 }));
  }

  private async end(productionId: string, state: DirectorRecord["state"], code?: HeldCode, until: number | null = null): Promise<void> {
    const record = await this.deps.files.update(productionId, (r) => {
      r.state = state;
      r.held = code ? { code, message: HELD[code], until: until === null ? null : new Date(until).toISOString() } : null;
      r.owner = null;
    });
    console.info("[video director] rested", { productionId, state, code: code ?? null });
    if (code === "plan_limit") this.resumeAt(record);
  }

  private resumeAt(record: DirectorRecord): void {
    if (!record.held?.until) return;
    const { productionId } = record;
    this.forgetTimer(productionId);
    const wait = Math.max(0, Date.parse(record.held.until) + AFTER_RESET_MS - Date.now());
    // A timer holds at most 24 days; a plan resets within one week.
    const timer = setTimeout(() => {
      this.timers.delete(productionId);
      void this.deps.files.read(productionId).then((r) => (r?.state === "held" && r.held?.code === "plan_limit" ? this.go(productionId) : undefined)).catch(() => undefined);
    }, Math.min(wait, 2 ** 31 - 1));
    timer.unref();
    this.timers.set(productionId, timer);
  }

  private forgetTimer(productionId: string): void {
    clearTimeout(this.timers.get(productionId));
    this.timers.delete(productionId);
  }

  private pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
    });
  }
}
