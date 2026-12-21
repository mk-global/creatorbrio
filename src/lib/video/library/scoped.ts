/**
 * A source library narrowed to some media of one collection (#498): a run the
 * person scoped to chosen media reads the collection through it, so research,
 * quote resolution and footage choice see only those media, with no stage
 * changed. The collection keeps its id, title and rights; only its media list
 * and what is found through the collection are narrowed. Reads of one media by
 * its id pass through, since only what the narrowed view offered is ever named.
 */
import { createHash } from "node:crypto";

import type { SearchOptions, SourceCollection, SourceLibrary } from "@/types/source-library";

/** The most hits one search may return (`SearchOptions.limit`). */
const SEARCH_MAX = 500;
const SEARCH_DEFAULT = 50;

export function scopeLibrary(library: SourceLibrary, collectionId: string, mediaIds: readonly string[]): SourceLibrary {
  const kept = new Set(mediaIds);
  const narrow = (collection: SourceCollection | null): SourceCollection | null =>
    collection && collection.id === collectionId ? { ...collection, mediaIds: collection.mediaIds.filter((m) => kept.has(m)) } : collection;
  const inScope = (hitCollection: string, mediaId: string) => hitCollection !== collectionId || kept.has(mediaId);
  // A search is asked for every hit it may give, then narrowed, so a hit in a chosen media is never crowded out by others.
  const wide = (options?: SearchOptions): { asked: SearchOptions; limit: number } => {
    const limit = Math.min(SEARCH_MAX, options?.limit ?? SEARCH_DEFAULT);
    return { asked: { ...options, limit: SEARCH_MAX }, limit };
  };

  // The narrowed view reads less than the library, so it has a version of its own: a step fingerprinted over all of a
  // collection's media is never reused for a run that chose fewer, nor one over a choice for another choice.
  const scoped = (of: string | null) => createHash("sha256").update(JSON.stringify({ of, collectionId, mediaIds: [...kept].sort() })).digest("hex");
  const version = scoped(library.version);

  return {
    version,
    collections: () => library.collections().map((c) => narrow(c)!),
    collection: (id) => narrow(library.collection(id)),
    collectionOf: (mediaId) => narrow(library.collectionOf(mediaId)),
    analysis: (mediaId) => library.analysis(mediaId),
    collectionVersion: (id) => {
      const inner = library.collectionVersion(id);
      return id === collectionId && inner !== null ? scoped(inner) : inner;
    },
    searchText: (query, options) => {
      const { asked, limit } = wide(options);
      return library.searchText(query, asked).filter((hit) => inScope(hit.collectionId, hit.mediaId)).slice(0, limit);
    },
    searchCharacter: (name, options) => {
      const { asked, limit } = wide(options);
      return library.searchCharacter(name, asked).filter((hit) => inScope(hit.collectionId, hit.mediaId)).slice(0, limit);
    },
    resolveQuote: (mediaId, quote) => library.resolveQuote(mediaId, quote),
    researchDocuments: (id) => library.researchDocuments(id).filter((chunk) => inScope(chunk.collectionId, chunk.mediaId)),
    resolveChunkQuote: (chunkId, quote) => library.resolveChunkQuote(chunkId, quote),
    spanOf: (anchor) => library.spanOf(anchor),
    contextOf: (anchor, options) => library.contextOf(anchor, options),
  };
}
