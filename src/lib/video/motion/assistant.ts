/**
 * The motion designer (#528): turns a person's words into a checked design,
 * looks at what was drawn, and corrects it.
 *
 * 1. It writes a design. The server reads it (`readMotionDesign`, lenient) and
 *    lays it out on both canvases; what cannot be drawn goes back to it with
 *    the reasons, at most `REPAIRS` times.
 * 2. A design that can be drawn is handed to `onDraft` at once, so the person
 *    sees it while the rest happens.
 * 3. It is shown pictures of its own work and may correct it, at most `LOOKS`
 *    times. A look that fails, or a correction that cannot be drawn, leaves
 *    the design as it was: a graphic is never lost to its polish.
 *
 * Every call is bounded in time and in cost, a request makes at most
 * `MAX_CALLS`, corrections and failures included, and each runs on the
 * person's Claude subscription or not at all (`claude-subscription.ts`). What
 * each used is told to `onCall`. The caller is a seam for tests.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runOnSubscription } from "@/lib/claude-subscription";
import { parseStructuredResult, structuredClaudeArgs } from "@/lib/structured-claude";
import { OVERRIDE_VARIABLES } from "@/lib/video/autopilot/runtime";
import type { CapabilityIssue } from "@/lib/video/capabilities/types";
import type { Brand } from "@/types/brand";
import { brandStyle } from "./brand";
import { carryValues, readMotionDesign } from "./design";
import { contactSheet } from "./document";
import { undrawable } from "./capability";
import { layOut, type LayoutWarning } from "./layout";
import { CATEGORIES, type JobKind, type JobStage, type MotionCategory, type MotionContent, type MotionEditorial } from "./library-types";
import { DESIGN_SCHEMA, DESIGNER_PROMPT, REVIEW_PROMPT, REVIEW_SCHEMA } from "./prompt";
import { type CanvasLayout, type MotionDesign, type MotionGraphic, type MotionValues } from "./types";

export const MOTION_MODEL = "opus";
/** How long one call may take: several times what one normally does. */
const TIMEOUT_MS = 360_000;
/**
 * One call may use at most USD 3 at list prices (the founder's limit). The CLI looks at its
 * ceiling between answers and lets the one that passes it end, so it stops at 2 and an answer
 * is kept to a length that costs well under the 1 between them.
 */
const CAP_USD = 2;
const ANSWER_TOKENS = 32_000;
const REPAIRS = 2;
const LOOKS = 2;
/** The most calls one request may make (the founder's limit). */
export const MAX_CALLS = 1 + REPAIRS + LOOKS;

export interface MotionCall {
  system: string;
  schema: unknown;
  input: string;
  /** Pictures it can read, by file name. */
  files: ReadonlyMap<string, Buffer>;
  effort: "low" | "medium";
  signal: AbortSignal;
  /** Told what the call used, once, when it is known. */
  used?(call: CallUsage): void;
}
/** What one call used. */
export interface CallUsage {
  /** What it would have cost at list prices, as the CLI estimates it; null when it was stopped before it said. */
  estimatedUsd: number | null;
  /** It was stopped because it did not run on the plan alone, so what it used until then may be billed. */
  outside?: true;
}
export type MotionCaller = (call: MotionCall) => Promise<unknown>;

/** Why a graphic could not be made, in words for the person. */
export class MotionFailure extends Error {
  constructor(readonly code: "assistant_unavailable" | "assistant_failed" | "no_subscription" | "paid_usage" | "plan_limit" | "timed_out" | "design_refused" | "cancelled", message: string) {
    super(message);
  }
}

const REFUSED = {
  no_subscription: "Motion graphics use your Claude subscription and nothing billed separately. Sign in to Claude Code with your Claude account, then try again.",
  paid_usage: "Your Claude plan is at or near its limit and paid extra usage is on for your account. Motion graphics stop there rather than use it. Try again when your plan resets.",
  unavailable: "Claude Code could not be started. Check that it is installed and signed in.",
  cancelled: "Stopped.",
} as const;

