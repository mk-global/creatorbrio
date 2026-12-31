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
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runOnSubscription } from "@/lib/claude-subscription";
import { parseStructuredResult, structuredClaudeArgs } from "@/lib/structured-claude";
import { OVERRIDE_VARIABLES } from "@/lib/video/autopilot/runtime";
import type { CapabilityIssue } from "@/lib/video/capabilities/types";
import type { Brand } from "@/types/brand";
import { brandStyle } from "./brand";
import { labelledAlone, readMotionDesign, shownDesign, withoutImages, withPicturesOf } from "./design";
import { contactSheet } from "./document";
import { undrawable } from "./capability";
import { layOut, type LayoutWarning } from "./layout";
import { CATEGORIES, type JobStage, type MakeKind, type MotionCategory, type MotionContent, type MotionEditorial } from "./library-types";
import type { LeftOut, Technique } from "./reference-types";
import { copiedFrom, shownOf, techniqueBrief, wordsOf } from "./technique";
import { DESIGN_SCHEMA, DESIGNER_PROMPT, REVIEW_PROMPT, REVIEW_SCHEMA } from "./prompt";
import { type CanvasLayout, type ImageValue, type MotionDesign, type MotionGraphic, type MotionValues } from "./types";

export const MOTION_MODEL = "opus";
/** What writes a design from a whole description (#608): as good at it in the drawings compared, in half the time and for a third of the use. */
export const LIGHTER_MODEL = "sonnet";
/** How long one call may take: several times what one normally does. An ambitious graphic has been seen to need more than six minutes. */
const TIMEOUT_MS = 600_000;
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
  /** A lighter model than the usual one, for work a stronger one looks at afterwards. */
  model?: typeof LIGHTER_MODEL;
  /** It searches the web and reads nothing else (#530). */
  web?: true;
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
  constructor(readonly code: "assistant_unavailable" | "assistant_failed" | "no_subscription" | "paid_usage" | "plan_limit" | "timed_out" | "design_refused" | "pictures_refused" | "web_search_refused" | "cancelled", message: string) {
    super(message);
  }
}

const REFUSED = {
  no_subscription: "Motion graphics use your Claude subscription and nothing billed separately. Sign in to Claude Code with your Claude account, then try again.",
  paid_usage: "Your Claude plan is at or near its limit and paid extra usage is on for your account. Motion graphics stop there rather than use it, until your plan resets at the latest. If you turn extra usage off in your claude.ai settings, they may work again within the hour.",
  unavailable: "Claude Code could not be started. Check that it is installed and signed in.",
  cancelled: "Stopped.",
} as const;

/** The Claude CLI as the designer's caller: the chosen model and effort, the person's subscription, nothing from their settings. */
export const claudeMotionCaller = (model = MOTION_MODEL): MotionCaller => async ({ system, schema, input, files, effort, model: lighter, web, signal, used }) => {
  // Resolved, because the CLI compares the pictures' real place with the folder it may read.
  const workDir = await realpath(await mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "creatorbrio-motion-")));
  try {
    for (const [name, bytes] of files) await writeFile(path.join(/*turbopackIgnore: true*/ workDir, name), bytes);
    const listed = [...files.keys()].map((name) => `- ${path.join(/*turbopackIgnore: true*/ workDir, name)}`);
    const args = [...structuredClaudeArgs(workDir, { systemPrompt: system, schema, budgetUsd: CAP_USD, stream: true, ...(web ? { tools: "web-search" as const } : {}) }), "--model", lighter ?? model, "--effort", effort];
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
    // An answer about pictures it was not allowed to open is a guess.
    if (files.size > 0 && (result?.permission_denials?.length ?? 0) > 0) throw new MotionFailure("pictures_refused", "Claude was not allowed to open the pictures, so nothing was taken from its answer. Try again, and update Claude Code if it happens again.");
    if (web && (result?.permission_denials?.length ?? 0) > 0) throw new MotionFailure("web_search_refused", "Claude's web search is not available on this connection, so no videos can be looked for. You can still name a video yourself.");
    if (outcome.exitCode === 0 && result && !result.is_error && result.structured_output !== undefined) return result.structured_output;
    if (call.atLimit) throw new MotionFailure("plan_limit", "Your Claude plan is at its limit. Try again when it resets.");
    throw new MotionFailure(result && (result.total_cost_usd ?? 0) > 0 ? "assistant_failed" : "assistant_unavailable", result && (result.total_cost_usd ?? 0) > 0 ? "Claude did not finish its answer. Try again." : "Claude did not answer. Check that Claude Code is signed in and has usage left.");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
};

