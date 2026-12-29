/**
 * The model runtime for automatic production (#283, under #278): one
 * structured Claude CLI call per role, with the model and effort the role is
 * routed to, a per-call spending cap, and an honest account of what it cost.
 *
 * It reuses `structured-claude.ts` unchanged (the same isolation: Read only,
 * no setting sources, no MCP, no memory, no session) and adds `--model` and
 * `--effort`. The child's environment drops `ANTHROPIC_MODEL` and
 * `CLAUDE_CODE_EFFORT_LEVEL`, so a person's own shell overrides never change
 * which model a production uses, and the Brave Search key, which no model call
 * needs.
 *
 * Outcomes, and what each is charged:
 * - `succeeded`: the CLI's reported `total_cost_usd`;
 * - `failed`: a result the CLI reported as an error, at its reported cost, or
 *   a process that never started, at zero;
 * - `uncertain`: a timeout, a kill, or output that cannot be read. Whether the
 *   provider was charged is unknown, so its cost is unknown (null) and the
 *   caller charges the whole reservation;
 * - `cancelled`: the person stopped it. Charged like `uncertain`: a cost the
 *   CLI prints while it is being stopped is not a settled account.
 * A cap that is not a finite amount between a cent and the role's own cap is
 * refused before any process starts.
 * Nothing here retries: the pass decides, within its attempt bound.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { withoutSearchKey } from "@/lib/research/search";
import { parseStructuredResult, runStructuredClaude, structuredClaudeArgs } from "@/lib/structured-claude";

export const MODEL_ROLES = ["director.outline", "researcher", "verifier", "director.script", "critic.editorial", "footage.search", "footage.editor", "director.treatment"] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

export interface RoleRoute {
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  /** The most one call of this role may spend; a call starts only when the remaining budget covers all of it. */
  capUsd: number;
  /** The most a call may spend whose answer grows with a longer video (#586), asked for by its length (`grownCapUsd`). An installation's own route has none: its cap holds for every call of the role. */
  longUsd?: number;
  timeoutMs: number;
}

/** Shipped routing; an installation may override it in `data/video-models.json`. */
export const DEFAULT_ROUTES: Record<ModelRole, RoleRoute> = {
  "director.outline": { model: "opus", effort: "medium", capUsd: 0.5, timeoutMs: 300_000 },
  // Reads up to five pages of about 12,000 characters each (#343). A treatment by the rules of story asks for more observations the longer the video (#601).
  researcher: { model: "opus", effort: "medium", capUsd: 1, longUsd: 3, timeoutMs: 420_000 },
  // One claim and its passages per call, in a fresh context (#344).
  verifier: { model: "opus", effort: "low", capUsd: 0.25, timeoutMs: 180_000 },
  // The chaptered script and one-line revisions (#345).
  // Some 40 cents a revision and 90 for a script of ten minutes when measured; half an hour of narration is some 4,500 words in one answer (#586).
  "director.script": { model: "opus", effort: "medium", capUsd: 1, longUsd: 4, timeoutMs: 1_200_000 },
  // One chapter against the editorial rubric per call, in a fresh context (#346).
  "critic.editorial": { model: "opus", effort: "medium", capUsd: 0.5, timeoutMs: 300_000 },
  // What to look for each narrated line with, for all of them in one call (#536), or a hundred of them in a longer video (#586).
  "footage.search": { model: "sonnet", effort: "low", capUsd: 0.25, timeoutMs: 180_000 },
  // The moments shown under the narration, chosen with the whole script in view (#536): some 80 cents to read it all, and half a cent a line, when measured (#586).
  "footage.editor": { model: "opus", effort: "medium", capUsd: 1.25, longUsd: 2, timeoutMs: 420_000 },
  // The idea a video argues, and the events that tell it (#585): two calls that read the whole library's notes and think longest, a little over a dollar each when measured.
  "director.treatment": { model: "opus", effort: "high", capUsd: 2.5, timeoutMs: 600_000 },
};

/** The most a call may spend that needs `moreUsd` than its role usually does, as far as its route goes (#586). */
export const grownCapUsd = ({ capUsd, longUsd = capUsd }: RoleRoute, moreUsd: number): number => Math.max(capUsd, Math.min(longUsd, capUsd + moreUsd));

const MODEL_NAME = /^[a-z0-9][a-z0-9.\-[\]]{0,63}$/;
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
/** The smallest per-call cap the runtime passes to the CLI. */
export const MIN_CAP_USD = 0.01;

/** Variables that would replace the routed model, effort or thinking budget; removed from the child's environment. */
export const OVERRIDE_VARIABLES = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_EFFORT_LEVEL",
  "MAX_THINKING_TOKENS",
] as const;

/**
 * Reads optional routing from `<dataDir>/video-models.json`:
 * `{ "roles": { "director.outline": { "model": "...", "effort": "...", "capUsd": 0.5 } } }`.
 * A missing file means the defaults; a file that does not validate is refused
 * with a message, never half-applied. A cap it names is the installation's own
 * and is never grown or lowered for a video's length.
 */
