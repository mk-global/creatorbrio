/**
 * `/api/video/motion/references`: the videos animations are learned from
 * (#529). A person's only, as the library is.
 *
 * | Operation                                         | Route                          |
 * |---------------------------------------------------|--------------------------------|
 * | the ones studied, a new one by its path or public address | `GET`, `POST references`       |
 * | read, correct a description, forget               | `GET`, `PUT`, `DELETE references/[id]` |
 * | play it; see a stretch as pictures                | `GET references/[id]/video`, `GET references/[id]/pictures` |
 *
 * Studying, searching and making are requests like any other (`POST jobs`).
 * The video is read where it lies. The page is told its name; its path is
 * never sent back, and neither is logged or sent to Claude.
 */
import { getBrandById } from "@/lib/brand";
import { authorize } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { serveFile } from "@/lib/video/production/api/media-handlers";
import { BeingSearched, motionJobs, NotStudied, type JobRequest } from "./jobs";
import { inspectReference, sameFile, stretchPicture, type ReferenceFile } from "./reference";
import { addAnimations, animationOf, changeAnimation, changeReference, createReference, deleteReference, getReference, listReferences, newAnimation, ReferenceConflict, referenceView, webReference } from "./reference-store";
import { AREAS, DEFAULT_FINDS, REFERENCE_LIMITS, type Area } from "./reference-types";
import { watchConfigured, WatchFailure } from "./gemini";
import { getResearch } from "./research-store";
import { answering, refuse, words } from "./requests";
import { changeTechnique, TechniqueNotFound } from "./technique-store";
import { publicVideo, WebVideoFailure, youtubeVideo } from "./youtube";

export function listStudied(request: Request): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    return okResponse({ references: await listReferences() });
  });
}

/**
 * `{ path }`: a video on this computer, or `{ address }`: a public YouTube
 * video (#530), with `atUs` in the answer when the address names a moment. The
 * same one chosen again is the one there is.
 */
export function addReference(request: Request): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const { path, address } = selectFields(await readJsonObject(request), [], ["path", "address"]);
    if ((path === undefined) === (address === undefined)) throw refuse("name a video by its path or by its address");
    if (address !== undefined) return addPublic(words(address, "the address", 2_000), request.signal);
    const file = await inspectReference(ctx.media, path);
    for (const { id } of await listReferences()) {
      const known = await getReference(id).catch(() => null);
      if (known?.file && known.file.path === file.path && known.file.sizeBytes === file.sizeBytes && known.file.modifiedMs === file.modifiedMs) return okResponse({ reference: referenceView(known) });
    }
    return okResponse({ reference: referenceView(await createReference({ file })) }, 201);
  });
}

async function addPublic(address: string, signal: AbortSignal): Promise<Response> {
  const named = youtubeVideo(address);
  if (!named) throw new WebVideoFailure("not_an_address", "This is not the address of a YouTube video. Copy it from the address bar or from Share.");
  const known = await webReference(named.videoId);
  const reference = known ? await getReference(known) : await createReference({ web: await publicVideo(named.videoId, signal) });
  return okResponse({ reference: referenceView(reference), atUs: named.atUs }, known ? 200 : 201);
}

/** The file of a video on this computer; one on the web has none here. */
async function fileOf(id: string): Promise<ReferenceFile> {
  const { file } = await getReference(id);
  if (!file) throw new HttpFailure(errorResponse(409, { code: "not_on_this_computer", message: "This video is on the web and is played there." }));
  return file;
}

export function readReference(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    return okResponse({ reference: referenceView(await getReference(id)) });
  });
}

