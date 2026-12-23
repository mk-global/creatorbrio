/**
 * Indexing a folder of videos in place (#505): which videos are found, that
 * originals are only read and everything made from them goes to the working
 * folder beside them, that videos are done one at a time and never twice,
 * and what happens when the drive goes away. The routes are driven through
 * their real modules. Clips are made by FFmpeg, so those tests are skipped
 * where it is missing.
 */
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { folderStatus, rescanRetries } from "@/components/studio/library/FolderProgress";
import { analysed, analyserKey, SHOTS, shotsAnalyser, subtitlesAnalyser } from "@/lib/video/library/analysers";
import { findVideos, FolderIndexer, workFolderFor, type FolderIndex } from "@/lib/video/library/folder-index";
import { CollectionStore } from "@/lib/video/media/collections";
import { MediaJobs, PREVIEW, type Builder, type JobKind } from "@/lib/video/media/jobs";
import { hashFile, MediaRegistry, SourceUnavailable } from "@/lib/video/media/registry";
import { startErrorMessage } from "@/lib/video/studio/studio-messages";
import type { FolderIndexView } from "@/lib/video/studio/types";
import { restartApi } from "./helpers/api-contexts";
import { FFMPEG_MISSING, makeMedia } from "./helpers/media-fixtures";

const quiet = () => undefined;
const RIGHTS = { basis: "open-licence", licence: "CC BY 4.0", credits: ["Synthetic test clip"], use: "publishable" };
const roots: string[] = [];
let clip: string;

beforeAll(async () => {
  if (FFMPEG_MISSING) return;
  const dir = await mkdtemp(path.join(tmpdir(), "cb-folder-clip-"));
  roots.push(dir);
  clip = await makeMedia(dir, "video");
});
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});
afterEach(() => vi.restoreAllMocks());

/** A copy of the clip that is its own media: bytes after the file's end change its hash and nothing FFmpeg reads. */
async function episode(file: string, mark: string): Promise<string> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, Buffer.concat([await readFile(clip), Buffer.from(mark)]));
  return file;
}

async function setup(options: { builder?: Builder; analysers?: JobKind[] } = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "cb-folder-")));
  roots.push(root);
  const dataDir = path.join(root, "data");
  const series = path.join(root, "drive", "Series");
  await mkdir(series, { recursive: true });
  const registry = new MediaRegistry({ dataDir });
  await new CollectionStore(registry).create({ id: "series", title: "Series", rights: RIGHTS });
  const open = () => {
    const jobs = new MediaJobs(registry, { builder: options.builder ?? noPreview, analysers: options.analysers ?? [], log: quiet, backoff: () => 1 });
    return { jobs, indexer: new FolderIndexer(registry, jobs, quiet) };
  };
  return { root, dataDir, series, registry, open, ...open() };
}
const noPreview: Builder = async () => ({ files: [], color: "none" });
const states = (folder: FolderIndex) => folder.files.map((f) => `${f.path} ${f.state}`);

describe("finding videos", () => {
  it("finds supported videos in every subfolder in episode order, and passes over hidden files, links and working folders", async () => {
    const { series } = await setup();
    for (const file of ["Season 10/e1.mkv", "Season 2/e10.MP4", "Season 2/e2.avi", "Season 2/._e2.avi", "Season 2/e2.srt", ".Trashes/old.mkv", "Season 1 - CreatorBrio index/objects/proxy.mp4", "CreatorBrio index/proxy.mp4"]) {
      await mkdir(path.dirname(path.join(series, file)), { recursive: true });
      await writeFile(path.join(series, file), "x");
    }
    await symlink(path.join(series, "Season 2/e2.avi"), path.join(series, "linked.avi"));
    expect((await findVideos(series)).map((f) => f.path)).toEqual(["Season 2/e2.avi", "Season 2/e10.MP4", "Season 10/e1.mkv"]);
  });

  it("puts the working folder beside the source folder, or inside it when it is a whole drive, so it is on the same drive", async () => {
    const { series } = await setup();
    expect(await workFolderFor(series)).toBe(path.join(path.dirname(series), "Series - CreatorBrio index"));
    // `/dev` is mounted on its own on macOS and Linux, as a drive is; only the path is worked out.
    expect(await workFolderFor("/dev")).toBe(path.join("/dev", "CreatorBrio index"));
  });
});

