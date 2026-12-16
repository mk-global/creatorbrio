/**
 * `/api/video/library/collections`: the source library's collections over HTTP
 * (#420, B2 of #398).
 *
 * | Operation                                          | Human | Agent |
 * |----------------------------------------------------|-------|-------|
 * | list collections, read one                          | yes   | no    |
 * | create a collection with its rights                 | yes   | no    |
 * | put an imported media in a collection               | yes   | no    |
 *
 * Authority, body parsing and errors are the Production API's, as for media.
 * A collection's rights are stated once, here, and never change; the server
 * sets who decided and when. A response holds ids, the collection's own text
 * and its media ids, never a path. Logs hold ids only: never a title, credit
 * or note.
 */
import { CollectionFailure, CollectionStore, type CollectionFailureCode } from "@/lib/video/media/collections";
import { CollectFailure, type CollectFailureCode } from "@/lib/video/media/registry";
import { authorize, run } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { isCollectionId } from "./collection-id";

const MEDIA_ID = /^[0-9a-f]{64}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const STATUS: Record<CollectionFailureCode | CollectFailureCode, number> = {
  invalid_id: 400,
  invalid_title: 400,
  invalid_rights: 400,
  invalid_basis: 400,
  invalid_licence: 400,
  invalid_credits: 400,
  invalid_use: 400,
  invalid_note: 400,
  collection_exists: 409,
  collection_not_found: 404,
  media_not_found: 404,
  media_in_other_collection: 409,
  media_reserved: 409,
  // The request is well formed, but this media is not one a person can put in a collection.
  not_importable_media: 422,
};

/** A refusal of the store or the registry as its stable HTTP form; anything else is not ours to name. */
function refusal(error: unknown): Response | null {
  if (error instanceof CollectionFailure) return errorResponse(STATUS[error.code], { code: error.code, message: error.message });
  if (error instanceof CollectFailure) {
    return errorResponse(STATUS[error.code], { code: error.code, message: error.message, ...(error.collectionId ? { collectionId: error.collectionId } : {}) });
  }
  return null;
}

function collectionId(raw: string): string {
  // The same rule as creation, so an id that could never exist is a bad request, not a missing collection.
  if (!isCollectionId(raw)) {
    throw new HttpFailure(errorResponse(400, { code: "invalid_id", message: "a collection id is lowercase letters, digits and single hyphens, at most 64 characters" }));
  }
  return raw;
}

export function listCollections(request: Request): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    return okResponse({ collections: await new CollectionStore(ctx.media).list() });
  });
}

export function createCollection(request: Request): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const body = selectFields(await readJsonObject(request), ["id", "title", "rights"]);
    if (!isObject(body.rights)) return errorResponse(400, { code: "invalid_rights", message: "rights must be an object with a basis, licence, credits, use and note" });
    // Who decided and when are the server's: a request that names them is refused, not ignored.
    const rights = selectFields(body.rights, ["basis", "credits", "use"], ["licence", "note"]);
    try {
      const collection = await new CollectionStore(ctx.media).create({ id: body.id, title: body.title, rights });
      console.info("[video library] collection_created", { collectionId: collection.id });
      return okResponse({ collection }, 201);
    } catch (error) {
      const refused = refusal(error);
      if (refused) return refused;
      throw error;
    }
  });
}

export function getCollection(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const collection = await new CollectionStore(ctx.media).get(collectionId(rawId));
    if (!collection) return errorResponse(404, { code: "collection_not_found", message: "no collection with this id" });
    return okResponse({ collection });
  });
}

/** A person puts a media they imported in a collection, which records the collection's basis on the media. */
export function addCollectionMedia(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const id = collectionId(rawId);
    const { mediaId } = selectFields(await readJsonObject(request), ["mediaId"]);
    if (typeof mediaId !== "string" || !MEDIA_ID.test(mediaId)) {
      return errorResponse(400, { code: "invalid_media_id", message: "media ids are SHA-256 digests in lowercase hex" });
    }
    try {
      const { record, assigned } = await new CollectionStore(ctx.media).addMedia(id, mediaId);
      if (assigned) console.info("[video library] media_collected", { collectionId: id, mediaId });
      return okResponse({ status: assigned ? "added" : "existing", mediaId, collection: record.collection });
    } catch (error) {
      const refused = refusal(error);
      if (refused) return refused;
      throw error;
    }
  });
}
