/**
 * One stretch of Claude's work: the Claude CLI, on the person's subscription
 * and nothing else (`runOnSubscription`), going on with a session of its own.
 * It has the tools it is given at this server, those of the CLI that are
 * named, and no others; no setting, memory or connector of the person's.
 *
 * The server's tools are reached with a token that holds for this stretch. It
 * is in a file only its owner can read, outside the folder Claude works in,
 * and never in the environment, which a shell of Claude's could read.
 */
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { extraUsageNext, planResetsAt, runOnSubscription, type SubscriptionRefusal } from "@/lib/claude-subscription";
import { INHERITED_ENV } from "@/lib/design-agent-profile";
import { parseStructuredResult } from "@/lib/structured-claude";
import { writeJson } from "./files";
import { estimatedUsd } from "./prices";
import { isRecord } from "./read";

export const SESSION_MODEL = "claude-opus-5-6";
/** What a tool may take, such as a render of a long video. */
const TOOL_TIMEOUT_MS = 3_600_000;
/** After this the session goes on in a new process; nothing is lost. */
const STRETCH_MS = 6 * 3_600_000;
/** Nothing heard and no tool at work for this long: it hangs. */
const SILENT_MS = 20 * 60_000;

/**
 * What the CLI has of the server's environment: enough to run, to find the
 * person's sign-in and to get through their network. Nothing else, for a shell
 * of Claude's may read it, and a server holds keys nobody here knows of.
 */
const PASSES = new Set([...INHERITED_ENV, "CLAUDE_CODE_GIT_BASH_PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE", "USERNAME", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "TEMP", "TMP"].map((n) => n.toUpperCase()));
const HERE = ["127.0.0.1", "localhost", "::1"];
export function stretchEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const passed = Object.fromEntries(Object.entries(env).filter(([name]) => PASSES.has(name.toUpperCase())));
  // The person's proxy is for the network: what goes to this server, with its token, does not pass through it.
  if (Object.keys(passed).some((name) => /^https?_proxy$/i.test(name))) {
    const direct = [...new Set([...(passed.NO_PROXY ?? "").split(","), ...(passed.no_proxy ?? "").split(",").map((h) => h.trim()), ...HERE])].filter(Boolean).join(",");
    Object.assign(passed, { NO_PROXY: direct, no_proxy: direct });
  }
  return passed as NodeJS.ProcessEnv;
}

/** How the CLI is started for a sort of conversation. */
export interface Spec {
  prompt: string;
  model: string;
  effort: string;
  /** The name Claude knows the server's tools by, and where they answer. */
  server: { name: string; path: string };
  /** The CLI's own tools it has, such as web search. */
  builtIn: readonly string[];
  /** Permission rules beside the server's tools; everything else is refused. */
  allowed: readonly string[];
  settings?: Record<string, unknown>;
  env?: Record<string, string>;
}

export interface StretchRequest {
  spec: Spec;
  origin: string;
  /** The folder it runs in, which also names the session's place: the same one every time. */
  workDir: string;
  /** Where the file with the token is for as long as it lasts: nowhere Claude can read. */
  privateDir: string;
  token: string;
  sessionId: string;
  resume: boolean;
  input: string;
  capUsd: number;
  signal: AbortSignal;
  /** How many of the server's tools are at work, so waiting for one is not taken for hanging. */
  toolsAtWork(): number;
  /** Something Claude said while it goes on working. */
  onThought(text: string): void;
  /** What Claude is writing right now, from its beginning; empty when it is done. */
  onWriting?(text: string): void;
  /** What came back from a tool of the CLI's own, such as the addresses a search found, and what it was asked. */
  onFound?(tool: string, text: string, input: Record<string, unknown>): void;
  /** A tool of the CLI's own that begins. */
  onTool?(name: string, input: Record<string, unknown>): void;
  /** Each time Claude answered: which answer it is, so what it was given before has reached it, and about what this stretch used so far. */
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
  /** `outside`: Claude could not be reached or was busy, which says nothing against the session. */
  | { how: "broke"; outside?: boolean }
);