export async function loadRoutes(dataDir: string): Promise<{ ok: true; routes: Record<ModelRole, RoleRoute> } | { ok: false; message: string }> {
  let raw: string;
  try {
    raw = await readFile(path.join(/*turbopackIgnore: true*/ dataDir, "video-models.json"), "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, routes: { ...DEFAULT_ROUTES } };
    return { ok: false, message: "video-models.json cannot be read" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, message: "video-models.json is not JSON" };
  }
  const roles = (parsed as { roles?: unknown })?.roles;
  if (typeof parsed !== "object" || parsed === null || Object.keys(parsed).some((k) => k !== "roles") || typeof roles !== "object" || roles === null) {
    return { ok: false, message: "video-models.json must be { roles: { <role>: { model, effort, capUsd } } }" };
  }
  const routes = { ...DEFAULT_ROUTES };
  for (const [role, value] of Object.entries(roles as Record<string, unknown>)) {
    if (!(MODEL_ROLES as readonly string[]).includes(role)) return { ok: false, message: `video-models.json names an unknown role: ${role.slice(0, 40)}` };
    const v = value as Partial<RoleRoute>;
    const keys = Object.keys(v ?? {});
    if (
      typeof v !== "object" ||
      v === null ||
      Array.isArray(v) ||
      keys.some((k) => !["model", "effort", "capUsd"].includes(k)) ||
      typeof v.model !== "string" ||
      !MODEL_NAME.test(v.model) ||
      !EFFORTS.has(v.effort as string) ||
      typeof v.capUsd !== "number" ||
      !(v.capUsd >= MIN_CAP_USD && v.capUsd <= 20)
    ) {
      return { ok: false, message: `video-models.json: ${role} needs model, effort (low to max) and capUsd (at least 0.01, at most 20)` };
    }
    const { timeoutMs } = DEFAULT_ROUTES[role as ModelRole];
    routes[role as ModelRole] = { model: v.model, effort: v.effort as RoleRoute["effort"], capUsd: v.capUsd, timeoutMs };
  }
  return { ok: true, routes };
}

export interface ModelCall {
  role: ModelRole;
  systemPrompt: string;
  schema: unknown;
  input: string;
  /** The cap for this call, the role's cap or as far above it as its route goes for a long video; the controller starts a call only when the remaining budget covers it. */
  capUsd: number;
  /** How long this call may take where that is more than its role's deadline: a longer answer takes longer (#586). */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type ModelOutcome =
  | { status: "succeeded"; output: unknown; costUsd: number; model: string }
  /** `cutOff`: its time limit stopped it, or no answer came whole; not one that answered without saying what it cost (#592). */
  | { status: "failed" | "uncertain" | "cancelled"; costUsd: number | null; model: string; message: string; cutOff?: true };

export class ModelRuntime {
  constructor(private readonly routes: Record<ModelRole, RoleRoute>) {}

  route(role: ModelRole): RoleRoute {
    return this.routes[role];
  }

  async call(call: ModelCall): Promise<ModelOutcome> {
    const route = this.routes[call.role];
    if (!(Number.isFinite(call.capUsd) && call.capUsd >= MIN_CAP_USD && call.capUsd <= grownCapUsd(route, Infinity))) {
      return { status: "failed", costUsd: 0, model: route.model, message: "the call's spending cap is not valid" };
    }
    const workDir = await mkdtemp(path.join(tmpdir(), "creatorbrio-autopilot-"));
    try {
      const args = [
        ...structuredClaudeArgs(workDir, { systemPrompt: call.systemPrompt, schema: call.schema, budgetUsd: Number(call.capUsd.toFixed(4)) }),
        "--model",
        route.model,
        "--effort",
        route.effort,
      ];
      // Nor does the child get the Brave Search key: no model call needs it, and a researcher reads untrusted pages.
      const env = withoutSearchKey();
      for (const name of OVERRIDE_VARIABLES) delete env[name];
      const outcome = await runStructuredClaude(args, workDir, call.input, call.timeoutMs ?? route.timeoutMs, call.signal, env);
      const result = outcome.stdout ? parseStructuredResult(outcome.stdout) : null;
      const model = answeredBy(result?.modelUsage) ?? route.model;
      const reported = typeof result?.total_cost_usd === "number" && Number.isFinite(result.total_cost_usd) && result.total_cost_usd >= 0 ? result.total_cost_usd : null;
      if (outcome.startError) return { status: "failed", costUsd: 0, model, message: "the Claude CLI could not be started" };
      if (outcome.cancelled) return { status: "cancelled", costUsd: null, model, message: "stopped" };
      if (outcome.timedOut) return { status: "uncertain", costUsd: null, model, message: "the model call timed out", cutOff: true };
      if (!result) return { status: "uncertain", costUsd: null, model, message: "the Claude CLI's answer could not be read", cutOff: true };
      if (outcome.exitCode === 0 && !result.is_error && result.structured_output !== undefined && reported !== null) {
        return { status: "succeeded", output: result.structured_output, costUsd: reported, model };
      }
      if (reported === null) return { status: "uncertain", costUsd: null, model, message: "the Claude CLI reported no cost" };
      const why = result.subtype === "error_max_budget_usd" ? "the call reached its spending cap" : "the model call did not return a usable answer";
      return { status: "failed", costUsd: reported, model, message: why };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}

/** The model that did most of the work, by the CLI's reported per-model cost; null when it reported none. */
function answeredBy(usage: unknown): string | null {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  let best: { name: string; cost: number } | null = null;
  for (const [name, entry] of Object.entries(usage as Record<string, unknown>)) {
    if (name.length === 0 || name.length > 100) continue;
    const cost = entry && typeof entry === "object" ? (entry as { costUSD?: unknown }).costUSD : undefined;
    const value = typeof cost === "number" && Number.isFinite(cost) ? cost : 0;
    if (!best || value > best.cost) best = { name, cost: value };
  }
  return best?.name ?? null;
}
