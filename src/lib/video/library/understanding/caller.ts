/**
 * One call of the understanding's model (#534): pictures and words in, JSON
 * text out, through the Claude CLI and the person's Claude subscription or not
 * at all (`claude-subscription.ts`), with nothing of their settings, no tools,
 * no memory and no session. Text is all it can answer with, and the server
 * reads it as untrusted.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runOnSubscription, type SubscriptionRefusal } from "@/lib/claude-subscription";
import { parseStructuredResult } from "@/lib/structured-claude";
import { OVERRIDE_VARIABLES } from "@/lib/video/autopilot/runtime";
import type { CallOutcome } from "../scene-run";
import { UNDERSTANDING_EFFORT, UNDERSTANDING_MODEL } from "./store";

const TIMEOUT_MS = 900_000;
const MAX_OUTPUT_TOKENS = "64000";

export type ContentBlock = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: "image/jpeg"; data: string } };

export interface UnderstandingRequest {
  system: string;
  content: ContentBlock[];
  capUsd: number;
  /** The understanding's own model, effort and deadline unless a smaller question names others (`find.ts`). */
  model?: string;
  effort?: string;
  timeoutMs?: number;
}

/** How a call ended. `refused`: Claude would not take this very request, its pictures or words, and charged nothing. `account`: why the person's plan did not carry it, in words for them. `notStarted`: nothing was sent. */
export type UnderstandingOutcome = CallOutcome & { refused?: true; account?: string; notStarted?: true; cutOff?: true };

/** One call: the Claude CLI by default, a stand-in in tests. A success's `output` is the answer's text. */
export type UnderstandingCaller = (request: UnderstandingRequest, signal: AbortSignal) => Promise<UnderstandingOutcome>;

/** The API's statuses that are about the request itself: invalid, too large, unprocessable. Not those of a sign-in, a limit or an outage. */
const REFUSED_STATUS: readonly unknown[] = [400, 413, 422];
/** An account out of credit, at its spending limit or switched off is answered as an invalid request too. */
const ABOUT_THE_ACCOUNT = /credit balance|usage limit|spend(ing)? limit|organization/i;

const NOT_MADE: Record<Exclude<SubscriptionRefusal, "cancelled">, string> = {
  no_subscription: "Claude Code is not signed in with a Claude subscription, and nothing else may be used for this",
  paid_usage: "your Claude plan is at or near its limit, and what follows would be paid extra usage; if you turn that off in your claude.ai settings, this may go on within the hour",
  unavailable: "the Claude CLI could not be asked about your sign-in",
};

/** The same for a call that was stopped on its way: it had begun to use it. */
const STOPPED_ON_PAID_USAGE = "a call was stopped because it began to use paid extra usage, which may have cost a little; turn that off in your claude.ai settings to keep it at nothing";

const AT_LIMIT = "your Claude plan's usage limit is reached";

/** The CLI's arguments for one call; the pictures arrive on standard input with the words. */
export function understandingArgs(system: string, capUsd: number, model = UNDERSTANDING_MODEL, effort = UNDERSTANDING_EFFORT): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--system-prompt",
    system,
    "--tools",
    "",
    "--no-session-persistence",
    "--max-budget-usd",
    String(capUsd),
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--settings",
    JSON.stringify({ autoMemoryEnabled: false }),
    "--model",
    model,
    "--effort",
    effort,
  ];
}

/** The last result the CLI's event stream reports, or null. */
export function lastResult(stdout: string): (ReturnType<typeof parseStructuredResult> & { result?: unknown; api_error_status?: unknown; terminal_reason?: unknown }) | null {
  for (const line of stdout.trimEnd().split("\n").reverse()) {
    if (!line.includes('"type":"result"')) continue;
    return parseStructuredResult(line);
  }
  return null;
}

export function claudeUnderstandingCaller(): UnderstandingCaller {
  return async ({ system, content, capUsd, model, effort, timeoutMs = TIMEOUT_MS }, signal) => {
    const workDir = await mkdtemp(path.join(tmpdir(), "creatorbrio-understanding-"));
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CODE_MAX_OUTPUT_TOKENS: MAX_OUTPUT_TOKENS, DISABLE_PROMPT_CACHING: "1" };
      for (const name of OVERRIDE_VARIABLES) delete env[name];
      const input = `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
      const made = await runOnSubscription(understandingArgs(system, capUsd, model, effort), workDir, input, timeoutMs, signal, env);
      if (made.refused === "cancelled") return { status: "cancelled", costUsd: null, message: "stopped" };
      if (made.refused) {
        const account = made.started && made.refused === "paid_usage" ? STOPPED_ON_PAID_USAGE : NOT_MADE[made.refused];
        // Stopped on its way, what it used is not known.
        return { ...(made.started ? { status: "uncertain", costUsd: null } : { status: "failed", costUsd: 0, notStarted: true }), message: account, account };
      }
      const { outcome } = made;
      if (outcome.startError) return { status: "failed", costUsd: 0, notStarted: true, message: "the Claude CLI could not be started" };
      if (outcome.cancelled) return { status: "cancelled", costUsd: null, message: "stopped" };
      if (outcome.timedOut) return { status: "uncertain", costUsd: null, message: "the model call timed out", cutOff: true };
      const result = lastResult(outcome.stdout);
      const cost = result?.total_cost_usd;
      if (!result || typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return { status: "uncertain", costUsd: null, message: "the Claude CLI reported no cost", ...(!result && { cutOff: true as const }) };
      if (outcome.exitCode === 0 && !result.is_error && typeof result.result === "string") return { status: "succeeded", output: result.result, costUsd: cost };
      // `blocking_limit`: the CLI itself found the request too long and sent nothing.
      const refused = cost === 0 && (result.terminal_reason === "blocking_limit" || (REFUSED_STATUS.includes(result.api_error_status) && !ABOUT_THE_ACCOUNT.test(String(result.result))));
      return { status: "failed", costUsd: cost, ...(made.atLimit && { account: AT_LIMIT }), message: made.atLimit ? AT_LIMIT : result.subtype === "error_max_budget_usd" ? "the call reached its spending cap" : "the model call did not return a usable answer", ...(refused && { refused }) };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  };
}
