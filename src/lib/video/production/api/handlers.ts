/**
 * The Production API (WS1 #120): thin handlers over `ProductionStore`.
 *
 * Each handler checks, in order: the loopback Host and Origin (the same check
 * `src/proxy.ts` applies, repeated here as defence in depth), the production
 * id, the caller's credential and whether that authority may perform the
 * operation, then the body. It then makes exactly one store call. The store
 * and the change-set engine decide every change and every revision check; no
 * handler edits a production itself.
 *
 * Who may do what:
 *
 * | Operation                     | Human | Agent (run token)        |
 * |-------------------------------|-------|--------------------------|
 * | list, read                    | yes   | read its own production  |
 * | create                        | yes   | no                       |
 * | change set                    | yes   | yes, as its run          |
 * | undo, redo                    | yes   | no                       |
 * | label, restore label          | yes   | no                       |
 * | begin run                     | yes   | no                       |
 * | run decision (keep, discard, resume) | yes | no                  |
 * | recover                       | yes   | no                       |
 *
 * Callers without a credential get 401 for everything.
 */

import { randomBytes } from "node:crypto";
import path from "node:path";

import { checkApiRequest } from "@/lib/request-guard";
import { readRealizedCaptions } from "../../autopilot/realized-captions";
import { isServiceRunId } from "../../autopilot/run-ids";
import { DEFAULT_CATALOG } from "../../capabilities/catalog";
import { FolderIndexer } from "../../library/folder-index";
import { SceneSummaries } from "../../library/scene-run";
import { MomentFinder } from "../../library/understanding/find";
import { Understandings } from "../../library/understanding/run";
import { MediaJobs } from "../../media/jobs";
import { MediaRegistry } from "../../media/registry";
import { RenderJobs } from "../../render/jobs";
import type { RenderPipeline } from "../../render/render-record";
import { AUTO_LABEL_PREFIX, automaticRecordIssues, checkTargetList, type ScopeTarget } from "../changes";
import { ID_PATTERN, Issues } from "../primitives";
import { narrationEntryIssues } from "../shape-narration";
import { captionWordsAuthor, offScriptCaptions, realizedWords, type CaptionAuthor } from "../authorship";
import { ProductionStore, type LoadedProduction, type MutationResult } from "../store";
import { AuthorityRegistry, type Authority, type ResolveOptions } from "./authority";
import { confirmedGeneration, errorResponse, failureResponse, HttpFailure, okResponse, productionView, readJsonObject, selectFields } from "./http";

export interface ApiContext {
  store: ProductionStore;
  /** The media registry, which is also the store's asset ledger. */
  media: MediaRegistry;
  /** The one derived-files job runner for this data directory. */
  jobs: MediaJobs;
  /** The folders being indexed into collections, in place (#505). */
  folders: FolderIndexer;
  /** The scene summaries, written by themselves for every video in a collection, in their own lane beside `jobs`. */
  scenes: SceneSummaries;
  /** What the library understands of each collected video, made by itself in a lane of its own (#534). */
  understanding: Understandings;
  /** Finds moments in what the library understands (#535). */
  finder: MomentFinder;
  /** The one render job runner for this data directory, in its own lane beside `jobs`. */
  renders: RenderJobs;
  authority: AuthorityRegistry;
  now: () => string;
  newId: (prefix: string) => string;
  /** The data directory this context serves. */
  dataDir: string;
}

const contexts: Map<string, ApiContext> = ((globalThis as { __creatorbrioProductionApi?: Map<string, ApiContext> }).__creatorbrioProductionApi ??= new Map<string, ApiContext>());

/**
 * One context per data directory, kept on `globalThis` so development reloads
 * reuse the same store instance, run tokens and job runner: an agent run
 * belongs to the store instance that began it, and media jobs run one at a time.
 */