export interface MotionRequest {
  kind: MakeKind;
  instruction: string;
  brand: Pick<Brand, "name" | "colors" | "fonts" | "styleKeywords"> | null;
  /** What it changes or varies, as it stands now. */
  from: { name: string; content: MotionContent } | null;
  /** The animation it learns from (#529), as it was when it was asked for. */
  reference?: MotionReferenceRequest;
}

export interface MotionReferenceRequest {
  technique: Technique;
  leftOut: LeftOut;
  /** The reference at a design's own moments, too coarse to read; null when it cannot be shown. */
  sheet(design: MotionDesign, moments: readonly number[], signal: AbortSignal): Promise<Buffer | null>;
}

export interface MotionResult {
  name: string;
  description: string;
  category: MotionCategory;
  tags: string[];
  editorial: MotionEditorial;
  note: string;
  design: MotionDesign;
  /** Its lists that hold the person's pictures; a design itself names none. */
  values: MotionValues;
  /** Why nobody looked at it after it was made, for the person; absent when it was looked at. */
  unseen?: string;
}

export type Made = Pick<MotionResult, "design" | "values">;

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
  const pictures = request.from ? shownDesign(request.from.content.design, request.from.content.values).pictures : [];
  hooks.onStage("designing");
  let answer: Record<string, unknown> = {};
  let made: Made | null = null;
  let problems: string[] = [];
  let effort: MotionCall["effort"] = request.kind === "change" ? "low" : "medium";
  for (let attempt = 0; attempt <= REPAIRS && !made; attempt++) {
    if (attempt > 0) hooks.onStage("checking");
    const input = problems.length === 0 ? asked : `${asked}\n\nYOUR LAST DESIGN could not be drawn:\n${JSON.stringify(answer.design)}\n\nWHY:\n${problems.join("\n")}\n\nReturn the whole answer again with this put right.`;
    try {
      answer = asObject(await caller({ system: DESIGNER_PROMPT, schema: DESIGN_SCHEMA, input, files: new Map(), effort, signal }));
    } catch (error) {
      // An ambitious graphic can be thought about for too long: asked once more, to be drawn sooner.
      if (!(error instanceof MotionFailure && error.code === "timed_out") || effort === "low") throw error;
      effort = "low";
      continue;
    }
    const read = drawable(answer.design, pictures);
    const copied = copiedBy(answer, request);
    if (read.ok && copied.length === 0) made = read;
    else problems = [...(read.ok ? [] : read.problems), ...copied];
  }
  if (!made) throw new MotionFailure("design_refused", "Claude could not turn this into a graphic that can be drawn. Try again, or describe it another way.");

  let result = resultOf(answer, made, request);
  await hooks.onDraft(result);

  for (let look = 0; look < LOOKS; look++) {
    try {
      hooks.onStage("looking");
      const seen = await corrected(result, asked, pictures, request, caller, options.sheet ?? contactSheet, signal);
      if (!seen) break;
      result = { ...result, ...seen };
      await hooks.onDraft(result);
    } catch (error) {
      if (signal.aborted || (error instanceof MotionFailure && error.code === "cancelled")) break;
      const code = (error as { code?: string }).code ?? (error as Error).name;
      console.warn("[video motion] look_failed", { look, code });
      if (look === 0) result = { ...result, unseen: code === "pictures_refused" ? "Claude was not allowed to open the pictures of this graphic, so it was not looked at after it was made. Check it yourself, and update Claude Code if it happens again." : "This graphic could not be looked at after it was made, so check it yourself." };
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
async function corrected({ design, values }: Made, asked: string, pictures: readonly ImageValue[], request: MotionRequest, caller: MotionCaller, sheet: typeof contactSheet, signal: AbortSignal): Promise<Made | null> {
  const shown = shownDesign(design, values, pictures);
  const graphic = { ...graphicOf(design), values };
  const files = new Map<string, Buffer>();
  const moments = momentsOf(design);
  files.set("wide.png", await sheet(graphic, { layout: "wide", at: moments, columns: 3, width: 560, signal }));
  files.set("tall.png", await sheet(graphic, { layout: "tall", at: moments, columns: 5, width: 330, signal }));
  const warnings = warningsOf(graphic, request.from !== null);
  // A reference that cannot be read costs the comparison, never the look itself.
  const reference = await request.reference?.sheet(design, moments, signal).catch((error: unknown) => {
    if (signal.aborted) throw error;
    console.warn("[video motion] reference_not_shown", { code: (error as { code?: string }).code ?? (error as Error).name });
    return null;
  });
  if (reference) files.set("reference.jpg", reference);
  const answer = asObject(
    await caller({
      system: REVIEW_PROMPT,
      schema: REVIEW_SCHEMA,
      input: `${asked}\n\nYOUR DESIGN:\n${JSON.stringify(shown.design)}${warnings.length > 0 ? `\n\nMEASURED BY THE STUDIO:\n${warnings.join("\n")}` : ""}${reference ? `\n\n${COMPARED}` : ""}`,
      files,
      effort: "low",
      signal,
    })
  );
  if (answer.good === true || answer.design === undefined) return null;
  const read = drawable(answer.design, shown.pictures);
  if (!read.ok) {
    console.warn("[video motion] correction_refused", { problems: read.problems.length });
    return null;
  }
  const copied = copiedBy(answer, request);
  if (copied.length > 0) {
    console.warn("[video motion] correction_copied", { phrases: copied.length });
    return null;
  }
  return withPicturesOf({ design, values }, read);
}

const COMPARED = `ONE PICTURE FILE IS NOT YOUR WORK: "reference.jpg" is the video the technique was read from, in grey and blurred, at the moments of your own sheets and under your own times. Compare only the movement and the arrangement: does each thing arrive in the same order, with the same overlap and the same weight, and is the hold as calm? The description of the technique wins where the two differ. Never move closer to it in words, marks, faces, artwork or colour, and do not correct what is only different because your content is.`;

/** What an answer took from the reference that is not its to use, as problems to put right. */
export function copiedBy(answer: Record<string, unknown>, { reference, instruction, from, brand }: Pick<MotionRequest, "instruction" | "from" | "brand"> & { reference?: Pick<MotionReferenceRequest, "technique" | "leftOut"> }): string[] {
  if (!reference) return [];
  // Of the description only what the person wrote is theirs: a name in small letters may have stayed in the rest.
  const own = [instruction, brand?.name ?? "", ...(reference.technique.corrected ?? []), ...(from ? [from.name, ...wordsOf({ design: from.content.design }), JSON.stringify(from.content.values)] : [])].join("\n");
  return copiedFrom(reference.leftOut, wordsOf(answer), own, shownOf(answer)).map((phrase) => `- the words "${phrase}" come from the video that was studied: use others of your own`);
}

/** Ten moments that show how it arrives, stands and leaves, as shares of its length. */
export function momentsOf({ duration, intro, outro, poster }: Pick<MotionDesign, "duration" | "intro" | "outro" | "poster">): number[] {
  const at = [0.08, 0.22, 0.38, 0.55, 0.75].map((s) => s * (intro || duration * 0.3));
  at.push(poster, (intro + duration - outro) / 2, duration - outro, duration - outro / 2, duration - 0.05);
  return [...new Set(at.map((t) => Math.min(1, Math.max(0, t / duration))))].sort((a, b) => a - b);
}

export const graphicOf = (design: MotionDesign): MotionGraphic => ({ design, values: {}, style: {}, speed: 1, place: { x: 0, y: 0, scale: 1 } });

/** Whether a design can be read, laid out and drawn on both canvases, and what is wrong when it cannot. `pictures` are those whose labels the designer was shown. */
export function drawable(value: unknown, pictures: readonly ImageValue[] = []): ({ ok: true } & Made) | { ok: false; problems: string[] } {
  const read = readMotionDesign(value, { lenient: true, pictures });
  if (!read.ok) return { ok: false, problems: read.issues.slice(0, 40).map(saidOf) };
  // What was let through by being brought into range must read strictly from now on.
  const strict = readMotionDesign(read.value);
  if (!strict.ok) return { ok: false, problems: strict.issues.slice(0, 40).map(saidOf) };
  const refused = undrawable(graphicOf(strict.value));
  if (refused.length > 0) return { ok: false, problems: refused.map(saidOf) };
  const made = withoutImages(strict.value);
  return { ok: true, design: made.design, values: { ...made.values, ...labelledAlone(value, made.design, pictures) } };
}

const saidOf = (issue: CapabilityIssue) => `- ${issue.path || "/"}: ${issue.message}`;

const SAID: Record<LayoutWarning["problem"], string> = {
  cut: "its text does not fit even at its smallest, so the end is missing: give it more room or more lines",
  small: "its text had to be made very small to fit",
  outside: "its text leaves the canvas",
  crowded: "what it holds does not fit in its box",
};
/** `existing`: its words are the person's, and not to be shortened to fit. */
export function warningsOf(graphic: MotionGraphic, existing: boolean): string[] {
  return (["wide", "tall"] as CanvasLayout[]).flatMap((layout) => layOut(graphic, layout).warnings.map((w) => `- ${layout}, "${w.layer}": ${SAID[w.problem]}${w.problem === "cut" ? (existing ? "; the words stay as they are" : ", or a shorter default") : ""}`));
}

const asObject = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** Plain words of bounded length, without anything invisible. */
function plain(value: unknown, max: number, otherwise: string): string {
  const text = typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\u2014/g, "-").replace(/\s+/g, " ").trim() : "";
  return text === "" ? otherwise : Array.from(text).slice(0, max).join("");
}
const words = (value: unknown, count: number, max: number): string[] => (Array.isArray(value) ? [...new Set(value.map((v) => plain(v, max, "")).filter(Boolean))].slice(0, count) : []);

export function resultOf(answer: Record<string, unknown>, { design, values }: Made, request: Pick<MotionRequest, "from" | "instruction">): MotionResult {
  const e = asObject(answer.editorial);
  return {
    name: plain(answer.name, 80, request.from?.name ?? "New graphic"),
    description: plain(answer.description, 240, plain(request.instruction, 240, "A motion graphic")),
    category: CATEGORIES.find((c) => c === answer.category) ?? "other",
    tags: words(answer.tags, 8, 30).map((t) => t.toLowerCase()),
    editorial: { purpose: plain(e.purpose, 300, ""), useWhen: plain(e.useWhen, 300, ""), avoidWhen: plain(e.avoidWhen, 300, ""), mood: words(e.mood, 4, 24), energy: e.energy === "calm" || e.energy === "high" ? e.energy : "medium" },
    note: plain(answer.note, 400, ""),
    design,
    values,
  };
}

/** What is asked, with the brand and the graphic it starts from. */
export function brief({ kind, instruction, brand, from, reference }: MotionRequest): string {
  const parts = [{ create: "Design a new motion graphic.", change: "Change an existing motion graphic.", variation: "Design a variation of an existing motion graphic: recognisably its sibling, with the difference that was asked for." }[kind]];
  parts.push(`THE REQUEST:\n${instruction}`);
  if (reference) parts.push(kind === "create" ? techniqueBrief(reference.technique) : `${techniqueBrief(reference.technique)}\n\nThe existing graphic was made from this technique. Use it to understand what the request refers to; change only what the request asks.`);
  if (brand) {
    const style = brandStyle(brand);
    parts.push(`THE BRAND: ${brand.name || "unnamed"}${brand.styleKeywords.length > 0 ? `, ${brand.styleKeywords.join(", ")}` : ""}\nUse this style unless the request asks for something else: ${JSON.stringify(style)}. Let the brand's character show in shapes, pace and type as well as colour.`);
  }
  if (from) {
    const { design, values, style, speed } = from.content;
    const now = { ...(shownDesign(design, values).design as MotionDesign), style: { palette: { ...design.style.palette, ...style.palette }, fonts: { ...design.style.fonts, ...style.fonts } } };
    parts.push(`THE EXISTING GRAPHIC, "${from.name}":\n${JSON.stringify(now)}`);
    if (speed !== 1) parts.push(`ITS PACE: it is played at ${speed} times the pace of its design, so it lasts ${Math.round((design.duration / speed) * 10) / 10} seconds. That stays, so for a length asked for in seconds give a duration ${speed} times as long.`);
    const words = "Its defaults are what it says now, in the person's own words: copy every one of them exactly, items of lists included, except where the request asks for other words, which you then write as the default. When items get a new field, fill it with what the request says or with what is already in the item, and leave it empty where neither tells you. A chosen picture stands as a label such as \"picture-1\", in an item or as the default of an image input: leave each with the item or the name it belongs to, wherever that goes and whatever else you change, and write null where the request takes a picture out or a new item has none.";
    parts.push(
      kind === "change"
        ? `Change what the request asks and keep everything else as it is: the same ids of inputs and of the fields of their items for the same content, the same composition. ${words} A request about pace changes times throughout, including duration, intro and outro. Keep its name unless the change makes it wrong. Return the whole graphic.`
        : `Keep the input ids that still mean the same. ${words} Return the whole graphic.`
    );
  }
  return parts.join("\n\n");
}
