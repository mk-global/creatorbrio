/**
 * `/api/video/library/collections/:id/scenes`: a collection's scene summaries,
 * which are written by themselves (`scene-run.ts`).
 *
 * | Operation                                              | Human | Agent |
 * |--------------------------------------------------------|-------|-------|
 * | read each video's state, and what was spent             | yes   | no    |
 * | have the videos that need attention tried again         | yes   | no    |
 *
 * Reading asks the memory of the running server, not every transcript, so a
 * page can follow a long series. Responses hold ids, states, counts and
 * dollars, never dialogue, a summary or a path.
 */
import { authorize, run } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import type { SourceCollection } from "@/types/source-library";
import { CollectionStore } from "../media/collections";
import type { MediaRegistry } from "../media/registry";
import { isCollectionId } from "./collection-id";
import { SpendLedgerUnreadable } from "./scene-spend";

async function collectionOf(media: MediaRegistry, rawId: string): Promise<SourceCollection> {
  if (!isCollectionId(rawId)) {
    throw new HttpFailure(errorResponse(400, { code: "invalid_id", message: "a collection id is lowercase letters, digits and single hyphens, at most 64 characters" }));
  }
  const collection = await new CollectionStore(media).get(rawId);
  if (!collection) throw new HttpFailure(errorResponse(404, { code: "collection_not_found", message: "no collection with this id" }));
  return collection;
}

/** Each media's summaries, why none is written for now, and what all summaries have cost. */
export function getCollectionScenes(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const collection = await collectionOf(ctx.media, rawId);
    const spentUsd = await ctx.scenes.spentUsd().catch((error: unknown) => {
      if (error instanceof SpendLedgerUnreadable) return null;
      throw error;
    });
    const media = collection.mediaIds.map((mediaId) => {
      const { state, scenes, message } = ctx.scenes.of(mediaId);
      return { mediaId, state, scenes: scenes ?? null, message: message ?? null };
    });
    return okResponse({ collectionId: collection.id, enabled: ctx.scenes.enabled, ready: ctx.scenes.ready, media, trouble: ctx.scenes.trouble(), spentUsd });
  });
}

/** `{ action: "retry" }`: the collection's videos that need attention are tried again, and any wait ends now. */
export function retryCollectionScenes(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const collection = await collectionOf(ctx.media, rawId);
    const { action } = selectFields(await readJsonObject(request), ["action"]);
    if (action !== "retry") return errorResponse(400, { code: "invalid_field", message: "action must be retry" });
    ctx.scenes.retry(collection.mediaIds);
    return okResponse({ status: "retrying" }, 202);
  });
}