export function apiContext(dataDir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "data")): ApiContext {
  let context = contexts.get(dataDir);
  if (!context) {
    const media = new MediaRegistry({ dataDir });
    const jobs = new MediaJobs(media);
    media.onPublished = (record) => void jobs.enqueue(record.mediaId).catch(() => undefined);
    void jobs.start().catch((error) => console.error("[video media] job recovery failed", { name: (error as Error)?.name, code: (error as NodeJS.ErrnoException)?.code }));
    const folders = new FolderIndexer(media, jobs);
    void folders.start().catch((error) => console.error("[video library] folder index recovery failed", { name: (error as Error)?.name, code: (error as NodeJS.ErrnoException)?.code }));
    const scenes = new SceneSummaries(media, { paused: () => folders.pausedMedia() });
    const understanding = new Understandings(media, { held: () => folders.pausedMedia() });
    jobs.onMade = media.onCollected = (mediaId) => {
      scenes.wake(mediaId);
      understanding.wake(mediaId);
    };
    // A copy of its notes stays on this computer, for when its drive is away.
    understanding.onMade = (mediaId) => void import("../../../workspace/film-notes").then((m) => m.keepNotes(apiContext(dataDir), mediaId)).catch((error) => console.error("[workspace] film_notes_not_copied", { mediaId, name: (error as Error)?.name }));
    scenes.wake();
    understanding.wake();
    // Loaded on the first render, so the browser and FFmpeg code stays out of every other route's module graph.
    const storeRoot = path.join(/*turbopackIgnore: true*/ dataDir, "video");
    const pipeline: RenderPipeline = { run: async (input) => (await import("../../render/pipeline")).createRenderPipeline({ media, storeRoot }).run(input) };
    const renders = new RenderJobs({ root: path.join(/*turbopackIgnore: true*/ dataDir, "video-renders"), pipeline, onExported: (id) => void import("../../thumbnails/make/begin").then((m) => m.prepareFor(id)).catch(() => undefined) });
    void renders.start().catch((error) => console.error("[video render] render recovery failed", { name: (error as Error)?.name, code: (error as NodeJS.ErrnoException)?.code }));
    context = {
      store: new ProductionStore({ root: storeRoot, ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG }),
      media,
      jobs,
      folders,
      scenes,
      understanding,
      finder: new MomentFinder(media),
      renders,
      authority: new AuthorityRegistry(path.join(/*turbopackIgnore: true*/ dataDir, "video-studio.key")),
      now: () => new Date().toISOString(),
      newId: (prefix) => `${prefix}-${randomBytes(8).toString("hex")}`,
      dataDir,
    };
    contexts.set(dataDir, context);
  }
  return context;
}

type Allowed = { human?: true; agent?: true } & ResolveOptions;

interface Call {
  ctx: ApiContext;
  authority: Exclude<Authority, { kind: "anonymous" }>;
  productionId: string;
}

/** The common checks before any handler body runs. */
export async function authorize(request: Request, productionId: string | null, allowed: Allowed): Promise<Call> {
  const guard = checkApiRequest(request);
  if (guard !== "allow") throw new HttpFailure(errorResponse(403, { code: "request_refused", message: "Request refused" }));
  if (productionId !== null && !ID_PATTERN.test(productionId)) {
    throw new HttpFailure(errorResponse(400, { code: "invalid_id", message: "production ids are short identifiers" }));
  }
  const ctx = apiContext();
  const resolved = await ctx.authority.resolve(request, { mediaRead: allowed.mediaRead });
  if (!resolved.ok) {
    const status = resolved.code === "browser_request_refused" ? 403 : 401;
    throw new HttpFailure(errorResponse(status, { code: resolved.code, message: resolved.message }));
  }
  const authority = resolved.authority;
  if (authority.kind === "anonymous") {
    throw new HttpFailure(errorResponse(401, { code: "authority_required", message: "send the human key or an agent run token, or use the Video Studio in a browser on this computer" }));
  }
  if (authority.kind === "human" && !allowed.human) throw forbidden("people use the other endpoints for this");
  if (authority.kind === "agent") {
    if (!allowed.agent) throw forbidden("agents cannot perform this operation; a person must");
    if (productionId === null || authority.productionId !== productionId) throw forbidden("this run token is for another production");
  }
  return { ctx, authority, productionId: productionId ?? "" };
}

const forbidden = (message: string) => new HttpFailure(errorResponse(403, { code: "forbidden", message }));

export async function run(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpFailure) return error.response;
    console.error("[video api] unexpected error", { name: (error as Error)?.name });
    return errorResponse(500, { code: "internal_error", message: "the request could not be completed" });
  }
}

function mutationResponse(result: MutationResult, status = 200, extra: Record<string, unknown> = {}): Response {
  if (result.status !== "applied") return failureResponse(result);
  return okResponse({ status: "applied", changeSetId: result.changeSetId, fromRevision: result.fromRevision, revision: result.revision, generation: result.generation, ...extra }, status);
}

const restoreArgs = (ctx: ApiContext) => ({ changeSetId: ctx.newId("cs"), at: ctx.now() });

// ---------------------------------------------------------------------------
// Collection

export function listProductions(request: Request): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const listed = await ctx.store.list();
    if (listed.status !== "ok") return failureResponse(listed);
    return okResponse({ productions: listed.productions });
  });
}

