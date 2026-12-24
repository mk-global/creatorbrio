/**
 * `/api/video/library/folders`: indexing a folder of videos in place (#505).
 *
 * | Operation                                   | Human | Agent |
 * |---------------------------------------------|-------|-------|
 * | browse this computer's drives and folders    | yes   | no    |
 * | index a folder, read progress, pause, resume | yes   | no    |
 *
 * Choosing a folder reads this computer's disks, so it is a person's action
 * only, like an import by path. These are the only responses that hold paths:
 * the folders and videos the person chooses from, the folder they chose and
 * where its index is kept (#507). Logs hold ids and counts, never a path.
 */
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { authorize, run, type ApiContext } from "@/lib/video/production/api/handlers";
import { errorResponse, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { PREVIEW } from "../media/jobs";
import { SHOTS, SPEECH, SUBTITLES } from "./analysers";
import { isCollectionId } from "./collection-id";
import { FolderFailure, isVideo, unreadableFolder, type FolderIndex } from "./folder-index";

const STATUS: Record<FolderFailure["code"], number> = {
  invalid_path: 400,
  not_a_folder: 400,
  inside_data_directory: 400,
  folder_too_large: 400,
  no_videos: 400,
  not_found: 404,
  collection_not_found: 404,
  folder_not_indexed: 404,
  folder_unreadable: 403,
  folder_not_writable: 409,
};

/** Runs the handler with a folder's refusal as its stable HTTP form. */
function answering(work: () => Promise<Response>): Promise<Response> {
  return run(async () => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof FolderFailure) return errorResponse(STATUS[error.code], { code: error.code, message: error.message });
      throw error;
    }
  });
}

/** The step the video in hand is at: being read, or the first of its jobs that is not done. */
async function stepOf(ctx: ApiContext, mediaId: string | undefined): Promise<"reading" | "preview" | "transcript" | "shots"> {
  const record = mediaId ? await ctx.media.get(mediaId) : null;
  if (!record) return "reading";
  for (const kind of [PREVIEW, ...ctx.jobs.analysesFor(record)]) {
    const job = await ctx.jobs.read(record.mediaId, kind);
    if (job && (job.state === "succeeded" || job.state === "failed")) continue;
    if (kind.startsWith(`${SHOTS.id}@`)) return "shots";
    return kind.startsWith(`${SPEECH.id}@`) || kind.startsWith(`${SUBTITLES.id}@`) ? "transcript" : "preview";
  }
  return "reading";
}

async function folderView(ctx: ApiContext, folder: FolderIndex) {
  const current = ctx.folders.current(folder);
  const states = folder.files.flatMap((f) => (f.state === "ready" && f.mediaId ? [ctx.scenes.of(f.mediaId).state] : []));
  return {
    id: folder.id,
    collectionId: folder.collectionId,
    path: folder.path,
    indexPath: folder.workDir,
    state: folder.state,
    message: folder.message ?? null,
    total: folder.files.length,
    ready: folder.files.filter((f) => f.state === "ready").length,
    failed: folder.files.filter((f) => f.state === "failed").map((f) => ({ name: path.basename(f.path), message: f.message ?? "" })),
    waiting: folder.files.filter((f) => f.state === "pending" && !f.mediaId).map((f) => path.basename(f.path)),
    // Of its ready videos: how many are summarised, how many still will be, and how many need a look.
    scenes: {
      done: states.filter((s) => s === "summarised").length,
      left: ctx.scenes.enabled ? states.filter((s) => s === "pending" || s === "running").length : 0,
      attention: states.filter((s) => s === "attention").length,
    },
    current: current && { name: path.basename(current.path), step: await stepOf(ctx, current.mediaId) },
  };
}

/** A folder that goes on, whose ready videos may have waited for it, and for its drive, to be summarised. */
async function started(ctx: ApiContext, folder: Promise<FolderIndex>): Promise<FolderIndex> {
  const going = await folder;
  ctx.scenes.wake();
  ctx.understanding.wake();
  return going;
}

export function listFolders(request: Request): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    return okResponse({ folders: await Promise.all((await ctx.folders.list()).map((f) => folderView(ctx, f))) });
  });
}

/** `{ collectionId, path }`: indexes a folder, or goes on with one already added. */
export function addFolder(request: Request): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const { collectionId, path: folder } = selectFields(await readJsonObject(request), ["collectionId", "path"]);
    if (!isCollectionId(collectionId)) return errorResponse(400, { code: "invalid_id", message: "a collection id is lowercase letters, digits and single hyphens, at most 64 characters" });
    return okResponse({ folder: await folderView(ctx, await started(ctx, ctx.folders.add(collectionId, folder))) }, 202);
  });
}

/** `{ action: "pause" | "resume" }`. */
export function controlFolder(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const { action } = selectFields(await readJsonObject(request), ["action"]);
    if (action !== "pause" && action !== "resume") return errorResponse(400, { code: "invalid_field", message: "action must be pause or resume" });
    return okResponse({ folder: await folderView(ctx, action === "pause" ? await ctx.folders.pause(id) : await started(ctx, ctx.folders.resume(id))) });
  });
}

const VOLUMES = "/Volumes";

/** The folders and videos inside `?path=`, or, without it, where to start: the connected drives and the home folder. */
export function browseFolders(request: Request): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    const asked = new URL(request.url).searchParams.get("path");
    if (asked === null) {
      const drives = [];
      for (const name of await readdir(VOLUMES).catch(() => [] as string[])) {
        // The computer's own disk is listed there too, as a link to "/".
        const at = path.join(VOLUMES, name);
        if (!name.startsWith(".") && (await realpath(at).catch(() => "/")) !== "/") drives.push({ name, path: at });
      }
      return okResponse({ path: null, parent: null, folders: [...drives, { name: "Home folder", path: homedir() }], videos: [] });
    }
    if (!path.isAbsolute(asked) || asked.length > 4096 || asked.includes("\0")) throw new FolderFailure("invalid_path", "give the absolute path of a folder on this computer");
    try {
      const here = await realpath(/*turbopackIgnore: true*/ asked);
      if (!(await stat(here)).isDirectory()) throw new FolderFailure("not_a_folder", "that path is not a folder");
      const inside = (await readdir(here, { withFileTypes: true })).filter((e) => !e.name.startsWith("."));
      const order = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
      inside.sort((a, b) => order.compare(a.name, b.name));
      const entry = (e: { name: string }) => ({ name: e.name, path: path.join(/*turbopackIgnore: true*/ here, e.name) });
      const atStart = here === homedir() || path.dirname(here) === VOLUMES || here === "/";
      return okResponse({ path: here, parent: atStart ? null : path.dirname(here), folders: inside.filter((e) => e.isDirectory()).map(entry), videos: inside.filter((e) => e.isFile() && isVideo(e.name)).map(entry) });
    } catch (error) {
      throw unreadableFolder(error);
    }
  });
}
