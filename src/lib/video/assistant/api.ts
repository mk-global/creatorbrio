/**
 * `/api/video/productions/[id]/assistant` (#556): the conversation beside the
 * editor. A person's only: an agent works through its own runs.
 *
 * | Operation                                        | Route                         |
 * |--------------------------------------------------|-------------------------------|
 * | read the conversation                            | `GET assistant`               |
 * | ask for a change, or for a review of the whole video (#557), worked on in the background | `POST assistant` |
 * | agree to a change or not, take one back, stop, make a review's improvements, go back to before them | `POST assistant/[turnId]` |
 *
 * Logs hold ids, times and codes, never what was asked, answered or changed.
 */
import { autopilotFor } from "@/lib/video/production/api/autopilot-handlers";
import { authorize, run, type ApiContext } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { ID_PATTERN } from "@/lib/video/production/primitives";
import { AutopilotController, readCollectionLibrary } from "../autopilot/controller";
import { libraryOf } from "../autopilot/film-words-read";
import { Ledger } from "../autopilot/ledger";
import { SHORTEST_MUSIC_US } from "../autopilot/music";
import { ProductionService } from "../autopilot/service";
import { FilmLooks } from "../media/blank-picture";
import { createFilmHearing } from "../media/film-listener";
import { CollectionStore } from "../media/collections";
import { scopeLibrary } from "../library/scoped";
import { takeWordsOf } from "@/lib/video/narration/transcripts";
import { AssistantRefused, VideoAssistant, type AssistantDeps } from "./editor";
import { filmFinder } from "./film";
import { frameReader } from "./film-frame";
import { readCreativeLibrary } from "./looks";
import { loudnessOf, watchVideo } from "./watch";
import { ASSISTANT_LIMITS, REVIEW_LIMITS, type AssistantContext } from "./types";

/** One per data directory, kept on `globalThis` as the run controller is, so a development reload goes on with the same one. */
const assistants: Map<string, VideoAssistant> = ((globalThis as { __creatorbrioAssistants?: Map<string, VideoAssistant> }).__creatorbrioAssistants ??= new Map());
let testCaller: AssistantDeps["caller"];
/** A stand-in for the model, for tests of the routes. */
export const setAssistantCaller = (caller: AssistantDeps["caller"]): void => {
  testCaller = caller;
  assistants.clear();
};

export function assistantFor(ctx: ApiContext): VideoAssistant {
  let assistant = assistants.get(ctx.dataDir);
  if (!assistant) {
    const hearing = createFilmHearing(ctx.media);
    const filmLibrary = async (productionId: string, collectionId: string, mediaIds: string[] | null, craft?: true) => {
      const library = await readCollectionLibrary(ctx.media, collectionId);
      const scoped = mediaIds ? scopeLibrary(library, collectionId, mediaIds) : library;
      // The words the video's run reads (#600), or what is quoted here would not be what it finds there.
      return libraryOf({ source: { ...(craft ? { craft } : {}) } }, scoped, new Ledger(new ProductionService(ctx.store, ctx.media, ctx.renders).storeRoot, productionId, "assistant"), productionId);
    };
    assistant = new VideoAssistant({
      store: ctx.store,
      autopilot: autopilotFor(ctx),
      follows: (state) => AutopilotController.follows(state as Parameters<typeof AutopilotController.follows>[0]),
      understood: (mediaIds) => ctx.finder.understood(mediaIds),
      finder: ({ productionId, craft, collectionId, mediaIds, canvas }) => {
        const chosen = async () => mediaIds ?? (await new CollectionStore(ctx.media).get(collectionId))?.mediaIds ?? [];
        return filmFinder({
          finder: ctx.finder,
          collectionId,
          mediaIds: chosen,
          looks: new FilmLooks((id) => new ProductionService(ctx.store, ctx.media, ctx.renders).previewFile(id), () => canvas, new AbortController().signal),
          library: () => filmLibrary(productionId, collectionId, mediaIds, craft),
          ...(craft ? { holding: true, hearing } : {}),
        });
      },
      music: async () =>
        (await ctx.media.list())
          .filter((m) => m.kind === "audio" && m.provenance.origin.kind === "local-file" && m.provenance.rights.status === "usable" && (m.facts.durationUs ?? 0) >= SHORTEST_MUSIC_US)
          .sort((a, b) => b.importedAt.localeCompare(a.importedAt))
          .map((m) => ({ mediaId: m.mediaId, name: m.originalName, seconds: m.facts.durationUs! / 1e6 })),
      watch: watchVideo,
      library: ({ productionId, collectionId, mediaIds, craft }) => filmLibrary(productionId, collectionId, mediaIds, craft),
      hearing,
      creative: readCreativeLibrary,
      frame: frameReader(ctx.media),
      takes: (doc) => takeWordsOf(ctx.store.root, doc),
      loudness: loudnessOf,
      now: ctx.now,
      newId: ctx.newId,
      ...(testCaller ? { caller: testCaller } : {}),
    });
    assistants.set(ctx.dataDir, assistant);
  }
  return assistant;
}