describe("the videos whose summaries wait", () => {
  it("are those of a folder the person paused, not of one that paused by itself, is running or has finished", async () => {
    const s = await setup();
    const dir = path.join(s.registry.root, "folders");
    await mkdir(dir, { recursive: true });
    const seed = async (id: string, state: FolderIndex["state"], message?: string) => {
      const files: FolderIndex["files"] = [
        { path: "e1.mkv", size: 1, mtimeMs: 1, state: "ready", mediaId: `${id}-one` },
        { path: "e2.mkv", size: 1, mtimeMs: 1, state: "pending" },
      ];
      const folder: FolderIndex = { version: 1, id, collectionId: "series", path: `/drive/${id}`, workDir: `/drive/${id} - CreatorBrio index`, state, ...(message ? { message } : {}), updatedAt: "2026-12-23T00:00:00.000Z", files };
      await writeFile(path.join(dir, `${id}.json`), JSON.stringify(folder));
    };
    await seed("by-person", "paused");
    await seed("by-itself", "paused", "the folder cannot be reached");
    await seed("running", "running");
    await seed("finished", "finished");
    expect([...(await s.indexer.pausedMedia())]).toEqual(["by-person-one"]);
  });
});

describe.skipIf(FFMPEG_MISSING)(`indexing a folder${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  it("reads originals where they are, keeps what it makes beside them, and never does a ready video twice", async () => {
    const made: string[] = [];
    const preview: Builder = async (record, original, dir) => {
      made.push(record.originalName);
      expect(original).toContain(`${path.sep}drive${path.sep}Series${path.sep}`);
      await writeFile(path.join(dir, "proxy.mp4"), "preview");
      return { files: ["proxy.mp4"], color: "sdr" };
    };
    const s = await setup({ builder: preview, analysers: [subtitlesAnalyser() as JobKind, shotsAnalyser() as JobKind] });
    const one = await episode(path.join(s.series, "Season 1", "S01E01.mp4"), "one");
    await episode(path.join(s.series, "Season 1", "S01E02.mp4"), "two");
    await episode(path.join(s.series, "Extras", "again.mp4"), "one");
    await writeFile(path.join(s.series, "broken.mkv"), "not a video");
    const before = { ...(await hashFile(one)), mtime: (await stat(one)).mtimeMs, mode: (await stat(one)).mode };

    await s.indexer.add("series", s.series);
    await s.indexer.idle();
    const [folder] = await s.indexer.list();
    expect(folder.state).toBe("finished");
    expect(states(folder)).toEqual(["broken.mkv failed", "Extras/again.mp4 ready", "Season 1/S01E01.mp4 ready", "Season 1/S01E02.mp4 ready"]);
    expect(folder.files[1].mediaId).toBe(folder.files[2].mediaId);
    expect((await new CollectionStore(s.registry).get("series"))!.mediaIds).toHaveLength(2);

    expect({ ...(await hashFile(one)), mtime: (await stat(one)).mtimeMs, mode: (await stat(one)).mode }).toEqual(before);
    expect((await readdir(s.series)).sort()).toEqual(["Extras", "Season 1", "broken.mkv"]);
    const mediaId = folder.files[1].mediaId!;
    const work = path.join(s.root, "drive", "Series - CreatorBrio index");
    expect((await readdir(path.join(work, "objects", mediaId))).sort()).toEqual(["analysis", "proxy.mp4"]);
    expect(await readdir(path.join(work, "objects", mediaId, "analysis"))).toContain(encodeURIComponent(analyserKey(SHOTS)));
    expect(await readdir(path.join(work, "tmp"))).toEqual([]);
    expect((await readdir(s.registry.objectDir(mediaId))).sort()).toEqual(["analysis-jobs", "collection-claim.json", "job.json", "record.json"]);

    // A restarted server, a new episode and Resume: only the new one is read and processed; the broken one is tried again.
    await episode(path.join(s.series, "Season 1", "S01E03.mp4"), "three");
    made.length = 0;
    const read = vi.spyOn(s.registry, "referencePath");
    const again = s.open();
    await again.indexer.resume(folder.id);
    await again.indexer.idle();
    expect(made).toEqual(["S01E03.mp4"]);
    expect(read.mock.calls.map(([file]) => path.basename(String(file)))).toEqual(["broken.mkv", "S01E03.mp4"]);
    expect((await again.indexer.list())[0].files.filter((f) => f.state === "ready")).toHaveLength(4);
  });

  it("does all of one video's work before the next one's, so each can be used as soon as it is ready", async () => {
    const order: string[] = [];
    const analyser: JobKind = {
      key: "test.words@1",
      applies: analysed,
      build: async (record) => void order.push(`words ${record.originalName}`),
      publish: async () => undefined,
      classify: () => ({ failureClass: "permanent", code: "x", message: "x" }),
    };
    const s = await setup({ builder: async (record) => (order.push(`preview ${record.originalName}`), { files: [], color: "none" }), analysers: [analyser] });
    for (const n of [1, 2, 3]) await episode(path.join(s.series, `e${n}.mp4`), `${n}`);
    await s.indexer.add("series", s.series);
    await s.indexer.idle();
    expect(order).toEqual([1, 2, 3].flatMap((n) => [`preview e${n}.mp4`, `words e${n}.mp4`]));
  });

  it("goes on by itself after a restart, and stays paused when the person paused it", async () => {
    const s = await setup();
    for (const n of [1, 2]) await episode(path.join(s.series, `e${n}.mp4`), `${n}`);
    const folder = await s.indexer.add("series", s.series);
    s.indexer.stop();
    await s.indexer.idle();
    expect(folder.files.some((f) => f.state === "pending")).toBe(true);

    const restarted = s.open();
    await restarted.indexer.start();
    await restarted.indexer.idle();
    expect((await restarted.indexer.list())[0]).toMatchObject({ state: "finished", files: [{ state: "ready" }, { state: "ready" }] });

    await episode(path.join(s.series, "e3.mp4"), "3");
    await restarted.indexer.resume(folder.id);
    await restarted.indexer.pause(folder.id);
    await restarted.indexer.idle();
    const later = s.open();
    await later.indexer.start();
    await later.indexer.idle();
    expect((await later.indexer.list())[0].state).toBe("paused");
  });

  it("still names the video in hand after Pause, until it is finished (#507)", async () => {
    let start = () => {};
    const begun = new Promise<void>((r) => {
      start = r;
    });
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const s = await setup({
      builder: async () => {
        start();
        await held;
        return { files: [], color: "none" };
      },
    });
    for (const n of [1, 2]) await episode(path.join(s.series, `e${n}.mp4`), `${n}`);
    const { id } = await s.indexer.add("series", s.series);
    await begun;
    const paused = await s.indexer.pause(id);
    expect(s.indexer.current(paused)?.path).toBe("e1.mp4");
    release();
    await s.indexer.idle();
    const [folder] = await s.indexer.list();
    expect(folder).toMatchObject({ state: "paused", files: [{ state: "ready" }, { state: "pending" }] });
    expect(s.indexer.current(folder)).toBeNull();
  });

  it("pauses when the drive goes away mid-video, failing nothing, and finishes after Resume once it is back", async () => {
    let unplug: (() => Promise<void>) | null = null;
    const s = await setup({
      builder: async () => {
        if (unplug) {
          await unplug();
          throw new Error("the tool could not read the file");
        }
        return { files: [], color: "none" };
      },
    });
    const drive = path.join(s.root, "drive");
    const away = path.join(s.root, "away");
    unplug = () => rename(drive, away);
    await episode(path.join(s.series, "e1.mp4"), "1");
    const { id } = await s.indexer.add("series", s.series);
    await s.indexer.idle();
    const [folder] = await s.indexer.list();
    expect(folder).toMatchObject({ state: "paused", message: expect.stringContaining("connect its drive"), files: [{ state: "pending" }] });
    const record = (await s.registry.get(folder.files[0].mediaId!))!;
    expect((await s.jobs.read(record.mediaId, PREVIEW))?.failure).toMatchObject({ failureClass: "configuration", code: "source_unavailable" });
    // The ledger still knows the video, so a production that uses it opens; reading the original says what to do.
    expect((await s.registry.ledger()).has(record.mediaId)).toBe(true);
    await expect(s.registry.assertOriginal(record)).rejects.toThrow(SourceUnavailable);
    await expect(s.indexer.resume(id)).rejects.toMatchObject({ code: "not_found" });

    unplug = null;
    await rename(away, drive);
    await s.indexer.resume(id);
    await s.indexer.idle();
    expect((await s.indexer.list())[0]).toMatchObject({ state: "finished", files: [{ state: "ready" }] });
  });

  it("passes over a video with a fault of its own, and pauses after three the drive stopped in a row", async () => {
    const full = Object.assign(new Error("full"), { code: "ENOSPC" });
    const bad = new Set(["e1.mp4", "e3.mp4", "e4.mp4", "e5.mp4"]);
    const s = await setup({
      builder: async (record) => {
        if (bad.has(record.originalName)) throw full;
        return { files: [], color: "none" };
      },
    });
    for (const n of [1, 2, 3, 4, 5, 6]) await episode(path.join(s.series, `e${n}.mp4`), `${n}`);
    await s.indexer.add("series", s.series);
    await s.indexer.idle();
    const [folder] = await s.indexer.list();
    expect(states(folder)).toEqual(["e1.mp4 failed", "e2.mp4 ready", "e3.mp4 failed", "e4.mp4 failed", "e5.mp4 pending", "e6.mp4 pending"]);
    expect(folder).toMatchObject({ state: "paused", message: expect.stringContaining("ENOSPC") });
  });

  it("reads a video from its new place when its drive comes back under another name", async () => {
    const s = await setup();
    await episode(path.join(s.series, "e1.mp4"), "1");
    await s.indexer.add("series", s.series);
    await s.indexer.idle();
    const mediaId = (await s.indexer.list())[0].files[0].mediaId!;
    await mkdir(s.registry.filesDir((await s.registry.get(mediaId))!), { recursive: true });
    const renamed = path.join(s.root, "drive 1");
    await rename(path.join(s.root, "drive"), renamed);
    await s.indexer.add("series", path.join(renamed, "Series"));
    await s.indexer.idle();
    expect((await s.registry.get(mediaId))!).toMatchObject({
      source: { path: path.join(renamed, "Series", "e1.mp4"), workDir: path.join(renamed, "Series - CreatorBrio index") },
      collection: { id: "series" },
    });
  });

  it.skipIf(process.getuid?.() === 0)("counts a drive that is there but may not be read as away, so nothing takes its videos for unanalysed", async () => {
    const s = await setup();
    await episode(path.join(s.series, "e1.mp4"), "1");
    const folder = await s.indexer.add("series", s.series);
    await s.indexer.idle();
    const mediaId = folder.files[0].mediaId!;
    expect([...(await s.registry.unreachable([mediaId]))]).toEqual([]);
    await chmod(folder.workDir, 0o000);
    try {
      expect([...(await s.registry.unreachable([mediaId]))]).toEqual([mediaId]);
    } finally {
      await chmod(folder.workDir, 0o755);
    }
  });

  it.skipIf(process.getuid?.() === 0)("pauses, failing nothing, when the folder may no longer be read", async () => {
    let withheld = true;
    const s = await setup({
      builder: async () => {
        if (!withheld) return { files: [], color: "none" };
        await chmod(s.series, 0o000);
        throw new Error("the tool could not read the file");
      },
    });
    for (const n of [1, 2]) await episode(path.join(s.series, `e${n}.mp4`), `${n}`);
    const { id } = await s.indexer.add("series", s.series);
    await s.indexer.idle();
    withheld = false;
    await chmod(s.series, 0o755);
    expect((await s.indexer.list())[0]).toMatchObject({ state: "paused", message: expect.stringContaining("may read it"), files: [{ state: "pending" }, { state: "pending" }] });
    await s.indexer.resume(id);
    await s.indexer.idle();
    expect((await s.indexer.list())[0]).toMatchObject({ state: "finished", files: [{ state: "ready" }, { state: "ready" }] });
  });

  it("refuses a folder without videos, a file, a missing folder, the data folder and an unknown collection", async () => {
    const s = await setup();
    await expect(s.indexer.add("series", s.series)).rejects.toMatchObject({ code: "no_videos" });
    await expect(s.indexer.add("series", await episode(path.join(s.series, "e1.mp4"), "1"))).rejects.toMatchObject({ code: "not_a_folder" });
    await expect(s.indexer.add("series", path.join(s.root, "nowhere"))).rejects.toMatchObject({ code: "not_found" });
    await expect(s.indexer.add("series", "relative")).rejects.toMatchObject({ code: "invalid_path" });
    await expect(s.indexer.add("series", s.registry.root)).rejects.toMatchObject({ code: "inside_data_directory" });
    await expect(s.indexer.add("other", s.series)).rejects.toMatchObject({ code: "collection_not_found" });
    expect(await s.indexer.list()).toEqual([]);
  });
});

describe("the folder routes", () => {
  type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
  const originalCwd = process.cwd();
  let workdir: string;
  let key: string;
  let folders: Record<string, Handler>, one: Record<string, Handler>, browse: Record<string, Handler>;

  beforeAll(async () => {
    workdir = await realpath(await mkdtemp(path.join(tmpdir(), "cb-folder-api-")));
    process.chdir(workdir);
    folders = (await import("@/app/api/video/library/folders/route")) as unknown as Record<string, Handler>;
    one = (await import("@/app/api/video/library/folders/[id]/route")) as unknown as Record<string, Handler>;
    browse = (await import("@/app/api/video/library/browse/route")) as unknown as Record<string, Handler>;
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const ctx = apiContext();
    key = await ctx.authority.humanKey();
    await new CollectionStore(ctx.media).create({ id: "series", title: "Series", rights: RIGHTS });
  });
  afterAll(async () => {
    await restartApi();
    process.chdir(originalCwd);
    await rm(workdir, { recursive: true, force: true });
  });

  const request = (url: string, headers: Record<string, string>, body?: unknown) =>
    new Request(`http://127.0.0.1:3000/api/video/library${url}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { host: "127.0.0.1:3000", ...headers, ...(body === undefined ? {} : { origin: "http://127.0.0.1:3000", "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const person = () => ({ "x-creatorbrio-human-key": key });
  const id = { params: Promise.resolve({ id: "0000000000000000" }) };

  it("answers only a person: no credential and an agent's token are refused everywhere", async () => {
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const token = apiContext().authority.mintRunToken("prod-1", "run-1");
    for (const [headers, statuses] of [[{}, [401]], [{ authorization: `Bearer ${token}` }, [401, 403]]] as Array<[Record<string, string>, number[]]>) {
      expect(statuses).toContain((await folders.GET(request("/folders", headers))).status);
      expect(statuses).toContain((await folders.POST(request("/folders", headers, { collectionId: "series", path: workdir }))).status);
      expect(statuses).toContain((await one.POST(request("/folders/0000000000000000", headers, { action: "pause" }), id)).status);
      expect(statuses).toContain((await browse.GET(request("/browse", headers))).status);
    }
  });

  it("lists the folders and videos inside one, without other files or anything hidden, and the way back up", async () => {
    await mkdir(path.join(workdir, "shows", "Season 10"), { recursive: true });
    await mkdir(path.join(workdir, "shows", "Season 2"), { recursive: true });
    await mkdir(path.join(workdir, "shows", ".hidden"), { recursive: true });
    const at = path.join(workdir, "shows");
    for (const name of ["note.txt", "E10.mkv", "E2.MP4", "._E2.MP4"]) await writeFile(path.join(at, name), "x");
    const res = await browse.GET(request(`/browse?path=${encodeURIComponent(at)}`, person()));
    expect(await res.json()).toEqual({ path: at, parent: workdir, folders: ["Season 2", "Season 10"].map((name) => ({ name, path: path.join(at, name) })), videos: ["E2.MP4", "E10.mkv"].map((name) => ({ name, path: path.join(at, name) })) });
    // The tests below index this folder, which must hold no video yet.
    for (const name of ["E10.mkv", "E2.MP4", "._E2.MP4"]) await rm(path.join(at, name));
    expect(((await (await browse.GET(request("/browse", person()))).json()) as { folders: Array<{ name: string }> }).folders.at(-1)?.name).toBe("Home folder");
    expect((await browse.GET(request(`/browse?path=${encodeURIComponent(path.join(at, "nope"))}`, person()))).status).toBe(404);
  });

  it("refuses with stable codes what cannot be indexed or controlled", async () => {
    const empty = await folders.POST(request("/folders", person(), { collectionId: "series", path: path.join(workdir, "shows") }));
    expect([empty.status, ((await empty.json()) as { error: { code: string } }).error.code]).toEqual([400, "no_videos"]);
    const unknown = await one.POST(request("/folders/0000000000000000", person(), { action: "resume" }), id);
    expect([unknown.status, ((await unknown.json()) as { error: { code: string } }).error.code]).toEqual([404, "folder_not_indexed"]);
    expect((await one.POST(request("/folders/0000000000000000", person(), { action: "delete" }), id)).status).toBe(400);
  });

  it.skipIf(FFMPEG_MISSING)("starts a folder and reports its progress", async () => {
    await writeFile(path.join(workdir, "shows", "broken.mkv"), "not a video");
    const res = await folders.POST(request("/folders", person(), { collectionId: "series", path: path.join(workdir, "shows") }));
    expect(res.status).toBe(202);
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    await apiContext().folders.idle();
    const { folders: list } = (await (await folders.GET(request("/folders", person()))).json()) as { folders: FolderIndexView[] };
    expect(list).toEqual([{ id: expect.any(String), collectionId: "series", path: path.join(workdir, "shows"), indexPath: path.join(workdir, "shows - CreatorBrio index"), state: "finished", message: null, total: 1, ready: 0, failed: [{ name: "broken.mkv", message: expect.any(String) }], waiting: [], scenes: { done: 0, left: 0, attention: 0 }, current: null }]);
  });

  it.skipIf(FFMPEG_MISSING)("names the videos a folder has still to bring in, and says which media are read where they are (#507)", async () => {
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const ctx = apiContext();
    ctx.folders.stop();
    const at = path.join(workdir, "more");
    const [, second] = [await episode(path.join(at, "e1.mp4"), "1"), await episode(path.join(at, "e2.mp4"), "2")];
    const res = await folders.POST(request("/folders", person(), { collectionId: "series", path: at }));
    expect(((await res.json()) as { folder: FolderIndexView }).folder).toMatchObject({ state: "running", total: 2, ready: 0, waiting: ["e1.mp4", "e2.mp4"], current: null });

    const own = (await ctx.media.importPath(second)).record.mediaId;
    const inPlace = (await ctx.media.referencePath(path.join(at, "e1.mp4"), path.join(workdir, "more - CreatorBrio index"))).record.mediaId;
    const media = (await import("@/app/api/video/media/route")) as unknown as Record<string, Handler>;
    const { media: views } = (await (await media.GET(new Request("http://127.0.0.1:3000/api/video/media", { headers: { host: "127.0.0.1:3000", ...person() } }))).json()) as { media: Array<{ mediaId: string; inPlace: boolean }> };
    expect(Object.fromEntries(views.map((m) => [m.mediaId, m.inPlace]))).toMatchObject({ [own]: false, [inPlace]: true });
    expect(JSON.stringify(views)).not.toContain(workdir);
  });
});

