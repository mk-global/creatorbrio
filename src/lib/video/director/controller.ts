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
import { answerTo, unrecorded } from "./checks";
import { videoInWords } from "./describe";
import { Desk, type DirectorDeps } from "./desk";
import type { CallTool } from "./mcp";
import { briefInWords, GO_ON, handover, NOT_FINISHED, PRESSED, WAIT } from "./prompt";
import { ToolRefusal } from "./read";
import { runStretch, type RunStretch, type StretchEnd } from "./session";
import { AlreadyDirected, counted } from "./store";
import { Handing, Repeating, Toolbox } from "./tools";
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
/** A stretch that used less than this did nothing. */
const NOTHING_USD = 0.01;
/** How long a tool that was at work when its stretch ended is waited for. */
const TOOLS_END_MS = 30_000;

const ALL_USED = `Claude has used $${MAX_BUDGET_USD} on this video, the most one video may use. The video stays as it is, and you can go on editing and export it yourself.`;
const HELD: Record<HeldCode, string> = {
  plan_limit: "Your Claude plan's limit is reached. Claude goes on by itself when it resets, while CreatorBrio is open.",
  paid_usage: "Your Claude plan is at or near its limit, and what follows would be paid extra usage, which CreatorBrio never uses. Continue when the plan has reset, or turn extra usage off in your claude.ai settings, which can take up to an hour to be noticed here.",
  no_subscription: "Claude Code is not signed in with a Claude plan on this computer. Sign in, then continue.",
  unavailable: "Claude Code could not be asked on this computer. Check that it is installed and signed in, then continue.",
  allowance: "This video has used what it may use of your Claude plan. Everything made so far is here. Allow it more to go on.",
  repeating: "Claude was going round in circles, so the work was stopped. Say what you would like, or continue.",
  failed: "Claude could not be reached several times. Everything made so far is here. Continue to try again.",
  interrupted: "CreatorBrio was closed while Claude worked. Everything made so far is here. Continue when you like.",
};

/** The plan does not always say when it resets; then nothing goes on by itself. */
const RESET_UNKNOWN = "Your Claude plan's limit is reached. Everything made so far is here. Continue when your plan has reset.";

export type DirectorRefusalCode = "not_directed" | "already_directed" | "elsewhere" | "invalid";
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

const ELSEWHERE = "Another CreatorBrio on this computer works on this video. Use that one, or close it.";

interface Work {
  stop: AbortController;
  /** What Claude is told first, when there is something to tell. */
  input: string | null;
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

