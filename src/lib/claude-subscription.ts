/**
 * Claude calls that may use the person's Claude subscription and nothing else
 * (#528, the founder's decision of 2026-12-24): never a separately billed API
 * key, another provider, or paid extra usage after the plan's limit.
 *
 * 1. The child's environment has nothing that chooses another account,
 *    provider or address, so the CLI is left with its stored sign-in.
 * 2. That sign-in is asked for before a call (`claude auth status`, which
 *    calls no model) and must be a claude.ai one with a plan.
 * 3. The CLI says what each call runs on: its first message names an API key's
 *    source, and a rate limit message says when paid extra usage is in use.
 *    Either stops the call at once. While extra usage is available and the
 *    plan is close to its limit, no further call is started, also not one that
 *    was already waiting for step 2.
 *
 * A sign-in that cannot be read is refused. The rate limit fields of step 3 are
 * what CLI 2.1.358 says and are not all documented, so the account's own switch
 * for extra usage, off by default, stays the first protection against it.
 */
import crossSpawn from "cross-spawn";
import { getClaudePath } from "./claude-path";
import { withoutProviderSecrets } from "./provider-secrets";
import { parseStructuredResult, runStructuredClaude, type StructuredCliOutcome } from "./structured-claude";

/** `paid_usage`: it would have used, or was stopped on, paid extra usage. `unavailable`: the CLI could not be asked. */
export type SubscriptionRefusal = "no_subscription" | "paid_usage" | "unavailable" | "cancelled";

/** Variables that would replace the model a call names, effort or thinking budget; removed from the child's environment. */
export const OVERRIDE_VARIABLES = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_EFFORT_LEVEL",
  "MAX_THINKING_TOKENS",
] as const;

const STATUS_WAIT_MS = 15_000;
/** How long a warning holds, after which one call may ask again: the person may have turned extra usage off. Also how long use of it holds when no reset time is given. */
const HOLD_MS = 3_600_000;

/** The CLI's own variables that say nothing of an account: how long an answer may be, where Git's shell is on Windows, and how a confined shell is kept apart (#634). */
const HARMLESS = new Set(["CLAUDE_CODE_MAX_OUTPUT_TOKENS", "CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CODE_TMPDIR", "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"]);

/**
 * `env` without what could replace the person's stored sign-in: a key, a token,
 * another provider or address, or another configuration folder, which holds a
 * sign-in of its own (`CLAUDE_CONFIG_DIR`). None of the CLI's variables passes
 * unless it is known to be harmless, so one it adds later does not either.
 */
export function subscriptionEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => HARMLESS.has(name) || !/^(ANTHROPIC|CLAUDE|AWS_BEARER_TOKEN)/i.test(name))) as NodeJS.ProcessEnv;
}

/** Whether the CLI, in this environment, is signed in with a claude.ai plan; null when it could not be run or read. */
export function onSubscription(env: NodeJS.ProcessEnv): Promise<boolean | null> {
  let cli: string;
  try {
    cli = getClaudePath();
  } catch {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let said = "";
    const child = crossSpawn(cli, ["auth", "status"], { stdio: ["ignore", "pipe", "ignore"], env: withoutProviderSecrets(env) });
    const timer = setTimeout(() => child.kill("SIGKILL"), STATUS_WAIT_MS);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (said = (said + chunk).slice(0, 65_536)));
    child.on("error", () => (clearTimeout(timer), resolve(null)));
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const status = JSON.parse(said) as Record<string, unknown>;
        resolve(status.loggedIn === true && status.authMethod === "claude.ai" && status.apiProvider === "firstParty" && typeof status.subscriptionType === "string" && status.subscriptionType !== "" && !status.apiKeySource);
      } catch {
        resolve(null);
      }
    });
  });
}

interface Limit {
  /** Paid extra usage would follow the plan's limit. A warning may not say (CLI 2.1.233); then only its use counts, which stops a call at once. */
  extra: boolean;
  using: boolean;
  near: boolean;
  /** The plan answers no more until it resets. */
  out: boolean;
  resetsAt: number;
  /** When it was said. */
  at: number;
}

function limitOf(message: Record<string, unknown>): Limit | null {
  if (message.type !== "rate_limit_event") return null;
  const info = (message.rate_limit_info ?? {}) as Record<string, unknown>;
  return { extra: typeof info.overageStatus === "string" && info.overageStatus !== "rejected", using: info.isUsingOverage === true || info.overageInUse === true, at: Date.now(), near: info.status !== "allowed", out: info.status === "rejected", resetsAt: typeof info.resetsAt === "number" ? info.resetsAt * 1000 : Date.now() + HOLD_MS };
}

/** What the last call said of the plan's limit. */
let last: Limit | null = null;
/** Whether what follows would be, or may be, paid extra usage: nothing more may be asked now. */
export const extraUsageNext = (): boolean => last !== null && Date.now() < last.resetsAt && (last.using || (last.extra && last.near && Date.now() < last.at + HOLD_MS));

/**
 * One structured call on the subscription, or why it was not made or was
 * stopped. `args` are those of `structuredClaudeArgs` with `stream`.
 * `onMessage` is given each message after it was checked here (#622, #634).
 */
export async function runOnSubscription(args: string[], cwd: string, input: string, timeoutMs: number, signal: AbortSignal, env: NodeJS.ProcessEnv, onMessage?: (message: Record<string, unknown>, stop: () => void) => void): Promise<{ refused: SubscriptionRefusal; started: boolean } | { refused: null; outcome: StructuredCliOutcome; atLimit: boolean }> {
  if (extraUsageNext()) return { refused: "paid_usage", started: false };
  const own = subscriptionEnv(env);
  const plan = await onSubscription(own);
  if (signal.aborted) return { refused: "cancelled", started: false };
  if (!plan) return { refused: plan === null ? "unavailable" : "no_subscription", started: false };
  // Another call may have learned it while this one asked.
  if (extraUsageNext()) return { refused: "paid_usage", started: false };
  let refused: SubscriptionRefusal | null = null;
  let introduced = false;
  let answered = false;
  let out = false;
  const outcome = await runStructuredClaude(args, cwd, input, timeoutMs, signal, own, (message, stop) => {
    if (message.type === "system" && message.subtype === "init") {
      introduced = true;
      if (message.apiKeySource !== "none") refused = "no_subscription";
    }
    if (message.type === "assistant") answered = true;
    const limit = limitOf(message);
    if (limit) {
      last = limit;
      out = limit.out;
    }
    if (limit?.using) refused = "paid_usage";
    if (refused) stop();
    else onMessage?.(message, stop);
  });
  const result = parseStructuredResult(outcome.stdout);
  // An answer that never said what it ran on is not taken for one on the plan. One that failed before it asked anything ran on nothing.
  const nothing = result?.is_error === true && !answered && (result as { total_cost_usd?: unknown }).total_cost_usd === 0;
  if (!refused && outcome.stdout !== "" && !introduced && !nothing) refused = "no_subscription";
  if (refused) return { refused, started: true };
  return { refused: null, outcome, atLimit: out && (outcome.exitCode !== 0 || !result || result.is_error === true) };
}

/** When the plan answers again, as the last call said; null when it said nothing of it. */
export const planResetsAt = (): number | null => last?.resetsAt ?? null;

/** For tests: forgets what the last call said of the plan. */
export const forgetPlan = (): void => void (last = null);