describe("the folder's status line", () => {
  const view = (over: Partial<FolderIndexView>): FolderIndexView => ({ id: "f", collectionId: "c", path: "/Volumes/D/Series", indexPath: "/Volumes/D/Series - CreatorBrio index", state: "running", message: null, total: 3, ready: 1, failed: [], waiting: [], scenes: { done: 0, left: 0, attention: 0 }, current: null, ...over });
  it("names the video in hand and its step, and why indexing paused", () => {
    expect(folderStatus(view({ current: { name: "Show (2004) - S01E02 - Second (1080p).mkv", step: "transcript" } }))).toBe("S01E02 Second: writing the transcript");
    expect(folderStatus(view({ state: "paused", message: "connect its drive" }))).toBe("Paused: connect its drive.");
    expect(folderStatus(view({ state: "paused", current: { name: "Show - S01E02 - Second.mkv", step: "shots" } }))).toBe("Paused. S01E02 Second is finished first.");
    expect(folderStatus(view({ state: "paused" }))).toBe("Paused.");
    // A failure the folder does not know of, as a later analysis that failed, is tried again on the video itself.
    const finished = view({ state: "finished", failed: [{ name: "a.mkv", message: "damaged" }] });
    expect([rescanRetries("a.mkv", [finished]), rescanRetries("b.mkv", [finished]), rescanRetries("b.mkv", [view({ state: "paused" })])]).toEqual([true, false, true]);
    expect(folderStatus(view({ state: "finished" }))).toBe("Every video is ready.");
  });
});

describe("starting a video from footage that is away", () => {
  it("is said as the drive, not as a transcript that is missing", () => {
    expect(startErrorMessage({ code: "source_unavailable", message: "x", details: {} }, 1)).toMatch(/Connect the drive/);
  });
});
