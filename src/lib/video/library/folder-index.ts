/**
 * Indexing a folder of videos into a collection, in place (#505).
 *
 * A person names a folder and a collection. Every supported video in it and
 * its subfolders is registered where it is (`MediaRegistry.referencePath`),
 * put in the collection and processed by the existing media jobs. Nothing is
 * copied or changed: what is made from a video goes to a working folder beside
 * the source folder, on the same drive (`workFolderFor`).
 *
 *   data/video-media/folders/<id>.json    { path, workDir, collectionId, state, files }
 *
 * - One video at a time, all of its jobs before the next one is read, so each
 *   can be used as soon as it is done and a stop loses at most the one in hand.
 *   (Queued all at once, every preview would run before the first transcript.)
 * - The file above is the memory of what was done: a video that is ready, and
 *   whose size and time are unchanged, is never read or processed again.
 * - A folder left `running` by a stopped server goes on once the server is used
 *   again: with the first video request, such as opening the Studio.
 *   One whose drive is away, or that needs something set up, pauses and says
 *   why; a video with a fault of its own is marked failed and passed over.
 *   `resume` looks for new videos, tries the failed ones once more and goes on.
 * - A video's scenes are summarised once it is ready, by `scene-run.ts` and not
 *   here: the next video never waits for a model, and a pause holds both.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { CollectionStore } from "../media/collections";
import { PREVIEW, type JobFailure, type MediaJobs } from "../media/jobs";
import { CollectFailure, ImportFailure, SourceUnavailable, type MediaRegistry } from "../media/registry";

/** The videos looked for, by extension; ffprobe still decides whether each one is a video. */
const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov", ".mkv", ".avi", ".webm", ".ts", ".m2ts", ".mts", ".mpg", ".mpeg", ".wmv", ".flv", ".ogv"]);
/** The most videos and folders one index holds: far more than a series, and a stop for a whole disk chosen by mistake. */
const MAX_VIDEOS = 2_000;
const MAX_FOLDERS = 20_000;
/** This many videos in a row stopped by the drive (a full disk, failed reads) pause the folder rather than failing every one after them. */
const FAILURES_IN_A_ROW = 3;
const WORK_FOLDER = "CreatorBrio index";

export type FolderState = "running" | "paused" | "finished";
export type FileState = "pending" | "ready" | "failed";

interface IndexedFile {
  /** Relative to the folder. */
  path: string;
  size: number;
  mtimeMs: number;
  state: FileState;
  mediaId?: string;
  /** Why it failed. */
  message?: string;
}

export interface FolderIndex {
  version: 1;
  id: string;
  collectionId: string;
  path: string;
  workDir: string;
  state: FolderState;
  /** Why it paused by itself; absent when the person paused it. */
  message?: string;
  updatedAt: string;
  files: IndexedFile[];
}

export class FolderFailure extends Error {
  constructor(
    readonly code: "invalid_path" | "not_found" | "not_a_folder" | "inside_data_directory" | "folder_too_large" | "no_videos" | "folder_not_writable" | "folder_unreadable" | "folder_not_indexed" | "collection_not_found",
    message: string
  ) {
    super(message);
    this.name = "FolderFailure";
  }
}

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const isWorkFolder = (name: string) => name === WORK_FOLDER || name.endsWith(` - ${WORK_FOLDER}`);
/** Whether a file is one the index looks for, by its name. */
export const isVideo = (name: string) => VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase());

/** The working folder: beside the source folder, or inside it when the folder is a whole drive, so it is always on the same drive. */
export async function workFolderFor(folder: string): Promise<string> {
  const parent = path.dirname(folder);
  const [own, above] = await Promise.all([stat(folder), stat(parent)]);
  return parent !== folder && own.dev === above.dev
    ? path.join(/*turbopackIgnore: true*/ parent, `${path.basename(folder)} - ${WORK_FOLDER}`)
    : path.join(/*turbopackIgnore: true*/ folder, WORK_FOLDER);
}

