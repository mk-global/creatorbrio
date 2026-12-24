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
 *    plan is close to its limit, no further call is started.
 *
 * A sign-in that cannot be read is refused. The rate limit fields of step 3 are
 * what CLI 2.1.358 says and are not all documented, so the account's own switch
 * for extra usage, off by default, stays the first protection against it.
 */
import crossSpawn from "cross-spawn";
import { getClaudePath } from "./claude-path";
import { withoutProviderSecrets } from "./provider-secrets";
import { runStructuredClaude, type StructuredCliOutcome } from "./structured-claude";

export type SubscriptionRefusal = "no_subscription" | "plan_limit";

const STATUS_WAIT_MS = 15_000;

/** `env` without what would replace the stored sign-in: every `ANTHROPIC_` variable, provider switches and tokens. */
export function subscriptionEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_SKIP_\w*AUTH|CLAUDE_CODE_OAUTH_|CLAUDE_CODE_API_KEY|AWS_BEARER_TOKEN)/i.test(name))) as NodeJS.ProcessEnv;
}

/** Whether the CLI, in this environment, is signed in with a claude.ai plan. */
export function onSubscription(env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    let said = "";
    const child = crossSpawn(getClaudePath(), ["auth", "status"], { stdio: ["ignore", "pipe", "ignore"], env: withoutProviderSecrets(env) });
    const timer = setTimeout(() => child.kill("SIGKILL"), STATUS_WAIT_MS);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (said = (said + chunk).slice(0, 65_536)));
    child.on("error", () => (clearTimeout(timer), resolve(false)));
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const status = JSON.parse(said) as Record<string, unknown>;
        resolve(status.loggedIn === true && status.authMethod === "claude.ai" && status.apiProvider === "firstParty" && typeof status.subscriptionType === "string" && status.subscriptionType !== "" && !status.apiKeySource);
      } catch {
        resolve(false);
      }
    });
  });
}

interface Limit {
  /** Paid extra usage could follow the plan's limit: anything but a plain no. */
  extra: boolean;
  using: boolean;
  near: boolean;
  resetsAt: number;
}

function limitOf(message: Record<string, unknown>): Limit | null {
  if (message.type !== "rate_limit_event") return null;
  const info = (message.rate_limit_info ?? {}) as Record<string, unknown>;
  return { extra: info.overageStatus !== "rejected", using: info.isUsingOverage === true, near: info.status !== "allowed", resetsAt: typeof info.resetsAt === "number" ? info.resetsAt * 1000 : 0 };
}

/** What the last call said of the plan's limit. */
let last: Limit | null = null;

/**
 * One structured call on the subscription, or why it was not made or was
 * stopped. `args` are those of `structuredClaudeArgs` with `stream`.
 */
export async function runOnSubscription(args: string[], cwd: string, input: string, timeoutMs: number, signal: AbortSignal, env: NodeJS.ProcessEnv): Promise<{ refused: SubscriptionRefusal; started: boolean } | { refused: null; outcome: StructuredCliOutcome }> {
  if (last && last.extra && (last.near || last.using) && Date.now() < last.resetsAt) return { refused: "plan_limit", started: false };
  const own = subscriptionEnv(env);
  if (!(await onSubscription(own))) return { refused: "no_subscription", started: false };
  let refused: SubscriptionRefusal | null = null;
  let introduced = false;
  const outcome = await runStructuredClaude(args, cwd, input, timeoutMs, signal, own, (message, stop) => {
    if (message.type === "system" && message.subtype === "init") {
      introduced = true;
      if (message.apiKeySource !== "none") refused = "no_subscription";
    }
    const limit = limitOf(message);
    if (limit) last = limit;
    if (limit?.using) refused = "plan_limit";
    if (refused) stop();
  });
  // An answer that never said what it ran on is not taken for one on the plan.
  if (!refused && outcome.stdout !== "" && !introduced) refused = "no_subscription";
  return refused ? { refused, started: true } : { refused: null, outcome };
}

/** For tests: forgets what the last call said of the plan. */
export const forgetPlan = (): void => void (last = null);