/** The Claude CLI as the designer's caller: the chosen model and effort, the person's subscription, nothing from their settings. */
export const claudeMotionCaller = (model = MOTION_MODEL): MotionCaller => async ({ system, schema, input, files, effort, signal, used }) => {
  const workDir = await mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "creatorbrio-motion-"));
  try {
    for (const [name, bytes] of files) await writeFile(path.join(/*turbopackIgnore: true*/ workDir, name), bytes);
    const listed = [...files.keys()].map((name) => `- ${path.join(/*turbopackIgnore: true*/ workDir, name)}`);
    const args = [...structuredClaudeArgs(workDir, { systemPrompt: system, schema, budgetUsd: CAP_USD, stream: true }), "--model", model, "--effort", effort];
    const env = { ...process.env };
    for (const name of OVERRIDE_VARIABLES) delete env[name];
    env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(ANSWER_TOKENS);
    const call = await runOnSubscription(args, workDir, listed.length > 0 ? `${input}\n\nPICTURE FILES to read:\n${listed.join("\n")}` : input, TIMEOUT_MS, signal, env);
    if (call.refused) {
      if (call.started) used?.({ estimatedUsd: null, outside: true });
      throw new MotionFailure(call.refused === "unavailable" ? "assistant_unavailable" : call.refused, REFUSED[call.refused]);
    }
    const { outcome } = call;
    const result = parseStructuredResult(outcome.stdout);
    const cost = result?.total_cost_usd;
    if (!outcome.startError) used?.({ estimatedUsd: typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null });
    if (outcome.cancelled) throw new MotionFailure("cancelled", "Stopped.");
    if (outcome.startError) throw new MotionFailure("assistant_unavailable", REFUSED.unavailable);
    if (outcome.timedOut) throw new MotionFailure("timed_out", "This took too long. Try again, or describe something simpler.");
    if (outcome.exitCode === 0 && result && !result.is_error && result.structured_output !== undefined) return result.structured_output;
    if (call.atLimit) throw new MotionFailure("plan_limit", "Your Claude plan is at its limit. Try again when it resets.");
    throw new MotionFailure(result && (result.total_cost_usd ?? 0) > 0 ? "assistant_failed" : "assistant_unavailable", result && (result.total_cost_usd ?? 0) > 0 ? "Claude did not finish this graphic. Try again." : "Claude did not answer. Check that Claude Code is signed in and has usage left.");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
};

export interface MotionRequest {
  kind: JobKind;
  instruction: string;
  brand: Pick<Brand, "name" | "colors" | "fonts" | "styleKeywords"> | null;
  /** What it changes or varies, as it stands now. */
  from: { name: string; content: MotionContent } | null;
}

export interface MotionResult {
  name: string;
  description: string;
  category: MotionCategory;
  tags: string[];
  editorial: MotionEditorial;
  note: string;
  design: MotionDesign;
}

export interface MakerHooks {
  signal: AbortSignal;
  onStage(stage: JobStage): void;
  /** A graphic that can already be used, before it is looked at. */
  onDraft(result: MotionResult): Promise<void>;
  /** After every call that was made, whatever came of it. */
  onCall?(usage: CallUsage): Promise<void>;
}

export interface MakerOptions {
  caller?: MotionCaller;
  /** Draws the moments of a design; a stand-in in tests. */
  sheet?: typeof contactSheet;
}

/** Makes, changes or varies one graphic; throws `MotionFailure` when nothing usable came of it. */
export async function makeGraphic(request: MotionRequest, hooks: MakerHooks, options: MakerOptions = {}): Promise<MotionResult> {
  const caller = counted(options.caller ?? claudeMotionCaller(), hooks);
  const { signal } = hooks;
  const asked = brief(request);
  hooks.onStage("designing");
  let answer: Record<string, unknown> = {};
  let design: MotionDesign | null = null;
  let problems: string[] = [];
  for (let attempt = 0; attempt <= REPAIRS && !design; attempt++) {
    if (attempt > 0) hooks.onStage("checking");
    const input = attempt === 0 ? asked : `${asked}\n\nYOUR LAST DESIGN could not be drawn:\n${JSON.stringify(answer.design)}\n\nWHY:\n${problems.join("\n")}\n\nReturn the whole answer again with this put right.`;
    answer = asObject(await caller({ system: DESIGNER_PROMPT, schema: DESIGN_SCHEMA, input, files: new Map(), effort: request.kind === "change" ? "low" : "medium", signal }));
    const read = drawable(answer.design, request.from?.content);
    if (read.ok) design = read.design;
    else problems = read.problems;
  }
  if (!design) throw new MotionFailure("design_refused", "Claude could not turn this into a graphic that can be drawn. Try again, or describe it another way.");

  let result = resultOf(answer, design, request);
  await hooks.onDraft(result);

  for (let look = 0; look < LOOKS; look++) {
    try {
      hooks.onStage("looking");
      const seen = await corrected(result.design, asked, request.from?.content, caller, options.sheet ?? contactSheet, signal);
      if (!seen) break;
      result = { ...result, design: seen };
      await hooks.onDraft(result);
    } catch (error) {
      if (signal.aborted || (error instanceof MotionFailure && error.code === "cancelled")) break;
      console.warn("[video motion] look_failed", { look, code: (error as { code?: string }).code ?? (error as Error).name });
      break;
    }
  }
  return result;
}

