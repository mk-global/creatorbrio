/**
 * `GET /api/video/library/collections/[id]/search?q=`: a person searches a
 * collection's transcripts (#498), so the Studio's library screen can find a
 * line and preview the moment. Authority, errors and the library are the
 * collection routes' own: a person only, agents refused. Each hit is a media
 * id, its time range, the matched words, the sentences around them and the
 * scene they start in; never a path. The query is never logged.
 */
import { readCollectionLibrary } from "@/lib/video/autopilot/controller";
import { authorize, run } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse } from "@/lib/video/production/api/http";
import type { WordSpan } from "@/types/source-library";
import { isCollectionId } from "./collection-id";

/** The longest query: a line or two of dialogue. */
export const SEARCH_QUERY_MAX = 200;
/** Hits one search returns at most. */
export const SEARCH_RESULTS_MAX = 50;

export interface TranscriptHitView {
  mediaId: string;
  startUs: number;
  endUs: number;
  /** The matched words. */
  text: string;
  /** The sentences that hold them. */
  sentence: string;
  /** The sentence before the match and the one after it, when there are. */
  before: string | null;
  after: string | null;
  scene: { id: string; startUs: number; endUs: number; summary: string; characters: string[] } | null;
}

const joined = (spans: readonly WordSpan[]) => (spans.length === 0 ? null : spans.map((s) => s.text).join(" "));

export function searchCollection(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    if (!isCollectionId(rawId)) throw new HttpFailure(errorResponse(400, { code: "invalid_id", message: "collection ids are lowercase letters, digits and single hyphens" }));
    const url = new URL(request.url);
    const query = (url.searchParams.get("q") ?? "").replace(/\s+/g, " ").trim();
    if (query.length === 0 || query.length > SEARCH_QUERY_MAX) {
      throw new HttpFailure(errorResponse(400, { code: "invalid_field", message: `q must be 1 to ${SEARCH_QUERY_MAX} characters` }));
    }
    const library = await readCollectionLibrary(ctx.media, rawId);
    if (!library.collection(rawId)) return errorResponse(404, { code: "collection_not_found", message: "no collection with this id" });
    const hits: TranscriptHitView[] = library.searchText(query, { collectionId: rawId, limit: SEARCH_RESULTS_MAX }).map((hit) => {
      const context = library.contextOf(hit.anchor, { sentences: 1 });
      const scene = context?.scene ?? null;
      return {
        mediaId: hit.mediaId,
        startUs: hit.range.inUs,
        endUs: hit.range.outUs,
        text: hit.text,
        sentence: joined(context?.at ?? []) ?? hit.text,
        before: joined(context?.before ?? []),
        after: joined(context?.after ?? []),
        scene: scene && { id: scene.id, startUs: scene.startUs, endUs: scene.endUs, summary: scene.summary, characters: scene.characters },
      };
    });
    return okResponse({ collectionId: rawId, query, hits });
  });
}
