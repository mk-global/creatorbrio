/**
 * `/api/video/library/collections/:id/scenes`: a person starts and follows the
 * scene summaries of a collection (#419, F5 on #398).
 *
 * | Operation                                   | Human | Agent |
 * |---------------------------------------------|-------|-------|
 * | read the summaries' state and what was spent | yes   | no    |
 * | start a run with a cap                       | yes   | no    |
 *
 * Only a person starts paid summaries, with a cap on what scene summaries may
 * ever spend in this installation; nothing else starts them. Responses hold
 * ids, states, counts and dollars, never dialogue, a summary or a path.
 */
import { authorize, run } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { CollectionStore } from "../media/collections";
import type { MediaRegistry } from "../media/registry";
import { isCollectionId } from "./collection-id";
import { SceneRunRefused, SceneRuns } from "./scene-run";
import { SpendLedgerUnreadable } from "./scene-spend";
import { readAnalysis } from "./snapshot";

const STATUS: Record<SceneRunRefused["code"], number> = { invalid_cap: 400, collection_not_found: 404, run_in_progress: 409, ledger_unreadable: 409 };

/**
 * One set of runs per media folder, for the life of the process, kept on
 * `globalThis` so that development reloads of this module do not make a second
 * set (and a second run) over the same folder.
 */
const runsByRoot: Map<string, SceneRuns> = ((globalThis as { __creatorbrioSceneRuns?: Map<string, SceneRuns> }).__creatorbrioSceneRuns ??= new Map<string, SceneRuns>());
export function sceneRuns(registry: MediaRegistry): SceneRuns {
  let runs = runsByRoot.get(registry.root);
  if (!runs) runsByRoot.set(registry.root, (runs = new SceneRuns(registry)));
  return runs;
}

function collectionId(raw: string): string {
  if (!isCollectionId(raw)) {
    throw new HttpFailure(errorResponse(400, { code: "invalid_id", message: "a collection id is lowercase letters, digits and single hyphens, at most 64 characters" }));
  }
  return raw;
}

/** Each media's scenes as the library reads them now, the last run started here, and what was spent. */
export function getCollectionScenes(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const id = collectionId(rawId);
    const collection = await new CollectionStore(ctx.media).get(id);
    if (!collection) return errorResponse(404, { code: "collection_not_found", message: "no collection with this id" });
    const runs = sceneRuns(ctx.media);
    let spentUsd: number | null = null;
    let unsettled = new Set<string>();
    try {
      ({ spentUsd, unsettled } = await runs.spend());
    } catch (error) {
      if (!(error instanceof SpendLedgerUnreadable)) throw error;
    }
    const media = [];
    for (const mediaId of collection.mediaIds) {
      const analysis = await readAnalysis(ctx.media, mediaId);
      media.push({ mediaId, analysed: analysis !== null, scenes: analysis?.analysers.scenes ? analysis.scenes.length : null, analyser: analysis?.analysers.scenes ?? null, callUnsettled: unsettled.has(mediaId) });
    }
    return okResponse({ collectionId: id, media, run: runs.lastRun(id), spentUsd });
  });
}

/** A person starts summarising a collection's scenes: `{ capUsd }`, the most scene summaries may ever spend here. */
export function startCollectionScenes(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const id = collectionId(rawId);
    const { capUsd } = selectFields(await readJsonObject(request), ["capUsd"]);
    const runs = sceneRuns(ctx.media);
    try {
      const started = await runs.start(id, capUsd);
      return okResponse({ run: started, spentUsd: await runs.spentUsd().catch(() => null) }, 202);
    } catch (error) {
      if (error instanceof SceneRunRefused) return errorResponse(STATUS[error.code], { code: error.code, message: error.message });
      throw error;
    }
  });
}
