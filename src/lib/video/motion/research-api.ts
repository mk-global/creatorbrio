/**
 * `/api/video/motion/research`: researching a subject for motion graphics
 * (#530). A person's only, as the library is.
 *
 * | Operation                                          | Route                   |
 * |----------------------------------------------------|-------------------------|
 * | the subjects researched                            | `GET research`          |
 * | read one, decide about a graphic of it, forget it  | `GET`, `POST`, `DELETE research/[id]` |
 *
 * Beginning one and going on with it are requests like any other (`POST jobs`,
 * kind `research`).
 */
import { getBrandById } from "@/lib/brand";
import { authorize } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { watchConfigured, WatchFailure } from "./gemini";
import { motionJobs, type JobRequest } from "./jobs";
import { answering, refuse, words } from "./requests";
import { changeResearch, createResearch, deleteResearch, getResearch, listResearch, newResearchId, researchView } from "./research-store";
import { DEFAULT_RESEARCH_GRAPHICS, RESEARCH_LIMITS, unfinished } from "./research-types";
import { deleteGraphic, GraphicNotFound } from "./store";

export function listResearched(request: Request): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    return okResponse({ research: await listResearch() });
  });
}

export function readResearch(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    return okResponse({ research: researchView(await getResearch(id)) });
  });
}

/** `{ animationId, verdict: "kept" | "discarded" }`: keeps a graphic, or takes it out of the library. Videos that use it keep their own copy. */
export function decideResearch(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    const { animationId, verdict } = selectFields(await readJsonObject(request), ["animationId", "verdict"]);
    if (verdict !== "kept" && verdict !== "discarded") throw refuse("verdict must be kept or discarded");
    const pick = (await getResearch(id)).picks?.find((p) => p.animationId === animationId);
    if (!pick?.graphicId) throw refuse("name a graphic this research made");
    if (pick.verdict === "discarded") throw new HttpFailure(errorResponse(409, { code: "already_discarded", message: "This graphic was discarded already." }));
    // A kept graphic is one of the person's own, perhaps changed since: it is deleted where that is asked about.
    if (verdict === "discarded" && pick.verdict === "kept") throw new HttpFailure(errorResponse(409, { code: "already_kept", message: "You kept this graphic. To delete it, open it." }));
    if (verdict === "discarded") {
      await deleteGraphic(pick.graphicId).catch((error: unknown) => {
        if (!(error instanceof GraphicNotFound)) throw error;
      });
    }
    return okResponse({ research: researchView(await changeResearch(id, (r) => void (r.picks!.find((p) => p.animationId === animationId)!.verdict = verdict))) });
  });
}

/** Forgets what was researched. Its graphics and the videos studied for it stay. */
export function forgetResearch(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    if (await motionJobs().searching(id)) throw new HttpFailure(errorResponse(409, { code: "being_researched", message: "This is being worked on. Stop it first." }));
    await deleteResearch(id);
    return okResponse({ deleted: true });
  });
}

/** What a request to research asks: a subject with how many graphics to make, or `{ researchId, resume: true }` to go on with one that stopped. */
export async function researchRequest(f: Record<string, unknown>, brandId: string | null): Promise<{ request: Pick<JobRequest, "instruction" | "brandId"> & { researchId: string }; prepare?: () => Promise<unknown> }> {
  if (!watchConfigured()) throw new WatchFailure("watch_not_set_up");
  if (f.resume === true) {
    if (typeof f.researchId !== "string") throw refuse("name the research to go on with");
    const research = await getResearch(f.researchId);
    if (await motionJobs().searching(research.id)) throw new HttpFailure(errorResponse(409, { code: "being_researched", message: "This is being worked on already." }));
    if (!unfinished(research)) throw refuse("there is nothing to go on with");
    // For the brand it was begun for; one that is gone leaves them for every brand.
    return { request: { researchId: research.id, instruction: research.subject, brandId: research.brandId && (await getBrandById(research.brandId)) ? research.brandId : null } };
  }
  const subject = words(f.instruction, "the subject", RESEARCH_LIMITS.subject);
  const count = f.count ?? DEFAULT_RESEARCH_GRAPHICS;
  if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > RESEARCH_LIMITS.graphics) throw refuse(`count is 1 to ${RESEARCH_LIMITS.graphics}`);
  const researchId = newResearchId();
  return { request: { researchId, instruction: subject, brandId }, prepare: () => createResearch(researchId, { subject, brandId, count: count as number }) };
}