const STATUS = { busy: 409, not_found: 404, nothing_to_decide: 409, not_undoable: 409, not_following: 409, no_video: 409 } as const;
const invalid = (message: string) => new HttpFailure(errorResponse(400, { code: "invalid_field", message }));

const answering = (work: () => Promise<Response>): Promise<Response> =>
  run(async () => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AssistantRefused) return errorResponse(STATUS[error.code], { code: error.code, message: error.message });
      throw error;
    }
  });

export function readConversation(request: Request, productionId: string): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    return okResponse({ assistant: await assistantFor(ctx).view(productionId) });
  });
}

const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/;
function words(value: unknown, name: string, max: number): string {
  if (typeof value !== "string") throw invalid(`${name} must be text`);
  const text = value.replace(/\r\n?/g, "\n").replace(/\t/g, " ").trim();
  if (text === "") throw invalid(`${name} is empty`);
  if (text.length > max) throw invalid(`${name} can be at most ${max.toLocaleString("en-US")} characters`);
  if (CONTROL.test(text)) throw invalid(`${name} contains characters that cannot be stored`);
  return text;
}

/** `{ text, context?: { frame?, clipId?, words? } }`, or `{ review: "suggest" | "improve" }`. */
export function askAssistant(request: Request, productionId: string): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const body = await readJsonObject(request);
    if ("review" in body) {
      const { review } = selectFields(body, ["review"]);
      if (review !== "suggest" && review !== "improve") throw invalid("review must be suggest or improve");
      return okResponse({ turn: await assistantFor(ctx).review(productionId, review === "improve") }, 202);
    }
    const fields = selectFields(body, ["text"], ["context"]);
    const text = words(fields.text, "text", ASSISTANT_LIMITS.text);
    const given = fields.context ?? {};
    if (typeof given !== "object" || given === null || Array.isArray(given)) throw invalid("context must be an object");
    const c = selectFields(given as Record<string, unknown>, [], ["frame", "clipId", "words"]);
    const context: AssistantContext = {};
    if (c.frame !== undefined) {
      if (typeof c.frame !== "number" || !Number.isSafeInteger(c.frame) || c.frame < 0) throw invalid("context.frame must be a frame number");
      context.frame = c.frame;
    }
    if (c.clipId !== undefined) {
      if (typeof c.clipId !== "string" || !ID_PATTERN.test(c.clipId)) throw invalid("context.clipId must name a clip");
      context.clipId = c.clipId;
    }
    if (c.words !== undefined) context.words = words(c.words, "context.words", ASSISTANT_LIMITS.words).replace(/\s+/g, " ");
    const turn = await assistantFor(ctx).ask(productionId, text, context);
    return okResponse({ turn }, 202);
  });
}

/** `{ action: "agree" | "decline" | "undo" | "stop" | "go_back" | "lesson_kept" | "lesson_left" }`, or `{ action: "apply", ideas: [...] }` for a review. */
export function answerAssistant(request: Request, productionId: string, turnId: string): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const { action, ideas } = selectFields(await readJsonObject(request), ["action"], ["ideas"]);
    const assistant = assistantFor(ctx);
    if (action === "apply") {
      if (!Array.isArray(ideas) || ideas.length === 0 || ideas.length > REVIEW_LIMITS.directed || !ideas.every((i) => typeof i === "string" && ID_PATTERN.test(i))) throw invalid("ideas must name improvements of the review");
      await assistant.apply(productionId, turnId, ideas);
      return okResponse({ assistant: await assistant.view(productionId) }, 202);
    }
    if (ideas !== undefined) throw invalid("ideas go with apply");
    if (action === "agree" || action === "decline") await assistant.decide(productionId, turnId, action === "agree");
    else if (action === "undo") await assistant.undo(productionId, turnId);
    else if (action === "go_back") await assistant.goBack(productionId, turnId);
    else if (action === "stop") assistant.stop(productionId);
    else if (action === "lesson_kept" || action === "lesson_left") await assistant.lessonAnswered(productionId, turnId, action === "lesson_kept" ? "kept" : "left");
    else throw invalid("action must be agree, decline, undo, stop, go_back, apply, lesson_kept or lesson_left");
    return okResponse({ assistant: await assistant.view(productionId) });
  });
}
