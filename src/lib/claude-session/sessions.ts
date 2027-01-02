/**
 * Keeps Claude at work in its conversations. It decides nothing about the
 * work: it starts a session, goes on with it when there is something to go on
 * with, hands over what the person says meanwhile, and stops when the person,
 * the plan or the allowance says so. What a conversation is about, its tools
 * and its instructions come from a `Host`, such as projects or one video.
 *
 * Every stretch ends in one of a few states the person can read and act on,
 * and nothing is lost between them: the work is in its own stores, and the
 * talk, the notebook and the accounts are in the record.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";

import { currentProcess, ownerAlive } from "@/lib/video/process-owner";
import { Handing, type News } from "./handing";
import type { Served } from "./mcp";
import { ToolRefusal, type Fields } from "./read";
import type { SessionStore } from "./store";
import { runStretch, type RunStretch, type Spec, type StretchEnd } from "./stretch";
import { Toolbox, withText, type Tool, type ToolAnswer } from "./tool";
import { forgetTranscripts } from "./transcripts";
import { counted, SESSION_LIMITS, type HeldCode, type SessionMessage, type SessionRecord, type SessionState } from "./types";

/** What broke is tried again after these waits; then the person is asked. */
const RETRY_WAITS_MS = [20_000, 120_000, 600_000];
/** The plan's own clock may be a little behind. */
const AFTER_RESET_MS = 60_000;
/** Less than this is not worth a stretch. */
export const LEAST_CAP_USD = 0.5;
/** A stretch that used less than this did nothing. */
const NOTHING_USD = 0.01;
/** What Claude says on the way and is longer than this is said to the person, and not a line of what it does. */
const SPOKEN = 300;
/** How long a tool that was at work when its stretch ended is waited for. */
const TOOLS_END_MS = 30_000;
/** The same call with nothing changed in between: told at the third, and the work is held at the last. */
const TOLD_AT = 3;
const HELD_AT = 8;

const HELD: Record<HeldCode, string> = {
  plan_limit: "Your Claude plan's limit is reached. Claude goes on by itself when it resets, while CreatorBrio is open.",
  paid_usage: "Your Claude plan is at or near its limit, and what follows would be paid extra usage, which CreatorBrio never uses. Continue when the plan has reset, or turn extra usage off in your claude.ai settings, which can take up to an hour to be noticed here.",
  no_subscription: "Claude Code is not signed in with a Claude plan on this computer. Sign in, then continue.",
  unavailable: "Claude Code could not be asked on this computer. Check that it is installed and signed in, then continue.",
  allowance: "This has used what one piece of work may use of your Claude plan. Everything made so far is here. Continue to allow as much again.",
  repeating: "Claude was going round in circles, so the work was stopped. Say what you would like, or continue.",
  failed: "Claude could not be reached several times. Everything made so far is here. Continue to try again.",
  interrupted: "CreatorBrio was closed while Claude worked. Everything made so far is here. Continue when you like.",
};
/** The plan does not always say when it resets; then nothing goes on by itself. */
const RESET_UNKNOWN = "Your Claude plan's limit is reached. Everything made so far is here. Continue when your plan has reset.";
const ELSEWHERE = "Another CreatorBrio on this computer is working on this. Use that one, or close it.";

export type SessionRefusalCode = "not_found" | "already_there" | "elsewhere" | "invalid";
export class SessionRefused extends Error {
  constructor(
    readonly code: SessionRefusalCode,
    message: string
  ) {
    super(message);
  }
}

