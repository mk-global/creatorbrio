/**
 * What the Studio page reads from the Video Studio API (#150), as the routes
 * answer it. Server types are imported for their shape only, so the browser
 * bundle stays free of server code and a change on the server side breaks
 * the page at typecheck rather than at run time.
 */
import type { Audition, AuditionPlan } from "@/lib/video/narration/auditions";
import type { ChangeIssue, ProductionOp } from "@/lib/video/production/changes/types";
import type { AdmissionIssue } from "@/lib/video/production/primitives";
import type { HeldLine } from "@/lib/video/production/claims";
import type { CaptionAuthor } from "@/lib/video/production/authorship";
import type { ProductionSummary } from "@/lib/video/production/store/store";
import type { MediaFacts } from "@/lib/video/media/facts";
import type { MediaProvenance } from "@/lib/video/media/registry";
import type { CompileIssue, CompileNotice, RenderPlan } from "@/lib/video/render/plan";
import type { RenderProgress } from "@/lib/video/render/execute-types";
import type { RenderState } from "@/lib/video/render/render-record";
import type { MediaKind, Production } from "@/types/production";
import type { ChosenFootage, Finding, ReportStep, RunState, StepKind } from "@/lib/video/autopilot/types";
import type { CollectionRights, SourceCollection } from "@/types/source-library";
import type { SceneState, ScenesTrouble } from "@/lib/video/library/scene-run";
import type { UnderstandingState } from "@/lib/video/library/understanding/run";
import type { Moment, Said, VideoStory } from "@/types/understanding";

export type { ProductionOp, ProductionSummary };

export type { TranscriptHitView } from "@/lib/video/library/search-api";

export type { FindView, FoundMomentView } from "@/lib/video/library/understanding/find-api";

export type { UsageView } from "@/lib/video/production/api/usage-handlers";

/** One analyser's state for a media (#422): `GET /api/video/library/media/[id]`. */
export interface MediaAnalysisView {
  analyser: string;
  state: "queued" | "running" | "succeeded" | "failed" | string;
  attempts: number;
  updatedAt: string;
  counts?: { words?: number; sentences?: number; shots?: number; none?: string } | null;
  failure?: { failureClass: string; code: string; message: string };
}

/** A collection's scene summaries, written by themselves: `GET /api/video/library/collections/[id]/scenes`. */
export interface CollectionScenesView {
  collectionId: string;
  /** Whether summaries are written on this server at all. */
  enabled: boolean;
  /** Whether every video has been looked at since the server started; until then a state may say less than is there. */
  ready: boolean;
  media: Array<{ mediaId: string; state: SceneState; scenes: number | null; message: string | null }>;
  /** Why none is written for now, and when one is tried again. */
  trouble: ScenesTrouble | null;
  /** What scene summaries have spent in this installation, all collections together; null when the ledger cannot be read. */
  spentUsd: number | null;
}

/** How far a collection's videos are understood (#534): `GET /api/video/library/collections/[id]/understanding`. */
export interface CollectionUnderstandingView {
  collectionId: string;
  /** Whether videos are understood by themselves on this server at all. */
  enabled: boolean;
  /** Whether every video has been looked at since the server started; until then a state may say less than is there. */
  ready: boolean;
  /** Whether the person paused it, for every collection. */
  paused: boolean;
  /** `retrying`: shown as needing attention, and still tried by itself. */
  media: Array<{ mediaId: string; state: UnderstandingState; moments: number | null; watched: number | null; message: string | null; retrying?: true }>;
  trouble: { message: string; nextAttemptAt: string } | null;
  /** What it has cost in this installation, all collections together; null when the ledger cannot be read. */
  spentUsd: number | null;
}

/** A moment with the words that were said in it, read out of the transcript. */
export type MomentView = Omit<Moment, "said"> & { said: Array<Pick<Said, "startUs" | "by" | "to" | "sure"> & { words: string }> };

/** One video's moments and story: `GET /api/video/library/media/[id]/understanding`. */
export interface MediaUnderstandingView {
  mediaId: string;
  moments: MomentView[];
  story: VideoStory;
}

/** A folder being indexed in place into a collection (#505): `GET /api/video/library/folders`. */
export interface FolderIndexView {
  id: string;
  collectionId: string;
  path: string;
  /** Where its previews, transcripts and analyses are kept, on the folder's own drive. */
  indexPath: string;
  state: "running" | "paused" | "finished";
  /** Why it paused by itself. */
  message: string | null;
  total: number;
  ready: number;
  failed: Array<{ name: string; message: string }>;
  /** The file names of the videos not in the library yet, in order. */
  waiting: string[];
  /** Of its ready videos: how many have scene summaries, how many will get them by themselves, and how many need a look. */
  scenes: { done: number; left: number; attention: number };
  current: { name: string; step: "reading" | "preview" | "transcript" | "shots" } | null;
}

/** The folders and videos inside one folder, or, with no path, the drives and the home folder: `GET /api/video/library/browse`. */
export interface FolderListingView {
  path: string | null;
  parent: string | null;
  folders: Array<{ name: string; path: string }>;
  videos: Array<{ name: string; path: string }>;
}

/** A source library collection (#494): `GET /api/video/library/collections`. Making a video needs only its use; Media Library shows all of its rights (#507). */
export type SourceCollectionView = Pick<SourceCollection, "id" | "title" | "mediaIds" | "createdAt"> & { rights: Pick<CollectionRights, "use"> & Partial<CollectionRights> };