/** `{ animationId, revision, summary, steps }`: the person's own words for an animation. Everything else about it is the server's. */
export function correctReference(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    const f = selectFields(await readJsonObject(request), ["animationId", "revision", "summary", "steps"]);
    if (typeof f.animationId !== "string" || typeof f.revision !== "number") throw refuse("name the animation and the revision the correction was made on");
    const summary = words(f.summary, "the description", REFERENCE_LIMITS.summary);
    if (!Array.isArray(f.steps) || f.steps.length < 1 || f.steps.length > REFERENCE_LIMITS.steps) throw refuse(`give 1 to ${REFERENCE_LIMITS.steps} lines`);
    const steps = f.steps.map((step) => words(step, "a line", REFERENCE_LIMITS.step));
    const { techniqueId } = await changeAnimation(id, f.animationId, (animation) => {
      if (!animation.technique) throw new NotStudied();
      if (animation.revision !== f.revision) throw new ReferenceConflict();
      const before = animation.technique;
      const read = [before.summary, ...before.steps].filter((line) => !before.corrected?.includes(line));
      animation.technique = { ...before, summary, steps, corrected: [summary, ...steps].filter((line) => !read.includes(line)) };
      animation.revision += 1;
    });
    // The library describes it in the same words, as long as it keeps it.
    if (techniqueId) await changeTechnique(techniqueId, (t) => void Object.assign(t, { summary, steps })).catch((error: unknown) => {
      if (!(error instanceof TechniqueNotFound)) throw error;
    });
    return okResponse({ reference: referenceView(await getReference(id)) });
  });
}

/** Forgets a video and what was read from it. The file and the graphics made from it stay. */
export function forgetReference(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    if ((await motionJobs().searching(id)) || (await researched(id))) throw new HttpFailure(errorResponse(409, { code: "being_studied", message: "This video is being looked through. Stop that first." }));
    await deleteReference(id);
    return okResponse({ deleted: true });
  });
}

/** Whether a research that is being worked on needs this video. */
async function researched(id: string): Promise<boolean> {
  for (const { researchId, status } of await motionJobs().list()) {
    if (status === "running" && researchId && (await getResearch(researchId).catch(() => null))?.videos?.some((v) => v.referenceId === id)) return true;
  }
  return false;
}

/** The video itself, for the page's own `<video>`. */
export function playReference(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true, mediaRead: true });
    const file = await fileOf(id);
    await sameFile(file);
    return serveFile(request, file.path, file.sizeBytes, /\.webm$/i.test(file.path) ? "video/webm" : "video/mp4");
  });
}

/** `?startUs=&endUs=`: a stretch as pictures, for a video the browser cannot play. Nothing is kept. */
export function showStretch(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true, mediaRead: true });
    const file = await fileOf(id);
    const query = new URL(request.url).searchParams;
    const at = (name: string) => (/^\d{1,15}$/.test(query.get(name) ?? "") ? Number(query.get(name)) : undefined);
    const picture = await stretchPicture(file, stretchOf(at("startUs"), at("endUs"), file.durationUs), request.signal).catch((error: unknown) => {
      // The page went on to another stretch, or away: nobody is waiting, and nothing went wrong.
      if (request.signal.aborted) throw new HttpFailure(errorResponse(499, { code: "cancelled", message: "The pictures were not needed any more." }));
      throw error;
    });
    return new Response(new Uint8Array(picture), { headers: { "content-type": "image/jpeg", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" } });
  });
}

function stretchOf(startUs: unknown, endUs: unknown, durationUs: number): { startUs: number; endUs: number } {
  const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
  if (!whole(startUs) || !whole(endUs)) throw refuse("startUs and endUs are whole microseconds");
  const end = Math.min(endUs, durationUs);
  if (end - startUs < REFERENCE_LIMITS.shortestUs) throw refuse("Choose at least a third of a second, inside the video.");
  if (end - startUs > REFERENCE_LIMITS.stretchUs) throw refuse(`Choose at most ${REFERENCE_LIMITS.stretchUs / 1e6} seconds: one animation is looked at closely.`);
  return { startUs, endUs: end };
}

/** Refuses work on an animation a research is studying or making just now: it would be paid for twice. */
async function notUnderWay(animationId: string): Promise<void> {
  if ((await motionJobs().list()).some((j) => j.status === "running" && j.kind === "research" && j.reference?.animationId === animationId)) throw new HttpFailure(errorResponse(409, { code: "being_researched", message: "Your research is working on this one now. Wait until it is done." }));
}

/**
 * What a request about a reference asks (`POST jobs`):
 * - `study`: `{ referenceId, startUs, endUs }` for a stretch, or `{ referenceId, animationId }` to read one again, for what was asked the first time unless other words are given;
 * - `search`: `{ referenceId, count?, areas? }` (#608), a number or `"all"`, of some kinds of technique or of every kind, its `instruction` being what to look for; `{ referenceId, animationIds }` makes up to eight that were found in it, and `{ referenceId, resume: true }` goes on with one that stopped;
 * - `create`: `{ referenceId, animationId }`, made from its description as it stands now.
 *
 * Nothing is written here: `prepare` does that once the request has its place.
 */
