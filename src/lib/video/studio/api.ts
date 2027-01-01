/**
 * The Studio page's client for the Video Studio API (#150). Every request is
 * same-origin with the Studio header, as the browser rules in
 * `docs/architecture/video-production-api.md` require; the page never sees
 * the human key.
 *
 * Every refusal becomes a `StudioApiError` carrying the server's stable code
 * and details (issues, revisions, generations), so callers branch on codes,
 * never on messages. A request that never reached the server is
 * `network_error`.
 */
import type { Production } from "@/types/production";
import type { LearnedPreference, PlaybookLesson, PlaybookMix } from "@/types/playbook";
import type { AuditionBody } from "@/lib/voice-auditions";
import type { GraphicDetails, GraphicSummary, GraphicView, JobKind, LibraryTechnique, MonthUsage, MotionByHand, MotionJob, MotionPreviewView } from "@/lib/video/motion/library-types";
import type { Area, ReferenceView } from "@/lib/video/motion/reference-types";
import type { ResearchView } from "@/lib/video/motion/research-types";
import type { CanvasLayout, ImageRef, MotionGraphic } from "@/lib/video/motion/types";
import type {
  AppliedView,
  AuditionPlanView,
  AuditionView,
  AutopilotRunView,
  CollectionRequest,
  CollectionScenesView,
  CollectionUnderstandingView,
  DerivedFileName,
  FindView,
  FolderIndexView,
  FolderListingView,
  MediaAnalysisView,
  MediaUnderstandingView,
  MediaView,
  NarrationVoicesView,
  PreviewView,
  ProductionOp,
  ProductionSummary,
  ProductionView,
  RenderView,
  SourceCollectionView,
  TranscriptHitView,
  UsageView,
} from "./types";

export const STUDIO_HEADER = { name: "x-creatorbrio-request", value: "studio" } as const;

export class StudioApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Every other field of the error body, e.g. `issues`, `actualRevision`, `generation`. */
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "StudioApiError";
  }
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

const enc = encodeURIComponent;

/** A request to the motion designer. About a video that is studied, it names the video and what in it (`referenceRequest`). */
export interface MotionAsk {
  kind: JobKind;
  instruction: string;
  graphicId?: string;
  brandId?: string | null;
  referenceId?: string;
  researchId?: string;
  animationId?: string;
  startUs?: number;
  endUs?: number;
  /** How many techniques a search makes at most, or every one that fits; of some kinds, or those named. */
  count?: number | "all";
  areas?: Area[];
  animationIds?: string[];
  resume?: true;
}

export class StudioApi {
  constructor(private readonly fetchImpl: Fetch = (input, init) => fetch(input, init)) {}