/** What a person states to create a collection (#420): `POST /api/video/library/collections`. */
export type CollectionRequest = Pick<SourceCollection, "id" | "title"> & { rights: Pick<CollectionRights, "basis" | "licence" | "credits" | "use" | "note"> };

export interface HistoryStepView {
  label: string;
  changeSetIds: string[];
  runId: string | null;
  fromRevision: number;
  toRevision: number;
}

export interface ProductionView {
  productionId: string;
  generation: number;
  revision: number;
  production: Production;
  /** The script lines `production` holds from narration, by id: what the compiler leaves out of captions and what the Outline marks (#356). */
  heldLineIds: string[];
  /** The same lines, each with the claims that hold it and why (#357). */
  heldLines: HeldLine[];
  /** Who wrote the stored words of each automatic caption its scene's script does not say, from the journal (#372). */
  captionAuthors: CaptionAuthor[];
  history: { undo: HistoryStepView[]; redo: HistoryStepView[]; labels: { name: string; revision: number }[] };
  run: { runId: string; interrupted: boolean } | null;
  recoveryRequired: boolean;
}

/** The answer to a change set, undo or redo that was applied. */
export interface AppliedView {
  status: "applied";
  changeSetId: string;
  fromRevision: number;
  revision: number;
  generation: number;
}

export type DerivedFileName = "proxy.mp4" | "proxy.m4a" | "proxy.png" | "poster.jpg" | "peaks.json";

export interface MediaView {
  mediaId: string;
  kind: MediaKind;
  originalName: string;
  sizeBytes: number;
  importedAt: string;
  facts: MediaFacts;
  provenance: MediaProvenance;
  /** Whether the original is read where the person keeps it, in an indexed folder, rather than copied (#505). */
  inPlace?: boolean;
  derived: {
    state: "queued" | "running" | "succeeded" | "failed";
    attempts: number;
    updatedAt?: string;
    files: DerivedFileName[];
    failure?: { failureClass: string; code: string; message: string };
  };
}

export interface RenderView {
  renderId: string;
  productionId: string;
  revision: number;
  profile: string;
  state: RenderState;
  attempts: number;
  requestedAt: string;
  updatedAt: string;
  files: ("video.mp4" | "captions.srt" | "captions.vtt" | "manifest.json" | "credits.txt")[];
  progress?: RenderProgress & { at?: string };
  failure?: { failureClass: "transient" | "permanent" | "configuration"; code: string; message: string };
  verification?: { ok: boolean; failedChecks: string[] };
  cancelRequested?: true;
}

/** The preview of the current revision: the plan and its preview overlay, or why it cannot be exported. */
export interface PreviewView {
  productionId: string;
  revision: number;
  generation: number;
  preview: { ok: true; plan: RenderPlan; overlay: { html: string; activeRanges: { startFrame: number; endFrame: number }[] }; notices?: CompileNotice[] } | { ok: false; issues: CompileIssue[] };
}

/** Why the engine or admission refused a change; `path` points into the production. */
export type RefusalIssue = ChangeIssue | AdmissionIssue;

/** A production's automatic run, as `GET .../autopilot` returns it (#284). */
export interface AutopilotRunView {
  state: RunState;
  reason: string | null;
  active: boolean;
  passes: number;
  /**
   * `narrationCapCharacters` is null when no narration cap is set, and then nothing is narrated (#348).
   * `narrationUncertainCharacters` are those of takes whose outcome is unknown, which may have been charged (#366).
   */
  budget: { capUsd: number; spentUsd: number; uncertainUsd: number; narrationCharacters: number; narrationUncertainCharacters: number; narrationCapCharacters: number | null; otherPaidUsd: number; estimate: true };
  report: {
    pass: number;
    startedAt: string;
    endedAt: string;
    trigger: string;
    state: RunState;
    committedChangeSets: number;
    costUsd: number;
    steps: ReportStep[];
    findings: Finding[];
    /** The footage chosen for the lines of narrator scenes, and why (#536); absent in a run that chooses none. */
    footage?: ChosenFootage[];
  } | null;
  /** The source collection the run reads, and the media chosen in it (null: all of them); null for web research (#498). */
  source?: { collectionId: string; mediaIds: string[] | null } | null;
  /** How often the draft was watched, and whether another voice speaks it until it is right (#584); null in a run that does not watch it. */
  draft?: { looks: number; done: boolean; standIn: boolean } | null;
  /** The video changed since its finished file was made, which is made again once the person stops editing (#556). */
  renderDue?: boolean;
  /** While a pass runs: when it started, the steps it has run so far, in order, and the phase under way, named by its kind of step (#498). */
  progress?: { startedAt: string; steps: Pick<ReportStep, "kind" | "unit" | "outcome">[]; current?: StepKind | null } | null;
}

/** A prepared voice sample (#512), as `/api/video/narration/auditions` answers it. */
export type AuditionView = Audition;
export type AuditionPlanView = AuditionPlan;
export interface NarrationVoicesView {
  /** The local server's voices; null when it is not set up. */
  local: string[] | null;
  /** The person's ElevenLabs voices; null without a key. */
  elevenlabs: Array<{ id: string; name: string; about: string }> | null;
  elevenlabsProblem: string | null;
}
