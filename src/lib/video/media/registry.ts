/**
 * The media registry (WS2 #79 slice, #140): immutable originals named by their
 * SHA-256, the facts probed from them, provenance, and the files derived from
 * them for preview. It is also the asset ledger production admission checks
 * media references against (`InvariantContext.ledger`).
 *
 * Layout under the registry root (`data/video-media/`):
 *
 *   objects/<sha256>/original.<ext>   the imported bytes, read-only
 *   objects/<sha256>/record.json      MediaRecord
 *   objects/<sha256>/job.json         the derived-files job (see jobs.ts)
 *   objects/<sha256>/collection-claim.json   which collection has claimed it (see `assignToCollection`)
 *   objects/<sha256>/proxy.mp4 | proxy.m4a | proxy.png, poster.jpg, peaks.json
 *   tmp/                              imports and outputs being written
 *
 * An import is built completely in its own folder under `tmp/` and published
 * with one directory rename onto `objects/<sha256>`. A crash before the rename
 * leaves only temporary files; two imports of the same bytes race on the
 * rename, and the loser returns the winner's record. Nothing here ever
 * rewrites or deletes a published original. A record is rewritten only by
 * `assignToCollection` (#432), when a moved original is referenced again
 * (#505) and when an older record's sound is chosen (`chooseSound`, #544), by
 * an atomic rename of the whole file.
 *
 * A media indexed from a folder (#505) is referenced, not copied: its record's
 * `source` names the original where it is and a working folder on the same
 * drive, which holds everything made from it (`filesDir`, `scratch`). Only
 * its record, collection claim and job states stay here, so the ledger is
 * complete while the drive is away.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { chmod, copyFile, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";

import { Mutex } from "async-mutex";

import type { MediaKind } from "@/types/production";
import { COLLECTION_RIGHTS_BASES, type CollectionRightsBasis } from "@/types/source-library";
import { isCollectionId } from "../library/collection-id";
import type { LedgerMedia } from "../production/invariants";
import { probeFile, UnsupportedMedia, type MediaFacts } from "./facts";
import { publishNew } from "./publish-new";

/** Version 2 (#282) splits provenance into origin and rights; version 1 records are read as local files. */
export const MEDIA_RECORD_VERSION = 2;
/** Large enough for half an hour of iPhone 4K HDR; larger files are refused rather than half-copied. */
export const MAX_IMPORT_BYTES = 32 * 1024 ** 3;
const SHA256 = /^[0-9a-f]{64}$/;
const EXTENSION = /^\.[a-z0-9]{1,5}$/;

export interface MediaRecord {
  version: typeof MEDIA_RECORD_VERSION;
  mediaId: string;
  kind: MediaKind;
  /** The file's name when imported, without its folder. */
  originalName: string;
  /** Extension of the stored original, e.g. ".mov". */
  extension: string;
  sizeBytes: number;
  importedAt: string;
  facts: MediaFacts;
  provenance: MediaProvenance;
  /** Where the original is, for a media referenced in place (#505); absent when the registry holds its own copy. */
  source?: MediaSource;
  /** The collection the media belongs to, when a person put it in one (#432); the record is the one authority for membership. */
  collection?: MediaCollection;
}

/** An original read where it is, never copied or changed (#505). Paths stay on the server: no response holds this. */
export interface MediaSource {
  /** The original's absolute path. */
  path: string;
  /** Its working folder, on the same drive: previews, analyses and scratch files. */
  workDir: string;
}

/** A referenced original that cannot be read now: its drive is away, or the file was moved or changed. */
export class SourceUnavailable extends Error {
  readonly code = "source_unavailable";
  constructor() {
    super("the original video cannot be read: connect its drive, or put the file back where it was");
    this.name = "SourceUnavailable";
  }
}

/** A media's membership of a source library collection: which one, and when the assignment was made. */
export interface MediaCollection {
  id: string;
  /** ISO 8601. */
  at: string;
}

/**
 * Where a media came from and whether it may be used (#282, under #278).
 * They are separate facts: how an asset came to exist never decides by
 * itself what it may be used for, so a generated asset is not cleared just
 * because CreatorBrio made it.
 */
export interface MediaProvenance {
  origin: MediaOrigin;
  rights: MediaRights;
}

export type MediaOrigin =
  | { kind: "local-file" }
  | {
      kind: "generated";
      /** A generator from `GENERATORS`, e.g. `creatorbrio.brand-background`. */
      generator: string;
      generatorVersion: string;
      /** The model that produced it, or null for a deterministic generator. */
      model: string | null;
      /** SHA-256 of the generator's canonical input. */
      inputSha256: string;
    };

