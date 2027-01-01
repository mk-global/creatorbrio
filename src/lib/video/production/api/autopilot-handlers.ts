/**
 * Automatic production over HTTP (#284, under #278).
 *
 * | Operation                                                   | Person | Agent |
 * |-------------------------------------------------------------|--------|-------|
 * | `POST /api/video/autopilot`: create a production from one instruction and start its run | yes | no |
 * | `GET .../productions/[id]/autopilot`: the run, its budget and latest report | yes | no |
 * | `POST .../autopilot/stop`, `.../autopilot/resume` (also Continue)             | yes | no |
 * | `PUT .../autopilot/budget`                                                    | yes | no |
 * | `POST .../autopilot/retry-narration`: "Try once more" for a take charged and not delivered (#366) | yes | no |
 *
 * Starting a run spends the person's model budget, so only a person may do
 * it. The production is created as the person: their instruction is the
 * brief's objective, and brand and format are fixed for its life. Views carry
 * no paths, owners, attempts' raw output or provider messages.
 */
import { getBrandById, getDefaultBrandId } from "@/lib/brand";
import { mixProblem, playbookSnapshot, withLearned } from "@/lib/video-playbook";
import { voiceSnapshot } from "@/lib/video/narration/config";
import { checkProductionName, nameFromText, PRODUCTION_NAME_MAX } from "@/lib/video/studio/production-ids";
import { defaultNarrationCharacters } from "../../autopilot/budget-limits";
import { normalizeVideoInstruction, VIDEO_INSTRUCTION_MAX } from "../brief-limits";
import { autopilotController, readCollectionLibrary, MAX_BUDGET_USD, MAX_NARRATION_CHARACTERS, RENDER_IDLE_MS, type ControlResult, type RunStatus } from "../../autopilot/controller";
import { readCollection } from "../../autopilot/source-research";
import { scopeLibrary } from "../../library/scoped";
import { aimedSeconds, durationRange, leastRangeWidth, NEW_PRODUCTION_FORMATS, newAutopilotProduction, rangeProblem, type NewProductionFormat, type SecondsRange } from "../new-production";
import { ID_PATTERN } from "../primitives";
import type { Brand } from "@/types/brand";
import type { PlaybookMix, VideoPlaybook } from "@/types/playbook";
import type { Production } from "@/types/production";
import type { SourceLibrary } from "@/types/source-library";
import { isCollectionId } from "../../library/collection-id";
import type { ApiContext } from "./handlers";
import { authorize, run } from "./handlers";
import { learnedFor } from "./learned-handlers";
import { errorResponse, failureResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "./http";

/** Control characters other than the line break, which an instruction keeps (#498). */
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/;

export function autopilotFor(ctx: ApiContext) {
  return autopilotController({ dataDir: ctx.dataDir, store: ctx.store, media: ctx.media, renders: ctx.renders, moments: ctx.finder, now: ctx.now, renderIdleMs: RENDER_IDLE_MS, watchDraft: async (productionId, look, signal) => (await import("../../assistant/api")).assistantFor(ctx).improveDraft(productionId, look, signal), tellMeasured: async (productionId, facts) => (await import("../../assistant/api")).assistantFor(ctx).measured(productionId, facts) });
}

/** Called after a change set, history command or run end someone applied; a production without a run is left alone. */
export function notifyAutopilot(ctx: ApiContext, productionId: string, cause: "edit" | "history" = "edit", options?: { soon?: boolean }): void {
  autopilotFor(ctx).notify(productionId, cause, ...(options ? [options] : []));
}

/** What a client sees of a run. */
export function runView(status: RunStatus) {
  const { run: r, report } = status;
  return {
    state: r.state,
    reason: r.reason,
    active: status.active,
    passes: r.passes,
    budget: {
      capUsd: r.budget.capUsd,
      spentUsd: round(r.budget.spentUsd),
      uncertainUsd: round(r.budget.uncertainUsd),
      narrationCharacters: r.budget.narrationCharacters,
      narrationUncertainCharacters: r.budget.narrationUncertainCharacters ?? 0,
      // The person's narration cap in characters, or null when none is set and nothing is narrated (#348).
      narrationCapCharacters: r.budget.narrationCapCharacters !== undefined && r.budget.narrationCapCharacters > 0 ? r.budget.narrationCapCharacters : null,
      otherPaidUsd: round(r.budget.otherPaidUsd),
      estimate: true,
    },
    report: report && {
      pass: report.pass,
      startedAt: report.startedAt,
      endedAt: report.endedAt,
      trigger: report.trigger,
      state: report.state,
      committedChangeSets: report.committedChangeSets,
      costUsd: report.costUsd,
      steps: report.steps,
      findings: report.findings,
      ...(report.footage ? { footage: report.footage } : {}),
    },
    // The source the run reads (#498): its collection and, when the person chose some, its media; null for web research.
    source: r.source ? { collectionId: r.source.collectionId, mediaIds: r.source.mediaIds ?? null } : null,
    // How often the draft was watched, and whether another voice speaks it until it is right (#584); null in a run that does not watch it.
    draft: r.watches ? { looks: r.draft?.looks ?? 0, done: r.draft?.done === true, standIn: !!r.draft?.voice && !r.draft.closed } : null,
    // The finished video waits until the person stops editing (#556).
    ...(r.renderDue ? { renderDue: true } : {}),
    // While a pass runs, the steps it has run so far (#498), so the Studio shows real progress before the pass reports.
    progress: status.progress ? { startedAt: status.progress.startedAt, steps: status.progress.steps.map((s) => ({ kind: s.kind, unit: s.unit, outcome: s.outcome })), current: status.progress.current } : null,
  };
}

const round = (usd: number) => Math.round(usd * 1e6) / 1e6;

function controlResponse(result: ControlResult, status = 200): Response {
  if (result.ok) return okResponse({ run: runView(result.status) }, status);
  const http = { not_found: 404, no_run: 404, already_started: 409, invalid_budget: 400, nothing_to_retry: 409 }[result.code];
  return errorResponse(http, { code: result.code, message: result.message });
}

const invalid = (message: string) => new HttpFailure(errorResponse(400, { code: "invalid_field", message }));
/** A cap outside its range, refused with the code and words the controller has always used for one. */
const invalidBudget = (message: string) => new HttpFailure(errorResponse(400, { code: "invalid_budget", message }));

const NARRATION_RULE = `narrationCharacters must be a whole number of characters from 1 to ${MAX_NARRATION_CHARACTERS}`;
const validNarrationCharacters = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= MAX_NARRATION_CHARACTERS;

/** The instruction as the brief stores it (#498), by `normalizeVideoInstruction`: up to `VIDEO_INSTRUCTION_MAX` characters. */
export function normalizeInstruction(raw: unknown): string {
  if (typeof raw !== "string") throw invalid("instruction must be text");
  const text = normalizeVideoInstruction(raw);
  if (text.length === 0) throw invalid("say what the video should be about");
  if (text.length > VIDEO_INSTRUCTION_MAX) throw invalid(`the instruction can be at most ${VIDEO_INSTRUCTION_MAX.toLocaleString("en-US")} characters`);
  if (CONTROL.test(text)) throw invalid("the instruction contains characters that cannot be stored");
  return text;
}

/** The shortest and longest length sent with a start (#558), by `rangeProblem`: exactly `{ min, max }`, around the length it came with. */
function durationBounds(raw: unknown, format: NewProductionFormat, seconds: number | undefined): SecondsRange {
  if (seconds === undefined) throw invalid("durationRange can be sent only with durationSeconds");
  const v = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (Object.keys(v).some((k) => k !== "min" && k !== "max") || !Number.isSafeInteger(v.min) || !Number.isSafeInteger(v.max)) {
    throw invalid("durationRange must be { min, max } in whole seconds");
  }
  const bounds = { min: v.min as number, max: v.max as number };
  const problem = rangeProblem(format, seconds, bounds);
  const ask = durationRange(format);
  if (problem === "format") throw invalid(`durationRange must be from ${ask.min} to ${ask.max} seconds for this format`);
  if (problem === "length") throw invalid("durationRange must hold durationSeconds: min at most it, max at least it");
  if (problem === "narrow") throw invalid(`durationRange must leave at least ${leastRangeWidth(seconds)} seconds between min and max for this length`);
  return bounds;
}

/** What a start may say of a video, whoever makes it: a run of automatic production, or Claude (#622). */
export const START_FIELDS = ["brandId", "budgetUsd", "durationSeconds", "durationRange", "narrationCharacters", "narration", "collectionId", "mediaIds", "title", "voice", "playbook", "mix"] as const;

export interface PreparedStart {
  document: Production;
  brand: Brand;
  format: NewProductionFormat;
  instruction: string;
  budgetUsd?: number;
  /** The longest it may be expected to run, in seconds. */
  length: number;
  narrationCharacters?: number;
  /** The footage it is made from: `mediaIds` only when the person chose some of the collection's. */
  source: { collectionId: string; library: SourceLibrary; chosen: string[]; mediaIds: string[] | null } | null;
}

/** Checks a start and makes the production it asks for, which nothing stores yet. */
export async function prepareStart(ctx: ApiContext, fields: Record<string, unknown>): Promise<PreparedStart> {
  const instruction = normalizeInstruction(fields.instruction);
  if (typeof fields.format !== "string" || !Object.prototype.hasOwnProperty.call(NEW_PRODUCTION_FORMATS, fields.format)) {
    throw invalid(`format must be one of: ${Object.keys(NEW_PRODUCTION_FORMATS).join(", ")}`);
  }
  const brandId = fields.brandId === undefined ? await getDefaultBrandId() : fields.brandId;
  const brand = typeof brandId === "string" ? await getBrandById(brandId) : null;
  if (!brand) throw invalid("brandId must name one of your brands");
  const budget = fields.budgetUsd;
  if (budget !== undefined && (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0 || budget > MAX_BUDGET_USD)) {
    throw invalid(`budgetUsd must be more than 0 and at most ${MAX_BUDGET_USD}`);
  }
  // No narration cap is the person's choice of a silent video (#348); `narration: true` without one takes the cap derived from the length (#498).
  const explicitCharacters = fields.narrationCharacters;
  if (explicitCharacters !== undefined && !validNarrationCharacters(explicitCharacters)) throw invalid(NARRATION_RULE);
  if (fields.narration !== undefined && typeof fields.narration !== "boolean") throw invalid("narration must be true or false");
  if (fields.narration === false && explicitCharacters !== undefined) throw invalid("narrationCharacters cannot be sent with narration turned off");
  // A voice for this video (#502): only the local engine, which charges nothing, so nothing sent here can turn a paid engine on.
  let localVoice: string | null = null;
  if (fields.voice !== undefined) {
    const v = fields.voice as { engine?: unknown; voiceId?: unknown } | null;
    const keys = v !== null && typeof v === "object" && !Array.isArray(v) ? Object.keys(v) : null;
    if (!keys || keys.some((k) => k !== "engine" && k !== "voiceId") || v!.engine !== "local" || typeof v!.voiceId !== "string" || !ID_PATTERN.test(v!.voiceId)) {
      throw invalid("voice must be { engine: \"local\", voiceId } with a voice identifier of letters, digits, '-' or '_' (at most 64 characters)");
    }
    if (fields.narration === false) throw invalid("voice cannot be sent with narration turned off");
    localVoice = v!.voiceId as string;
  }
  // A working title names the production (#498); without one, the name is made from the instruction as before.
  let title: string | null = null;
  if (fields.title !== undefined) {
    const checked = typeof fields.title === "string" ? checkProductionName(fields.title) : null;
    if (!checked?.ok) throw invalid(`title must be one line of 1 to ${PRODUCTION_NAME_MAX} characters`);
    title = checked.name;
  }

  // The brand's Video Playbook is copied into the brief unless the person leaves it out of this video (#512), with what
  // the brand's earlier videos teach about their motion graphics where it says nothing itself (#531).
  if (fields.playbook !== undefined && typeof fields.playbook !== "boolean") throw invalid("playbook must be true or false");
  let playbook: VideoPlaybook | null = fields.playbook === false ? null : withLearned(playbookSnapshot(brand.playbook), (await learnedFor(ctx, brand.id)) ?? []);
  // A balance for this video only (#514) takes the place of the whole mix in the video's own copy. The brand is never
  // changed, and a video without a playbook gets one that holds nothing else.
  if (fields.mix === null) {
    if (playbook?.mix) {
      const { mix: _mix, ...rest } = playbook;
      void _mix;
      playbook = rest;
    }
  } else if (fields.mix !== undefined) {
    const problem = mixProblem(fields.mix);
    if (problem) throw invalid(`mix: ${problem}`);
    if (fields.collectionId === undefined) throw invalid("mix can be sent only with a collectionId");
    playbook = { ...playbook, mix: fields.mix as PlaybookMix };
  }

  const format = fields.format as NewProductionFormat;
  const range = durationRange(format);
  const seconds = fields.durationSeconds;
  if (seconds !== undefined && (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < range.min || seconds > range.max)) {
    throw invalid(`durationSeconds must be a whole number of seconds from ${range.min} to ${range.max} for this format`);
  }
  const bounds = fields.durationRange === undefined ? null : durationBounds(fields.durationRange, format, seconds as number | undefined);
  // A video no length was asked for keeps the format's own target, so its allowance covers the longest of that.
  const length = seconds === undefined ? NEW_PRODUCTION_FORMATS[format].targetDurationMs.max / 1000 : aimedSeconds(seconds as number, bounds);
  const narrationCharacters = explicitCharacters ?? (fields.narration === true ? defaultNarrationCharacters(length) : undefined);

  // A run made from a source collection (#471): the collection must exist, and the library must hold the analysis of at least one of its media.
  const collectionId = fields.collectionId;
  let mediaIds: string[] | null = null;
  let source: PreparedStart["source"] = null;
  const productionId = ctx.newId("auto");
  // The brand's narration default becomes the production's own voice, fixed from here on (#347); a local voice chosen
  // for this video takes its place, keeping the brand's pronunciations, its words, and nothing tuned for another voice (#502).
  const voice = localVoice === null ? voiceSnapshot(brand.narration) : voiceSnapshot({ engine: "local", voiceId: localVoice, ...(brand.narration?.pronunciations ? { pronunciations: brand.narration.pronunciations } : {}) });
  const document = newAutopilotProduction({ id: productionId, name: title ?? nameFromText(instruction), at: ctx.now(), format, brandId: brand.id, instruction, voice, playbook, ...(seconds === undefined ? {} : { durationSeconds: seconds as number }), ...(bounds ? { durationRange: bounds } : {}), ...(collectionId === undefined ? {} : { fromCollection: true }) });
  if (collectionId !== undefined) {
    if (!isCollectionId(collectionId)) throw invalid("collectionId must name one of your source collections");
    const library = await readCollectionLibrary(ctx.media, collectionId);
    const collection = library.collection(collectionId);
    if (!collection) throw invalid("collectionId must name one of your source collections");
    // Footage on a drive that is away has no analysis to read either; it is said as what it is (#505).
    const chosen = Array.isArray(fields.mediaIds) ? collection.mediaIds.filter((m) => (fields.mediaIds as unknown[]).includes(m)) : collection.mediaIds;
    if ((await ctx.media.unreachable(chosen)).size > 0) throw new HttpFailure(errorResponse(409, { code: "source_unavailable", message: "the chosen footage cannot be reached; connect its drive, then start again" }));
    if (!collection.mediaIds.some((mediaId) => library.analysis(mediaId) !== null)) throw invalid("the source collection has no transcribed media yet; start once at least one of its media is transcribed");
    // The media a run is scoped to (#498): some of the collection's own, each transcribed, none twice.
    if (fields.mediaIds !== undefined) {
      const ids = fields.mediaIds;
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > collection.mediaIds.length || new Set(ids).size !== ids.length || !ids.every((m) => typeof m === "string" && collection.mediaIds.includes(m))) {
        throw invalid("mediaIds must name media of the source collection, each once");
      }
      if (!ids.every((m) => library.analysis(m as string) !== null)) throw invalid("mediaIds must name transcribed media; start once each chosen media is transcribed");
      mediaIds = ids as string[];
    }
    source = { collectionId, library, chosen, mediaIds };
  } else if (fields.mediaIds !== undefined) throw invalid("mediaIds can be sent only with a collectionId");
  return { document, brand, format, instruction, ...(budget === undefined ? {} : { budgetUsd: budget as number }), length, ...(narrationCharacters === undefined ? {} : { narrationCharacters }), source };
}

