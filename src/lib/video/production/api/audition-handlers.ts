/**
 * `/api/video/narration`: voices to choose from and auditions (#512).
 *
 * | Operation                                              | Person | Agent |
 * |--------------------------------------------------------|--------|-------|
 * | `GET /voices`: the voices each engine offers            | yes    | no    |
 * | `GET /auditions`, `GET /auditions/[id]/audio`           | yes    | no    |
 * | `POST /auditions`: a sample's cost, or prepare it       | yes    | no    |
 *
 * Preparing a sample may be charged, so only a person may, and the request
 * carries the characters they were shown (`agreedCharacters`). Without them a
 * request only answers what it would cost. No answer holds a key, an address
 * or a provider's own message.
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

import { AUDITION_TEXT_MAX, AuditionEstimateChanged, Auditions, AuditionUnsettled, readSample, type AuditionRequest } from "@/lib/video/narration/auditions";
import { engineFor, localVoiceList, narrationInstallation } from "@/lib/video/narration/config";
import { ElevenLabsEngine, type ElevenLabsVoice } from "@/lib/video/narration/elevenlabs";
import { NarrationError, type NarrationEngine } from "@/lib/video/narration/types";
import { isBoundedText } from "@/lib/creative-brief";
import { NARRATION_ENGINES, type NarrationDirection, type NarrationEngineName } from "@/types/production";
import { ID_PATTERN, Issues } from "../primitives";
import { checkNarrationDirection, NARRATION_MODEL_PATTERN } from "../shape-narration";
import { authorize, run, type ApiContext } from "./handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "./http";
import { parseRange } from "./media-handlers";

const invalid = (message: string) => new HttpFailure(errorResponse(400, { code: "invalid_field", message }));

/** What the handlers narrate and list with; replaced in tests, so no test reaches a provider. */
export const auditionDeps: { engine: (name: NarrationEngineName) => NarrationEngine; voices: () => Promise<ElevenLabsVoice[]> } = {
  engine: (name) => engineFor(name),
  voices: () => (engineFor("elevenlabs") as ElevenLabsEngine).voices(),
};

const stores: Map<string, Auditions> = ((globalThis as { __creatorbrioAuditions?: Map<string, Auditions> }).__creatorbrioAuditions ??= new Map<string, Auditions>());

/** One per data directory, kept on `globalThis` as the API's context is, so two routes share what is being prepared. */
function auditionsFor(ctx: ApiContext): Auditions {
  let found = stores.get(ctx.dataDir);
  if (!found) stores.set(ctx.dataDir, (found = new Auditions(ctx.dataDir, (name) => auditionDeps.engine(name), ctx.now)));
  return found;
}

function readRequest(fields: Record<string, unknown>): AuditionRequest {
  const engine = NARRATION_ENGINES.find((e) => e === fields.engine);
  if (!engine) throw invalid(`engine must be ${NARRATION_ENGINES.join(" or ")}`);
  if (typeof fields.voiceId !== "string" || !ID_PATTERN.test(fields.voiceId)) throw invalid("voiceId must be a voice identifier of letters, digits, '-' or '_' (at most 64 characters)");
  if (fields.model !== undefined && (typeof fields.model !== "string" || !NARRATION_MODEL_PATTERN.test(fields.model))) throw invalid("model must be a model name of letters, digits, '.', '-' or '_' (at most 64 characters)");
  if (!isBoundedText(fields.text, AUDITION_TEXT_MAX) || readSample(fields.text).text === "") throw invalid(`the sample is 1 to ${AUDITION_TEXT_MAX} characters of text`);
  const given = fields.direction ?? {};
  if (typeof given !== "object" || given === null || Array.isArray(given) || Object.keys(given).some((k) => !["rate", "energy", "tone", "pronunciations"].includes(k))) throw invalid("direction must be { rate?, energy?, tone?, pronunciations? }");
  const direction = { rate: 1, ...given };
  const issues = new Issues();
  checkNarrationDirection(issues, direction, "direction");
  if (issues.list.length > 0) throw invalid(`${issues.list[0].path}: ${issues.list[0].message}`);
  return { engine, voiceId: fields.voiceId, ...(fields.model === undefined ? {} : { model: fields.model as string }), direction: direction as NarrationDirection, text: fields.text };
}