export function createProduction(request: Request): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const body = selectFields(await readJsonObject(request), ["production"]);
    // A document made here is a person's, so it may not carry what only automatic
    // production records, and its pronunciations are held to the entry rule that a
    // stored document is not (#342). Automatic production creates its own productions
    // in process through the store, never through this route, so it is unaffected.
    const refused = [...automaticRecordIssues(body.production), ...narrationEntryIssues(body.production)];
    if (refused.length > 0) return failureResponse({ status: "rejected", stage: "admission", issues: refused, generation: 0 });
    const result = await ctx.store.create(body.production);
    if (result.status !== "applied") return failureResponse(result);
    return okResponse({ status: "created", productionId: result.production.id, revision: result.revision, generation: result.generation }, 201);
  });
}

// ---------------------------------------------------------------------------
// One production

export function getProduction(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true, agent: true });
    const loaded = await ctx.store.load(productionId);
    if (loaded.status !== "ok") return failureResponse(loaded);
    return okResponse(productionView(loaded.state, await captionAuthorsOf(ctx.store, loaded.state)));
  });
}

/**
 * Who wrote the stored words of each automatic caption its scene's script does not say (`offScriptCaptions`), from the
 * journal up to the generation loaded, within the store's read bound (#372). Where the journal cannot say, words
 * automatic production kept as realized for that clip are its own (`realizedWords`), however long ago; anything else
 * stays `unknown`. The journal is read only when there is such a caption, the kept words only for a caption the journal
 * cannot place (one small file each), and neither read failing ever fails the read of the production.
 */
async function captionAuthorsOf(store: ProductionStore, state: LoadedProduction): Promise<CaptionAuthor[]> {
  const clips = offScriptCaptions(state.history.current);
  if (clips.length === 0) return [];
  const journal = await store.journal(state.productionId, { through: state.generation });
  const entries = journal.status === "ok" && journal.entries[0]?.generation === state.generation ? journal.entries : [];
  return Promise.all(
    clips.map(async (clip) => {
      const by = captionWordsAuthor(entries, clip.id);
      const realized = by === "unknown" && realizedWords(await readRealizedCaptions(store.root, state.productionId, clip.id), clip);
      return { clipId: clip.id, writtenBy: realized ? "system" : by };
    }),
  );
}

/**
 * Tells automatic production that the production changed, if it has a run
 * (#283): a forward edit lets it reconcile, and a history command or a run's
 * end lets it see that command at once and hold its pause on it. Loaded on
 * demand so the controller stays out of every other route's module graph.
 */
function notifyAfter(ctx: ApiContext, productionId: string, result: MutationResult, cause: "edit" | "history" = "edit"): void {
  if (result.status !== "applied") return;
  void import("./autopilot-handlers")
    .then((m) => m.notifyAutopilot(ctx, productionId, cause))
    // Never fails the request, but a run that stops hearing about edits must be diagnosable.
    .catch((error) => console.error("[video autopilot] notify failed", { productionId, cause, name: (error as Error)?.name }));
}

/** A typed change set. The server sets its id, time, actor and run; the engine checks `baseRevision` at commit. */
export function submitChanges(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx, authority } = await authorize(request, productionId, { human: true, agent: true });
    const fields = selectFields(await readJsonObject(request), ["baseRevision", "summary", "ops"], ["scope"]);
    // That a clip stays the person's is for the server to say, when it lays one again.
    if (Array.isArray(fields.ops) && fields.ops.some((op) => typeof op === "object" && op !== null && "theirs" in op)) throw new HttpFailure(errorResponse(400, { code: "server_owned_field", message: "the server says whose a clip is", fields: ["theirs"] }));
    const actor = authority.kind === "agent" ? { by: "agent", runId: authority.runId } : { by: "user" };
    const changeSet = { ...fields, ...actor, id: ctx.newId("cs"), at: ctx.now() };
    const result = await ctx.store.apply(productionId, changeSet);
    notifyAfter(ctx, productionId, result);
    return mutationResponse(result);
  });
}

export function undoOrRedo(request: Request, productionId: string, direction: "undo" | "redo"): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const expectedGeneration = confirmedGeneration(selectFields(await readJsonObject(request), [], ["expectedGeneration"]));
    const store = ctx.store;
    const result = direction === "undo" ? await store.undo(productionId, restoreArgs(ctx), { expectedGeneration }) : await store.redo(productionId, restoreArgs(ctx), { expectedGeneration });
    notifyAfter(ctx, productionId, result, "history");
    return mutationResponse(result);
  });
}

