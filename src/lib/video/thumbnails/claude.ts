/**
 * The Thumbnail Library's calls to Claude (#609): pictures and words in, one
 * JSON answer out, on the person's Claude subscription or not at all
 * (`claude-subscription.ts`), with no tools, memory or settings of theirs.
 * Searching the web is the one call with a tool, and has only that one.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runOnSubscription } from "@/lib/claude-subscription";
import { parseStructuredResult, structuredClaudeArgs } from "@/lib/structured-claude";
import { OVERRIDE_VARIABLES } from "@/lib/video/autopilot/runtime";
import { claudeUnderstandingCaller, type ContentBlock } from "@/lib/video/library/understanding/caller";

export type FailureCode = "no_claude" | "plan" | "unusable" | "timed_out" | "refused" | "stopped" | "no_web_search";
/** Failures every further call would meet too. */
export const STOPS: readonly FailureCode[] = ["no_claude", "plan", "stopped", "no_web_search"];

export class ThumbnailFailure extends Error {
  constructor(readonly code: FailureCode, message: string) {
    super(message);
  }
}

export interface ThumbnailCall {
  system: string;
  content: ContentBlock[];
  model: string;
  effort: "low" | "medium" | "high";
  capUsd: number;
  timeoutMs: number;
  /** The web may be searched; the answer then follows this schema. */
  web?: { schema: unknown };
}
export interface ThumbnailAnswer {
  text: string;
  costUsd: number;
}
/** Told of every call that was made, whatever came of it; `outside` when it was stopped because it had begun to run on something other than the plan. */
export type Spent = (usd: number, outside?: boolean) => void;
/** One call; a stand-in in tests. */
export type ThumbnailCaller = (call: ThumbnailCall, signal: AbortSignal, spent: Spent) => Promise<ThumbnailAnswer>;

const STOPPED = () => new ThumbnailFailure("stopped", "It was stopped.");

export function claudeThumbnailCaller(): ThumbnailCaller {
  const look = claudeUnderstandingCaller();
  return async (call, signal, spent) => {
    if (signal.aborted) throw STOPPED();
    if (call.web) return searching(call, call.web.schema, signal, spent);
    const { system, content, model, effort, capUsd, timeoutMs } = call;
    const outcome = await look({ system, content, model, effort, capUsd, timeoutMs }, signal);
    // An uncertain one with something to say of the account was stopped on its way (`caller.ts`).
    if (!outcome.notStarted) spent(outcome.costUsd ?? 0, outcome.status === "uncertain" && outcome.account !== undefined);
    if (outcome.status === "succeeded") return { text: String(outcome.output), costUsd: outcome.costUsd };
    if (outcome.status === "cancelled" || signal.aborted) throw STOPPED();
    if (outcome.account) throw new ThumbnailFailure("plan", `It stopped because ${outcome.account}. What was done is kept.`);
    if (outcome.notStarted) throw new ThumbnailFailure("no_claude", "Claude Code could not be started. See Settings.");
    if (outcome.refused) throw new ThumbnailFailure("refused", "Claude did not take these pictures.");
    if (outcome.cutOff) throw new ThumbnailFailure("timed_out", "Claude did not answer in time.");
    throw new ThumbnailFailure("unusable", "Claude did not give an answer that could be used.");
  };
}

async function searching({ system, content, model, effort, capUsd, timeoutMs }: ThumbnailCall, schema: unknown, signal: AbortSignal, spent: Spent): Promise<ThumbnailAnswer> {
  const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-thumbnails-"));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of OVERRIDE_VARIABLES) delete env[name];
    const args = [...structuredClaudeArgs(dir, { systemPrompt: system, schema, budgetUsd: capUsd, tools: "web-search", stream: true }), "--model", model, "--effort", effort];
    const input = content.map((c) => (c.type === "text" ? c.text : "")).join("\n\n");
    const made = await runOnSubscription(args, dir, input, timeoutMs, signal, env);
    if (made.refused === "cancelled") throw STOPPED();
    if (made.refused) {
      if (made.started) spent(0, true);
      if (made.refused !== "paid_usage") throw new ThumbnailFailure("no_claude", "Claude Code is not signed in with a Claude subscription. See Settings.");
      throw new ThumbnailFailure("plan", made.started ? "It stopped because the search began to use paid extra usage, which may have cost a little; turn that off in your claude.ai settings to keep it at nothing. What was done is kept." : "It stopped because your Claude plan is at or near its limit. What was done is kept.");
    }
    const { outcome } = made;
    if (outcome.startError) throw new ThumbnailFailure("no_claude", "Claude Code could not be started. See Settings.");
    const result = parseStructuredResult(outcome.stdout);
    const costUsd = result?.total_cost_usd ?? 0;
    spent(costUsd);
    if (outcome.cancelled) throw STOPPED();
    if (outcome.timedOut) throw new ThumbnailFailure("timed_out", "Searching the web took too long.");
    if (made.atLimit) throw new ThumbnailFailure("plan", "Your Claude plan's usage limit is reached. What was done is kept.");
    if (result?.permission_denials?.length) throw new ThumbnailFailure("no_web_search", "Claude was not allowed to search the web.");
    if (!result || result.is_error || typeof result.structured_output !== "object" || result.structured_output === null) throw new ThumbnailFailure("unusable", "Claude's search of the web gave no answer that could be used.");
    return { text: JSON.stringify(result.structured_output), costUsd };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