export function startAutopilot(request: Request): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const fields = selectFields(await readJsonObject(request), ["instruction", "format"], START_FIELDS);
    // Leaving the balance to Claude means something only where Claude makes the video (#622).
    if (fields.mix === null) throw invalid("mix must be a balance, or left out");
    const { document, budgetUsd, narrationCharacters, source } = await prepareStart(ctx, fields);
    if (source) {
      const { collectionId, library, chosen, mediaIds } = source;
      // Footage more than one research call reads would only fail at research, after the start (#498): it is refused
      // here, laid out exactly as research will read it, so the person chooses fewer films before anything is created.
      const reading = readCollection(document, mediaIds ? scopeLibrary(library, collectionId, mediaIds) : library, collectionId);
      // Videos the library has watched can be searched, however many there are (#537): research then reads the scenes found.
      if (!reading.ok && reading.tooLarge && (await ctx.finder.watched(chosen)).length === 0) {
        throw new HttpFailure(errorResponse(400, { code: "source_too_large", message: "the chosen footage is more than one research pass reads, and none of it has been watched yet to be searched; choose fewer films" }));
      }
    }

    const created = await ctx.store.create(document);
    if (created.status !== "applied") return failureResponse(created);
    // A new run researches, checks and scripts (#345); a run started before keeps its own pipeline.
    const started = await autopilotFor(ctx).start(document.id, budgetUsd, { pipeline: "narrated", choosesGraphics: true, directs: true, ...(narrationCharacters === undefined ? {} : { narrationCapCharacters: narrationCharacters }), ...(source === null ? {} : { source: { collectionId: source.collectionId, choosesFootage: true as const, readsSeen: true as const, treats: true as const, correctsOnly: true as const, steadySound: true as const, craft: true as const, ...(source.mediaIds ? { mediaIds: source.mediaIds } : {}) }, watches: true as const }) });
    if (!started.ok) return controlResponse(started);
    return okResponse({ status: "started", productionId: document.id, run: runView(started.status) }, 201);
  });
}