export async function referenceRequest(kind: JobRequest["kind"], f: Record<string, unknown>, instruction: string, brandId: string | null): Promise<{ request: Pick<JobRequest, "instruction" | "brandId" | "all"> & { reference: NonNullable<JobRequest["reference"]> }; prepare?: () => Promise<unknown> }> {
  if (typeof f.referenceId !== "string") throw refuse("referenceId must be text");
  const id = f.referenceId;
  const reference = await getReference(id);
  if (kind === "create") {
    if (typeof f.animationId !== "string") throw refuse("name the animation to learn from");
    if (!animationOf(reference, f.animationId).technique) throw new NotStudied();
    await notUnderWay(f.animationId);
    return { request: { reference: { id, animationId: f.animationId }, instruction, brandId } };
  }
  if (reference.file) await sameFile(reference.file);
  else if (!watchConfigured()) throw new WatchFailure("watch_not_set_up");
  // How long a video on the web is, only Gemini said: that is no reason to refuse a moment the person saw.
  const durationUs = reference.file?.durationUs ?? 24 * 3600e6;
  if (kind === "study") {
    if (typeof f.animationId === "string") {
      const { ask = "" } = animationOf(reference, f.animationId);
      await notUnderWay(f.animationId);
      return { request: { reference: { id, animationId: f.animationId }, instruction: instruction || ask, brandId } };
    }
    const added = newAnimation(stretchOf(f.startUs, f.endUs, durationUs), null, instruction);
    return { request: { reference: { id, animationId: added.id }, instruction, brandId }, prepare: () => changeReference(id, (r) => addAnimations(r, [added])) };
  }
  if (await motionJobs().searching(id)) throw new BeingSearched();
  if (f.resume === true) {
    if (!reference.search) throw refuse("there is nothing to go on with");
    // For the brand it was begun for, whoever asks to go on; one that is gone leaves them for every brand.
    const { ask, brandId: begunFor, count } = reference.search;
    return { request: { reference: { id, animationId: null }, instruction: ask, brandId: begunFor && (await getBrandById(begunFor)) ? begunFor : null, ...(count === null ? { all: true as const } : {}) } };
  }
  if (f.animationIds !== undefined) {
    const ids = f.animationIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > REFERENCE_LIMITS.finds || new Set(ids).size !== ids.length || !ids.every((a) => reference.animations.some((x) => x.id === a && x.found))) throw refuse("animationIds are those of techniques found in this video");
    return {
      request: { reference: { id, animationId: null }, instruction, brandId, all: true },
      prepare: () =>
        changeReference(id, (r) => {
          r.search = { count: null, ask: "", brandId, looked: true, found: ids as string[] };
          // Named by the person: what stood in its way before does not any more.
          for (const a of r.animations) {
            if (!ids.includes(a.id) || a.graphicId || a.techniqueId) continue;
            a.problem = null;
            if (a.covered) a.anyway = true;
            delete a.covered;
          }
        }),
    };
  }
  const count = f.count ?? DEFAULT_FINDS;
  const all = count === "all";
  if (!all && (!Number.isInteger(count) || (count as number) < 1 || (count as number) > REFERENCE_LIMITS.finds)) throw refuse(`count is 1 to ${REFERENCE_LIMITS.finds}, or "all"`);
  if (f.areas !== undefined && !(Array.isArray(f.areas) && f.areas.length > 0 && f.areas.every((a) => AREAS.includes(a as Area)))) throw refuse(`areas is a list of ${AREAS.join(", ")}`);
  const areas = f.areas === undefined ? null : AREAS.filter((a) => (f.areas as unknown[]).includes(a));
  return {
    request: { reference: { id, animationId: null }, instruction, brandId, ...(all ? { all } : {}) },
    prepare: () =>
      changeReference(id, (r) => {
        r.search = { count: all ? null : (count as number), ask: instruction, ...(areas ? { areas } : {}), brandId, looked: false };
      }),
  };
}
