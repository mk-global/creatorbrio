/**
 * The director over HTTP (#622). A person's only; Claude's own way in is its
 * tools.
 *
 * | Operation                                                       | Route                                            |
 * |-----------------------------------------------------------------|--------------------------------------------------|
 * | give Claude a video to make                                     | `POST /api/video/director`                       |
 * | how every video Claude works on stands                          | `GET /api/video/director`                        |
 * | what it does, says and found                                    | `GET /api/video/productions/[id]/director`       |
 * | say something; in a video made by hand this also asks it to help | `POST /api/video/productions/[id]/director`      |
 * | stop, or go on and allow more                                   | `POST /api/video/productions/[id]/director/work` |
 * | Claude's tools                                                  | `POST /api/video/director/mcp`                   |
 *
 * Logs hold ids, times and codes, never what was asked, written or found.
 */
import { answerMcp } from "@/lib/claude-session/mcp";
import { LEAST_CAP_USD, SessionRefused } from "@/lib/claude-session/sessions";
import { addBrandLesson, getBrandById } from "@/lib/brand";
import { resolveAppOrigin } from "@/lib/request-origin";
import { retrieveLinks } from "@/lib/source-retrieval";
import { MAX_BUDGET_USD, MAX_NARRATION_CHARACTERS, defaultNarrationCharacters } from "@/lib/video/autopilot/budget-limits";
import { defaultNarration, readCollectionLibrary } from "@/lib/video/autopilot/controller";
import { ProductionService } from "@/lib/video/autopilot/service";
import { CollectionStore } from "@/lib/video/media/collections";
import { createFilmHearing } from "@/lib/video/media/film-listener";
import { claudeMotionCaller } from "@/lib/video/motion/assistant";
import { autopilotFor, prepareStart, START_FIELDS } from "@/lib/video/production/api/autopilot-handlers";
import { apiContext, authorize, run, type ApiContext } from "@/lib/video/production/api/handlers";
import { errorResponse, failureResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { NEW_PRODUCTION_FORMATS, type NewProductionFormat } from "@/lib/video/production/new-production";
import { ID_PATTERN } from "@/lib/video/production/primitives";
import { studioBudgetUsd } from "@/lib/video/studio/video-start";
import type { DirectionRule } from "@/types/playbook";
import type { Production } from "@/types/production";
import { Directors, type DirectorOptions } from "./controller";
import { rulesProblem } from "./rules";
import { DirectorStore } from "./store";
import { DIRECTOR_LIMITS, type DirectorBrief, type SaidAt } from "./types";

/** One per data directory, kept on `globalThis` so a development reload goes on with the same one. */
const all: Map<string, Directors> = ((globalThis as { __creatorbrioDirectors?: Map<string, Directors> }).__creatorbrioDirectors ??= new Map());
let standIns: Partial<DirectorOptions> = {};
/** Stand-ins for Claude and for what it calls, for tests of the routes. */
export const setDirectorStandIns = (given: Partial<DirectorOptions>): void => {
  standIns = given;
  all.clear();
};

export function directorsFor(ctx: ApiContext): Directors {
  let directors = all.get(ctx.dataDir);
  if (!directors) {
    const narration = defaultNarration();
    directors = new Directors({
      store: ctx.store,
      media: ctx.media,
      renders: ctx.renders,
      finder: ctx.finder,
      service: new ProductionService(ctx.store, ctx.media, ctx.renders, ctx.now),
      files: new DirectorStore(ctx.dataDir),
      // Asked anew each time: a voice may be set up while the app runs.
      narration: { installation: () => defaultNarration().installation, engine: narration.engine, draftVoice: async () => (await narration.draftVoice?.()) ?? null },
      hearing: createFilmHearing(ctx.media),
      caller: claudeMotionCaller(),
      pages: (urls) => retrieveLinks(urls),
      brand: getBrandById,
      library: (collectionId) => readCollectionLibrary(ctx.media, collectionId),
      collections: () => new CollectionStore(ctx.media).list(),
      keepLesson: addBrandLesson,
      now: ctx.now,
      ...standIns,
    });
    all.set(ctx.dataDir, directors);
  }
  return directors;
}

/** What the page knows a refusal by, and its status. */
const REFUSED = { not_found: ["not_directed", 404], already_there: ["already_directed", 409], elsewhere: ["elsewhere", 409], invalid: ["invalid", 400] } as const;
/** The same for every request: where this server answers is where Claude's tools are. */
const at = (ctx: ApiContext, request: Request): Directors => directorsFor(ctx).seenAt(resolveAppOrigin(request));
const invalid = (message: string) => new HttpFailure(errorResponse(400, { code: "invalid_field", message }));

const answering = (work: () => Promise<Response>): Promise<Response> =>
  run(async () => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof SessionRefused) {
        const [code, status] = REFUSED[error.code];
        return errorResponse(status, { code, message: error.code === "not_found" ? "Claude does not work on this video." : error.message });
      }
      throw error;
    }
  });

