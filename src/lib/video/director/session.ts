/**
 * One stretch of Claude's work on a video (#622): the Claude CLI, on the
 * person's subscription and nothing else (`runOnSubscription`), going on with
 * the video's own session. It has the studio's tools and web search, and no
 * others: no shell, no files, no settings or memory of the person's. The
 * tools are reached at this server with a token that holds for this video and
 * this stretch, and that only the CLI's own process is given.
 */
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { extraUsageNext, planResetsAt, runOnSubscription, type SubscriptionRefusal } from "@/lib/claude-subscription";
import { parseStructuredResult, WEB_SEARCH_TOOL } from "@/lib/structured-claude";
import { DIRECTOR_PROMPT } from "./prompt";
import { isRecord } from "./read";

export const DIRECTOR_MODEL = "claude-opus-5-6";
const TOKEN_VARIABLE = "CREATORBRIO_DIRECTOR_TOKEN";
export const MCP_PATH = "/api/video/director/mcp";
/** A render of a long video is waited for in one call. */
const TOOL_TIMEOUT_MS = 3_600_000;
/** After this the session goes on in a new process; nothing is lost. */
const STRETCH_MS = 6 * 3_600_000;
/** Nothing heard and no tool at work for this long: it hangs. */
const SILENT_MS = 20 * 60_000;

export interface StretchRequest {
  origin: string;
  /** An empty folder of its own. */
  workDir: string;
  token: string;
  sessionId: string;
  resume: boolean;
  input: string;
  capUsd: number;
  signal: AbortSignal;
  /** How many tools are at work, so waiting for one is not taken for hanging. */
  toolsAtWork(): number;
  /** Something Claude wrote while it goes on working. */
  onThought(text: string): void;
  /**
   * Each time Claude answered: which answer it is, so what it was given before
   * has reached it, and about what this stretch has used so far.
   */
  onAnswer(id: string, usd: number): void;
}

/** `begun`: Claude answered something, so the session exists and has what it was given. `usd`: all the session used, when it said so; null when it was ended before, and only the estimate is known. */
export type StretchEnd = { begun: boolean; usd: number | null } & (
  | /** Claude ended its turn; `text` is its last word. */ { how: "turn"; text: string }
  /** Its share of the allowance is used. */
  | { how: "cap" }
  | { how: "plan_limit"; until: number | null }
  | { how: "refused"; code: Exclude<SubscriptionRefusal, "cancelled"> }
  | { how: "stopped" }
  /** The CLI does not have this session any more. */
  | { how: "lost" }
  | { how: "broke" }
);

export type RunStretch = (request: StretchRequest) => Promise<StretchEnd>;

const own = (name: string, fallback: string) => process.env[name]?.trim() || fallback;

/** The CLI's arguments; pinned by a test, for they are what keeps the session to its tools. */
export function stretchArgs(r: Pick<StretchRequest, "sessionId" | "resume" | "capUsd">, mcpConfig: string): string[] {
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    own("CREATORBRIO_DIRECTOR_MODEL", DIRECTOR_MODEL),
    "--effort",
    own("CREATORBRIO_DIRECTOR_EFFORT", "high"),
    "--system-prompt",
    DIRECTOR_PROMPT,
    "--tools",
    WEB_SEARCH_TOOL,
    "--allowedTools",
    "mcp__studio",
    WEB_SEARCH_TOOL,
    "--permission-mode",
    "dontAsk",
    "--max-budget-usd",
    r.capUsd.toFixed(2),
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--mcp-config",
    mcpConfig,
    "--settings",
    JSON.stringify({ autoMemoryEnabled: false, enableArtifact: false }),
    r.resume ? "--resume" : "--session-id",
    r.sessionId,
  ];
}

/** US dollars for a million tokens of `DIRECTOR_MODEL`, as published by Anthropic (read 2027-01-01). */
const PRICE = { input: 4, output: 20, read: 0.2, write5m: 5, write1h: 8 } as const;
/** What is thought before an answer is paid for and not shown: about so many tokens. */
const THOUGHT_TOKENS = 1_000;

/**
 * About what one answer cost, for as long as the session has not said it
 * itself. Its output is counted from what it wrote, because the CLI gives the
 * count from before it was written.
 */
export function estimatedUsd(message: unknown): number {
  const { usage, content } = (isRecord(message) ? message : {}) as { usage?: unknown; content?: unknown };
  const u = isRecord(usage) ? usage : {};
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  const made = isRecord(u.cache_creation) ? u.cache_creation : null;
  const hour = n(made?.ephemeral_1h_input_tokens);
  const written = Math.max(n(u.output_tokens), Math.ceil(JSON.stringify(content ?? "").length / 3.5)) + THOUGHT_TOKENS;
  return (n(u.input_tokens) * PRICE.input + n(u.cache_read_input_tokens) * PRICE.read + hour * PRICE.write1h + Math.max(0, n(u.cache_creation_input_tokens) - hour) * PRICE.write5m + written * PRICE.output) / 1_000_000;
}