export interface MediaRights {
  /** `usable` only with a basis someone or something accountable stated; `unknown` until a policy decides. */
  status: "usable" | "unknown" | "restricted";
  /** `open-licence` and `third-party-exception` are a collection's basis (#432), always a person's decision about a local file. */
  basis: "person-supplied" | "brand-material" | "none" | CollectionRightsBasis;
  /**
   * Under `open-licence` the licence the use relies on, which is required. Under
   * `third-party-exception` information about the material, never what
   * authorizes the use: the exception is the basis (#438).
   */
  licence: string | null;
  attribution: string | null;
  /** Who decided: the person importing it, a generator's declaration, or nobody yet. */
  decidedBy: "person" | "generator-declaration" | "none";
}

/** What a person importing a file asserts by doing so: they supplied it and answer for its use. */
export const LOCAL_FILE_PROVENANCE: MediaProvenance = {
  origin: { kind: "local-file" },
  rights: { status: "usable", basis: "person-supplied", licence: null, attribution: null, decidedBy: "person" },
};

/**
 * Generators allowed to register media, with what each declares about its
 * input. A generator that declares no third-party input and no model makes
 * media from the brand's own material only, so that declaration is its
 * rights basis. Every other generator's media is `unknown` until a rights
 * policy (#275) decides; the caller can never state rights itself.
 */
export const GENERATORS: Readonly<Record<string, { versions: readonly string[]; thirdPartyInput: boolean; usesModel: boolean }>> = {
  "creatorbrio.brand-background": { versions: ["1"], thirdPartyInput: false, usesModel: false },
  // A narration engine's take (#348): a model made it from the production's script, usually at a provider, so its rights stay unknown until a policy decides (#275).
  "creatorbrio.narration": { versions: ["1"], thirdPartyInput: true, usesModel: true },
};

/** A generator's own declaration; inherited names such as `constructor` are never generators. */
function declaredGenerator(name: string): (typeof GENERATORS)[string] | undefined {
  return Object.hasOwn(GENERATORS, name) ? GENERATORS[name] : undefined;
}

export interface GeneratedOrigin {
  generator: string;
  generatorVersion: string;
  model: string | null;
  inputSha256: string;
}

/** The rights a generated media gets from its generator's declaration; never from the caller. */
export function generatedRights(origin: GeneratedOrigin): MediaRights {
  const declared = declaredGenerator(origin.generator);
  if (declared && !declared.thirdPartyInput && !declared.usesModel && origin.model === null) {
    return { status: "usable", basis: "brand-material", licence: null, attribution: null, decidedBy: "generator-declaration" };
  }
  return { status: "unknown", basis: "none", licence: null, attribution: null, decidedBy: "none" };
}

export type ImportFailureCode =
  | "invalid_path"
  | "not_found"
  | "not_a_file"
  | "inside_data_directory"
  | "outside_generated_area"
  | "unknown_generator"
  | "too_large"
  | "unsupported_media"
  | "tool_missing";

export class ImportFailure extends Error {
  constructor(
    readonly code: ImportFailureCode,
    message: string
  ) {
    super(message);
    this.name = "ImportFailure";
  }
}

export interface ImportResult {
  record: MediaRecord;
  /** False when identical bytes were already registered. */
  created: boolean;
}

export type CollectFailureCode = "media_not_found" | "not_importable_media" | "media_in_other_collection" | "media_reserved";

/**
 * A media that cannot be put in a collection, with the stable reason;
 * `collectionId` names the collection that holds the media, or, under
 * `media_reserved`, the one an assignment that has not completed reserved it for.
 */
export class CollectFailure extends Error {
  constructor(
    readonly code: CollectFailureCode,
    message: string,
    readonly collectionId?: string
  ) {
    super(message);
    this.name = "CollectFailure";
  }
}

/** What a collection gives the media put in it: its id, and the basis and licence its rights record. */
export interface CollectionAssignment {
  id: string;
  rights: { basis: CollectionRightsBasis; licence: string | null };
}

export interface AssignResult {
  record: MediaRecord;
  /** False when the media was already in the collection and this call wrote nothing. */
  assigned: boolean;
}

/** The reservation an assignment makes before it rewrites the record; never removed. */
const COLLECTION_CLAIM = "collection-claim.json";