/** `{ instruction, format, ... }` as automatic production takes it, and `rules` for this video beside the brand's. */
export function startDirector(request: Request): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const fields = selectFields(await readJsonObject(request), ["instruction", "format"], [...START_FIELDS, "rules"]);
    const { rules: own, ...start } = fields;
    if (own !== undefined) {
      const problem = Array.isArray(own) && own.length === 0 ? null : rulesProblem(own);
      if (problem) throw invalid(problem);
    }
    const prepared = await prepareStart(ctx, start);
    if (prepared.budgetUsd !== undefined && prepared.budgetUsd < LEAST_CAP_USD) throw invalid(`budgetUsd must be at least ${LEAST_CAP_USD}: Claude cannot begin with less`);
    const { document, brand, format, instruction } = prepared;
    const extra = ((own as DirectionRule[] | undefined) ?? []).map((r) => ({ ...r, id: `video-${r.id}`.slice(0, 64), text: r.text.trim() }));
    const rules = [...(start.playbook === false ? [] : (brand.playbook?.rules ?? [])), ...extra];
    const target = document.brief.targetDurationMs;
    const brief: DirectorBrief = {
      task: "make",
      instruction,
      format,
      length: start.durationSeconds === undefined ? null : { seconds: start.durationSeconds as number, min: Math.floor(target.min / 1000), max: Math.ceil(target.max / 1000), asked: start.durationRange !== undefined },
      narrated: start.narration !== false,
      source: prepared.source ? { collectionId: prepared.source.collectionId, mediaIds: prepared.source.mediaIds ?? prepared.source.chosen.filter((id) => prepared.source!.library.analysis(id) !== null) } : null,
      rules,
    };
    const created = await ctx.store.create(document);
    if (created.status !== "applied") return failureResponse(created);
    const directors = at(ctx, request);
    // A length left to Claude may turn out the longest there is, so what it may use covers that.
    const seconds = brief.length ? prepared.length : NEW_PRODUCTION_FORMATS[format].askSeconds.max;
    await directors.begin(document.id, brief, {
      allowanceUsd: prepared.budgetUsd ?? studioBudgetUsd(seconds),
      narrationCharacters: start.narration === true && start.narrationCharacters === undefined ? defaultNarrationCharacters(seconds) : (prepared.narrationCharacters ?? 0),
    });
    return okResponse({ status: "started", productionId: document.id, director: await directors.view(document.id) }, 201);
  });
}

export function listDirected(request: Request): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    return okResponse({ videos: await at(ctx, request).states() });
  });
}

export function readDirector(request: Request, productionId: string): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    return okResponse({ director: await at(ctx, request).view(productionId) });
  });
}

const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/;
function words(value: unknown, name: string, max: number): string {
  if (typeof value !== "string") throw invalid(`${name} must be text`);
  const text = value.replace(/\r\n?/g, "\n").replace(/\t/g, " ").trim();
  if (text === "") throw invalid(`${name} is empty`);
  if (text.length > max) throw invalid(`${name} can be at most ${max.toLocaleString("en-US")} characters`);
  if (CONTROL.test(text)) throw invalid(`${name} contains characters that cannot be stored`);
  return text;
}