/** What one stretch works with. */
export interface Bench<R, Desk> {
  spec: Spec;
  /** The folder the CLI runs in, always the same for a conversation. */
  workDir: string;
  tools: readonly Tool<Desk>[];
  desk: Desk;
  /** What a new session is told first. One that takes the place of a lost one is told what was said and done. */
  opening(record: R): Promise<string>;
  /** What Claude has to hear beside the person's words, such as what somebody else changed. */
  news?(when: { first: boolean }): Promise<News<R> | null>;
  /** After a tool did its work: for keeping and showing what it made. */
  made?(tool: Tool<Desk>, args: Fields, answer: ToolAnswer): Promise<void>;
  /** What came back from a tool of the CLI's own, and what it was asked. */
  found?(tool: string, text: string, input: Fields): void;
  /** The person's words, as they are handed over. */
  said?(text: string): void;
  /** Changes when the work did, and then alone says so. Without it, every tool with `changes` that was not refused counts as a change. */
  stamp?(): Promise<string>;
  close?(): Promise<void>;
}

/** How a turn that ended goes on: it rests, or Claude is told something more. */
export type Rest = { state: "waiting" | "finished" } | { tell: string };

export interface Host<R extends SessionRecord, Desk> {
  /** Names what is logged. */
  log: string;
  inWords(message: SessionMessage, record: R): string;
  /** What Claude is told when it goes on without the person having said something. */
  goOn: string;
  bench(record: R, signal: AbortSignal): Promise<Bench<R, Desk>>;
  /** Before the first stretch of a piece of work. */
  starting?(id: string, signal: AbortSignal): Promise<void>;
  /** After Claude ended its turn; without it, the conversation waits for the person. `said` is null when its last word is not for the person. */
  ended?(id: string, text: string): Promise<{ said: string | null; rest: Rest }>;
  /** What a tool of the CLI's own does, in a line; null for none. */
  ownTool?(name: string, input: Fields): string | null;
  held?: Partial<Record<HeldCode, string>>;
}

export interface SessionsOptions {
  /** Claude itself; a stand-in in tests. */
  run?: RunStretch;
  retryWaitsMs?: readonly number[];
  now?(): string;
}

interface Work {
  stop: AbortController;
  /** What Claude is told first, when there is something to tell. */
  input: string | null;
  /** Why it was stopped from in here, when it was not the person. */
  held: HeldCode | null;
  /** What Claude is writing right now. */
  writing: string;
  done: Promise<void>;
}

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
class Repeating extends Error {}

export class Sessions<R extends SessionRecord, Desk> {
  private readonly instance = randomUUID();
  private readonly working = new Map<string, Work>();
  private readonly grants = new Map<string, Served>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly run: RunStretch;
  private readonly waits: readonly number[];
  private readonly now: () => string;
  /** Where this server answers, as its latest request said; Claude's tools are reached there. */
  private origin: string | null = null;