export interface RegistryOptions {
  /** CreatorBrio's data directory; files inside it can never be imported. */
  dataDir: string;
  /** Defaults to `<dataDir>/video-media`. */
  root?: string;
  now?: () => string;
  maxImportBytes?: number;
}

/**
 * Whether a record says which sound track is the film's (#544): one with sound from before that rule holds the facts of
 * the first track, whatever that is. What a generator wrote has one track.
 */
export function soundChosen(record: MediaRecord): boolean {
  return record.facts.audio === undefined || record.facts.audio.track !== undefined || record.provenance.origin.kind !== "local-file";
}

/** What names a media's files: its id and, when it is referenced in place, where. */
export type MediaLocation = Pick<MediaRecord, "mediaId" | "source">;

/** The derived files a media can have, by name. */
export const DERIVED_FILES = {
  "proxy.mp4": "video/mp4",
  "proxy.m4a": "audio/mp4",
  "proxy.png": "image/png",
  "poster.jpg": "image/jpeg",
  "peaks.json": "application/json",
} as const;
export type DerivedFile = keyof typeof DERIVED_FILES;

export class MediaRegistry {
  readonly root: string;
  readonly dataDir: string;
  private readonly now: () => string;
  private readonly maxImportBytes: number;
  private cache: { mtimeMs: number; records: Map<string, MediaRecord> } | null = null;
  /**
   * Held from reading a record to replacing it, so no change made through this registry is lost to another made through
   * it. It holds off no other process: of two that change one record in the same moment, the later write stands.
   */
  private readonly rewriting = new Mutex();
  /** Called after a new media is published, e.g. to queue its derived files. */
  onPublished: ((record: MediaRecord) => void) | null = null;
  /** Called after a media was put in a collection, e.g. to summarise its scenes. */
  onCollected: ((mediaId: string) => void) | null = null;

  constructor(options: RegistryOptions) {
    this.dataDir = path.resolve(/*turbopackIgnore: true*/ options.dataDir);
    this.root = path.resolve(/*turbopackIgnore: true*/ options.root ?? path.join(/*turbopackIgnore: true*/ this.dataDir, "video-media"));
    this.now = options.now ?? (() => new Date().toISOString());
    this.maxImportBytes = options.maxImportBytes ?? MAX_IMPORT_BYTES;
  }

  objectDir(mediaId: string): string {
    if (!SHA256.test(mediaId)) throw new Error("not a media id");
    return path.join(/*turbopackIgnore: true*/ this.root, "objects", mediaId);
  }

  originalPath(record: MediaRecord): string {
    return record.source ? record.source.path : path.join(/*turbopackIgnore: true*/ this.objectDir(record.mediaId), `original${record.extension}`);
  }

  /** The folder of everything made from a media: beside its own copy, or in a referenced media's working folder (#505). */
  filesDir(record: MediaLocation): string {
    return record.source ? path.join(/*turbopackIgnore: true*/ record.source.workDir, "objects", record.mediaId) : this.objectDir(record.mediaId);
  }

  derivedPath(record: MediaLocation, file: DerivedFile): string {
    return path.join(/*turbopackIgnore: true*/ this.filesDir(record), file);
  }

  /**
   * Throws `SourceUnavailable` when a referenced original is not there as it was indexed, or may not be read, as when macOS
   * withholds a connected drive's files; the registry's own copies always are there.
   */
  async assertOriginal(record: MediaRecord): Promise<void> {
    if (!record.source) return;
    const info = await stat(record.source.path).catch(() => null);
    if (!info?.isFile() || info.size !== record.sizeBytes) throw new SourceUnavailable();
    // Its size can be told even then, so only opening it says whether it may be read.
    const file = await open(record.source.path, "r").catch(() => null);
    if (!file) throw new SourceUnavailable();
    await file.close();
  }

  /** Which of these media are referenced on a drive that is away: their original or its working folder cannot be reached, or the folder cannot be read, as when macOS withholds a connected drive (#505). */
  async unreachable(mediaIds: readonly string[]): Promise<Set<string>> {
    const away = new Set<string>();
    for (const mediaId of mediaIds) {
      const record = await this.get(mediaId);
      if (!record?.source) continue;
      const there = await Promise.all([this.assertOriginal(record), readdir(record.source.workDir)]).then(() => true, () => false);
      if (!there) away.add(mediaId);
    }
    return away;
  }

