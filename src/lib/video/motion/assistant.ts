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
 * Every call is bounded in time and in cost. The caller is a seam for tests.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseStructuredResult, runStructuredClaude, structuredClaudeArgs } from "@/lib/structured-claude";
import { OVERRIDE_VARIABLES } from "@/lib/video/autopilot/runtime";
import type { CapabilityIssue } from "@/lib/video/capabilities/types";
import type { Brand } from "@/types/brand";
import { brandStyle } from "./brand";
import { readMotionDesign } from "./design";
import { contactSheet } from "./document";
import { emitMotion, TooHeavy } from "./emit";
import { layOut, type LayoutWarning } from "./layout";
import { CATEGORIES, type JobKind, type JobStage, type MotionCategory, type MotionContent, type MotionEditorial } from "./library-types";
import { DESIGN_SCHEMA, DESIGNER_PROMPT, REVIEW_PROMPT, REVIEW_SCHEMA } from "./prompt";
import { REFERENCE, type CanvasLayout, type MotionDesign, type MotionGraphic } from "./types";

export const MOTION_MODEL = "opus";
/** How long one call may take, and the most it may cost: several times what one normally does. */
const TIMEOUT_MS = 360_000;
const CAP_USD = 3;
const REPAIRS = 2;
const LOOKS = 2;

export interface MotionCall {
  system: string;
  schema: unknown;
  input: string;
  /** Pictures it can read, by file name. */
  files: ReadonlyMap<string, Buffer>;
  effort: "low" | "medium";
  signal: AbortSignal;
}
export type MotionCaller = (call: MotionCall) => Promise<unknown>;

/** Why a graphic could not be made, in words for the person. */
export class MotionFailure extends Error {
  constructor(readonly code: "assistant_unavailable" | "assistant_failed" | "timed_out" | "design_refused" | "cancelled", message: string) {
    super(message);
  }
}

/** The Claude CLI as the designer's caller: the chosen model and effort, nothing from the person's settings. */
export const claudeMotionCaller = (model = MOTION_MODEL): MotionCaller => async ({ system, schema, input, files, effort, signal }) => {
  const workDir = await mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "creatorbrio-motion-"));
  try {
    for (const [name, bytes] of files) await writeFile(path.join(/*turbopackIgnore: true*/ workDir, name), bytes);
    const listed = [...files.keys()].map((name) => `- ${path.join(/*turbopackIgnore: true*/ workDir, name)}`);
    const args = [...structuredClaudeArgs(workDir, { systemPrompt: system, schema, budgetUsd: CAP_USD }), "--model", model, "--effort", effort];
    const env = { ...process.env };
    for (const name of OVERRIDE_VARIABLES) delete env[name];
    const outcome = await runStructuredClaude(args, workDir, listed.length > 0 ? `${input}\n\nPICTURE FILES to read:\n${listed.join("\n")}` : input, TIMEOUT_MS, signal, env);
    if (outcome.cancelled) throw new MotionFailure("cancelled", "Stopped.");
    if (outcome.startError) throw new MotionFailure("assistant_unavailable", "Claude Code could not be started. Check that it is installed and signed in.");
    if (outcome.timedOut) throw new MotionFailure("timed_out", "This took too long. Try again, or describe something simpler.");
    const result = parseStructuredResult(outcome.stdout);
    if (outcome.exitCode === 0 && result && !result.is_error && result.structured_output !== undefined) return result.structured_output;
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
}

export interface MakerOptions {
  caller?: MotionCaller;
  /** Draws the moments of a design; a stand-in in tests. */
  sheet?: typeof contactSheet;
}

/** Makes, changes or varies one graphic; throws `MotionFailure` when nothing usable came of it. */
export async function makeGraphic(request: MotionRequest, hooks: MakerHooks, options: MakerOptions = {}): Promise<MotionResult> {
  const caller = options.caller ?? claudeMotionCaller();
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
    const read = drawable(answer.design);
    if (read.ok) design = read.design;
    else problems = read.problems;
  }
  if (!design) throw new MotionFailure("design_refused", "Claude could not turn this into a graphic that can be drawn. Try again, or describe it another way.");

  let result = resultOf(answer, design, request);
  await hooks.onDraft(result);

  for (let look = 0; look < LOOKS; look++) {
    try {
      hooks.onStage("looking");
      const seen = await corrected(result.design, asked, caller, options.sheet ?? contactSheet, signal);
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

/** What the designer changed after seeing it, or null when it stands. */
async function corrected(design: MotionDesign, asked: string, caller: MotionCaller, sheet: typeof contactSheet, signal: AbortSignal): Promise<MotionDesign | null> {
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
  const read = drawable(answer.design);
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

/** Whether a design can be read, laid out and drawn on both canvases, and what is wrong when it cannot. */
export function drawable(value: unknown): { ok: true; design: MotionDesign } | { ok: false; problems: string[] } {
  const read = readMotionDesign(value, { lenient: true });
  if (!read.ok) return { ok: false, problems: read.issues.slice(0, 40).map(saidOf) };
  // What was let through by being brought into range must read strictly from now on.
  const strict = readMotionDesign(read.value);
  if (!strict.ok) return { ok: false, problems: strict.issues.slice(0, 40).map(saidOf) };
  try {
    for (const layout of ["wide", "tall"] as CanvasLayout[]) {
      emitMotion(graphicOf(strict.value), { prefix: "c0", startFrame: 0, durationFrames: Math.max(1, Math.round(strict.value.duration * 30)), fps: 30, canvas: REFERENCE[layout], safeZone: { left: 0, top: 0, right: 0, bottom: 0 }, fontFamily: "" });
    }
  } catch (error) {
    if (error instanceof TooHeavy) return { ok: false, problems: ["It draws too many elements: use fewer particles, or reveal long text by word instead of by letter."] };
    throw error;
  }
  return { ok: true, design: strict.value };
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

/** What is asked, with the brand and the graphic it starts from. */
export function brief({ kind, instruction, brand, from }: MotionRequest): string {
  const parts = [{ create: "Design a new motion graphic.", change: "Change an existing motion graphic.", variation: "Design a variation of an existing motion graphic: recognisably its sibling, with the difference that was asked for." }[kind]];
  parts.push(`THE REQUEST:\n${instruction}`);
  if (brand) {
    const style = brandStyle(brand);
    parts.push(`THE BRAND: ${brand.name || "unnamed"}${brand.styleKeywords.length > 0 ? `, ${brand.styleKeywords.join(", ")}` : ""}\nUse this style unless the request asks for something else: ${JSON.stringify(style)}. Let the brand's character show in shapes, pace and type as well as colour.`);
  }
  if (from) {
    const { design, values, style } = from.content;
    const now = { ...design, style: { palette: { ...design.style.palette, ...style.palette }, fonts: { ...design.style.fonts, ...style.fonts } } };
    parts.push(`THE EXISTING GRAPHIC, "${from.name}":\n${JSON.stringify(now)}`);
    if (Object.keys(values).length > 0) parts.push(`ITS CONTENT NOW, in place of its defaults:\n${JSON.stringify(Object.fromEntries(Object.entries(values).filter(([id]) => design.inputs.find((i) => i.id === id)?.type !== "image")))}`);
    parts.push(
      kind === "change"
        ? "Change what the request asks and keep everything else as it is: the same input ids for the same content, the same composition, the same words. A request about pace changes times throughout, including duration, intro and outro. Keep its name unless the change makes it wrong. Return the whole graphic."
        : "Keep the input ids that still mean the same, so its content can be carried over. Return the whole graphic."
    );
  }
  return parts.join("\n\n");
}