/** The caller, held to `MAX_CALLS` for the request and with every call it makes told to `onCall`. */
function counted(caller: MotionCaller, hooks: MakerHooks): MotionCaller {
  let calls = 0;
  return async (call) => {
    if (calls >= MAX_CALLS) throw new MotionFailure("assistant_failed", "Claude did not finish this graphic. Try again.");
    calls++;
    const said: CallUsage[] = [];
    try {
      return await caller({ ...call, used: (usage) => void said.push(usage) });
    } finally {
      for (const usage of said) await hooks.onCall?.(usage);
    }
  };
}

/** What the designer changed after seeing it, or null when it stands. */
async function corrected(design: MotionDesign, asked: string, from: MotionContent | undefined, caller: MotionCaller, sheet: typeof contactSheet, signal: AbortSignal): Promise<MotionDesign | null> {
  const graphic = graphicOf(design);
  const files = new Map<string, Buffer>();
  const moments = momentsOf(design);
  files.set("wide.png", await sheet(graphic, { layout: "wide", at: moments, columns: 3, width: 560, signal }));
  files.set("tall.png", await sheet(graphic, { layout: "tall", at: moments, columns: 5, width: 330, signal }));
  const warnings = warningsOf(design);
  const answer = asObject(
    await caller({
      system: REVIEW_PROMPT,
      schema: REVIEW_SCHEMA,
      input: `${asked}\n\nYOUR DESIGN:\n${JSON.stringify(design)}${warnings.length > 0 ? `\n\nMEASURED BY THE STUDIO:\n${warnings.join("\n")}` : ""}`,
      files,
      effort: "low",
      signal,
    })
  );
  if (answer.good === true || answer.design === undefined) return null;
  const read = drawable(answer.design, from);
  if (!read.ok) {
    console.warn("[video motion] correction_refused", { problems: read.problems.length });
    return null;
  }
  return read.design;
}

/** Ten moments that show how it arrives, stands and leaves, as shares of its length. */
export function momentsOf({ duration, intro, outro, poster }: Pick<MotionDesign, "duration" | "intro" | "outro" | "poster">): number[] {
  const at = [0.08, 0.22, 0.38, 0.55, 0.75].map((s) => s * (intro || duration * 0.3));
  at.push(poster, (intro + duration - outro) / 2, duration - outro, duration - outro / 2, duration - 0.05);
  return [...new Set(at.map((t) => Math.min(1, Math.max(0, t / duration))))].sort((a, b) => a - b);
}

const graphicOf = (design: MotionDesign): MotionGraphic => ({ design, values: {}, style: {}, speed: 1, place: { x: 0, y: 0, scale: 1 } });

/** Whether a design can be read, laid out and drawn on both canvases, also with the words of the graphic it comes `from`, and what is wrong when it cannot. */
export function drawable(value: unknown, from?: Pick<MotionContent, "design" | "values">): { ok: true; design: MotionDesign } | { ok: false; problems: string[] } {
  const read = readMotionDesign(value, { lenient: true });
  if (!read.ok) return { ok: false, problems: read.issues.slice(0, 40).map(saidOf) };
  // What was let through by being brought into range must read strictly from now on.
  const strict = readMotionDesign(read.value);
  if (!strict.ok) return { ok: false, problems: strict.issues.slice(0, 40).map(saidOf) };
  let refused = undrawable(graphicOf(strict.value));
  if (refused.length === 0 && from) {
    refused = undrawable({ ...graphicOf(strict.value), values: carryValues(strict.value, from.design, from.values) }).map((i) => ({ ...i, message: `with its content now, ${i.message}` }));
  }
  return refused.length > 0 ? { ok: false, problems: refused.map(saidOf) } : { ok: true, design: strict.value };
}

const saidOf = (issue: CapabilityIssue) => `- ${issue.path || "/"}: ${issue.message}`;