  /** A scratch folder for one piece of work, on the drive its media's files are kept on; the caller removes it. */
  async scratch(record?: MediaLocation): Promise<string> {
    const dir = path.join(/*turbopackIgnore: true*/ record?.source?.workDir ?? this.root, "tmp", randomUUID());
    await mkdir(dir, { recursive: true });
    return dir;
  }

  /** Where generators write files before registering them; inside the registry, so people can never import from it. */
  get generatedDir(): string {
    return path.join(/*turbopackIgnore: true*/ this.root, "generated");
  }

  /**
   * Imports a local file by absolute path. The file is probed before anything
   * is copied, so a file that is not media is never copied; the stored copy is
   * probed again, and that is the record's truth.
   */
  async importPath(input: unknown, originalName?: string): Promise<ImportResult> {
    const { source, real, size } = await this.resolveFile(input);
    await this.refuseOwnData(real);
    return this.publish(real, (originalName ?? path.basename(source)).slice(0, 255), size, LOCAL_FILE_PROVENANCE);
  }

  /**
   * Registers a local video where it is (#505): it is probed and hashed in
   * place and never copied, changed or locked, and everything made from it
   * goes to `workDir`. The same bytes registered before keep their record,
   * except that a referenced original no longer at its path is referenced at
   * the new one. The caller queues the media's jobs.
   */
  async referencePath(input: unknown, workDir: string): Promise<ImportResult> {
    const { source, real, size } = await this.resolveFile(input);
    await this.refuseOwnData(real);
    if (size > this.maxImportBytes) throw this.tooLarge();
    const facts = await probeOrFail(real);
    if (facts.kind !== "video") throw new ImportFailure("unsupported_media", "the file is not a video");
    const { sha256, size: read } = await hashFile(real);
    if (read !== size) throw new ImportFailure("not_found", "the file changed while it was being read");

    const existing = await this.get(sha256);
    if (existing) return { record: await this.relocated(existing, { path: real, workDir }), created: false };
    const name = path.basename(source).slice(0, 255);
    const work = await this.scratch();
    try {
      const record: MediaRecord = {
        version: MEDIA_RECORD_VERSION,
        mediaId: sha256,
        kind: facts.kind,
        originalName: name,
        extension: extensionOf(name),
        sizeBytes: read,
        importedAt: this.now(),
        facts,
        provenance: LOCAL_FILE_PROVENANCE,
        source: { path: real, workDir },
      };
      return await this.publishFolder(work, record);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /**
   * Looks at a local video without taking it in (#529): the same rules for a
   * path as an import, and what ffprobe says of it. Nothing is recorded.
   */
  async inspectVideo(input: unknown): Promise<{ path: string; name: string; facts: MediaFacts }> {
    const { source, real } = await this.resolveFile(input);
    await this.refuseOwnData(real);
    const facts = await probeOrFail(real);
    if (facts.kind !== "video" || !facts.video || !facts.durationUs) throw new ImportFailure("unsupported_media", "the file is not a video");
    return { path: real, name: path.basename(source).slice(0, 255), facts };
  }

  /** A referenced media whose original has gone from its path, as when its drive was renamed, is read from where it was found again. */
  private async relocated(record: MediaRecord, found: MediaSource): Promise<MediaRecord> {
    if (!record.source || (await stat(record.source.path).catch(() => null))) return record;
    // Its files moved with the drive unless the old working folder is still there.
    const kept = await stat(this.filesDir(record)).then(() => record.source!.workDir, () => found.workDir);
    return this.change(record, (current) => ({ ...current, source: { path: found.path, workDir: kept } }));
  }

  /**
   * The record with the film's own sound chosen (#544). One from before that
   * rule has its file's header read once more, and the choice is written into
   * the record; where it is the first track, nothing else in the record
   * changes. Throws, changing nothing, while the original cannot be read.
   */
  async chooseSound(record: MediaRecord, signal?: AbortSignal): Promise<MediaRecord> {
    if (soundChosen(record)) return record;
    await this.assertOriginal(record);
    const { audio } = await probeFile(this.originalPath(record), signal);
    if (!audio) throw new UnsupportedMedia("the file's sound could not be read");
    return this.change(record, (current) =>
      soundChosen(current) ? current : { ...current, facts: { ...current.facts, audio: audio.track === 0 ? { ...current.facts.audio!, track: 0 } : audio } }
    );
  }

  /** Changes a record as it stands on the disk now; `record` names the media. */
  private change(record: MediaRecord, change: (current: MediaRecord) => MediaRecord): Promise<MediaRecord> {
    return this.rewriting.runExclusive(async () => {
      const current = (await readRecord(path.join(/*turbopackIgnore: true*/ this.objectDir(record.mediaId), "record.json"))) ?? record;
      const next = change(current);
      if (next !== current) await this.rewrite(next);
      return next;
    });
  }

  private async refuseOwnData(real: string): Promise<void> {
    const dataReal = await realpath(this.dataDir).catch(() => this.dataDir);
    if (real === dataReal || real.startsWith(dataReal + path.sep)) {
      throw new ImportFailure("inside_data_directory", "files inside CreatorBrio's own data folder cannot be imported");
    }
  }

  private tooLarge(): ImportFailure {
    return new ImportFailure("too_large", `files over ${Math.round(this.maxImportBytes / 1024 ** 3)} GiB cannot be imported`);
  }

  /**
   * Registers a file a CreatorBrio generator wrote (#282). It is the inverse
   * of a person's import: the file must be inside the registry's generated
   * area, which people can never import from, and the generator must be
   * declared in `GENERATORS`. Rights come from that declaration, never from
   * the caller. Not reachable over HTTP.
   */
  async registerGenerated(input: unknown, origin: GeneratedOrigin): Promise<ImportResult> {
    const declared = typeof origin?.generator === "string" ? declaredGenerator(origin.generator) : undefined;
    if (!declared || !declared.versions.includes(origin.generatorVersion)) {
      throw new ImportFailure("unknown_generator", "only a declared CreatorBrio generator can register media");
    }
    if (!SHA256.test(origin.inputSha256) || (origin.model !== null && (typeof origin.model !== "string" || origin.model.length === 0 || origin.model.length > 100))) {
      throw new ImportFailure("unknown_generator", "a generated media needs its input digest and, if any, its model");
    }
    const { source, real, size } = await this.resolveFile(input);
    // The area itself must be a real folder: a link there would let anything
    // its target holds register as generated. The comparison uses the file's
    // resolved path, so a link anywhere inside the area cannot reach out.
    const areaIsFolder = await lstat(this.generatedDir).then((s) => s.isDirectory(), () => false);
    const area = areaIsFolder ? await realpath(this.generatedDir).catch(() => null) : null;
    if (!area || !real.startsWith(area + path.sep)) {
      throw new ImportFailure("outside_generated_area", "generated media must be written inside the registry's generated folder");
    }
    const provenance: MediaProvenance = {
      origin: { kind: "generated", generator: origin.generator, generatorVersion: origin.generatorVersion, model: origin.model, inputSha256: origin.inputSha256 },
      rights: generatedRights(origin),
    };
    return this.publish(real, path.basename(source).slice(0, 255), size, provenance);
  }

  private async resolveFile(input: unknown): Promise<{ source: string; real: string; size: number }> {
    if (typeof input !== "string" || !path.isAbsolute(input) || input.length > 4096 || input.includes("\0")) {
      throw new ImportFailure("invalid_path", "give the absolute path of a file on this computer");
    }
    const source = path.normalize(input);
    let info;
    try {
      info = await lstat(source);
    } catch {
      throw new ImportFailure("not_found", "no file exists at that path");
    }
    if (!info.isFile()) throw new ImportFailure("not_a_file", "the path must name a regular file, not a folder, link or device");
    let real: string;
    try {
      real = await realpath(source);
    } catch {
      throw new ImportFailure("not_found", "the file cannot be opened");
    }
    return { source, real, size: info.size };
  }

  private async publish(real: string, name: string, size: number, provenance: MediaProvenance): Promise<ImportResult> {
    if (size > this.maxImportBytes) throw this.tooLarge();
    await probeOrFail(real);

    const work = await this.scratch();
    try {
      const extension = extensionOf(name);
      const stored = path.join(/*turbopackIgnore: true*/ work, `original${extension}`);
      // A copy-on-write clone where the filesystem supports it (APFS), a full copy elsewhere.
      await copyFile(real, stored, constants.COPYFILE_FICLONE);
      await chmod(stored, 0o444);
      const { sha256, size: copied } = await hashFile(stored);
      if (copied > this.maxImportBytes) throw new ImportFailure("too_large", "the file grew past the import limit while it was being copied");
      const facts = await probeOrFail(stored);
      const record: MediaRecord = {
        version: MEDIA_RECORD_VERSION,
        mediaId: sha256,
        kind: facts.kind,
        originalName: name,
        extension,
        sizeBytes: copied,
        importedAt: this.now(),
        facts,
        provenance,
      };
      const result = await this.publishFolder(work, record);
      if (result.created) this.onPublished?.(record);
      return result;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /** Writes the record in `work` and publishes the folder as the media's own, or returns the record already there. */
  private async publishFolder(work: string, record: MediaRecord): Promise<ImportResult> {
    await writeFile(path.join(/*turbopackIgnore: true*/ work, "record.json"), JSON.stringify(record, null, 2) + "\n", { mode: 0o644 });
    await mkdir(path.join(/*turbopackIgnore: true*/ this.root, "objects"), { recursive: true });
    try {
      await rename(work, this.objectDir(record.mediaId));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "ENOTEMPTY") throw error;
      const existing = await this.get(record.mediaId);
      if (!existing) throw error;
      return { record: existing, created: false };
    }
    this.cache = null;
    return { record, created: true };
  }

  /** Replaces a media's record whole, by one atomic rename, and has every process read the records again. */
  private async rewrite(record: MediaRecord): Promise<void> {
    const file = path.join(/*turbopackIgnore: true*/ this.objectDir(record.mediaId), "record.json");
    const draft = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(draft, JSON.stringify(record, null, 2) + "\n", { mode: 0o644 });
      await rename(draft, file);
    } finally {
      await rm(draft, { force: true });
    }
    await this.recordsChanged();
  }

  /**
   * Puts an imported local-file media in a collection (#432) by rewriting its
   * record once, atomically: the new record is written whole beside the old
   * and renamed over it, so a reader sees one or the other. The record gets
   * `collection` and the collection's rights (usable on the collection's
   * basis and licence, decided by the person); a version 1 record is written
   * as version 2.
   *
   * The record is the one authority for membership. Before rewriting it, an
   * assignment claims the media for its collection by creating
   * `collection-claim.json` exclusively, which exactly one assignment of a
   * media can do whatever the process. A second collection is refused, naming
   * the first: as `media_in_other_collection` once the record names it, and as
   * `media_reserved` while only the claim does (an assignment in progress, or
   * one a crash interrupted after its claim). The same collection finds the
   * claim and writes the same record, so repeating a request, or an assignment
   * a crash interrupted after its claim, completes it. Generated media is
   * refused: its rights are the generator's declaration, not a person's.
   */
  async assignToCollection(mediaId: string, collection: CollectionAssignment): Promise<AssignResult> {
    if (
      !isCollectionId(collection?.id) ||
      !(COLLECTION_RIGHTS_BASES as readonly unknown[]).includes(collection.rights?.basis) ||
      !(collection.rights.licence === null || shortText(collection.rights.licence, 200))
    ) {
      throw new TypeError("not a collection assignment");
    }
    if (!SHA256.test(mediaId)) throw new CollectFailure("media_not_found", "no media with this id");
    const dir = this.objectDir(mediaId);
    const file = path.join(/*turbopackIgnore: true*/ dir, "record.json");
    // Read from the disk, not the cache: another process may have collected it since.
    const settled = (record: MediaRecord | null): MediaRecord => {
      if (!record || record.mediaId !== mediaId) throw new CollectFailure("media_not_found", "no media with this id");
      if (record.provenance.origin.kind !== "local-file") throw new CollectFailure("not_importable_media", "only a file a person imported can be put in a collection");
      if (record.collection && record.collection.id !== collection.id) {
        throw new CollectFailure("media_in_other_collection", "this media is already in another collection", record.collection.id);
      }
      return record;
    };
    const before = settled(await readRecord(file));
    if (before.collection) return { record: before, assigned: false };

    const claimFile = path.join(/*turbopackIgnore: true*/ dir, COLLECTION_CLAIM);
    const claim = { collection: collection.id, at: this.now() };
    if (!(await publishNew(claimFile, JSON.stringify(claim) + "\n"))) {
      const held = await readClaim(claimFile);
      if (!held) throw new Error("the media's collection claim is unreadable");
      if (held.collection !== collection.id) {
        // The claim's collection may have finished its rewrite since the first read, so the record, the authority, is read again before the code is chosen:
        // once it names a collection the media is held, and `settled` refuses with `media_in_other_collection`.
        // Only while it still names none is that collection's assignment in progress or interrupted after its claim.
        const reread = settled(await readRecord(file));
        if (reread.collection) return { record: reread, assigned: false };
        throw new CollectFailure("media_reserved", "this media is reserved for another collection by an assignment that has not completed; repeating that assignment completes it", held.collection);
      }
      claim.at = held.at;
    }

    const result = await this.rewriting.runExclusive(async (): Promise<AssignResult> => {
      const current = settled(await readRecord(file));
      if (current.collection) return { record: current, assigned: false };
      const next: MediaRecord = {
        ...current,
        provenance: {
          origin: current.provenance.origin,
          rights: { status: "usable", basis: collection.rights.basis, licence: collection.rights.licence, attribution: null, decidedBy: "person" },
        },
        collection: { id: collection.id, at: claim.at },
      };
      await this.rewrite(next);
      return { record: next, assigned: true };
    });
    if (result.assigned) this.onCollected?.(mediaId);
    return result;
  }

  /**
   * Called after a record was rewritten. The cache is keyed on the objects
   * folder's modification time, which a rewrite inside one media's folder
   * does not change, so the time is moved forward: this process and every
   * other one reads the records again.
   */
  private async recordsChanged(): Promise<void> {
    this.cache = null;
    const objects = path.join(/*turbopackIgnore: true*/ this.root, "objects");
    const was = await stat(objects).then((s) => s.mtimeMs, () => null);
    if (was === null) return;
    const at = new Date(Math.max(Date.now(), was + 1));
    await utimes(objects, at, at);
  }

  /** One media's record, or null when it is not registered. */
  async get(mediaId: string): Promise<MediaRecord | null> {
    if (!SHA256.test(mediaId)) return null;
    return (await this.records()).get(mediaId) ?? null;
  }

  async list(): Promise<MediaRecord[]> {
    return [...(await this.records()).values()].sort((a, b) => a.importedAt.localeCompare(b.importedAt) || a.mediaId.localeCompare(b.mediaId));
  }

  /** The asset ledger for production admission. */
  async ledger(): Promise<ReadonlyMap<string, LedgerMedia>> {
    const ledger = new Map<string, LedgerMedia>();
    for (const [id, record] of await this.records()) {
      ledger.set(id, record.facts.durationUs === undefined ? { kind: record.kind } : { kind: record.kind, durationUs: record.facts.durationUs });
    }
    return ledger;
  }

  /** Published records, re-read when the objects folder changes (an import from another process included). */
  private async records(): Promise<Map<string, MediaRecord>> {
    const objects = path.join(/*turbopackIgnore: true*/ this.root, "objects");
    const mtimeMs = await stat(objects).then((s) => s.mtimeMs, () => -1);
    if (this.cache && this.cache.mtimeMs === mtimeMs) return this.cache.records;
    const records = new Map<string, MediaRecord>();
    const names = mtimeMs < 0 ? [] : await readdir(objects);
    for (const name of names) {
      if (!SHA256.test(name)) continue;
      const record = await readRecord(path.join(/*turbopackIgnore: true*/ objects, name, "record.json"));
      if (record && record.mediaId === name) records.set(name, record);
    }
    this.cache = { mtimeMs, records };
    return records;
  }
}

function extensionOf(name: string): string {
  const ext = path.extname(name).toLowerCase();
  return EXTENSION.test(ext) ? ext : ".bin";
}

async function probeOrFail(file: string): Promise<MediaFacts> {
  try {
    return await probeFile(file);
  } catch (error) {
    if (error instanceof UnsupportedMedia) throw new ImportFailure("unsupported_media", error.message);
    if ((error as { reason?: string }).reason === "missing") throw new ImportFailure("tool_missing", "FFmpeg's ffprobe is not installed, so media cannot be imported");
    throw error;
  }
}

export async function hashFile(file: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return { sha256: hash.digest("hex"), size };
}

const KINDS = new Set<MediaKind>(["video", "audio", "image"]);

/** Reads a record written by this registry, checking its shape; anything else is ignored. */
async function readRecord(file: string): Promise<MediaRecord | null> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf-8")) as Partial<MediaRecord>;
    const facts = parsed.facts as Partial<MediaFacts> | undefined;
    const provenance = readProvenance(parsed.version, parsed.provenance);
    if (
      !provenance ||
      typeof parsed.mediaId !== "string" ||
      !SHA256.test(parsed.mediaId) ||
      !KINDS.has(parsed.kind as MediaKind) ||
      typeof parsed.originalName !== "string" ||
      typeof parsed.extension !== "string" ||
      !EXTENSION.test(parsed.extension) ||
      !Number.isSafeInteger(parsed.sizeBytes) ||
      typeof parsed.importedAt !== "string" ||
      !facts ||
      facts.kind !== parsed.kind ||
      (facts.durationUs !== undefined && !(Number.isSafeInteger(facts.durationUs) && facts.durationUs > 0)) ||
      (facts.audio?.track !== undefined && !(Number.isSafeInteger(facts.audio.track) && facts.audio.track >= 0)) ||
      (parsed.collection !== undefined && !isCollection(parsed.collection)) ||
      (parsed.source !== undefined && !(isSource(parsed.source) && provenance.origin.kind === "local-file"))
    ) {
      return null;
    }
    return { ...(parsed as MediaRecord), version: MEDIA_RECORD_VERSION, provenance };
  } catch {
    return null;
  }
}