export type RunStretch = (request: StretchRequest) => Promise<StretchEnd>;

/** The CLI's arguments; pinned by a test, for they are what keeps the session to its tools. */
export function stretchArgs(r: Pick<StretchRequest, "spec" | "sessionId" | "resume" | "capUsd">, mcpConfig: string): string[] {
  const { spec } = r;
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--include-partial-messages",
    "--verbose",
    "--model",
    spec.model,
    "--effort",
    spec.effort,
    "--system-prompt",
    spec.prompt,
    "--tools",
    ...(spec.builtIn.length > 0 ? spec.builtIn : [""]),
    "--allowedTools",
    `mcp__${spec.server.name}`,
    ...spec.allowed,
    "--permission-mode",
    "dontAsk",
    "--max-budget-usd",
    r.capUsd.toFixed(2),
    "--setting-sources",
    "",
    "--disable-slash-commands",
    "--strict-mcp-config",
    "--mcp-config",
    mcpConfig,
    "--settings",
    JSON.stringify({ autoMemoryEnabled: false, enableArtifact: false, ...spec.settings }),
    r.resume ? "--resume" : "--session-id",
    r.sessionId,
  ];
}

const textOf = (content: unknown): string => (Array.isArray(content) ? content.flatMap((b: { type?: unknown; text?: unknown }) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : [])).join("\n").trim() : "");

/** What the CLI says when it is to go on with a session it has not, which it forgets after some weeks (2.1.358, and older ones without the reason). */
const isLost = (result: { is_error?: boolean } | null): boolean => {
  const { startup_failure_reason: reason, errors } = (result ?? {}) as { startup_failure_reason?: unknown; errors?: unknown };
  return result?.is_error === true && (reason === "resume_target_not_found" || (Array.isArray(errors) && errors.some((e) => typeof e === "string" && e.startsWith("No conversation found"))));
};