/** A failure as the page shows it: our own words and what was charged. A wrong setting or voice is the person's to change (422), the rest the provider's (502). */
function failed(error: NarrationError): Response {
  const status = error.failure === "user-correctable" || error.failure === "configuration" ? 422 : 502;
  // A video's narration is tried again later; a sample never is by itself (#515).
  return errorResponse(status, { code: error.code, message: error.message.replace("; narration is retried later", ". You can try again in a moment"), charactersCharged: error.charactersCharged, possiblyCharged: error.possiblyCharged });
}

export function listAuditions(request: Request): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    return okResponse({ auditions: await auditionsFor(ctx).list() });
  });
}

export function postAudition(request: Request): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const fields = selectFields(await readJsonObject(request), ["engine", "voiceId", "text"], ["model", "direction", "agreedCharacters", "again"]);
    const wanted = readRequest(fields);
    const auditions = auditionsFor(ctx);
    const agreed = fields.agreedCharacters;
    if (fields.again !== undefined && typeof fields.again !== "boolean") throw invalid("again must be true or false");
    if (agreed === undefined) return okResponse({ plan: await auditions.plan(wanted) });
    if (typeof agreed !== "number" || !Number.isSafeInteger(agreed) || agreed < 0) throw invalid("agreedCharacters must be the whole number of characters the sample was said to cost");
    try {
      return okResponse({ audition: await auditions.prepare(wanted, agreed, fields.again === true) }, 201);
    } catch (error) {
      if (error instanceof AuditionEstimateChanged) return errorResponse(409, { code: "estimate_changed", message: "this sample's cost changed since it was shown; check it and try again", characters: error.characters });
      if (error instanceof AuditionUnsettled) return errorResponse(409, { code: "audition_unsettled", message: "an earlier request for this sample may have been charged; prepare it again only if you accept paying for it anew" });
      if (error instanceof NarrationError) return failed(error);
      throw error;
    }
  });
}

/** The voices to choose from: the local server's, and the person's ElevenLabs voices when its key is set. Listing them is not charged. */
export function listVoices(request: Request): Promise<Response> {
  return run(async () => {
    await authorize(request, null, { human: true });
    const installation = narrationInstallation();
    const local = installation.local.configured ? ((await localVoiceList()) ?? []) : null;
    if (!installation.elevenlabs.configured) return okResponse({ local, elevenlabs: null, elevenlabsProblem: null });
    try {
      return okResponse({ local, elevenlabs: await auditionDeps.voices(), elevenlabsProblem: null });
    } catch (error) {
      if (!(error instanceof NarrationError)) throw error;
      return okResponse({ local, elevenlabs: [], elevenlabsProblem: error.message });
    }
  });
}

/** A prepared sample's audio, for the page's player. */
export function readAuditionAudio(request: Request, id: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true, mediaRead: true });
    const auditions = auditionsFor(ctx);
    const missing = () => new HttpFailure(errorResponse(404, { code: "audition_not_found", message: "no such sample" }));
    if (!/^[0-9a-f]{32}$/.test(id)) throw missing();
    const file = auditions.file(id);
    const size = await stat(file).then((s) => s.size, () => null);
    if (size === null) throw missing();
    const headers = { "content-type": "audio/wav", "accept-ranges": "bytes", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" };
    const range = parseRange(request.headers.get("range"), size);
    if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
    const { start, end } = range ?? { start: 0, end: size - 1 };
    const body = request.method.toUpperCase() === "HEAD" ? null : (Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream);
    return new Response(body, { status: range ? 206 : 200, headers: { ...headers, "content-length": String(end - start + 1), ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) } });
  });
}