const SAID: Record<LayoutWarning["problem"], string> = {
  cut: "its text does not fit even at its smallest, so the end is missing: give it more room, more lines or a shorter default",
  small: "its text had to be made very small to fit",
  outside: "its text leaves the canvas",
  crowded: "what it holds does not fit in its box",
};
function warningsOf(design: MotionDesign): string[] {
  return (["wide", "tall"] as CanvasLayout[]).flatMap((layout) => layOut(graphicOf(design), layout).warnings.map((w) => `- ${layout}, "${w.layer}": ${SAID[w.problem]}`));
}

const asObject = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** Plain words of bounded length, without anything invisible. */
function plain(value: unknown, max: number, otherwise: string): string {
  const text = typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\u2014/g, "-").replace(/\s+/g, " ").trim() : "";
  return text === "" ? otherwise : Array.from(text).slice(0, max).join("");
}
const words = (value: unknown, count: number, max: number): string[] => (Array.isArray(value) ? [...new Set(value.map((v) => plain(v, max, "")).filter(Boolean))].slice(0, count) : []);

function resultOf(answer: Record<string, unknown>, design: MotionDesign, request: MotionRequest): MotionResult {
  const e = asObject(answer.editorial);
  return {
    name: plain(answer.name, 80, request.from?.name ?? "New graphic"),
    description: plain(answer.description, 240, plain(request.instruction, 240, "A motion graphic")),
    category: CATEGORIES.find((c) => c === answer.category) ?? "other",
    tags: words(answer.tags, 8, 30).map((t) => t.toLowerCase()),
    editorial: { purpose: plain(e.purpose, 300, ""), useWhen: plain(e.useWhen, 300, ""), avoidWhen: plain(e.avoidWhen, 300, ""), mood: words(e.mood, 4, 24), energy: e.energy === "calm" || e.energy === "high" ? e.energy : "medium" },
    note: plain(answer.note, 400, ""),
    design,
  };
}

/** The content without its pictures, which are the person's and mean nothing to the designer. */
function wordsOf(design: MotionDesign, values: MotionValues): Record<string, unknown> {
  return Object.fromEntries(
    design.inputs.flatMap((input) => {
      const value = values[input.id];
      if (input.type === "image" || value === undefined) return [];
      if (input.type !== "list" || !Array.isArray(value)) return [[input.id, value]];
      const pictures = new Set(input.item.filter((f) => f.type === "image").map((f) => f.id));
      return [[input.id, value.map((item) => Object.fromEntries(Object.entries(item).filter(([id]) => !pictures.has(id))))]];
    })
  );
}

/** What is asked, with the brand and the graphic it starts from. */
export function brief({ kind, instruction, brand, from }: MotionRequest): string {
  const parts = [{ create: "Design a new motion graphic.", change: "Change an existing motion graphic.", variation: "Design a variation of an existing motion graphic: recognisably its sibling, with the difference that was asked for." }[kind]];
  parts.push(`THE REQUEST:\n${instruction}`);
  if (brand) {
    const style = brandStyle(brand);
    parts.push(`THE BRAND: ${brand.name || "unnamed"}${brand.styleKeywords.length > 0 ? `, ${brand.styleKeywords.join(", ")}` : ""}\nUse this style unless the request asks for something else: ${JSON.stringify(style)}. Let the brand's character show in shapes, pace and type as well as colour.`);
  }
  if (from) {
    const { design, values, style, speed } = from.content;
    const now = { ...design, style: { palette: { ...design.style.palette, ...style.palette }, fonts: { ...design.style.fonts, ...style.fonts } } };
    parts.push(`THE EXISTING GRAPHIC, "${from.name}":\n${JSON.stringify(now)}`);
    if (Object.keys(values).length > 0) parts.push(`ITS CONTENT NOW, in place of its defaults:\n${JSON.stringify(wordsOf(design, values))}`);
    if (speed !== 1) parts.push(`ITS PACE: it is played at ${speed} times the pace of its design, so it lasts ${Math.round((design.duration / speed) * 10) / 10} seconds. That stays, so for a length asked for in seconds give a duration ${speed} times as long.`);
    parts.push(
      kind === "change"
        ? "Change what the request asks and keep everything else as it is: the same ids of inputs and of the fields of their items for the same content, the same composition, the same words. To change what it says, give the input it belongs to the new words as its default, and a list as a whole, starting from its content now; leave the default of every other input exactly as it is in the design above. A request about pace changes times throughout, including duration, intro and outro. Keep its name unless the change makes it wrong. Return the whole graphic."
        : "Keep the input ids that still mean the same, so its content can be carried over. Return the whole graphic."
    );
  }
  return parts.join("\n\n");
}
