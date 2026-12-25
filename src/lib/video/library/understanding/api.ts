/**
 * What the library understands of its videos, over HTTP (#534):
 *
 * | Operation                                                         | Human | Agent |
 * |-------------------------------------------------------------------|-------|-------|
 * | a collection's progress, what is in the way and what it has cost   | yes   | no    |
 * | pause, resume, or have the videos that need attention tried again  | yes   | no    |
 * | one video's moments and story                                     | yes   | no    |
 * | a moment's picture or a person's face                            | yes, also from a page's image | no |
 *
 * Progress asks the running server's memory, so a page can follow a long
 * series. No response holds a path, and nothing of what a moment says is logged.
 */
import { readFile } from "node:fs/promises";

import { authorize, run, type ApiContext } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import type { AnalyserIdentity } from "@/types/source-library";
import { CollectionStore } from "../../media/collections";
import type { MediaRecord } from "../../media/registry";
import { analyserKey } from "../analysers";
import { isCollectionId } from "../collection-id";
import { SpendLedgerUnreadable } from "../scene-spend";
import { readAnalysis } from "../snapshot";
import { sentencesOf } from "../scenes";
import { wordsSaid } from "./said";
import { PICTURE_NAME, picturePath, readUnderstanding } from "./store";

const MEDIA_ID = /^[0-9a-f]{64}$/;

/** The media of a collection a route names. Refused when it is malformed or not there. */
export async function collectionMedia(ctx: ApiContext, rawId: string): Promise<string[]> {
  if (!isCollectionId(rawId)) throw new HttpFailure(errorResponse(400, { code: "invalid_id", message: "a collection id is lowercase letters, digits and single hyphens, at most 64 characters" }));
  const collection = await new CollectionStore(ctx.media).get(rawId);
  if (!collection) throw new HttpFailure(errorResponse(404, { code: "collection_not_found", message: "no collection with this id" }));
  return collection.mediaIds;
}

async function understandingOf(ctx: ApiContext, rawId: string) {
  if (!MEDIA_ID.test(rawId)) throw new HttpFailure(errorResponse(400, { code: "invalid_id", message: "media ids are SHA-256 digests in lowercase hex" }));
  const record = await ctx.media.get(rawId);
  if (!record) throw new HttpFailure(errorResponse(404, { code: "media_not_found", message: "no media with this id" }));
  const analysis = await readAnalysis(ctx.media, rawId);
  const understanding = analysis && (await readUnderstanding(ctx.media, record, analysis));
  if (!understanding) throw new HttpFailure(errorResponse(409, { code: "not_ready", message: "this video has not been understood yet, or its drive is away" }));
  return { record, analysis, understanding };
}

export function getCollectionUnderstanding(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const mediaIds = await collectionMedia(ctx, rawId);
    const spentUsd = await ctx.understanding.spentUsd().catch((error: unknown) => {
      if (error instanceof SpendLedgerUnreadable) return null;
      throw error;
    });
    const media = mediaIds.map((mediaId) => {
      const { state, moments, watched, message, retrying } = ctx.understanding.of(mediaId);
      return { mediaId, state, moments: moments ?? null, watched: watched ?? null, message: message ?? null, ...(retrying && { retrying }) };
    });
    return okResponse({ collectionId: rawId, enabled: ctx.understanding.enabled, ready: ctx.understanding.ready, paused: await ctx.understanding.paused(), media, trouble: ctx.understanding.trouble(), spentUsd });
  });
}

/** `{ action: "pause" | "resume" | "retry" }`: pausing and resuming are for every collection, trying again for this one's videos. */
export function changeCollectionUnderstanding(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const mediaIds = await collectionMedia(ctx, rawId);
    const { action } = selectFields(await readJsonObject(request), ["action"]);
    if (action === "pause") await ctx.understanding.pause();
    else if (action === "resume") await ctx.understanding.resume();
    else if (action === "retry") ctx.understanding.retry(mediaIds);
    else return errorResponse(400, { code: "invalid_field", message: "action must be pause, resume or retry" });
    return okResponse({ status: action === "retry" ? "retrying" : action === "pause" ? "paused" : "running" }, 202);
  });
}

export function getMediaUnderstanding(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const { analysis, understanding } = await understandingOf(ctx, rawId);
    const words = wordsSaid(sentencesOf(analysis.transcript), analyserKey(understanding.transcript) === analyserKey(analysis.analysers.transcript));
    const moments = understanding.moments.map((m) => ({ ...m, said: m.said.map((s) => ({ startUs: s.startUs, by: s.by, to: s.to, sure: s.sure, words: words(s) })) }));
    return okResponse({ mediaId: rawId, moments, story: understanding.story });
  });
}

/** Which understanding a video's pictures are of, remembered for a page that asks for many at once. */
const picturesOf = new Map<string, { by: AnalyserIdentity; record: MediaRecord; until: number }>();
const REMEMBER_MS = 60_000;

export function readUnderstandingPicture(request: Request, rawId: string, name: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true, mediaRead: true });
    if (!PICTURE_NAME.test(name)) return errorResponse(400, { code: "invalid_id", message: "a picture is a moment's id, a hyphen and its place, or p and a person's place" });
    let known = picturesOf.get(rawId);
    if (!known || known.until < Date.now()) {
      const { record, understanding } = await understandingOf(ctx, rawId);
      if (picturesOf.size > 500) picturesOf.clear();
      picturesOf.set(rawId, (known = { by: understanding.by, record, until: Date.now() + REMEMBER_MS }));
    }
    const picture = await readFile(picturePath(ctx.media, known.record, known.by, name)).catch(() => null);
    if (!picture) return errorResponse(404, { code: "file_not_found", message: "no such picture" });
    // Never cached, as every media file is not: the browser's cache is shared by every port of this host.
    return new Response(request.method.toUpperCase() === "HEAD" ? null : new Uint8Array(picture), {
      headers: { "content-type": "image/jpeg", "content-length": String(picture.length), "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" },
    });
  });
}