/** Every video in a folder and its subfolders, in name order; hidden files, links and working folders are passed over. */
export async function findVideos(folder: string): Promise<Array<Pick<IndexedFile, "path" | "size" | "mtimeMs">>> {
  const found: Array<Pick<IndexedFile, "path" | "size" | "mtimeMs">> = [];
  const waiting = [""];
  for (let visited = 0; waiting.length > 0; visited++) {
    const inside = waiting.pop()!;
    const here = path.join(/*turbopackIgnore: true*/ folder, inside);
    for (const entry of await readdir(here, { withFileTypes: true })) {
      // Hidden files include the "._name" companions macOS writes beside each file on some drives.
      if (entry.name.startsWith(".")) continue;
      const relative = path.join(inside, entry.name);
      if (entry.isDirectory() && !isWorkFolder(entry.name)) waiting.push(relative);
      else if (entry.isFile() && isVideo(entry.name)) {
        const info = await stat(path.join(/*turbopackIgnore: true*/ folder, relative));
        found.push({ path: relative, size: info.size, mtimeMs: info.mtimeMs });
      }
    }
    if (found.length > MAX_VIDEOS || visited + waiting.length > MAX_FOLDERS) throw new FolderFailure("folder_too_large", "that folder holds too much to index at once; choose the series' own folder");
  }
  return found.sort((a, b) => byName.compare(a.path, b.path));
}

/** A failed read of a folder, as something a person can act on. */
export function unreadableFolder(error: unknown): FolderFailure {
  if (error instanceof FolderFailure) return error;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT") return new FolderFailure("not_found", "no folder exists at that path; check that its drive is connected");
  if (code === "ENOTDIR") return new FolderFailure("not_a_folder", "that path is not a folder");
  return new FolderFailure("folder_unreadable", "CreatorBrio is not allowed to read that folder; allow it in System Settings, Privacy & Security, Files and Folders");
}

