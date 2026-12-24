/**
 * What the library understands, over HTTP (#534): a collection's progress,
 * pausing, a video's moments with what is said in them, and their pictures, for a person only. Nothing
 * is watched here: the suite turns that off, and the understanding is written
 * as a run leaves it.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { analyserKey, SHOTS, SUBTITLES } from "@/lib/video/library/analysers";
import { METHOD_VERSION, UNDERSTANDING_EFFORT, UNDERSTANDING_MODEL, understandingIdentity } from "@/lib/video/library/understanding/store";
import { restartApi } from "./helpers/api-contexts";
import { analysedFilm, filmCollection, objectDir, sceneMediaId, SHOTS_A } from "./helpers/scene-fixtures";

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Module = Record<string, Handler>;
const FILM = sceneMediaId(1);
const OTHER = sceneMediaId(2);
let workdir: string;
let dataDir: string;
let originalCwd: string;
let humanKey: string;
let progress: Module;
let media: Module;
let pictures: Module;

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-understanding-api-")));
  dataDir = path.join(workdir, "data");
  process.chdir(workdir);
  progress = (await import("@/app/api/video/library/collections/[id]/understanding/route")) as unknown as Module;
  media = (await import("@/app/api/video/library/media/[id]/understanding/route")) as unknown as Module;
  pictures = (await import("@/app/api/video/library/media/[id]/pictures/[name]/route")) as unknown as Module;
  const { apiContext } = await import("@/lib/video/production/api/handlers");
  humanKey = await apiContext().authority.humanKey();
});
afterAll(async () => {
  await restartApi();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});

/** The second line of the film's dialogue, whose ids an earlier transcript used for others. */
const SAID = [{ wordIds: ["w000005", "w000006"], startUs: 5_000_000, endUs: 6_500_000, by: "Thom", to: "Celia", sure: true }];
const moment = (id: string, first: number, last: number) => ({ id, startUs: SHOTS_A[first].startUs, endUs: SHOTS_A[last].endUs, firstShotId: SHOTS_A[first].id, lastShotId: SHOTS_A[last].id, newScene: true, place: "a bridge", seen: "They look at the water.", people: [], kinds: ["silence"], told: "now", reading: "", feeling: "", said: first === 0 ? SAID : [], pictures: [{ atUs: SHOTS_A[first].startUs, shows: "water", use: [], means: "" }], printed: [], worth: 3 });
const STORY = { synopsis: "Two people part.", people: [], threads: [], links: [], relationships: [], themes: [], statements: [] };

beforeEach(async () => {
  await restartApi();
  await rm(path.join(dataDir, "video-media"), { recursive: true, force: true });
  for (const id of [FILM, OTHER]) await analysedFilm(dataDir, id, SHOTS_A);
  await filmCollection(dataDir, [FILM, OTHER]);
  await understanding(SUBTITLES);
});

/** The film's understanding, as a run leaves one made from this transcript. */
async function understanding(transcript: typeof SUBTITLES): Promise<void> {
  const inputs = { transcript, shots: SHOTS };
  const dir = path.join(objectDir(dataDir, FILM), "analysis", encodeURIComponent(analyserKey(understandingIdentity(inputs))));
  await mkdir(path.join(dir, "pictures"), { recursive: true });
  await writeFile(path.join(dir, "understanding.json"), JSON.stringify({ method: METHOD_VERSION, model: UNDERSTANDING_MODEL, effort: UNDERSTANDING_EFFORT, inputs, writtenAt: "2026-12-24T00:00:00.000Z", costUsd: 1, told: [], shots: SHOTS_A, moments: [moment("m0001", 0, 1), moment("m0002", 2, 3)], story: STORY }));
  for (const name of ["m0001-1", "p1", "p12"]) await writeFile(path.join(dir, "pictures", `${name}.jpg`), "a picture");
}