export const runStretch: RunStretch = async (r) => {
  await mkdir(r.workDir, { recursive: true });
  const config = path.join(/*turbopackIgnore: true*/ r.privateDir, `mcp-${randomUUID()}.json`);
  const silent = new AbortController();
  const signal = AbortSignal.any([r.signal, silent.signal]);
  let heard = Date.now();
  let begun = false;
  let thought = "";
  let writing = "";
  let nearPaid = false;
  /** The CLI's own tools that were asked, by the id their answer comes with. */
  const used = new Map<unknown, { name: string; input: Record<string, unknown> }>();
  /** By answer: one comes in several pieces, each with the same id and the same count of what it read. */
  const answers = new Map<string, { usd: number; content: unknown[] }>();
  const watchdog = setInterval(() => {
    if (r.toolsAtWork() > 0) heard = Date.now();
    else if (Date.now() - heard > SILENT_MS) silent.abort();
  }, 15_000);
  const write = (text: string) => {
    writing = text;
    r.onWriting?.(text);
  };
  const streamed = (event: unknown) => {
    if (!isRecord(event)) return;
    if (event.type === "message_start") write("");
    const delta = isRecord(event.delta) ? event.delta : {};
    if (event.type === "content_block_delta" && delta.type === "text_delta" && typeof delta.text === "string") write(writing + delta.text);
  };
  try {
    const { name, path: at } = r.spec.server;
    await writeJson(config, { mcpServers: { [name]: { type: "http", url: `${r.origin}${at}`, timeout: TOOL_TIMEOUT_MS, headers: { Authorization: `Bearer ${r.token}` } } } });
    const env = { ...stretchEnv(process.env), ENABLE_TOOL_SEARCH: "false", MAX_MCP_OUTPUT_TOKENS: "200000", ...r.spec.env };
    const made = await runOnSubscription(stretchArgs(r, config), r.workDir, r.input, STRETCH_MS, signal, env, (message, stop) => {
      heard = Date.now();
      // One call may end when the plan is nearly used and paid usage would follow; work of hours may not go on into it.
      if (message.type === "rate_limit_event" && extraUsageNext()) {
        nearPaid = true;
        return stop();
      }
      // What an agent of Claude's own does is its business; only the conversation itself is told.
      if (typeof message.parent_tool_use_id === "string") return;
      if (message.type === "stream_event") return streamed(message.event);
      if (message.type === "user") {
        const { content } = (isRecord(message.message) ? message.message : {}) as { content?: unknown };
        for (const b of Array.isArray(content) ? content : []) {
          const tool = isRecord(b) && b.type === "tool_result" ? used.get(b.tool_use_id) : undefined;
          if (tool) r.onFound?.(tool.name, typeof b.content === "string" ? b.content : textOf(b.content), tool.input);
        }
      }
      if (message.type !== "assistant") return;
      // The CLI's own words in Claude's place, such as that it could not be reached.
      if (isRecord(message.message) && message.message.model === "<synthetic>") return;
      begun = true;
      const answer = (isRecord(message.message) ? message.message : {}) as { id?: unknown; content?: unknown };
      const id = typeof answer.id === "string" ? answer.id : `answer-${answers.size + 1}`;
      const pieces = Array.isArray(answer.content) ? answer.content : [];
      const content = [...(answers.get(id)?.content ?? []), ...pieces];
      answers.set(id, { content, usd: estimatedUsd({ ...answer, content }, r.spec.model) });
      r.onAnswer(id, [...answers.values()].reduce((sum, a) => sum + a.usd, 0));
      // The last thing it says is its answer and comes with the result; what comes before is said on the way.
      const text = textOf(pieces);
      if (thought && (text || pieces.some((b) => isRecord(b) && b.type === "tool_use"))) {
        r.onThought(thought);
        thought = "";
        write("");
      }
      if (text) thought = text;
      for (const b of pieces) {
        if (!isRecord(b) || b.type !== "tool_use" || typeof b.name !== "string" || b.name.startsWith("mcp__")) continue;
        const asked = isRecord(b.input) ? b.input : {};
        used.set(b.id, { name: b.name, input: asked });
        r.onTool?.(b.name, asked);
      }
    });
    if (nearPaid) return { how: "refused", code: "paid_usage", usd: null, begun };
    if (made.refused === "cancelled") return { how: "stopped", usd: null, begun };
    if (made.refused) return { how: "refused", code: made.refused, usd: null, begun };
    const result = parseStructuredResult(made.outcome.stdout) as { subtype?: string; is_error?: boolean; result?: unknown; total_cost_usd?: number; terminal_reason?: unknown; api_error_status?: unknown } | null;
    // Nothing is not what it used: a session that failed to begin again says so of itself.
    const usd = typeof result?.total_cost_usd === "number" && Number.isFinite(result.total_cost_usd) && result.total_cost_usd > 0 ? result.total_cost_usd : null;
    if (made.atLimit) return { how: "plan_limit", usd, begun, until: planResetsAt() };
    if (r.signal.aborted) return { how: "stopped", usd, begun };
    if (r.resume && !begun && isLost(result)) return { how: "lost", usd: null, begun };
    if (result?.subtype === "error_max_budget_usd") return { how: "cap", usd, begun };
    if (result?.subtype === "success" && result.is_error !== true && typeof result.result === "string") return { how: "turn", text: result.result.trim(), usd, begun };
    // A request that Claude calls wrong is the session's own; every other failure to get an answer is not (2.1.358).
    return { how: "broke", usd, begun, outside: result?.terminal_reason === "api_error" && result.api_error_status !== 400 && result.api_error_status !== 413 };
  } finally {
    clearInterval(watchdog);
    write("");
    await rm(config, { force: true });
  }
};
