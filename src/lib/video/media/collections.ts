/**
 * The source library's collections (#420, B2 of #398): a film or a series
 * used under one rights basis, recorded once when the person creates it.
 *
 *   data/video-media/collections/<id>.json    { id, title, rights, createdAt }
 *
 * - A collection is created once, by an exclusive create, and never
 *   rewritten: its rights are fixed, and a correction is a new collection.
 *   An id that exists is refused, never overwritten.
 * - Everything a person states is untrusted and refused when it is wrong, never
 *   rewritten: credits are published text, kept exactly as written. The
 *   decision's maker (always the person) and the times are the server's.
 * - Membership is not stored here. Each media's record names its collection
 *   (`MediaRecord.collection`), written by one atomic rewrite, and a
 *   collection's media are derived from the records, so no second write can
 *   disagree with it.
 * - The store reaches its files through the registry it is built from, so
 *   whatever holds the registry (the render pipeline included) can read
 *   collections without any other wiring.
 */
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { COLLECTION_RIGHTS_BASES, COLLECTION_USES } from "@/types/source-library";
import type { CollectionRights, CollectionRightsBasis, CollectionUse, SourceCollection } from "@/types/source-library";
import { isCollectionId } from "../library/collection-id";
import { publishNew } from "./publish-new";
import { isIsoTime, type AssignResult, type MediaRegistry } from "./registry";

export type CollectionFailureCode =
  | "invalid_id"
  | "invalid_title"
  | "invalid_rights"
  | "invalid_basis"
  | "invalid_licence"
  | "invalid_credits"
  | "invalid_use"
  | "invalid_note"
  | "collection_exists"
  | "collection_not_found";

export class CollectionFailure extends Error {
  constructor(
    readonly code: CollectionFailureCode,
    message: string
  ) {
    super(message);
    this.name = "CollectionFailure";
  }
}

export const MAX_TITLE_CHARS = 200;
export const MAX_LICENCE_CHARS = 200;
export const MAX_CREDITS = 50;
export const MAX_CREDIT_CHARS = 500;
export const MAX_NOTE_CHARS = 2000;

/**
 * The characters a collection's text may not hold, because they would hide or
 * reorder what a person reads or change where a line ends, in a credit that is
 * published, apart from the tag block (`TAG`, below): the control characters
 * (a note may still hold a line feed), U+061C, U+180E, U+200B, the
 * bidirectional marks U+200E and U+200F, the bidirectional embeddings and
 * overrides U+202A to U+202E, the line and paragraph separators U+2028 and
 * U+2029, U+2060 to U+2064, the bidirectional isolates and deprecated format
 * characters U+2066 to U+206F, the byte order mark, the interlinear annotation
 * characters U+FFF9 to U+FFFB and unpaired surrogates. Every other character
 * is allowed, and so is every format character this list does not name: the
 * zero-width non-joiner and joiner and the soft hyphen, because Persian and
 * the Indic scripts spell words with them and emoji sequences are joined by
 * them, and also U+0600 to U+0605, U+1D173 to U+1D17A and U+FE0F, so that a
 * credit is kept as its author wrote it.
 *
 * Outside the tag block this is a copy of `PRONUNCIATION_REFUSED` in
 * `src/lib/video/production/shape-narration.ts`, which is not exported and
 * lives in a module this one does not edit. `tests/collection-store.test.ts`
 * holds the two to the same answer for every code point outside the tag block,
 * where a collection's text is stricter (`hasStrayTag`).
 */
const REFUSED = /[\p{Cc}\u061c\u180e\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\p{Cs}]/u;

/** The tag block, U+E0000 to U+E007F: invisible characters that can spell hidden ASCII. */
const TAG = /[\u{e0000}-\u{e007f}]/u;

/**
 * The one valid use of tag characters (#438): the three subdivision flags that
 * UTS #51 recommends for general interchange (RGI) and that are drawn as flags,
 * each the black flag U+1F3F4, the lowercase tag letters of a subdivision id,
 * then the cancel tag U+E007F: England (g b e n g), Scotland (g b s c t) and
 * Wales (g b w l s). A well-formed id that is not one of these, such as the
 * made-up "zzzzzz", is not a flag and would be published unseen.
 */