export function readAutopilot(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const status = await autopilotFor(ctx).status(productionId);
    if (status) return okResponse({ run: runView(status) });
    // A production made by hand has no run: an ordinary answer, not an error,
    // so the Studio can ask for every production without logging a failure.
    const loaded = await ctx.store.load(productionId);
    if (loaded.status !== "ok") return failureResponse(loaded);
    return okResponse({ run: null });
  });
}

export function stopAutopilot(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    selectFields(await readJsonObject(request), []);
    return controlResponse(await autopilotFor(ctx).stop(productionId));
  });
}

export function resumeAutopilot(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    selectFields(await readJsonObject(request), []);
    return controlResponse(await autopilotFor(ctx).resume(productionId));
  });
}

/** Sends a scene's take the engine charged for and did not deliver once more, on the person's word only, and resumes the run (#366). */
export function retryAutopilotNarration(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const { sceneId } = selectFields(await readJsonObject(request), ["sceneId"]);
    if (typeof sceneId !== "string" || !ID_PATTERN.test(sceneId)) throw invalid("sceneId must be a scene's id");
    return controlResponse(await autopilotFor(ctx).retryNarration(productionId, sceneId));
  });
}

export function setAutopilotBudget(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    // Either cap, or both (#348): each is checked before either is changed.
    const fields = selectFields(await readJsonObject(request), [], ["capUsd", "narrationCharacters"]);
    // Neither is refused as the required capUsd always was, naming both now that either will do.
    if (fields.capUsd === undefined && fields.narrationCharacters === undefined) {
      throw new HttpFailure(errorResponse(400, { code: "missing_field", message: "capUsd or narrationCharacters is required", fields: ["capUsd", "narrationCharacters"] }));
    }
    if (fields.capUsd !== undefined && (typeof fields.capUsd !== "number" || !Number.isFinite(fields.capUsd) || fields.capUsd <= 0 || fields.capUsd > MAX_BUDGET_USD)) {
      throw invalidBudget(`the budget must be more than $0 and at most $${MAX_BUDGET_USD}`);
    }
    if (fields.narrationCharacters !== undefined && !validNarrationCharacters(fields.narrationCharacters)) throw invalidBudget(NARRATION_RULE);
    const controller = autopilotFor(ctx);
    let result = fields.capUsd === undefined ? null : await controller.setBudget(productionId, fields.capUsd as number);
    if ((result === null || result.ok) && fields.narrationCharacters !== undefined) result = await controller.setNarrationBudget(productionId, fields.narrationCharacters as number);
    return controlResponse(result!);
  });
}