  constructor(
    readonly store: SessionStore<R>,
    private readonly host: Host<R, Desk>,
    options: SessionsOptions = {}
  ) {
    this.run = options.run ?? runStretch;
    this.waits = options.retryWaitsMs ?? RETRY_WAITS_MS;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** Every request says where this server answers; the first one takes up the waits for the plan that a restart broke off. */
  seenAt(origin: string): this {
    const first = this.origin === null;
    this.origin = origin;
    if (first) void this.takeUp().catch((error: unknown) => console.error(`[${this.host.log}] start_failed`, { error: error instanceof Error ? error.name : "unknown" }));
    return this;
  }

  private async takeUp(): Promise<void> {
    for (const id of await this.store.list()) {
      const record = await this.store.read(id).catch(() => null);
      if (record?.state === "held" && record.held?.code === "plan_limit") this.resumeAt(record);
    }
  }

  // -- What the person does --------------------------------------------------

  async create(record: R): Promise<void> {
    await this.store.create(record);
  }

  /** What the person says reaches Claude with its next tool's answer, or wakes it. `moreUsd` is what it may use from here on, at least. */
  async say(id: string, text: string, { context, moreUsd = 0 }: { context?: unknown; moreUsd?: number } = {}): Promise<void> {
    await this.mine(id);
    const message: SessionMessage = { id: randomUUID(), from: "person", text, at: this.now(), ...(context === undefined ? {} : { context }), waiting: true };
    const record = await this.store.update(id, (r) => {
      r.messages.push(message);
      this.allow(r, moreUsd);
    });
    if (this.working.has(id)) return;
    // What holds the work is not lifted by words: the message waits with it.
    if (record.state === "held" && record.held?.code === "plan_limit" && record.held.until && Date.parse(record.held.until) > Date.now()) return;
    if (record.spent.allowanceUsd - record.spent.usd < LEAST_CAP_USD) return;
    await this.go(id);
  }

  async stop(id: string): Promise<void> {
    await this.mine(id);
    this.forgetTimer(id);
    const work = this.working.get(id);
    work?.stop.abort();
    await work?.done;
    await this.store.update(id, (r) => {
      if (r.state !== "working" && r.held?.code !== "plan_limit") return false;
      r.state = "stopped";
      r.held = null;
      r.owner = null;
    });
  }

  /** Ends the conversation and takes away what was kept of it. Work in other stores stays; anything a host keeps in the conversation's own folder goes with it. */
  async remove(id: string): Promise<void> {
    await this.stop(id);
    // Taken first, so no other server begins on it meanwhile.
    if (!(await this.store.claim(id, { ...currentProcess(), instance: this.instance }))) throw new SessionRefused("elsewhere", ELSEWHERE);
    // The conversation itself goes last: when what is elsewhere cannot be taken away, it is still there to be deleted again.
    await forgetTranscripts(id);
    await this.store.remove(id);
  }

  /** A change of the person's to the record, such as another name. Not while another server works on it: each writes the record whole. */
  async change(id: string, change: (record: R) => void | false): Promise<R> {
    await this.mine(id);
    return this.store.update(id, change);
  }

  /**
   * Goes on after a stop, a hold or an interruption, or begins. `change` is
   * what the person allows with it, kept in the same step; a refusal changes
   * nothing. `tell` is what Claude is told instead of the host's own words;
   * null for nothing, as at the very beginning.
   */
  async goOn(id: string, { moreUsd = 0, tell, change }: { moreUsd?: number; tell?: string | null; change?: (record: R) => void } = {}): Promise<void> {
    await this.mine(id);
    let enough = false;
    await this.store.update(id, (r) => {
      change?.(r);
      this.allow(r, moreUsd);
      enough = r.spent.allowanceUsd - r.spent.usd >= LEAST_CAP_USD;
      return enough ? undefined : false;
    });
    if (!enough) throw new SessionRefused("invalid", "Allow this more first.");
    const work = this.working.get(id);
    if (work) {
      if ((await this.store.read(id))?.state === "working") return;
      await work.done; // It rests already and is only putting its things away.
    }
    await this.go(id, tell === undefined ? this.host.goOn : tell);
  }

  /** How it stands, also when the server that worked on it is gone. */
  standing(record: R): { state: SessionState; held: SessionRecord["held"]; working: boolean; writing: string } {
    const work = this.working.get(record.id);
    const lost = record.state === "working" && !work && !this.elsewhere(record);
    return {
      state: lost ? "held" : record.state,
      held: lost ? { code: "interrupted", message: this.why("interrupted"), until: null } : record.held,
      working: record.state === "working" && !lost,
      writing: work?.writing ?? "",
    };
  }

  /** The tools a token opens, for as long as the stretch lasts that it was made for. */
  servedTo(token: string): Served | null {
    return this.grants.get(digest(token)) ?? null;
  }

  /** For tests and shutdown: until nothing is at work. */
  async settled(id: string): Promise<void> {
    await this.working.get(id)?.done;
  }

  /** Stops everything at work and waits for it. */
  async shutdown(): Promise<void> {
    for (const id of [...this.timers.keys()]) this.forgetTimer(id);
    await Promise.all([...this.working.keys()].map((id) => this.stop(id)));
  }

  // -- Keeping it going ------------------------------------------------------

  private why(code: HeldCode): string {
    return this.host.held?.[code] ?? HELD[code];
  }

  private allow(r: R, moreUsd: number): void {
    r.spent.allowanceUsd = Math.max(r.spent.allowanceUsd, r.spent.usd + moreUsd);
  }

  private elsewhere(record: R): boolean {
    return record.owner !== null && record.owner.instance !== this.instance && ownerAlive(record.owner) === true;
  }

  private async mine(id: string): Promise<R> {
    const record = await this.store.read(id);
    if (!record) throw new SessionRefused("not_found", "There is no such conversation.");
    if (record.state === "working" && !this.working.has(id) && this.elsewhere(record)) throw new SessionRefused("elsewhere", ELSEWHERE);
    return record;
  }

  private async go(id: string, input: string | null = null): Promise<void> {
    if (this.working.has(id)) return;
    this.forgetTimer(id);
    let settle = () => {};
    const work: Work = { stop: new AbortController(), input, held: null, writing: "", done: new Promise((resolve) => (settle = resolve)) };
    // Taken before anything is awaited, so two requests cannot both start it.
    this.working.set(id, work);
    const owner = { ...currentProcess(), instance: this.instance };
    try {
      if (!(await this.store.claim(id, owner))) throw new SessionRefused("elsewhere", ELSEWHERE);
      await this.store.update(id, (r) => {
        r.state = "working";
        r.held = null;
        r.owner = owner;
      });
    } catch (error) {
      this.working.delete(id);
      settle();
      throw error;
    }
    void this.work(id, work)
      .catch(async (error: unknown) => {
        console.error(`[${this.host.log}] work_failed`, { id, error: error instanceof Error ? error.name : "unknown", code: (error as NodeJS.ErrnoException)?.code ?? null });
        await this.end(id, "held", "failed").catch(() => undefined);
      })
      .finally(async () => {
        // Given back first: whoever goes on next takes it anew.
        await this.store.release(id, this.instance).catch(() => undefined);
        this.working.delete(id);
        settle();
        // Something said in the very last moment wakes it again.
        void this.store.read(id).then((r) => (r && (r.state === "waiting" || r.state === "finished") && r.messages.some((m) => m.waiting) ? this.go(id) : undefined)).catch(() => undefined);
      });
  }

  private async work(id: string, work: Work): Promise<void> {
    const { store, host } = this;
    const signal = work.stop.signal;
    // What a server that stopped had used, as far as it was known.
    await store.update(id, (r) => {
      if (r.session.running === 0) return false;
      r.session.cut += r.session.running;
      r.session.running = 0;
    });
    await host.starting?.(id, signal);
    let broken = 0;
    let { input } = work;
    while (!signal.aborted) {
      const record = (await store.read(id))!;
      const left = record.spent.allowanceUsd - record.spent.usd;
      if (left < LEAST_CAP_USD) return this.end(id, "held", "allowance");
      const { ended, changed } = await this.stretch(record, work, input, left);
      await this.account(id, ended);
      // What it never heard is said again.
      if (ended.begun) input = null;
      if (work.held) return this.end(id, "held", work.held);
      if (ended.how === "stopped" || signal.aborted) return;
      if (ended.how === "cap") {
        // What is left says whether it goes on, unless it can do nothing with it.
        if ((await store.read(id))!.spent.usd - record.spent.usd < NOTHING_USD) return this.end(id, "held", "allowance");
        continue;
      }
      if (ended.how === "refused") return this.end(id, "held", ended.code);
      if (ended.how === "plan_limit") return this.end(id, "held", "plan_limit", ended.until);
      if (ended.how === "lost") {
        // A new one cannot be lost before it began, so this does not go round.
        await this.replaceSession(id);
        continue;
      }
      if (ended.how === "broke") {
        if (changed) broken = 0;
        if (broken >= this.waits.length) return this.end(id, "held", "failed");
        // The last try is a new session that is told what was done: the old one may be what cannot be gone on with.
        if (broken === this.waits.length - 1 && !ended.outside) await this.replaceSession(id);
        const wait = this.waits[broken++];
        await store.note(id, "doing", `${ended.outside ? "Claude cannot be reached just now" : "Claude was cut short"}. Trying again ${wait < 60_000 ? "in a moment" : `in ${Math.round(wait / 60_000)} minutes`}`);
        await this.pause(wait, signal);
        continue;
      }
      broken = 0;
      const { said, rest } = (await host.ended?.(id, ended.text)) ?? { said: ended.text, rest: { state: "waiting" as const } };
      if (said) await this.spoken(id, said);
      if ((await store.read(id))!.messages.some((m) => m.waiting)) continue;
      if ("state" in rest) return this.end(id, rest.state);
      input = rest.tell;
    }
  }

  private async stretch(record: R, work: Work, input: string | null, capUsd: number): Promise<{ ended: StretchEnd; changed: boolean }> {
    const { store, host } = this;
    const { id } = record;
    // What still works for a stretch ends with it.
    const over = new AbortController();
    const signal = AbortSignal.any([work.stop.signal, over.signal]);
    if (this.origin === null) throw new Error("nothing said where this server answers");
    const bench = await host.bench(record, signal);
    const handing = new Handing<R>(
      store,
      id,
      (m) => {
        bench.said?.(m.text);
        return host.inWords(m, record);
      },
      bench.news?.bind(bench)
    );
    const atWork = new Set<Promise<unknown>>();
    let noted: Promise<unknown> = Promise.resolve();
    let changed = false;
    const halt = (code: HeldCode) => {
      work.held ??= code;
      work.stop.abort();
    };
    const note = (kind: "doing" | "thought", line: string) => void store.note(id, kind, line).catch(() => undefined);

    const asked = new Map<string, number>();
    // A tool that may change something often does not, such as one that says what is still missing.
    const began = (await bench.stamp?.().catch(() => null)) ?? null;
    let stamp = began;
    const repeated = async (name: string, args: unknown): Promise<number> => {
      const at = (await bench.stamp?.()) ?? null;
      if (at !== stamp) asked.clear();
      stamp = at;
      const key = `${name} ${JSON.stringify(args)}`;
      const times = (asked.get(key) ?? 0) + 1;
      asked.set(key, times);
      if (times >= HELD_AT) throw new Repeating();
      return times;
    };
    const toolbox = new Toolbox<Desk>({
      tools: bench.tools,
      desk: bench.desk,
      signal,
      log: host.log,
      before: async (tool, args) => {
        const line = tool.doing(args);
        if (line) note("doing", line);
      },
      after: async (tool, answer, args) => {
        if (!bench.stamp && tool.changes && !answer.refused) {
          changed = true;
          asked.clear();
        }
        await bench.made?.(tool, args, answer);
        return answer;
      },
    });
    const answered = async (name: string, args: unknown): Promise<ToolAnswer> => {
      try {
        const again = await repeated(name, args);
        const answer = await toolbox.call(name, args);
        const told = again >= TOLD_AT ? [`You have asked exactly this ${again} times and nothing changed in between. Do something else.`] : [];
        // After the tool: what was said while it ran comes with its answer.
        const extra = [...(await handing.take()), ...told];
        // What the tool itself used counts at once, not only when the stretch ends.
        const { spent } = (await store.read(id))!;
        if (spent.usd >= spent.allowanceUsd) halt("allowance");
        return extra.length > 0 ? { ...answer, content: withText(answer.content, extra.join("\n\n")) } : answer;
      } catch (error) {
        if (error instanceof Repeating) halt("repeating");
        else if (error instanceof ToolRefusal) return { content: error.message, refused: true };
        else console.error(`[${host.log}] call_failed`, { id, tool: name, error: error instanceof Error ? error.name : "unknown" });
        throw error;
      }
    };
    const call: Served["call"] = (name, args) => {
      const made = answered(name, args);
      const settled = made.catch(() => undefined).finally(() => atWork.delete(settled));
      atWork.add(settled);
      return made;
    };

    const resume = record.session.started;
    const token = randomBytes(32).toString("base64url");
    let ended: StretchEnd = { how: "stopped", usd: null, begun: false };
    try {
      const given = [...(input ? [input] : []), ...(await handing.take({ first: true }))];
      const first = resume ? (given.length > 0 ? given : [host.goOn]) : [await bench.opening(record), ...given];
      await mkdir(bench.workDir, { recursive: true });
      // Stopped before it began: nothing is started to be ended at once.
      if (signal.aborted) return { ended, changed };
      this.grants.set(digest(token), { name: bench.spec.server.name, tools: bench.tools, call });
      ended = await this.run({
        spec: bench.spec,
        origin: this.origin,
        workDir: bench.workDir,
        privateDir: store.dir(id),
        token,
        sessionId: record.session.id,
        resume,
        input: first.join("\n\n---\n\n"),
        capUsd,
        signal,
        toolsAtWork: () => atWork.size,
        onThought: (text) => {
          if (text.length <= SPOKEN) return note("thought", text);
          noted = noted.then(() => this.spoken(id, text)).catch(() => undefined);
        },
        onWriting: (text) => void (work.writing = text),
        onFound: (tool, text, input) => bench.found?.(tool, text, input),
        onTool: (name, args) => {
          const line = host.ownTool?.(name, args);
          if (line) note("doing", line);
        },
        onAnswer: (answer, usd) => {
          handing.answered(answer);
          // Kept as it goes, so what was used is known however the stretch ends.
          noted = noted
            .then(() =>
              store.update(id, (r) => {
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
      work.writing = "";
      if (bench.stamp) changed = (await bench.stamp().catch(() => began)) !== began;
      await bench.close?.().catch(() => undefined);
    }
    return { ended, changed };
  }

  /** Claude's words, as the person reads them. */
  private async spoken(id: string, text: string): Promise<void> {
    await this.store.update(id, (r) => void r.messages.push({ id: randomUUID(), from: "claude", text: text.slice(0, SESSION_LIMITS.answer), at: this.now() }));
  }

  /**
   * What the session says it used is the whole of it, earlier stretches
   * included, and takes the place of what was estimated. A stretch that was
   * ended before it said so leaves its estimate; whether the session counts
   * that one too is told from how much more it says than the last time.
   */
  private async account(id: string, ended: StretchEnd): Promise<void> {
    await this.store.update(id, (r) => {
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

  private async replaceSession(id: string): Promise<void> {
    await this.store.update(id, (r) => void (r.session = { id: randomUUID(), started: false, usdBefore: r.session.usdBefore + r.session.usd + r.session.cut + r.session.running, usd: 0, cut: 0, running: 0 }));
  }

  private async end(id: string, state: SessionState, code?: HeldCode, until: number | null = null): Promise<void> {
    const record = await this.store.update(id, (r) => {
      r.state = state;
      r.held = code ? { code, message: code === "plan_limit" && until === null ? RESET_UNKNOWN : this.why(code), until: until === null ? null : new Date(until).toISOString() } : null;
      r.owner = null;
    });
    console.info(`[${this.host.log}] rested`, { id, state, code: code ?? null });
    // A time that is over already was not the end of this limit: it is asked again after a pause, and not at once.
    if (code === "plan_limit") this.resumeAt(record, this.waits[1]);
  }

  private resumeAt(record: R, atLeast = 0): void {
    if (!record.held?.until) return;
    const { id } = record;
    this.forgetTimer(id);
    const wait = Math.max(atLeast, Date.parse(record.held.until) + AFTER_RESET_MS - Date.now());
    // A timer holds at most 24 days; a plan resets within one week.
    const timer = setTimeout(() => {
      this.timers.delete(id);
      // A limit that is over by now: the stretch it ended is still putting its things away.
      const before = this.working.get(id)?.done ?? Promise.resolve();
      void before.then(() => this.store.read(id)).then((r) => (r?.state === "held" && r.held?.code === "plan_limit" ? this.go(id) : undefined)).catch(() => undefined);
    }, Math.min(wait, 2 ** 31 - 1));
    timer.unref();
    this.timers.set(id, timer);
  }

  private forgetTimer(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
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