const RGI_SUBDIVISION_FLAGS =
  /\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}|\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}|\u{1f3f4}\u{e0067}\u{e0062}\u{e0077}\u{e006c}\u{e0073}\u{e007f}/gu;

/** Whether `text` holds a tag character outside the three subdivision flags, where it would be published unseen. */
export function hasStrayTag(text: string): boolean {
  return TAG.test(text.replace(RGI_SUBDIVISION_FLAGS, ""));
}

/** Whether a collection's text holds a character it may not hold. It is asked of one line: a line feed must never join what it separates, so a note is asked line by line. */
export function refusesCollectionText(text: string): boolean {
  return REFUSED.test(text) || hasStrayTag(text);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const sameKeys = (o: object, keys: string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
/** A line of text: 1 to `max` characters, not blank, and none of the refused ones. */
const isLine = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && v.trim().length > 0 && !refusesCollectionText(v);

const refuse = (code: CollectionFailureCode, message: string): never => {
  throw new CollectionFailure(code, message);
};

/** A person's statement of a collection's rights: every field checked, none changed. */
function parseRights(value: unknown): Pick<CollectionRights, "basis" | "licence" | "credits" | "use" | "note"> {
  if (!isObject(value)) return refuse("invalid_rights", "rights must be an object with a basis, licence, credits, use and note");
  const { basis, licence = null, credits, use, note = null } = value;
  if (!(COLLECTION_RIGHTS_BASES as readonly unknown[]).includes(basis)) refuse("invalid_basis", `the basis must be ${COLLECTION_RIGHTS_BASES.join(" or ")}`);
  if (licence !== null && !isLine(licence, MAX_LICENCE_CHARS)) refuse("invalid_licence", `the licence must be null or a name of 1 to ${MAX_LICENCE_CHARS} characters`);
  if (basis === "open-licence" && licence === null) refuse("invalid_licence", "an open licence must name its licence");
  if (!Array.isArray(credits) || credits.length < 1 || credits.length > MAX_CREDITS || !credits.every((c) => isLine(c, MAX_CREDIT_CHARS))) {
    refuse("invalid_credits", `credits must be 1 to ${MAX_CREDITS} lines of 1 to ${MAX_CREDIT_CHARS} characters`);
  }
  if (!(COLLECTION_USES as readonly unknown[]).includes(use)) refuse("invalid_use", `the use must be ${COLLECTION_USES.join(" or ")}`);
  if (note !== null && !(typeof note === "string" && note.length > 0 && note.length <= MAX_NOTE_CHARS && note.trim().length > 0 && !note.split("\n").some((line) => refusesCollectionText(line)))) {
    refuse("invalid_note", `the note must be null or text of 1 to ${MAX_NOTE_CHARS} characters`);
  }
  return { basis: basis as CollectionRightsBasis, licence: licence as string | null, credits: [...(credits as string[])], use: use as CollectionUse, note: note as string | null };
}

function parseIdAndTitle(id: unknown, title: unknown): { id: string; title: string } {
  if (!isCollectionId(id)) refuse("invalid_id", "a collection id is lowercase letters, digits and single hyphens, at most 64 characters");
  if (!isLine(title, MAX_TITLE_CHARS)) refuse("invalid_title", `the title must be 1 to ${MAX_TITLE_CHARS} characters`);
  return { id: id as string, title: title as string };
}

/** A collection as stored: the contract's record without the media derived from the registry. */
export type StoredCollection = Omit<SourceCollection, "mediaIds">;

export interface CollectionStoreOptions {
  now?: () => string;
}

export class CollectionStore {
  readonly dir: string;
  private readonly now: () => string;

  constructor(
    private readonly registry: MediaRegistry,
    options: CollectionStoreOptions = {}
  ) {
    this.dir = path.join(/*turbopackIgnore: true*/ registry.root, "collections");
    this.now = options.now ?? (() => new Date().toISOString());
  }

  private file(id: string): string {
    return path.join(/*turbopackIgnore: true*/ this.dir, `${id}.json`);
  }

  /**
   * Records a collection from what a person stated: `{ id, title, rights }`.
   * The rights' maker is the person and the times are now, never the input's.
   * An id that exists is refused whatever its file holds.
   */
  async create(input: unknown): Promise<SourceCollection> {
    const { id, title, rights } = isObject(input) ? input : ({} as Record<string, unknown>);
    const named = parseIdAndTitle(id, title);
    const stated = parseRights(rights);
    const at = this.now();
    const stored: StoredCollection = { ...named, rights: { ...stated, decidedBy: "person", decidedAt: at }, createdAt: at };
    await mkdir(this.dir, { recursive: true });
    if (!(await publishNew(this.file(named.id), JSON.stringify(stored, null, 2) + "\n"))) refuse("collection_exists", "a collection with this id exists already");
    return { ...stored, mediaIds: [] };
  }

  /** One collection with its media, or null when it does not exist or its file is not one this store wrote. */
  async get(id: string): Promise<SourceCollection | null> {
    const stored = await this.read(id);
    if (!stored) return null;
    return { ...stored, mediaIds: (await this.membership()).get(id) ?? [] };
  }

  /** Every collection, oldest first, with its media; files that are not valid collections are ignored. */
  async list(): Promise<SourceCollection[]> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const members = await this.membership();
    const found: StoredCollection[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const stored = await this.read(name.slice(0, -".json".length));
      if (stored) found.push(stored);
    }
    found.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return found.map((c) => ({ ...c, mediaIds: members.get(c.id) ?? [] }));
  }

  /**
   * Puts an imported local-file media in a collection, recording the
   * collection's basis and licence on the media. See `MediaRegistry.assignToCollection`
   * for what is refused and how two assignments of one media are kept apart.
   */
  async addMedia(collectionId: string, mediaId: string): Promise<AssignResult> {
    const collection = await this.read(collectionId);
    if (!collection) return refuse("collection_not_found", "no collection with this id");
    return this.registry.assignToCollection(mediaId, { id: collection.id, rights: { basis: collection.rights.basis, licence: collection.rights.licence } });
  }

  /** Each collection's media ids, from the records: in the order they were put in, then by id. */
  private async membership(): Promise<Map<string, string[]>> {
    const by = new Map<string, { mediaId: string; at: string }[]>();
    for (const record of await this.registry.list()) {
      if (!record.collection) continue;
      const list = by.get(record.collection.id) ?? [];
      list.push({ mediaId: record.mediaId, at: record.collection.at });
      by.set(record.collection.id, list);
    }
    const ordered = new Map<string, string[]>();
    for (const [id, list] of by) ordered.set(id, list.sort((a, b) => a.at.localeCompare(b.at) || a.mediaId.localeCompare(b.mediaId)).map((m) => m.mediaId));
    return ordered;
  }

  /** One collection as stored, without deriving its media, or null when it does not exist or its file is not one this store wrote; the render pipeline credits collections with it (#430). */
  async read(id: string): Promise<StoredCollection | null> {
    if (!isCollectionId(id)) return null;
    try {
      const parsed: unknown = JSON.parse(await readFile(this.file(id), "utf-8"));
      if (!isObject(parsed) || !sameKeys(parsed, ["id", "title", "rights", "createdAt"]) || parsed.id !== id || !isIsoTime(parsed.createdAt)) return null;
      const { rights } = parsed;
      if (!isObject(rights) || !sameKeys(rights, ["basis", "licence", "credits", "use", "note", "decidedBy", "decidedAt"])) return null;
      if (rights.decidedBy !== "person" || !isIsoTime(rights.decidedAt)) return null;
      const { title } = parseIdAndTitle(parsed.id, parsed.title);
      const stated = parseRights(rights);
      return { id, title, rights: { ...stated, decidedBy: "person", decidedAt: rights.decidedAt }, createdAt: parsed.createdAt };
    } catch {
      return null;
    }
  }
}
