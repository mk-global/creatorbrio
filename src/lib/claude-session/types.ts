/**
 * A lasting conversation with Claude, as it is kept and shown: what was said,
 * what Claude did, where the work stands and what it used. Whatever gives
 * Claude a conversation, a project or one video, adds its own fields to
 * `SessionRecord`. Shared by the server and the pages, so it imports nothing
 * that runs.
 */
import type { ProcessOwner } from "@/lib/video/process-owner";

/** `held`: it cannot go on until something outside it changes, which `held` says. */
export type SessionState = "working" | "waiting" | "stopped" | "held" | "finished";
export type HeldCode = "plan_limit" | "paid_usage" | "no_subscription" | "unavailable" | "allowance" | "repeating" | "failed" | "interrupted";

export interface SessionMessage<Context = unknown> {
  id: string;
  from: "person" | "claude";
  text: string;
  at: string;
  /** What came along with the person's words. */
  context?: Context;
  /** Not given to Claude yet. */
  waiting?: true;
}

/** One line of what Claude is doing, in words a person reads. */
export interface SessionActivity {
  at: string;
  kind: "doing" | "changed" | "thought" | "looked";
  text: string;
  /** What the line is about, such as what was saved. */
  about?: string;
}

export interface SessionRecord<Context = unknown> {
  format: 1;
  id: string;
  createdAt: string;
  updatedAt: string;
  state: SessionState;
  held: { code: HeldCode; message: string; until: string | null } | null;
  owner: (ProcessOwner & { instance: string }) | null;
  /**
   * The Claude session that has the conversation, and its use in dollars:
   * `usdBefore` by the sessions before it and by calls beside it, `usd` as it
   * last said itself, `cut` estimated for stretches that were stopped before
   * they said so, `running` for the one under way.
   */
  session: { id: string; started: boolean; usdBefore: number; usd: number; cut: number; running: number };
  spent: { usd: number; allowanceUsd: number };
  /** The latest ones; `earlier` others, which were said before them, are kept beside the record. */
  messages: SessionMessage<Context>[];
  earlier?: number;
  /** Claude's own notebook: what has to outlive the session. */
  notes: string;
}

export const SESSION_LIMITS = { message: 20_000, /** Of Claude's, which nobody typed. */ answer: 100_000, messages: 400, notes: 24_000, activity: 400, activityText: 1_000 } as const;

/** Everything a new record begins with, for work that may use `allowanceUsd`. */
export const newSession = (id: string, sessionId: string, at: string, allowanceUsd: number): SessionRecord<never> => ({
  format: 1, id, createdAt: at, updatedAt: at, state: "waiting", held: null, owner: null,
  session: { id: sessionId, started: false, usdBefore: 0, usd: 0, cut: 0, running: 0 },
  spent: { usd: 0, allowanceUsd }, messages: [], notes: "",
});

/** What the work used so far, kept whenever a part of it changes. */
export function counted(r: SessionRecord<unknown>): void {
  const { usdBefore, usd, cut, running } = r.session;
  r.spent.usd = usdBefore + usd + cut + running;
}
