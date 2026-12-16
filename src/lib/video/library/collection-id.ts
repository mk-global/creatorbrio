/**
 * What a collection's id may be (the contract's rule, `SourceCollection.id` in
 * `src/types/source-library.ts`): lowercase letters, digits and single
 * hyphens, at most 64 characters. One place for it, because the snapshot
 * check, the collection store and the media registry's record all hold ids
 * and must refuse the same ones.
 */
export const MAX_COLLECTION_ID_CHARS = 64;
const COLLECTION_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isCollectionId(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_COLLECTION_ID_CHARS && COLLECTION_ID.test(value);
}