  /** Sends one request with the Studio header from this app's own page; a refusal becomes a `StudioApiError`. */
  private async send(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { [STUDIO_HEADER.name]: STUDIO_HEADER.value };
    if (body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await this.fetchImpl(path, { method, headers, credentials: "same-origin", cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new StudioApiError(0, "network_error", "The app did not answer. Check that CreatorBrio is still running.");
    }
    if (!res.ok) throw await refusalOf(res);
    return res;
  }

  /** One JSON request; a part of the Studio with calls of its own (`assistant.ts`) makes them through here. */
  async call<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
    return parseJson(await (await this.send(method, path, body)).text()) as T;
  }

  // -- productions --------------------------------------------------------------

  async listProductions(): Promise<ProductionSummary[]> {
    return (await this.call<{ productions: ProductionSummary[] }>("GET", "/api/video/productions")).productions;
  }

  createProduction(production: Production): Promise<{ status: "created"; productionId: string; revision: number; generation: number }> {
    return this.call("POST", "/api/video/productions", { production });
  }

  production(id: string): Promise<ProductionView> {
    return this.call("GET", `/api/video/productions/${enc(id)}`);
  }

  preview(id: string): Promise<PreviewView> {
    return this.call("GET", `/api/video/productions/${enc(id)}/preview`);
  }

  /** What the current revision is made of (#514). */
  getUsage(id: string): Promise<UsageView> {
    return this.call("GET", `/api/video/productions/${enc(id)}/usage`);
  }

  change(id: string, change: { baseRevision: number; summary: string; ops: ProductionOp[] }): Promise<AppliedView> {
    return this.call("POST", `/api/video/productions/${enc(id)}/changes`, change);
  }

  undo(id: string, expectedGeneration: number): Promise<AppliedView> {
    return this.call("POST", `/api/video/productions/${enc(id)}/undo`, { expectedGeneration });
  }

  redo(id: string, expectedGeneration: number): Promise<AppliedView> {
    return this.call("POST", `/api/video/productions/${enc(id)}/redo`, { expectedGeneration });
  }

  // -- media ----------------------------------------------------------------------

  async listMedia(): Promise<MediaView[]> {
    return (await this.call<{ media: MediaView[] }>("GET", "/api/video/media")).media;
  }

  importMedia(path: string): Promise<{ status: "created" | "existing"; media: MediaView }> {
    return this.call("POST", "/api/video/media", { path });
  }

  retryMedia(mediaId: string): Promise<unknown> {
    return this.call("POST", `/api/video/media/${enc(mediaId)}/proxy`, {});
  }

  // -- renders -------------------------------------------------------------------

  async listRenders(productionId: string): Promise<RenderView[]> {
    return (await this.call<{ renders: RenderView[] }>("GET", `/api/video/productions/${enc(productionId)}/renders`)).renders;
  }

  requestRender(productionId: string): Promise<{ status: "queued" | "existing"; render: RenderView }> {
    return this.call("POST", `/api/video/productions/${enc(productionId)}/renders`, {});
  }

  render(productionId: string, renderId: string): Promise<RenderView> {
    return this.call("GET", `/api/video/productions/${enc(productionId)}/renders/${enc(renderId)}`);
  }

  cancelRender(productionId: string, renderId: string): Promise<{ status: "cancelled" | "cancelling"; render: RenderView }> {
    return this.call("POST", `/api/video/productions/${enc(productionId)}/renders/${enc(renderId)}/cancel`, {});
  }

  retryRender(productionId: string, renderId: string): Promise<{ status: "queued"; render: RenderView }> {
    return this.call("POST", `/api/video/productions/${enc(productionId)}/renders/${enc(renderId)}/retry`, {});
  }

  // -- source library (#494) -----------------------------------------------------

  /** The source library's collections, by title and rights, for choosing what a video is made from. */
  async listCollections(): Promise<SourceCollectionView[]> {
    return (await this.call<{ collections: SourceCollectionView[] }>("GET", "/api/video/library/collections")).collections;
  }

  /** Creates a collection with its rights, which never change afterwards (#420). */
  async createCollection(request: CollectionRequest): Promise<SourceCollectionView> {
    return (await this.call<{ collection: SourceCollectionView }>("POST", "/api/video/library/collections", request)).collection;
  }

  /** A collection's transcripts searched for a line (#498): each hit's media, time and words. */
  async searchCollection(collectionId: string, query: string): Promise<TranscriptHitView[]> {
    return (await this.call<{ hits: TranscriptHitView[] }>("GET", `/api/video/library/collections/${enc(collectionId)}/search?q=${encodeURIComponent(query)}`)).hits;
  }

  /** Each analyser's state and counts for one media (#422): whether its transcript and shots are ready. */
  async mediaAnalyses(mediaId: string): Promise<MediaAnalysisView[]> {
    return (await this.call<{ analyses: MediaAnalysisView[] }>("GET", `/api/video/library/media/${enc(mediaId)}`)).analyses;
  }

  /** Tries a failed analysis of a media once more (#422). */
  retryAnalysis(mediaId: string, analyser: string): Promise<unknown> {
    return this.call("POST", `/api/video/library/media/${enc(mediaId)}/retry`, { analyser });
  }

  /** Each media's scene summaries, why none is written for now, and what they have cost. */
  async collectionScenes(collectionId: string): Promise<CollectionScenesView> {
    return this.call("GET", `/api/video/library/collections/${enc(collectionId)}/scenes`);
  }

  /** Has the collection's videos that could not be summarised tried again, and any wait end now. */
  retryScenes(collectionId: string): Promise<unknown> {
    return this.call("POST", `/api/video/library/collections/${enc(collectionId)}/scenes`, { action: "retry" });
  }

  /** How far the collection's videos are understood (#534), what is in the way and what it has cost. */
  async collectionUnderstanding(collectionId: string): Promise<CollectionUnderstandingView> {
    return this.call("GET", `/api/video/library/collections/${enc(collectionId)}/understanding`);
  }

  /** Pauses or resumes it for every collection, or has this one's videos that need attention tried again. */
  changeUnderstanding(collectionId: string, action: "pause" | "resume" | "retry"): Promise<unknown> {
    return this.call("POST", `/api/video/library/collections/${enc(collectionId)}/understanding`, { action });
  }

  /** The moments of the collection's watched videos that answer a description (#535); takes some ten seconds and uses the person's Claude sign-in. */
  findMoments(collectionId: string, request: string): Promise<FindView> {
    return this.call("POST", `/api/video/library/collections/${enc(collectionId)}/find`, { request });
  }

  /** One video's moments and story. */
  async mediaUnderstanding(mediaId: string): Promise<MediaUnderstandingView> {
    return this.call("GET", `/api/video/library/media/${enc(mediaId)}/understanding`);
  }

  /** Puts an imported media in a collection (#420), which gives it the collection's rights. */
  addToCollection(collectionId: string, mediaId: string): Promise<unknown> {
    return this.call("POST", `/api/video/library/collections/${enc(collectionId)}/media`, { mediaId });
  }

  /** The folders being indexed in place, with their progress (#505). */
  async listFolders(): Promise<FolderIndexView[]> {
    return (await this.call<{ folders: FolderIndexView[] }>("GET", "/api/video/library/folders")).folders;
  }

  /** Indexes every video in a folder into a collection, where they are. */
  async indexFolder(collectionId: string, path: string): Promise<FolderIndexView> {
    return (await this.call<{ folder: FolderIndexView }>("POST", "/api/video/library/folders", { collectionId, path })).folder;
  }

  async controlFolder(id: string, action: "pause" | "resume"): Promise<FolderIndexView> {
    return (await this.call<{ folder: FolderIndexView }>("POST", `/api/video/library/folders/${enc(id)}`, { action })).folder;
  }

  /** The folders inside one; without a path, the connected drives and the home folder. */
  browseFolders(path: string | null): Promise<FolderListingView> {
    return this.call("GET", `/api/video/library/browse${path === null ? "" : `?path=${encodeURIComponent(path)}`}`);
  }

  // -- voices and auditions (#512) -----------------------------------------------

  /** The voices to choose from: the local server's and the person's ElevenLabs voices. Not charged. */
  narrationVoices(): Promise<NarrationVoicesView> {
    return this.call("GET", "/api/video/narration/voices");
  }

  /** What preparing a sample would cost, and the sample when it is prepared already. Asks no provider. */
  async auditionPlan(body: AuditionBody): Promise<AuditionPlanView> {
    return (await this.call<{ plan: AuditionPlanView }>("POST", "/api/video/narration/auditions", body)).plan;
  }

  /** Prepares a sample, which an ElevenLabs voice is billed for: `agreedCharacters` is what the person was shown, `again` that they accept paying anew where an earlier request may have been charged. */
  async prepareAudition(body: AuditionBody, agreedCharacters: number, again = false): Promise<AuditionView> {
    return (await this.call<{ audition: AuditionView }>("POST", "/api/video/narration/auditions", { ...body, agreedCharacters, ...(again ? { again } : {}) })).audition;
  }

  /** Keeps a lesson for a brand's next videos. */
  async keepLesson(brandId: string, lesson: { text: string; example?: string }): Promise<PlaybookLesson> {
    return this.call("POST", `/api/brands/${enc(brandId)}/lessons`, lesson);
  }

  /** What a brand's videos teach about its motion graphics (#531). */
  async learnedGraphics(brandId: string): Promise<LearnedPreference[]> {
    return (await this.call<{ learned: LearnedPreference[] }>("GET", `/api/brands/${enc(brandId)}/graphics`)).learned;
  }

  // -- motion graphics (#528) ----------------------------------------------------

  motionLibrary(): Promise<{ graphics: GraphicSummary[]; techniques: LibraryTechnique[]; unreadable: number; jobs: MotionJob[]; usage: MonthUsage }> {
    return this.call("GET", "/api/video/motion/graphics");
  }

  async motionGraphic(id: string): Promise<GraphicView> {
    return (await this.call<{ graphic: GraphicView }>("GET", `/api/video/motion/graphics/${enc(id)}`)).graphic;
  }

  /** A stored graphic as a document to show, or with `draft` what the person is setting now. */
  motionPreview(id: string, layout: CanvasLayout, draft?: MotionByHand): Promise<MotionPreviewView> {
    return draft ? this.call("POST", "/api/video/motion/preview", { graphicId: id, layout, ...draft }) : this.call("GET", `/api/video/motion/graphics/${enc(id)}/preview?layout=${layout}`);
  }

  /** A graphic as a video holds it, for the length it has there. */
  motionClipPreview(graphic: MotionGraphic, layout: CanvasLayout, seconds: number): Promise<MotionPreviewView> {
    return this.call("POST", "/api/video/motion/preview", { graphic, layout, seconds });
  }

  async copyMotionGraphic(copy: { copyOf: string; name?: string; brandId?: string | null; content?: MotionByHand }): Promise<GraphicView> {
    return (await this.call<{ graphic: GraphicView }>("POST", "/api/video/motion/graphics", copy)).graphic;
  }

  /** Changes how a graphic is filed (`details`), or saves what was set by hand as its next version. */
  async editMotionGraphic(id: string, change: { details?: GraphicDetails; content?: MotionByHand; basedOn?: number }): Promise<GraphicView> {
    return (await this.call<{ graphic: GraphicView }>("PUT", `/api/video/motion/graphics/${enc(id)}`, change)).graphic;
  }

  async restoreMotionGraphic(id: string, version: number): Promise<GraphicView> {
    return (await this.call<{ graphic: GraphicView }>("POST", `/api/video/motion/graphics/${enc(id)}/restore`, { version })).graphic;
  }

  deleteMotionGraphic(id: string): Promise<unknown> {
    return this.call("DELETE", `/api/video/motion/graphics/${enc(id)}`);
  }

  /** Renames or marks a technique the library describes (#608). */
  async editTechnique(id: string, change: { name?: string; favourite?: boolean }): Promise<LibraryTechnique> {
    return (await this.call<{ technique: LibraryTechnique }>("PUT", `/api/video/motion/techniques/${enc(id)}`, change)).technique;
  }

  deleteTechnique(id: string): Promise<unknown> {
    return this.call("DELETE", `/api/video/motion/techniques/${enc(id)}`);
  }

  /** Asks for a graphic, a change or a variation; it is made in the background. */
  async startMotionJob(request: MotionAsk): Promise<MotionJob> {
    return (await this.call<{ job: MotionJob }>("POST", "/api/video/motion/jobs", request)).job;
  }

  async motionJobs(): Promise<MotionJob[]> {
    return (await this.call<{ jobs: MotionJob[] }>("GET", "/api/video/motion/jobs")).jobs;
  }

  async controlMotionJob(id: string, action: "cancel" | "dismiss"): Promise<MotionJob[]> {
    return (await this.call<{ jobs: MotionJob[] }>("POST", `/api/video/motion/jobs/${enc(id)}`, { action })).jobs;
  }

  // -- learning from a video (#529) ------------------------------------------------

  async studiedVideos(): Promise<ReferenceView[]> {
    return (await this.call<{ references: ReferenceView[] }>("GET", "/api/video/motion/references")).references;
  }

  /** Names a video on this computer to learn from; it is read where it lies. */
  async addReference(path: string): Promise<ReferenceView> {
    return (await this.call<{ reference: ReferenceView }>("POST", "/api/video/motion/references", { path })).reference;
  }

  /** Names a public video on YouTube to learn from (#530), with the moment its address names. */
  addPublicReference(address: string): Promise<{ reference: ReferenceView; atUs: number | null }> {
    return this.call("POST", "/api/video/motion/references", { address });
  }

  /** The subjects that were researched (#530), the newest first. */
  async researches(): Promise<ResearchView[]> {
    return (await this.call<{ research: ResearchView[] }>("GET", "/api/video/motion/research")).research;
  }

  async research(id: string): Promise<ResearchView> {
    return (await this.call<{ research: ResearchView }>("GET", `/api/video/motion/research/${enc(id)}`)).research;
  }

  /** Keeps a graphic a research made, or takes it out of the library. */
  async decideResearch(id: string, animationId: string, verdict: "kept" | "discarded"): Promise<ResearchView> {
    return (await this.call<{ research: ResearchView }>("POST", `/api/video/motion/research/${enc(id)}`, { animationId, verdict })).research;
  }

  forgetResearch(id: string): Promise<unknown> {
    return this.call("DELETE", `/api/video/motion/research/${enc(id)}`);
  }

  async reference(id: string): Promise<ReferenceView> {
    return (await this.call<{ reference: ReferenceView }>("GET", `/api/video/motion/references/${enc(id)}`)).reference;
  }

  /** Refuses with the reason when a studied video is not where it was. */
  async referenceIsThere(id: string): Promise<void> {
    await (await this.send("GET", referenceVideoUrl(id))).body?.cancel();
  }

  /** The person's own words for how an animation works. */
  async correctAnimation(id: string, correction: { animationId: string; revision: number; summary: string; steps: string[] }): Promise<ReferenceView> {
    return (await this.call<{ reference: ReferenceView }>("PUT", `/api/video/motion/references/${enc(id)}`, correction)).reference;
  }

  forgetReference(id: string): Promise<unknown> {
    return this.call("DELETE", `/api/video/motion/references/${enc(id)}`);
  }

  /** Adds a photograph from this computer to the media registry. */
  addPicture(file: File): Promise<{ mediaId: string; name: string }> {
    return this.upload(`/api/video/motion/pictures?name=${enc(file.name)}`, file);
  }

  /** Sends one file as it is. */
  async upload<T>(path: string, file: File): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(path, { method: "POST", headers: { [STUDIO_HEADER.name]: STUDIO_HEADER.value, "content-type": file.type || "application/octet-stream" }, credentials: "same-origin", cache: "no-store", body: file });
    } catch {
      throw new StudioApiError(0, "network_error", "The app did not answer. Check that CreatorBrio is still running.");
    }
    if (!res.ok) throw await refusalOf(res);
    return parseJson(await res.text()) as T;
  }

  // -- automatic production (#284) -----------------------------------------------

  startAutopilot(input: { instruction: string; format: "youtube" | "instagram-reel"; brandId?: string; budgetUsd?: number; durationSeconds?: number; durationRange?: { min: number; max: number }; narrationCharacters?: number; narration?: boolean; collectionId?: string; mediaIds?: string[]; title?: string; voice?: { engine: "local"; voiceId: string }; playbook?: boolean; mix?: PlaybookMix }): Promise<{ status: "started"; productionId: string; run: AutopilotRunView }> {
    return this.call("POST", "/api/video/autopilot", input);
  }

  /** The production's automatic run, or null for a production made by hand. */
  async autopilot(productionId: string): Promise<AutopilotRunView | null> {
    return (await this.call<{ run: AutopilotRunView | null }>("GET", `/api/video/productions/${enc(productionId)}/autopilot`)).run;
  }

  async stopAutopilot(productionId: string): Promise<AutopilotRunView> {
    return (await this.call<{ run: AutopilotRunView }>("POST", `/api/video/productions/${enc(productionId)}/autopilot/stop`, {})).run;
  }

  /** Resume, or Continue after an undo, redo or restored version. */
  async resumeAutopilot(productionId: string): Promise<AutopilotRunView> {
    return (await this.call<{ run: AutopilotRunView }>("POST", `/api/video/productions/${enc(productionId)}/autopilot/resume`, {})).run;
  }

  /** "Try once more" for a scene whose narration the engine charged for and did not deliver: sent once more, charged again, and the run resumes (#366). */
  async retryAutopilotNarration(productionId: string, sceneId: string): Promise<AutopilotRunView> {
    return (await this.call<{ run: AutopilotRunView }>("POST", `/api/video/productions/${enc(productionId)}/autopilot/retry-narration`, { sceneId })).run;
  }

  async setAutopilotBudget(productionId: string, capUsd: number): Promise<AutopilotRunView> {
    return (await this.call<{ run: AutopilotRunView }>("PUT", `/api/video/productions/${enc(productionId)}/autopilot/budget`, { capUsd })).run;
  }

  /** The run's narration cap, in characters (#348). */
  async setAutopilotNarrationBudget(productionId: string, narrationCharacters: number): Promise<AutopilotRunView> {
    return (await this.call<{ run: AutopilotRunView }>("PUT", `/api/video/productions/${enc(productionId)}/autopilot/budget`, { narrationCharacters })).run;
  }

  /**
   * One file of a succeeded render, for the page to save. A plain link cannot
   * carry the Studio header, so downloads go through here; the whole file is
   * read into memory, which a reel of at most 90 seconds allows.
   */
  /** A file the app makes when it is asked for, with the name the server gives it (#614). */
  async file(path: string): Promise<{ blob: Blob; name: string }> {
    try {
      const res = await this.send("GET", path);
      return { blob: await res.blob(), name: /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "file" };
    } catch (error) {
      if (error instanceof StudioApiError) throw error;
      throw new StudioApiError(0, "network_error", "The download was interrupted. Check that CreatorBrio is still running.");
    }
  }

  async renderFile(productionId: string, renderId: string, name: RenderView["files"][number]): Promise<Blob> {
    try {
      return await (await this.send("GET", renderFileUrl(productionId, renderId, name))).blob();
    } catch (error) {
      if (error instanceof StudioApiError) throw error;
      throw new StudioApiError(0, "network_error", "The download was interrupted. Check that CreatorBrio is still running.");
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** The `StudioApiError` for a response that is not 2xx: the server's stable code and details, or a generic one. */
async function refusalOf(res: Response): Promise<StudioApiError> {
  const json = parseJson(await res.text().catch(() => ""));
  const error = (json as { error?: Record<string, unknown> | string } | null)?.error;
  // The brand routes answer with the reason itself.
  if (typeof error === "string") return new StudioApiError(res.status, "refused", error);
  if (error && typeof error.code === "string") {
    const { code, message, ...details } = error;
    // How long to wait, from the header the server sends with 429 and 503.
    const retryAfter = Number(res.headers.get("retry-after"));
    if (Number.isFinite(retryAfter) && retryAfter > 0) details.retryAfterSeconds = retryAfter;
    return new StudioApiError(res.status, code, typeof message === "string" ? message : code, details);
  }
  return new StudioApiError(res.status, "unexpected_response", `The app answered ${res.status} without an explanation.`);
}

/** Where the page's player reads a prepared sample (#512). */
export function auditionAudioUrl(id: string): string {
  return `/api/video/narration/auditions/${enc(id)}/audio`;
}

/** Where a media element reads a derived file; the media-element rule lets it omit the Studio header. */
export function mediaFileUrl(mediaId: string, name: DerivedFileName): string {
  return `/api/video/media/${enc(mediaId)}/files/${enc(name)}`;
}

/** Where an image reads a moment's picture, by its place from 0 (#534). */
export function momentPictureUrl(mediaId: string, momentId: string, index: number): string {
  return `/api/video/library/media/${enc(mediaId)}/pictures/${enc(`${momentId}-${index + 1}`)}`;
}

/** The same for the face of a story's person, by their place in it. */
export function personFaceUrl(mediaId: string, index: number): string {
  return `/api/video/library/media/${enc(mediaId)}/pictures/p${index + 1}`;
}

/** Where the page's `<img>` reads a picture chosen for a graphic (#528). */
export function pictureUrl({ mediaId, frameUs }: ImageRef): string {
  return `/api/video/motion/pictures?mediaId=${enc(mediaId)}${frameUs === undefined ? "" : `&frameUs=${frameUs}`}`;
}

/** Where the page's `<video>` plays a video that is studied (#529). */
export const referenceVideoUrl = (id: string): string => `/api/video/motion/references/${enc(id)}/video`;
/** A stretch of it as pictures, for a video the browser cannot play. */
export const referencePicturesUrl = (id: string, { startUs, endUs }: { startUs: number; endUs: number }): string => `/api/video/motion/references/${enc(id)}/pictures?startUs=${startUs}&endUs=${endUs}`;

/** Where a render's file is downloaded (or, for `video.mp4`, played). */
export function renderFileUrl(productionId: string, renderId: string, name: RenderView["files"][number]): string {
  return `/api/video/productions/${enc(productionId)}/renders/${enc(renderId)}/files/${enc(name)}`;
}