export class FolderIndexer {
  private readonly dir: string;
  /** Every folder this installation indexes, by id; the files on disk are its durable copy. */
  private folders: Promise<Map<string, FolderIndex>> | null = null;
  private working: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly registry: MediaRegistry,
    private readonly jobs: MediaJobs,
    private readonly log: (event: string, fields: Record<string, unknown>) => void = (event, fields) => console.info(`[video library] ${event}`, fields)
  ) {
    this.dir = path.join(/*turbopackIgnore: true*/ registry.root, "folders");
  }

  /** Goes on with the folders a stopped server left running. */
  async start(): Promise<void> {
    await this.all();
    this.work();
  }

  async list(): Promise<FolderIndex[]> {
    return [...(await this.all()).values()].sort((a, b) => byName.compare(a.path, b.path));
  }

  /** Starts indexing a folder into a collection, or goes on with one already added. */
  async add(collectionId: string, input: unknown): Promise<FolderIndex> {
    if (typeof input !== "string" || !path.isAbsolute(input) || input.length > 4096 || input.includes("\0")) {
      throw new FolderFailure("invalid_path", "give the absolute path of a folder on this computer");
    }
    if (!(await new CollectionStore(this.registry).read(collectionId))) throw new FolderFailure("collection_not_found", "no collection with this id");
    const folder = await realpath(input).catch((error) => Promise.reject(unreadableFolder(error)));
    if (!(await stat(folder)).isDirectory()) throw new FolderFailure("not_a_folder", "that path is not a folder");
    const data = await realpath(this.registry.dataDir).catch(() => this.registry.dataDir);
    if (`${folder}${path.sep}`.startsWith(`${data}${path.sep}`)) throw new FolderFailure("inside_data_directory", "that folder is CreatorBrio's own data folder");
    const id = createHash("sha256").update(`${collectionId}\n${folder}`).digest("hex").slice(0, 16);
    const known = (await this.all()).get(id);
    return this.scan(known ?? { version: 1, id, collectionId, path: folder, workDir: await workFolderFor(folder), state: "paused", updatedAt: "", files: [] });
  }

  async resume(id: string): Promise<FolderIndex> {
    return this.scan(await this.known(id));
  }

  /** Pauses after the video being processed, whose jobs finish in the background. */
  async pause(id: string): Promise<FolderIndex> {
    const folder = await this.known(id);
    if (folder.state === "running") await this.save(folder, { state: "paused", message: undefined });
    return folder;
  }

  /** The media of the folders a person paused, whose summaries wait too; a folder that paused by itself holds nothing. */
  async pausedMedia(): Promise<Set<string>> {
    const paused = (await this.list()).filter((f) => f.state === "paused" && !f.message);
    return new Set(paused.flatMap((f) => f.files.flatMap((file) => (file.mediaId ? [file.mediaId] : []))));
  }

  /** The video being processed now, if it is this folder's: one in hand when the folder is paused is finished first. */
  current(folder: FolderIndex): IndexedFile | null {
    return this.inHand?.folder === folder ? this.inHand.file : null;
  }
  private inHand: { folder: FolderIndex; file: IndexedFile } | null = null;

  /** Resolves when no folder is being worked on. */
  async idle(): Promise<void> {
    while (this.working) await this.working;
  }

  /** The server is stopping: no other video is started, and the folders stay `running` on disk for the next start. */
  stop(): void {
    this.stopped = true;
  }

  /** Reads the folder again, keeping what is ready, and works through the rest. */
  private async scan(folder: FolderIndex): Promise<FolderIndex> {
    const found = await findVideos(folder.path).catch((error) => Promise.reject(unreadableFolder(error)));
    if (found.length === 0) throw new FolderFailure("no_videos", "no videos were found in that folder or its subfolders");
    try {
      await mkdir(folder.workDir, { recursive: true });
      // An existing folder on a drive that became read-only passes `mkdir`, so a file is written too.
      await writeFile(path.join(/*turbopackIgnore: true*/ folder.workDir, "README.txt"), WORK_FOLDER_NOTE, { mode: 0o644 });
    } catch {
      throw new FolderFailure("folder_not_writable", "CreatorBrio cannot make its working folder beside that folder. The drive may be read-only, as drives formatted for Windows (NTFS) are on a Mac");
    }
    const before = new Map(folder.files.map((f) => [f.path, f]));
    const files = found.map((f): IndexedFile => {
      const was = before.get(f.path);
      if (!was || was.size !== f.size || was.mtimeMs !== f.mtimeMs) return { ...f, state: "pending" };
      return was.state === "ready" ? was : { ...f, state: "pending", ...(was.mediaId ? { mediaId: was.mediaId } : {}) };
    });
    (await this.all()).set(folder.id, folder);
    await this.save(folder, { files, state: "running", message: undefined });
    this.log("folder_index_started", { folderId: folder.id, collectionId: folder.collectionId, videos: files.length, ready: files.filter((f) => f.state === "ready").length });
    this.work();
    return folder;
  }

  private work(): void {
    if (this.stopped) return;
    this.working ??= this.drain()
      .catch((error: unknown) => this.log("folder_index_error", { name: (error as Error)?.name, code: (error as NodeJS.ErrnoException)?.code }))
      .finally(() => {
        this.working = null;
        this.inHand = null;
      });
  }

  /** Works through the running folders, one video at a time; `scan` may add to them meanwhile. */
  private async drain(): Promise<void> {
    let inARow = 0;
    for (;;) {
      const folder = (await this.list()).find((f) => f.state === "running");
      if (!folder || this.stopped) return;
      const file = folder.files.find((f) => f.state === "pending");
      if (!file) {
        await this.save(folder, { state: "finished" });
        this.log("folder_index_finished", { folderId: folder.id, ready: folder.files.filter((f) => f.state === "ready").length, failed: folder.files.filter((f) => f.state === "failed").length });
        continue;
      }
      this.inHand = { folder, file };
      let failure: JobFailure | null;
      try {
        failure = await this.index(folder, file);
      } catch (error) {
        failure = failureOf(error);
      }
      this.inHand = null;
      if (this.stopped) return;
      // Listed, not only looked up: macOS can withhold a connected drive's files while their folder still answers.
      const at = (await readdir(folder.path).catch(() => null)) ? failure : AWAY;
      inARow = at?.failureClass === "transient" ? inARow + 1 : 0;
      if (!at) Object.assign(file, { state: "ready", message: undefined });
      // Something the person must put right would fail every video after this one too, so the folder waits for them.
      else if (at.failureClass === "configuration" || inARow === FAILURES_IN_A_ROW) {
        inARow = 0;
        await this.save(folder, { state: "paused", message: at.message });
        this.log("folder_index_paused", { folderId: folder.id, code: at.code });
        continue;
      } else {
        Object.assign(file, { state: "failed", message: at.message });
        this.log("folder_video_failed", { folderId: folder.id, mediaId: file.mediaId, code: at.code });
      }
      await this.save(folder, {});
    }
  }

  /** Registers one video, puts it in the collection and waits for its jobs; the first failure, or null when it is ready. */
  private async index(folder: FolderIndex, file: IndexedFile): Promise<JobFailure | null> {
    if (!file.mediaId || !(await this.registry.get(file.mediaId))) {
      const { record, created } = await this.registry.referencePath(path.join(/*turbopackIgnore: true*/ folder.path, file.path), folder.workDir);
      file.mediaId = record.mediaId;
      await this.save(folder, {});
      this.log("folder_video_registered", { folderId: folder.id, mediaId: record.mediaId, created, sizeBytes: record.sizeBytes });
    }
    const mediaId = file.mediaId;
    await new CollectionStore(this.registry).addMedia(folder.collectionId, mediaId);
    const kinds = async () => [PREVIEW, ...this.jobs.analysesFor((await this.registry.get(mediaId))!)];
    for (const kind of await kinds()) if ((await this.jobs.read(mediaId, kind))?.state === "failed") await this.jobs.retry(mediaId, kind);
    await this.jobs.enqueue(mediaId);
    await this.jobs.idle();
    // Asked again: which jobs a video has can depend on its sound, which a job may have looked at first (#544).
    for (const kind of await kinds()) {
      const job = await this.jobs.read(mediaId, kind);
      if (job?.state !== "succeeded") return job?.failure ?? { failureClass: "transient", code: "not_finished", message: "a video's processing did not finish; resume to go on" };
    }
    return null;
  }

  private async known(id: string): Promise<FolderIndex> {
    const folder = (await this.all()).get(id);
    if (!folder) throw new FolderFailure("folder_not_indexed", "no indexed folder with this id");
    return folder;
  }

  private all(): Promise<Map<string, FolderIndex>> {
    return (this.folders ??= (async () => {
      const folders = new Map<string, FolderIndex>();
      for (const name of await readdir(this.dir).catch(() => [] as string[])) {
        if (!name.endsWith(".json")) continue;
        try {
          const folder = JSON.parse(await readFile(path.join(/*turbopackIgnore: true*/ this.dir, name), "utf-8")) as FolderIndex;
          if (folder.version === 1 && Array.isArray(folder.files)) folders.set(folder.id, folder);
        } catch {
          // Adding the folder again writes the file anew; the media it registered are found again by their content.
          this.log("folder_index_unreadable", { name });
        }
      }
      return folders;
    })());
  }

  private async save(folder: FolderIndex, change: Partial<Pick<FolderIndex, "state" | "message" | "files">>): Promise<void> {
    Object.assign(folder, change, { updatedAt: new Date().toISOString() });
    await mkdir(this.dir, { recursive: true });
    const file = path.join(/*turbopackIgnore: true*/ this.dir, `${folder.id}.json`);
    const draft = `${file}.${randomUUID()}.tmp`;
    await writeFile(draft, JSON.stringify(folder) + "\n", { mode: 0o644 });
    await rename(draft, file);
  }
}

const AWAY: JobFailure = { failureClass: "configuration", code: "source_unavailable", message: "the folder cannot be reached: connect its drive and check that CreatorBrio may read it, then resume" };

const WORK_FOLDER_NOTE = "CreatorBrio keeps the previews, transcripts and analyses of an indexed video folder here.\nThe original videos are never changed. Deleting this folder loses the indexing, not the videos.\n";

/** What went wrong registering one video: its own fault, or something that would stop every other one. */
function failureOf(error: unknown): JobFailure {
  if (error instanceof SourceUnavailable) return AWAY;
  if (error instanceof ImportFailure) return { failureClass: error.code === "tool_missing" ? "configuration" : "permanent", code: error.code, message: error.message };
  if (error instanceof CollectFailure) return { failureClass: "permanent", code: error.code, message: error.message };
  return { failureClass: "transient", code: (error as NodeJS.ErrnoException)?.code ?? "internal_error", message: "a video could not be read or its files could not be written; check the drive and its free space, then resume" };
}