/** `{ text, context?: { frame?, clipId?, words? } }`. */
export function tellDirector(request: Request, productionId: string): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const fields = selectFields(await readJsonObject(request), ["text"], ["context"]);
    const text = words(fields.text, "text", DIRECTOR_LIMITS.message);
    const given = fields.context ?? {};
    if (typeof given !== "object" || given === null || Array.isArray(given)) throw invalid("context must be an object");
    const c = selectFields(given as Record<string, unknown>, [], ["frame", "clipId", "words"]);
    const context: SaidAt = {};
    if (c.frame !== undefined) {
      if (typeof c.frame !== "number" || !Number.isSafeInteger(c.frame) || c.frame < 0) throw invalid("context.frame must be a frame number");
      context.frame = c.frame;
    }
    if (c.clipId !== undefined) {
      if (typeof c.clipId !== "string" || !ID_PATTERN.test(c.clipId)) throw invalid("context.clipId must name a clip");
      context.clipId = c.clipId;
    }
    if (c.words !== undefined) context.words = words(c.words, "context.words", 300).replace(/\s+/g, " ");
    const directors = at(ctx, request);
    if ((await directors.view(productionId)) === null) {
      await helpWith(ctx, directors, productionId).catch(async (error: unknown) => {
        // Two first messages at once: the other one asked for help already, and this one is said to the same Claude.
        if (!(error instanceof SessionRefused && error.code === "already_there") || (await directors.view(productionId)) === null) throw error;
      });
    }
    await directors.say(productionId, text, context);
    return okResponse({ director: await directors.view(productionId) }, 202);
  });
}

/** Claude helps with a video somebody makes by hand, from their first word on. */
async function helpWith(ctx: ApiContext, directors: Directors, productionId: string): Promise<void> {
  const loaded = await ctx.store.load(productionId);
  if (loaded.status !== "ok") throw new HttpFailure(failureResponse(loaded));
  // Two would change the same video: what automatic production makes is changed with its own assistant.
  if (await autopilotFor(ctx).status(productionId)) throw new SessionRefused("already_there", "This video is made by automatic production; its own assistant changes it.");
  const doc = loaded.state.history.current;
  const brand = await getBrandById(doc.brandId);
  const seconds = Math.ceil(doc.brief.targetDurationMs.max / 1000);
  await directors.begin(
    productionId,
    { task: "help", instruction: doc.brief.objective?.value ?? "", format: formatOf(doc), length: null, narrated: true, source: await footageOf(ctx, doc), rules: brand?.playbook?.rules ?? [] },
    // Nobody was shown a price for a voice here, so none that costs money is used until the person allows it (`workDirector`).
    { allowanceUsd: studioBudgetUsd(seconds), narrationCharacters: 0 }
  );
}

const formatOf = (doc: Production): NewProductionFormat =>
  (Object.entries(NEW_PRODUCTION_FORMATS) as [NewProductionFormat, (typeof NEW_PRODUCTION_FORMATS)[NewProductionFormat]][]).find(([, f]) => f.format.width === doc.format.width && f.format.height === doc.format.height)?.[0] ?? "instagram-reel";

/** The film the video holds already, when a collection knows its words. */
async function footageOf(ctx: ApiContext, doc: Production): Promise<DirectorBrief["source"]> {
  const records = (await Promise.all(doc.media.map((m) => ctx.media.get(m.mediaId)))).flatMap((r) => (r?.kind === "video" && r.collection ? [r] : []));
  const collectionId = records[0]?.collection?.id;
  return collectionId ? { collectionId, mediaIds: records.filter((r) => r.collection?.id === collectionId).map((r) => r.mediaId) } : null;
}

/** `{ action: "stop" }`, or `{ action: "continue", allowanceUsd?, narrationCharacters? }` with the whole new amounts. */
export function workDirector(request: Request, productionId: string): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const { action, allowanceUsd, narrationCharacters } = selectFields(await readJsonObject(request), ["action"], ["allowanceUsd", "narrationCharacters"]);
    const directors = at(ctx, request);
    if (action === "stop") await directors.stop(productionId);
    else if (action === "continue") {
      if (allowanceUsd !== undefined && (typeof allowanceUsd !== "number" || !Number.isFinite(allowanceUsd) || allowanceUsd <= 0 || allowanceUsd > MAX_BUDGET_USD)) throw invalid(`allowanceUsd must be more than 0 and at most ${MAX_BUDGET_USD}`);
      if (narrationCharacters !== undefined && (typeof narrationCharacters !== "number" || !Number.isSafeInteger(narrationCharacters) || narrationCharacters < 1 || narrationCharacters > MAX_NARRATION_CHARACTERS)) throw invalid(`narrationCharacters must be a whole number from 1 to ${MAX_NARRATION_CHARACTERS}`);
      await directors.goOn(productionId, { ...(allowanceUsd === undefined ? {} : { allowanceUsd: allowanceUsd as number }), ...(narrationCharacters === undefined ? {} : { narrationCharacters: narrationCharacters as number }) });
    } else throw invalid("action must be stop or continue");
    return okResponse({ director: await directors.view(productionId) });
  });
}

export const directorTools = (request: Request): Promise<Response> => answerMcp(request, (token) => directorsFor(apiContext()).servedTo(token));