export function addLabel(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const fields = selectFields(await readJsonObject(request), ["name"], ["expectedGeneration"]);
    if (typeof fields.name !== "string") throw new HttpFailure(errorResponse(400, { code: "invalid_field", message: "name must be a string" }));
    if (fields.name.startsWith(AUTO_LABEL_PREFIX)) {
      throw new HttpFailure(errorResponse(400, { code: "reserved_label", message: `label names starting with "${AUTO_LABEL_PREFIX}" are kept for automatic production` }));
    }
    const pre = fields.expectedGeneration === undefined ? {} : { expectedGeneration: confirmedGeneration(fields) };
    return mutationResponse(await ctx.store.label(productionId, fields.name, pre));
  });
}

export function restoreLabel(request: Request, productionId: string, name: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const expectedGeneration = confirmedGeneration(selectFields(await readJsonObject(request), [], ["expectedGeneration"]));
    const result = await ctx.store.restoreLabel(productionId, name, restoreArgs(ctx), { expectedGeneration });
    notifyAfter(ctx, productionId, result, "history");
    return mutationResponse(result);
  });
}

/** Opens an agent run with a server-issued run id and returns its token once. */
export function beginAgentRun(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const fields = selectFields(await readJsonObject(request), [], ["scope"]);
    let scope: ScopeTarget[] | undefined;
    if (fields.scope !== undefined) {
      const issues = new Issues();
      const targets = checkTargetList(issues, fields.scope, "scope");
      if (!targets || targets.length === 0) {
        throw new HttpFailure(errorResponse(400, { code: "invalid_field", message: "scope must be a non-empty list of scene ids or typed targets" }));
      }
      scope = targets;
    }
    const runId = ctx.newId("run");
    const result = await ctx.store.beginRun(productionId, { runId, scope });
    if (result.status !== "applied") return failureResponse(result);
    const token = ctx.authority.mintRunToken(productionId, runId);
    return okResponse({ status: "started", runId, token, generation: result.generation }, 201);
  });
}

/**
 * A person's decision about a run: keep or discard it (its own run, or one
 * left open by a stopped process), or resume an interrupted one, which issues
 * a new token. Every decision must confirm the generation it was made on.
 */
export function decideRun(request: Request, productionId: string, runId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const fields = selectFields(await readJsonObject(request), ["decision"], ["expectedGeneration"]);
    const decision = fields.decision;
    if (decision !== "keep" && decision !== "discard" && decision !== "resume") {
      throw new HttpFailure(errorResponse(400, { code: "invalid_field", message: "decision must be keep, discard or resume" }));
    }
    const expectedGeneration = confirmedGeneration(fields);

    const loaded = await ctx.store.load(productionId);
    if (loaded.status !== "ok") return failureResponse(loaded);
    const open = loaded.state.run;
    if (!open || open.runId !== runId) return errorResponse(404, { code: "run_not_found", message: "no open run with this id" });
    // Resuming mints an agent token into the run. Automatic production's own runs are the service's
    // alone: a person keeps or discards one, and continues the work with the run's Resume instead.
    if (decision === "resume" && isServiceRunId(runId)) {
      return errorResponse(409, { code: "service_run", message: "automatic production's own run cannot be resumed as an agent run; keep or discard it, or press Resume on the automatic run" });
    }

    const args = { runId, changeSetId: ctx.newId("cs"), at: ctx.now() };
    let result: MutationResult;
    if (open.ownedHere) {
      if (decision === "resume") return errorResponse(409, { code: "run_not_interrupted", message: "this run is not interrupted; only keep or discard apply" });
      result = await ctx.store.endRun(productionId, { ...args, decision }, { expectedGeneration });
    } else {
      result = await ctx.store.resolveInterruptedRun(productionId, { ...args, decision }, { expectedGeneration });
    }
    if (result.status !== "applied") return failureResponse(result);
    notifyAfter(ctx, productionId, result, "history");
    ctx.authority.revokeRun(productionId, runId);
    const token = decision === "resume" ? ctx.authority.mintRunToken(productionId, runId) : undefined;
    return mutationResponse(result, 200, { decision, ...(token ? { token } : {}) });
  });
}

/** Explicit recovery from an earlier generation; confirmed against the damaged newest generation. */
export function recoverProduction(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const fields = selectFields(await readJsonObject(request), ["fromGeneration"], ["expectedGeneration"]);
    const expectedGeneration = confirmedGeneration(fields);
    const from = fields.fromGeneration;
    if (typeof from !== "number" || !Number.isSafeInteger(from) || from < 1) {
      throw new HttpFailure(errorResponse(400, { code: "invalid_field", message: "fromGeneration must be a positive whole number" }));
    }
    const result = await ctx.store.recover(productionId, { fromGeneration: from }, { expectedGeneration });
    notifyAfter(ctx, productionId, result, "history");
    return mutationResponse(result);
  });
}