  /** Takes up the waits for the plan that a restart broke off; `origin` is where this server answers now. */
  async start(origin?: string): Promise<void> {
    for (const id of await this.deps.files.list()) {
      const record = await this.deps.files.read(id).catch(() => null);
      if (record?.state !== "held" || record.held?.code !== "plan_limit") continue;
      this.resumeAt(record, origin);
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
    const record: DirectorRecord = {
      format: 1,
      productionId,
      createdAt: at,
      updatedAt: at,
      brief,
      state: "waiting",
      held: null,
      owner: null,
      session: { id: randomUUID(), started: false, usdBefore: 0, usd: 0, cut: 0, running: 0 },
      spent: { usd: 0, allowanceUsd: settings.allowanceUsd },
      narration: { cap: settings.narrationCharacters, used: 0, uncertain: 0, reserved: {} },
      messages: [],
      notes: "",
      facts: [],
      findings: null,
      accepted: [],
      render: null,
      whole: null,
      watched: {},
      factsChecked: null,
      finished: null,
      seenGeneration: loaded.state.generation,
      origin: settings.origin,
    };
    await files.create(record).catch((error: unknown) => {
      if (error instanceof AlreadyDirected) throw new DirectorRefused("already_directed", "Claude works on this video already.");
      throw error;
    });
    if (brief.task === "make") await this.go(productionId);
  }

  /** What the person says reaches Claude with its next tool's answer, or wakes it. */
  async say(productionId: string, text: string, context: DirectorMessage["context"], origin: string): Promise<void> {
    const record = await this.mine(productionId);
    const message: DirectorMessage = { id: randomUUID(), from: "person", text, at: this.deps.now(), ...(context && Object.keys(context).length > 0 ? { context } : {}), waiting: true };
    await this.deps.files.update(productionId, (r) => void r.messages.push(message));
    if (this.working.has(productionId)) return;
    // What holds the work is not lifted by words: the message waits with it.
    if (record.state === "held" && (record.held?.code === "plan_limit" || record.held?.code === "allowance")) return;
    await this.go(productionId, null, origin);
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
    if (record.state === "held" && record.held?.code === "allowance" && (more.allowanceUsd ?? record.spent.allowanceUsd) - record.spent.usd < LEAST_CAP_USD) throw new DirectorRefused("invalid", "Allow this video more first.");
    await this.deps.files.update(productionId, (r) => {
      if (more.allowanceUsd !== undefined) r.spent.allowanceUsd = more.allowanceUsd;
      if (more.narrationCharacters === undefined || more.narrationCharacters === r.narration.cap) return;
      r.narration.cap = more.narrationCharacters;
      r.narration.unheard = true;
    });
    const work = this.working.get(productionId);
    if (work) {
      if ((await this.deps.files.read(productionId))?.state === "working") return;
      await work.done; // It rests already and is only putting its things away.
    }
    await this.go(productionId, record.state === "waiting" || record.state === "finished" ? PRESSED : GO_ON, origin);
  }

  async view(productionId: string): Promise<DirectorView | null> {
    const { files, store, media } = this.deps;
    const record = await files.read(productionId);
    if (!record) return null;
    const working = this.working.has(productionId);
    const lost = record.state === "working" && !working && !this.elsewhere(record);
    const desk = new Desk(this.deps, productionId, new AbortController().signal);
    const loaded = await store.load(productionId);
    const doc = loaded.status === "ok" ? loaded.state.history.current : null;
    const own = doc ? await new Narrator(desk).ownVoice(doc) : null;
    const voices = doc ? [...new Set(doc.timeline.tracks.flatMap((t) => (t.kind === "audio" && t.role === "voice" ? t.clips.map((c) => c.source.mediaId) : [])))] : [];
    const takes = new Map((await Promise.all(voices.map((id) => media.get(id).catch(() => null)))).flatMap((r) => (r ? [[r.mediaId, r] as const] : [])));
    return {
      revision: doc?.revision ?? null,
      state: lost ? "held" : record.state,
      held: lost ? { code: "interrupted", message: HELD.interrupted, until: null } : record.held,
      working: working || (record.state === "working" && !lost),
      brief: { task: record.brief.task, instruction: record.brief.instruction, length: record.brief.length, narrated: record.brief.narrated, source: record.brief.source, rules: record.brief.rules },
      messages: record.messages,
      activity: (await files.activity(productionId)).slice(-120),
      notes: record.notes,
      findings: (record.findings?.list ?? []).map((f) => ({ ...f, ...(answerTo(f, record.accepted) !== null ? { accepted: answerTo(f, record.accepted)! } : {}) })),
      measured: record.findings !== null,
      ownVoice: own !== null,
      findingsCurrent: record.findings !== null && record.findings.revision === doc?.revision,
      facts: record.facts,
      spent: record.spent,
      narration: record.brief.narrated ? { cap: record.narration.cap, used: record.narration.used, uncertain: record.narration.uncertain } : null,
      draftParts: doc ? (await unrecorded(desk, doc, takes, own)).length : 0,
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
    return record.owner !== null && record.owner.instance !== this.instance && ownerAlive(record.owner) === true;
  }

  private async mine(productionId: string): Promise<DirectorRecord> {
    const record = await this.deps.files.read(productionId);
    if (!record) throw new DirectorRefused("not_directed", "Claude does not work on this video.");
    if (record.state === "working" && !this.working.has(productionId) && this.elsewhere(record)) throw new DirectorRefused("elsewhere", ELSEWHERE);
    return record;
  }

  private async go(productionId: string, input: string | null = null, origin?: string): Promise<void> {
    if (this.working.has(productionId)) return;
    this.forgetTimer(productionId);
    let settle = () => {};
    const work: Work = { stop: new AbortController(), input, held: null, done: new Promise((resolve) => (settle = resolve)) };
    // Taken before anything is awaited, so two requests cannot both start it.
    this.working.set(productionId, work);
    const owner = { ...currentProcess(), instance: this.instance };
    try {
      if (!(await this.deps.files.claim(productionId, owner))) throw new DirectorRefused("elsewhere", ELSEWHERE);
      await this.deps.files.update(productionId, (r) => {
        r.state = "working";
        r.held = null;
        r.owner = owner;
        // Only the server that works on it says where its tools are.
        if (origin !== undefined) r.origin = origin;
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
      .finally(async () => {
        // Given back first: whoever goes on next takes it anew.
        await this.deps.files.release(productionId, this.instance).catch(() => undefined);
        this.working.delete(productionId);
        settle();
        // Something said in the very last moment wakes it again.
        void this.deps.files.read(productionId).then((r) => (r && (r.state === "waiting" || r.state === "finished") && r.messages.some((m) => m.waiting) ? this.go(productionId) : undefined)).catch(() => undefined);
      });
  }

  private async work(productionId: string, work: Work): Promise<void> {
    const { files } = this.deps;
    const signal = work.stop.signal;
    // What a server that stopped had used, as far as it was known.
    await files.update(productionId, (r) => {
      if (r.session.running === 0) return false;
      r.session.cut += r.session.running;
      r.session.running = 0;
    });
    await new Narrator(new Desk(this.deps, productionId, signal)).settleReservations();
    let nudges = 0;
    let broken = 0;
    let brokeAt = -1;
    let revision = -1;
    let { input } = work;
    while (!signal.aborted) {
      // What still works for a stretch ends with it.
      const over = new AbortController();
      const desk = new Desk(this.deps, productionId, AbortSignal.any([signal, over.signal]));
      const handing = new Handing(desk);
      const record = await desk.record();
      const left = record.spent.allowanceUsd - record.spent.usd;
      if (left < LEAST_CAP_USD) return this.end(productionId, "held", "allowance");
      const resume = record.session.started;
      const said = await handing.take({ news: false });
      const given = [...(input ? [input] : []), ...said];
      const first = (resume ? (given.length > 0 ? given : [GO_ON]) : [await this.opening(desk, record), ...given]).join("\n\n---\n\n");
      // What others changed while nobody was at work comes with the first tool's answer.
      const ended = await this.stretch({ desk, handing, over }, record, work, first, left);
      await this.account(productionId, ended);
      // What it never heard is said again.
      if (ended.begun) input = null;
      if (work.held) return this.end(productionId, "held", work.held);
      if (ended.how === "stopped" || signal.aborted) return;
      if (ended.how === "cap") {
        // What is left says whether it goes on, unless it can do nothing with it.
        if ((await desk.record()).spent.usd - record.spent.usd < NOTHING_USD) return this.end(productionId, "held", "allowance");
        continue;
      }
      if (ended.how === "refused") return this.end(productionId, "held", ended.code);
      if (ended.how === "plan_limit") return this.end(productionId, "held", "plan_limit", ended.until);
      if (ended.how === "lost") {
        // A new one cannot be lost before it began, so this does not go round.
        await this.replaceSession(productionId);
        continue;
      }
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
    const doc = await desk.doc();
    const begun = record.notes !== "" || record.messages.some((m) => m.from === "claude" || !m.waiting) || (record.brief.task === "make" && (doc.storyboard?.scenes.length ?? 0) > 0);
    if (begun) return handover(record, videoInWords(doc));
    return `${briefInWords(record)}\n\nBegin with studio_overview.`;
  }

  private async stretch({ desk, handing, over }: { desk: Desk; handing: Handing; over: AbortController }, record: DirectorRecord, work: Work, input: string, capUsd: number): Promise<StretchEnd> {
    const { files } = this.deps;
    const { productionId } = desk;
    const tools = new Toolbox(desk, handing);
    const atWork = new Set<Promise<unknown>>();
    let noted: Promise<unknown> = Promise.resolve();
    const halt = (code: HeldCode) => {
      work.held ??= code;
      work.stop.abort();
    };
    const answer: CallTool = async (name, args) => {
      try {
        const made = await tools.call(name, args);
        // What critics and searches used counts at once, not only when the stretch ends.
        const { spent } = await desk.record();
        if (spent.usd >= spent.allowanceUsd) halt("allowance");
        return made;
      } catch (error) {
        if (error instanceof Repeating) halt("repeating");
        else if (error instanceof ToolRefusal) return { content: error.message, refused: true };
        else console.error("[video director] call_failed", { productionId, tool: name, error: error instanceof Error ? error.name : "unknown" });
        throw error;
      }
    };
    const call: CallTool = (name, args) => {
      const made = answer(name, args);
      const settled = made.catch(() => undefined).finally(() => atWork.delete(settled));
      atWork.add(settled);
      return made;
    };
    const workDir = files.dir(productionId, "work");
    await mkdir(workDir, { recursive: true });
    // Stopped before it began: nothing is started to be ended at once.
    if (desk.signal.aborted) return { how: "stopped", usd: null, begun: false };
    const token = randomBytes(32).toString("base64url");
    this.grants.set(digest(token), { productionId, call });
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
        toolsAtWork: () => atWork.size,
        onThought: (text) => void files.note(productionId, "thought", text).catch(() => undefined),
        onAnswer: (id, usd) => {
          handing.answered(id);
          // Kept as it goes, so what was used is known however the stretch ends.
          noted = noted
            .then(() =>
              files.update(productionId, (r) => {
                r.session.started = true;
                r.session.running = usd;
                counted(r);
              })
            )
            .then(({ spent }) => (spent.usd >= spent.allowanceUsd ? halt("allowance") : undefined))
            .catch(() => undefined);
        },
      });
    } finally {
      this.grants.delete(digest(token));
      over.abort();
      let late: NodeJS.Timeout | undefined;
      await Promise.race([Promise.all(atWork), new Promise((resolve) => (late = setTimeout(resolve, TOOLS_END_MS)))]);
      clearTimeout(late);
      await noted;
      await handing.settled();
    }
  }

  /**
   * What the session says it used is the whole of it, earlier stretches
   * included, and takes the place of what was estimated. A stretch that was
   * ended before it said so leaves its estimate; whether the session counts
   * that one too is told from how much more it says than the last time.
   */
  private async account(productionId: string, ended: StretchEnd): Promise<void> {
    await this.deps.files.update(productionId, (r) => {
      const s = r.session;
      if (ended.begun) s.started = true;
      else if (!s.started) s.id = randomUUID(); // Nobody heard the first one: its name is not used twice.
      const { running } = s;
      s.running = 0;
      if (ended.usd === null) s.cut += running;
      else {
        if (ended.usd < s.usd) s.usdBefore += s.usd + s.cut; // It counts from nothing again.
        else if (ended.usd - s.usd < running + s.cut / 2) s.usdBefore += s.cut;
        s.cut = 0;
        s.usd = ended.usd;
      }
      counted(r);
    });
  }

  private async replaceSession(productionId: string): Promise<void> {
    await this.deps.files.update(productionId, (r) => void (r.session = { id: randomUUID(), started: false, usdBefore: r.session.usdBefore + r.session.usd + r.session.cut + r.session.running, usd: 0, cut: 0, running: 0 }));
  }

  private async end(productionId: string, state: DirectorRecord["state"], code?: HeldCode, until: number | null = null): Promise<void> {
    const record = await this.deps.files.update(productionId, (r) => {
      r.state = state;
      r.held = code ? { code, message: code === "plan_limit" && until === null ? RESET_UNKNOWN : code === "allowance" && r.spent.allowanceUsd >= MAX_BUDGET_USD ? ALL_USED : HELD[code], until: until === null ? null : new Date(until).toISOString() } : null;
      r.owner = null;
    });
    console.info("[video director] rested", { productionId, state, code: code ?? null });
    // A time that is over already was not the end of this limit: it is asked again after a pause, and not at once.
    if (code === "plan_limit") this.resumeAt(record, undefined, this.waits[1]);
  }

  private resumeAt(record: DirectorRecord, origin?: string, atLeast = 0): void {
    if (!record.held?.until) return;
    const { productionId } = record;
    this.forgetTimer(productionId);
    const wait = Math.max(atLeast, Date.parse(record.held.until) + AFTER_RESET_MS - Date.now());
    // A timer holds at most 24 days; a plan resets within one week.
    const timer = setTimeout(() => {
      this.timers.delete(productionId);
      // A limit that is over by now: the stretch it ended is still putting its things away.
      const before = this.working.get(productionId)?.done ?? Promise.resolve();
      void before.then(() => this.deps.files.read(productionId)).then((r) => (r?.state === "held" && r.held?.code === "plan_limit" ? this.go(productionId, null, origin) : undefined)).catch(() => undefined);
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
