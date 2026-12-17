/**
 * `/api/video/library/media/:id`: a media's source library analyses over HTTP
 * (#422, B2 of #398).
 *
 * | Operation                                   | Human | Agent |
 * |---------------------------------------------|-------|-------|
 * | read a media's analysis jobs                 | yes   | no    |
 * | retry a failed analysis job                  | yes   | no    |
 *
 * Authority, body parsing and errors are the Production API's, as for media.
 * A job is shown by its state, attempts, failure code and message, and the
 * counts it recorded; never the analysis itself, a path or an owner.
 */
import type { MediaJob } from "@/lib/video/media/jobs";
import { authorize, run } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";

import type { AnalysisSummary } from "./analysers";

const MEDIA_ID = /^[0-9a-f]{64}$/;
/** An analyser key as the runner names it: `<id>@<version>`. */
const ANALYSER_KEY = /^[a-z0-9]+(?:[.-][a-z0-9]+)*@[A-Za-z0-9.-]{1,32}$/;

function mediaId(raw: string): string {
  if (!MEDIA_ID.test(raw)) throw new HttpFailure(errorResponse(400, { code: "invalid_id", message: "media ids are SHA-256 digests in lowercase hex" }));
  return raw;
}

const mediaNotFound = () => new HttpFailure(errorResponse(404, { code: "media_not_found", message: "no media with this id" }));
const analysisNotFound = () => new HttpFailure(errorResponse(404, { code: "analysis_not_found", message: "this media has no analysis by that analyser" }));

/** What a client sees of an analysis job; a job not written yet is queued. */
function analysisView(analyser: string, job: MediaJob<unknown> | null) {
  if (!job) return { analyser, state: "queued" as const, attempts: 0 };
  const summary = job.state === "succeeded" ? (job.output as AnalysisSummary | undefined) : undefined;
  return {
    analyser,
    state: job.state,
    attempts: job.attempts,
    updatedAt: job.updatedAt,
    ...(job.failure ? { failure: { failureClass: job.failure.failureClass, code: job.failure.code, message: job.failure.message } } : {}),
    ...(summary ? { counts: counts(summary) } : {}),
  };
}

/** The counts a job recorded, and only those. */
function counts(summary: AnalysisSummary) {
  const out: { words?: number; sentences?: number; shots?: number; none?: string } = {};
  if (Number.isInteger(summary.words)) out.words = summary.words;
  if (Number.isInteger(summary.sentences)) out.sentences = summary.sentences;
  if (Number.isInteger(summary.shots)) out.shots = summary.shots;
  if (typeof summary.none === "string") out.none = summary.none;
  return out;
}

/** A media's analysis jobs, one per analyser version that applies to it; none for media that has nothing to analyse. */
export function getAnalyses(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const record = await ctx.media.get(mediaId(rawId));
    if (!record) throw mediaNotFound();
    const analyses = await Promise.all(ctx.jobs.analysesFor(record).map(async (key) => analysisView(key, await ctx.jobs.read(record.mediaId, key))));
    return okResponse({ mediaId: record.mediaId, analyses });
  });
}

/** A person retries a failed analysis job, named by its analyser key. */
export function retryAnalysis(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const id = mediaId(rawId);
    const { analyser } = selectFields(await readJsonObject(request), ["analyser"]);
    if (typeof analyser !== "string" || !ANALYSER_KEY.test(analyser)) {
      return errorResponse(400, { code: "invalid_analyser", message: "name the analyser as <id>@<version>, as the media's analyses list it" });
    }
    const record = await ctx.media.get(id);
    if (!record) throw mediaNotFound();
    if (!ctx.jobs.analysesFor(record).includes(analyser)) throw analysisNotFound();
    const result = await ctx.jobs.retry(id, analyser);
    if (result.ok) return okResponse({ status: "queued", analysis: analysisView(analyser, result.job) }, 202);
    if (result.code === "not_found") throw analysisNotFound();
    return errorResponse(409, { code: "job_not_failed", message: "only a failed analysis can be retried", analysis: analysisView(analyser, result.job ?? null) });
  });
}
