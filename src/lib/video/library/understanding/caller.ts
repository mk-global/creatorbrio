/**
 * One call of the understanding's model (#534): pictures and words in, JSON
 * text out, through the Claude CLI and the person's own sign-in, with nothing
 * of their settings, no tools, no memory and no session. Text is all it can
 * answer with, and the server reads it as untrusted.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseStructuredResult, runStructuredClaude } from "@/lib/structured-claude";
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
}

/** One call: the Claude CLI by default, a stand-in in tests. A success's `output` is the answer's text. */
export type UnderstandingCaller = (request: UnderstandingRequest, signal: AbortSignal) => Promise<CallOutcome>;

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
export function lastResult(stdout: string): (ReturnType<typeof parseStructuredResult> & { result?: unknown }) | null {
  for (const line of stdout.trimEnd().split("\n").reverse()) {
    if (!line.includes('"type":"result"')) continue;
    return parseStructuredResult(line);
  }
  return null;
}

export function claudeUnderstandingCaller(): UnderstandingCaller {
  return async ({ system, content, capUsd }, signal) => {
    const workDir = await mkdtemp(path.join(tmpdir(), "creatorbrio-understanding-"));
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CODE_MAX_OUTPUT_TOKENS: MAX_OUTPUT_TOKENS, DISABLE_PROMPT_CACHING: "1" };
      for (const name of OVERRIDE_VARIABLES) delete env[name];
      const input = `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
      const outcome = await runStructuredClaude(understandingArgs(system, capUsd), workDir, input, TIMEOUT_MS, signal, env);
      if (outcome.startError) return { status: "failed", costUsd: 0, message: "the Claude CLI could not be started" };
      if (outcome.cancelled) return { status: "cancelled", costUsd: null, message: "stopped" };
      if (outcome.timedOut) return { status: "uncertain", costUsd: null, message: "the model call timed out" };
      const result = lastResult(outcome.stdout);
      const cost = result?.total_cost_usd;
      if (!result || typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return { status: "uncertain", costUsd: null, message: "the Claude CLI reported no cost" };
      if (outcome.exitCode === 0 && !result.is_error && typeof result.result === "string") return { status: "succeeded", output: result.result, costUsd: cost };
      return { status: "failed", costUsd: cost, message: result.subtype === "error_max_budget_usd" ? "the call reached its spending cap" : "the model call did not return a usable answer" };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  };
}