const RIGHTS_STATUS = new Set(["usable", "unknown", "restricted"]);
const RIGHTS_BASIS = new Set<string>(["person-supplied", "brand-material", "none", ...COLLECTION_RIGHTS_BASES]);
const DECIDED_BY = new Set(["person", "generator-declaration", "none"]);
const shortText = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max;
const exactKeys = (o: object, keys: string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A record's provenance, read strictly. A version 1 record only ever held a
 * person's import, so it is read as one; a version 2 record must hold an
 * origin and rights in their exact shape, and rights may say `usable` only
 * with a basis and a decider.
 */
function readProvenance(version: unknown, value: unknown): MediaProvenance | null {
  if (version === 1) {
    return isObject(value) && value.source === "local-file" && value.rights === "user-supplied" && exactKeys(value, ["source", "rights"]) ? LOCAL_FILE_PROVENANCE : null;
  }
  if (version !== MEDIA_RECORD_VERSION || !isObject(value) || !exactKeys(value, ["origin", "rights"])) return null;
  const { origin, rights } = value;
  if (!isObject(origin) || !isObject(rights)) return null;
  let originOk = false;
  if (origin.kind === "local-file") originOk = exactKeys(origin, ["kind"]);
  else if (origin.kind === "generated") {
    originOk =
      exactKeys(origin, ["kind", "generator", "generatorVersion", "model", "inputSha256"]) &&
      shortText(origin.generator, 100) &&
      shortText(origin.generatorVersion, 20) &&
      (origin.model === null || shortText(origin.model, 100)) &&
      typeof origin.inputSha256 === "string" &&
      SHA256.test(origin.inputSha256);
  }
  const rightsOk =
    exactKeys(rights, ["status", "basis", "licence", "attribution", "decidedBy"]) &&
    RIGHTS_STATUS.has(rights.status as string) &&
    RIGHTS_BASIS.has(rights.basis as string) &&
    DECIDED_BY.has(rights.decidedBy as string) &&
    (rights.licence === null || shortText(rights.licence, 200)) &&
    (rights.attribution === null || shortText(rights.attribution, 500)) &&
    (rights.status !== "usable" || (rights.basis !== "none" && rights.decidedBy !== "none")) &&
    // A collection's basis is a person's decision about a file they imported (#432).
    (!(COLLECTION_RIGHTS_BASES as readonly unknown[]).includes(rights.basis) || (rights.decidedBy === "person" && origin.kind === "local-file"));
  return originOk && rightsOk ? (value as unknown as MediaProvenance) : null;
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
export const isIsoTime = (v: unknown): v is string => typeof v === "string" && ISO_TIME.test(v) && Number.isFinite(Date.parse(v));

/** A record's collection membership, read strictly: exactly an id the contract allows and a time. */
function isCollection(value: unknown): value is MediaCollection {
  return isObject(value) && exactKeys(value, ["id", "at"]) && isCollectionId(value.id) && isIsoTime(value.at);
}

/** A referenced original's location, read strictly: exactly two absolute paths. */
function isSource(value: unknown): value is MediaSource {
  return isObject(value) && exactKeys(value, ["path", "workDir"]) && [value.path, value.workDir].every((p) => typeof p === "string" && path.isAbsolute(p));
}

/** What an assignment's claim holds, or null when the file is missing or not exactly that. */
async function readClaim(file: string): Promise<{ collection: string; at: string } | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf-8"));
    return isObject(parsed) && exactKeys(parsed, ["collection", "at"]) && isCollectionId(parsed.collection) && isIsoTime(parsed.at) ? { collection: parsed.collection, at: parsed.at } : null;
  } catch {
    return null;
  }
}
