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
import { voiceSnapshot } from "@/lib/video/narration/config";
import { BRIEF_LIMITS } from "@/lib/creative-brief";
import { autopilotController, readCollectionLibrary, MAX_BUDGET_USD, MAX_NARRATION_CHARACTERS, type ControlResult, type RunStatus } from "../../autopilot/controller";
import { durationRange, NEW_PRODUCTION_FORMATS, newAutopilotProduction, type NewProductionFormat } from "../new-production";
import { ID_PATTERN } from "../primitives";
import { isCollectionId } from "../../library/collection-id";
import type { ApiContext } from "./handlers";
import { authorize, run } from "./handlers";
import { errorResponse, failureResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "./http";

/** The longest name made from an instruction. */
const NAME_FROM_INSTRUCTION = 60;
const CONTROL = /[\u0000-\u001f\u007f]/;

export function autopilotFor(ctx: ApiContext) {
  return autopilotController({ dataDir: ctx.dataDir, store: ctx.store, media: ctx.media, renders: ctx.renders, now: ctx.now });
}

/** Called after a change set, history command or run end someone applied; a production without a run is left alone. */
export function notifyAutopilot(ctx: ApiContext, productionId: string, cause: "edit" | "history" = "edit"): void {
  autopilotFor(ctx).notify(productionId, cause);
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
    },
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

/** The instruction with line breaks and runs of spaces made single spaces, as the brief stores it. */
export function normalizeInstruction(raw: unknown): string {
  if (typeof raw !== "string") throw invalid("instruction must be text");
  const text = raw.replace(/\s+/g, " ").trim();
  if (text.length === 0) throw invalid("say what the video should be about");
  if (text.length > BRIEF_LIMITS.value) throw invalid(`the instruction can be at most ${BRIEF_LIMITS.value} characters`);
  if (CONTROL.test(text)) throw invalid("the instruction contains characters that cannot be stored");
  return text;
}

function nameFrom(instruction: string): string {
  if (instruction.length <= NAME_FROM_INSTRUCTION) return instruction;
  // Cut by code points, so an emoji or other astral character is never split in half.
  let cut = "";
  for (const ch of instruction) {
    if (cut.length + ch.length > NAME_FROM_INSTRUCTION - 1) break;
    cut += ch;
  }
  const space = cut.lastIndexOf(" ");
  return `${(space > 30 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function startAutopilot(request: Request): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const fields = selectFields(await readJsonObject(request), ["instruction", "format"], ["brandId", "budgetUsd", "durationSeconds", "narrationCharacters", "collectionId"]);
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
    // No narration cap is the person's choice of a silent video (#348).
    const narrationCharacters = fields.narrationCharacters;
    if (narrationCharacters !== undefined && !validNarrationCharacters(narrationCharacters)) throw invalid(NARRATION_RULE);

    const format = fields.format as NewProductionFormat;
    const range = durationRange(format);
    const seconds = fields.durationSeconds;
    if (seconds !== undefined && (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < range.min || seconds > range.max)) {
      throw invalid(`durationSeconds must be a whole number of seconds from ${range.min} to ${range.max} for this format`);
    }

    // A run made from a source collection (#471): the collection must exist, and the library must hold the analysis of at least one of its media.
    const collectionId = fields.collectionId;
    if (collectionId !== undefined) {
      if (!isCollectionId(collectionId)) throw invalid("collectionId must name one of your source collections");
      const library = await readCollectionLibrary(ctx.media, collectionId);
      const collection = library.collection(collectionId);
      if (!collection) throw invalid("collectionId must name one of your source collections");
      if (!collection.mediaIds.some((mediaId) => library.analysis(mediaId) !== null)) throw invalid("the source collection has no transcribed media yet; start once at least one of its media is transcribed");
    }

    const productionId = ctx.newId("auto");
    const created = await ctx.store.create(
      // The brand's narration default becomes the production's own voice, fixed from here on (#347).
      newAutopilotProduction({ id: productionId, name: nameFrom(instruction), at: ctx.now(), format, brandId: brand.id, instruction, voice: voiceSnapshot(brand.narration), ...(seconds === undefined ? {} : { durationSeconds: seconds as number }), ...(collectionId === undefined ? {} : { fromCollection: true }) })
    );
    if (created.status !== "applied") return failureResponse(created);
    // A new run researches, checks and scripts (#345); a run started before keeps its own pipeline.
    const started = await autopilotFor(ctx).start(productionId, (budget as number | undefined) ?? undefined, { pipeline: "narrated", ...(narrationCharacters === undefined ? {} : { narrationCapCharacters: narrationCharacters }), ...(collectionId === undefined ? {} : { source: { collectionId } }) });
    if (!started.ok) return controlResponse(started);
    return okResponse({ status: "started", productionId, run: runView(started.status) }, 201);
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
