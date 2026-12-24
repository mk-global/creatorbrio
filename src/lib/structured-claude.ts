import type { ChildProcess } from "node:child_process";
import { withoutProviderSecrets } from "@/lib/provider-secrets";
import crossSpawn from "cross-spawn";
import { getClaudePath } from "./claude-path";

/**
 * One stateless Claude CLI call that returns structured output: the launch
 * the Visual Director has always used, shared with research synthesis (#252)
 * so both keep the same isolation instead of two copies of it.
 *
 * - its only tools are Read and the structured-output channel; Read is
 *   path-scoped to a per-call working directory outside the repository.
 *   Research's web search (#256) instead has Claude Code's built-in web
 *   search as its only tool, and no Read: it returns page addresses, which
 *   the server then reads itself;
 * - no setting sources, a strict empty MCP configuration and automatic memory
 *   off, so no user-level instruction file, connector or memory reaches it;
 * - no session persistence and never `--resume`;
 * - its input arrives on stdin, never in the process arguments, and is only
 *   text: the CLI would otherwise read a file named in it as `@path`, tools or
 *   no tools, and input holds subtitles and web pages other people wrote (#534);
 * - a mandatory timeout, and an optional spending cap.
 *
 * These are the CLI's permission rules, a policy boundary rather than
 * operating-system isolation: the CLI runs as the same account as the app.
 */

export const STRUCTURED_TOOLS = ["Read"] as const;
/** Claude Code's built-in web search tool, the only tool of research's web-search call (#256). */
export const WEB_SEARCH_TOOL = "WebSearch";
/** How long a cancelled or timed-out call gets to exit before it is killed. */
const KILL_GRACE_MS = 5_000;
/** The CLI's JSON result is small; anything past this is not a result. */
const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
/** One streamed message may carry the pictures a call read; a longer one is passed over. */
const MAX_LINE_CHARS = 32 * 1024 * 1024;

/** The CLI arguments for one structured call; callers pin them in tests. */
export function structuredClaudeArgs(
  workDir: string,
  options: { systemPrompt: string; schema: unknown; budgetUsd: number | null; tools?: "read" | "web-search"; /** Each message as it comes, for `onMessage`. */ stream?: boolean }
): string[] {
  const tools =
    options.tools === "web-search"
      ? // The web search tool takes no permission specifier: a bare name is its only rule form.
        ["--tools", WEB_SEARCH_TOOL, "--allowedTools", WEB_SEARCH_TOOL]
      : // The leading slash plus an absolute path is the CLI's absolute-path form.
        ["--tools", ...STRUCTURED_TOOLS, "--allowedTools", `Read(/${workDir}/**)`];
  return [
    "-p",
    "--output-format",
    ...(options.stream ? ["stream-json", "--verbose"] : ["json"]),
    "--system-prompt",
    options.systemPrompt,
    ...tools,
    "--json-schema",
    JSON.stringify(options.schema),
    "--no-session-persistence",
    ...(options.budgetUsd === null ? [] : ["--max-budget-usd", String(options.budgetUsd)]),
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--settings",
    JSON.stringify({ autoMemoryEnabled: false }),
  ];
}

export interface StructuredCliOutcome {
  exitCode: number | null;
  stdout: string;
  timedOut: boolean;
  cancelled: boolean;
  startError: boolean;
}

/**
 * Runs the CLI once with `input` on stdin; never throws. Stderr is dropped: it can echo the input.
 * `env` replaces the child's environment; it defaults to the server's own (automatic video
 * production, #283, passes one without the person's model and effort overrides).
 * `onMessage` is for arguments made with `stream`: it is given each message as it comes and
 * may stop the call; `stdout` is then the result message alone.
 */
export function runStructuredClaude(
  args: string[],
  cwd: string,
  input: string,
  timeoutMs: number,
  signal?: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
  onMessage?: (message: Record<string, unknown>, stop: () => void) => void
): Promise<StructuredCliOutcome> {
  return new Promise<StructuredCliOutcome>((resolve) => {
    let child: ChildProcess;
    try {
      // Whatever environment the caller passes, no provider secret reaches the CLI (#347).
      child = crossSpawn(getClaudePath(), args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...withoutProviderSecrets(env), CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" } });
    } catch {
      resolve({ exitCode: null, stdout: "", timedOut: false, cancelled: false, startError: true });
      return;
    }
    let stdout = "";
    let bytes = 0;
    let timedOut = false;
    let cancelled = false;
    let killTimer: NodeJS.Timeout | null = null;
    const stop = () => {
      child.kill("SIGTERM");
      killTimer ??= setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const onAbort = () => {
      cancelled = true;
      stop();
    };
    if (signal?.aborted) onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });

    let line = "";
    let skipping = false;
    const take = (text: string) => {
      const parts = text.split("\n");
      parts.forEach((part, i) => {
        if (line.length + part.length > MAX_LINE_CHARS) skipping = true;
        line = skipping ? "" : line + part;
        if (i === parts.length - 1) return;
        const whole = line;
        line = "";
        if (skipping) return void (skipping = false);
        const message = parseStructuredResult(whole) as Record<string, unknown> | null;
        if (!message) return;
        if (message.type === "result" && whole.length <= MAX_STDOUT_BYTES) stdout = whole;
        onMessage!(message, stop);
      });
    };
    // Decoded as one stream: a letter of several bytes can be split between two chunks.
    child.stdout?.setEncoding("utf8");
    if (onMessage) child.stdout?.on("data", take).on("end", () => take("\n"));
    else
      child.stdout?.on("data", (chunk: string) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes <= MAX_STDOUT_BYTES) stdout += chunk;
      });
    child.stderr?.on("data", () => {});
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ exitCode: null, stdout: "", timedOut, cancelled, startError: true });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ exitCode: code, stdout, timedOut, cancelled, startError: false });
    });
  });
}

export interface StructuredCliResult {
  subtype?: string;
  is_error?: boolean;
  structured_output?: unknown;
  total_cost_usd?: number;
  num_turns?: number;
  permission_denials?: unknown[];
  /** Usage per model; research's web search reads each model's `webSearchRequests` (#256). Untrusted shape. */
  modelUsage?: unknown;
}

export function parseStructuredResult(stdout: string): StructuredCliResult | null {
  try {
    const parsed = JSON.parse(stdout.trim());
    return parsed && typeof parsed === "object" ? (parsed as StructuredCliResult) : null;
  } catch {
    return null;
  }
}