function call(handler: Handler, params: Record<string, string>, { body, headers = { "x-creatorbrio-human-key": humanKey } }: { body?: unknown; headers?: Record<string, string> } = {}) {
  const request = new Request("http://127.0.0.1:3000/api/video/library", { method: body === undefined ? "GET" : "POST", headers: { host: "127.0.0.1:3000", "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return handler(request, { params: Promise.resolve(params) });
}

describe("understanding over HTTP", () => {
  it("says which videos that need attention are still tried by themselves", async () => {
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    vi.spyOn(apiContext().understanding, "of").mockReturnValue({ state: "attention", message: "why", retrying: true });
    const res = await call(progress.GET, { id: "film" });
    expect((await res.json()).media[0]).toEqual({ mediaId: FILM, state: "attention", moments: null, watched: null, message: "why", retrying: true });
  });

  it("says how far a collection is, and that nothing is watched where it is off", async () => {
    await call(progress.GET, { id: "film" });
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    await apiContext().understanding.idle();
    const res = await call(progress.GET, { id: "film" });
    expect([res.status, await res.json()]).toEqual([
      200,
      {
        collectionId: "film", enabled: false, ready: true, paused: false, trouble: null, spentUsd: 0,
        media: [
          { mediaId: FILM, state: "understood", moments: 2, watched: null, message: null },
          { mediaId: OTHER, state: "pending", moments: null, watched: null, message: null },
        ],
      },
    ]);
  });

  it("pauses and resumes, and refuses another action", async () => {
    const paused = async () => (await (await call(progress.GET, { id: "film" })).json()).paused;
    expect((await call(progress.POST, { id: "film" }, { body: { action: "pause" } })).status).toBe(202);
    expect(await paused()).toBe(true);
    expect((await call(progress.POST, { id: "film" }, { body: { action: "resume" } })).status).toBe(202);
    expect(await paused()).toBe(false);
    expect((await call(progress.POST, { id: "film" }, { body: { action: "retry" } })).status).toBe(202);
    expect((await call(progress.POST, { id: "film" }, { body: { action: "delete" } })).status).toBe(400);
  });

  it("gives a video's moments with the words said in them, and its pictures", async () => {
    const got = await (await call(media.GET, { id: FILM })).json();
    expect([got.moments.map((m: { id: string }) => m.id), got.story.synopsis]).toEqual([["m0001", "m0002"], "Two people part."]);
    expect(got.moments[0].said).toEqual([{ startUs: 5_000_000, by: "Thom", to: "Celia", sure: true, words: "Look Celia," }]);
    const picture = await call(pictures.GET, { id: FILM, name: "m0001-1" });
    expect([picture.status, picture.headers.get("content-type"), picture.headers.get("cache-control"), await picture.text()]).toEqual([200, "image/jpeg", "no-store", "a picture"]);
    for (const name of ["p1", "p12"]) expect((await call(pictures.GET, { id: FILM, name })).status).toBe(200);
    // A page's own image asks without the Studio header.
    expect((await call(pictures.GET, { id: FILM, name: "m0001-1" }, { headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" } })).status).toBe(200);
    expect((await call(pictures.GET, { id: FILM, name: "m0002-1" })).status).toBe(404);
  });

  it("reads the words by when they were heard once the transcript is another, whose ids are other words", async () => {
    await rm(path.join(objectDir(dataDir, FILM), "analysis", encodeURIComponent(analyserKey(understandingIdentity({ transcript: SUBTITLES, shots: SHOTS })))), { recursive: true });
    await understanding({ ...SUBTITLES, version: "0" });
    const got = await (await call(media.GET, { id: FILM })).json();
    expect(got.moments[0].said[0].words).toBe("Look Celia, we have to go.");
  });

  it("answers for what is not there or not understood, and never leaves the media's folder", async () => {
    const status = async (handler: Handler, params: Record<string, string>) => (await call(handler, params)).status;
    expect(await status(progress.GET, { id: "nothing" })).toBe(404);
    expect(await status(progress.GET, { id: "../film" })).toBe(400);
    expect(await status(media.GET, { id: OTHER })).toBe(409);
    expect(await status(media.GET, { id: "0".repeat(64) })).toBe(404);
    expect(await status(media.GET, { id: "x" })).toBe(400);
    for (const name of ["../understanding", "m0001", "m0001-7", "m0001-1.jpg", "p", "p100"]) expect(await status(pictures.GET, { id: FILM, name })).toBe(400);
  });

  it("is refused to an agent's run, on every operation, reads included", async () => {
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const headers = { authorization: `Bearer ${apiContext().authority.mintRunToken("prod-footage", "run-x")}` };
    for (const [handler, params] of [[progress.GET, { id: "film" }], [media.GET, { id: FILM }], [pictures.GET, { id: FILM, name: "m0001-1" }]] as const) {
      expect((await call(handler, params, { headers })).status).toBe(403);
    }
    for (const action of ["pause", "resume", "retry"]) expect((await call(progress.POST, { id: "film" }, { headers, body: { action } })).status).toBe(403);
    expect(await apiContext().understanding.paused()).toBe(false);
  });

  it("is refused to a malformed credential, another site and a caller with no authority", async () => {
    for (const headers of [{ authorization: "Bearer not-a-person" }, { "sec-fetch-site": "cross-site", "sec-fetch-dest": "image" }, {}] as Record<string, string>[]) {
      for (const [handler, params] of [[progress.GET, { id: "film" }], [media.GET, { id: FILM }], [pictures.GET, { id: FILM, name: "m0001-1" }]] as const) {
        expect((await call(handler, params, { headers })).status, JSON.stringify(headers)).toBeGreaterThanOrEqual(401);
      }
      expect((await call(progress.POST, { id: "film" }, { headers, body: { action: "pause" } })).status).toBeGreaterThanOrEqual(401);
    }
  });
});