const textOf = (message: Record<string, unknown>): string => {
  const content = (message.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? content.flatMap((b: { type?: unknown; text?: unknown }) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : [])).join("\n").trim() : "";
};

/** What the CLI says when it is to go on with a session it has not, which it forgets after some weeks (2.1.358, and older ones without the reason). */
const isLost = (result: { is_error?: boolean } | null): boolean => {
  const { startup_failure_reason: reason, errors } = (result ?? {}) as { startup_failure_reason?: unknown; errors?: unknown };
  return result?.is_error === true && (reason === "resume_target_not_found" || (Array.isArray(errors) && errors.some((e) => typeof e === "string" && e.startsWith("No conversation found"))));
};

export const runStretch: RunStretch = async (r) => {
  await mkdir(r.workDir, { recursive: true });
  const config = path.join(/*turbopackIgnore: true*/ path.dirname(r.workDir), `mcp-${randomUUID()}.json`);
  const silent = new AbortController();
  const signal = AbortSignal.any([r.signal, silent.signal]);
  let heard = Date.now();
  let begun = false;
  let thought = "";
  let nearPaid = false;
  /** By answer: one comes in several pieces, each with the same id and the same count of what it read. */
  const answers = new Map<string, { usd: number; content: unknown[] }>();
  const watchdog = setInterval(() => {
    if (r.toolsAtWork() > 0) heard = Date.now();
    else if (Date.now() - heard > SILENT_MS) silent.abort();
  }, 15_000);
  try {
    // The token is not in the file: the CLI puts it in from its own environment.
    await writeFile(config, JSON.stringify({ mcpServers: { studio: { type: "http", url: `${r.origin}${MCP_PATH}`, timeout: TOOL_TIMEOUT_MS, headers: { Authorization: `Bearer \${${TOKEN_VARIABLE}}` } } } }), { mode: 0o600 });
    const env = { ...process.env, [TOKEN_VARIABLE]: r.token, ENABLE_TOOL_SEARCH: "false", MAX_MCP_OUTPUT_TOKENS: "200000" };
    const made = await runOnSubscription(stretchArgs(r, config), r.workDir, r.input, STRETCH_MS, signal, env, (message, stop) => {
      heard = Date.now();
      // One call may end when the plan is nearly used and paid usage would follow; work of hours may not go on into it.
      if (message.type === "rate_limit_event" && extraUsageNext()) {
        nearPaid = true;
        return stop();
      }
      if (message.type !== "assistant") return;
      begun = true;
      const answer = (isRecord(message.message) ? message.message : {}) as { id?: unknown; content?: unknown };
      const id = typeof answer.id === "string" ? answer.id : `answer-${answers.size + 1}`;
      const content = [...(answers.get(id)?.content ?? []), ...(Array.isArray(answer.content) ? answer.content : [])];
      answers.set(id, { content, usd: estimatedUsd({ ...answer, content }) });
      r.onAnswer(id, [...answers.values()].reduce((sum, a) => sum + a.usd, 0));
      // The last thing it says is its answer and comes with the result; what comes before is said on the way.
      if (thought) r.onThought(thought);
      thought = textOf(message);
    });
    if (nearPaid) return { how: "refused", code: "paid_usage", usd: null, begun };
    if (made.refused === "cancelled") return { how: "stopped", usd: null, begun };
    if (made.refused) return { how: "refused", code: made.refused, usd: null, begun };
    const result = parseStructuredResult(made.outcome.stdout) as { subtype?: string; is_error?: boolean; result?: unknown; total_cost_usd?: number } | null;
    // Nothing is not what it used: a session that failed to begin again says so of itself.
    const usd = typeof result?.total_cost_usd === "number" && Number.isFinite(result.total_cost_usd) && result.total_cost_usd > 0 ? result.total_cost_usd : null;
    if (made.atLimit) return { how: "plan_limit", usd, begun, until: planResetsAt() };
    if (r.signal.aborted) return { how: "stopped", usd, begun };
    if (r.resume && !begun && isLost(result)) return { how: "lost", usd: null, begun };
    if (result?.subtype === "error_max_budget_usd") return { how: "cap", usd, begun };
    if (result?.subtype === "success" && result.is_error !== true && typeof result.result === "string") return { how: "turn", text: result.result.trim(), usd, begun };
    return { how: "broke", usd, begun };
  } finally {
    clearInterval(watchdog);
    await rm(config, { force: true });
  }
};
