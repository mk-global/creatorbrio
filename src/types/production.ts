/**
 * Production v2: the one versioned document a Video Studio production lives in.
 *
 * Specification: docs/research/video-studio/spec/07-data-models-and-interfaces.md
 * (§1 production document, §2 brief/research/script, §3 speech spine, §8 stages)
 * and spec/04-storyboard-and-review.md (§2 scene schema). The timeline keeps the
 * merged research's time model: integer frames on the timeline, integer
 * microseconds into source media.
 *
 * These types describe the persisted shape only. Every document read from disk
 * or received from a client is untrusted until `admitProduction()` in
 * `src/lib/video/production` has accepted it.
 */

import type { AssetRelationship, BriefItem, BriefValue } from "./creative-brief";
import type { MotionCategory } from "@/lib/video/motion/library-types";
import type { MotionGraphic } from "@/lib/video/motion/types";
import type { PictureEdit } from "./picture";
import type { VideoPlaybook } from "./playbook";
import type { ResearchDossier } from "./research";

// ---------------------------------------------------------------------------
// Enumerations

/**
 * Version 3 (#281) adds the optional automatic-advance records (`stageAdvance`,
 * `Scene.advance`); version 4 (#342) adds claim evidence and verification,
 * script chapters and the narration engine of the voice; version 5 (#380)
 * adds a script line's authorship stamp (`ScriptLine.author`); version 6
 * (#510) adds a narration direction's `tone`; version 7 (#512) adds the
 * brief's copy of the brand's Video Playbook (`brief.playbook`); version 8
 * (#515) adds the storyboard's story plan (`StoryStructure.plan`); version 9
 * (#513) adds held frames (`StillClip.frameUs`) and a scene's chosen pictures
 * (`VisualPlan.pictures`); version 10 (#514) adds the picture shares to the
 * playbook's mix (`brief.playbook.mix.pictures`); version 11 (#537) adds
 * research sources made from notes of what is seen in footage
 * (`ResearchSource.retrievedBy`); version 12 (#554) adds a video's direction
 * (`StoryStructure.direction`) and a scene's cut (`Scene.cut`); version 13
 * (#556) adds the narrator's level to a scene's cut (`SceneCut.voiceDb`);
 * version 14 (#559) adds the video's music (`StoryStructure.music`); version 15
 * (#531) adds the motion graphics chosen for it (`StoryStructure.graphics`,
 * `GraphicsClip.plannedAt`) and how its brand likes them
 * (`brief.playbook.graphics`); version 16 (#587) adds the episode labels to a
 * video's direction (`VideoDirection.episodes`); version 17 (#615) adds the
 * video's transitions and effects (`Timeline.picture`).
 * Older documents migrate unchanged.
 */
export const PRODUCTION_SCHEMA_VERSION = 17 as const;

export const WORKFLOWS = ["footage", "script", "hybrid"] as const;
export type Workflow = (typeof WORKFLOWS)[number];

export const USAGE_INTENTS = ["personal", "commercial", "client"] as const;
export type UsageIntent = (typeof USAGE_INTENTS)[number];

export const PRODUCTION_STAGES = [
  "brief",
  "research",
  "script",
  "ingest",
  "selects",
  "storyboard",
  "production",
  "assembly",
  "review",
  "finishing",
  "delivered",
  "archived",
] as const;
export type ProductionStage = (typeof PRODUCTION_STAGES)[number];

export const FRAME_RATES = [24, 25, 30, 60] as const;
export type FrameRate = (typeof FRAME_RATES)[number];

export const PLATFORMS = [
  "instagram-reel",
  "tiktok",
  "youtube-short",
  "linkedin",
  "youtube",
  "custom",
] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Canvas sizes a production can be built at (spec 07 §1). */
export const CANVAS_SIZES = [
  { width: 1080, height: 1920 },
  { width: 1080, height: 1350 },
  { width: 1080, height: 1080 },
  { width: 1920, height: 1080 },
] as const;

/**
 * What a registered media file is used as in this production. The role fixes
 * the media kind: video roles carry pictures (and usually sound), the others
 * are audio-only or still images.
 */
export const MEDIA_ROLES = ["a-roll", "b-roll", "narration", "music", "sfx", "image", "logo"] as const;
export type MediaRole = (typeof MEDIA_ROLES)[number];
export type MediaKind = "video" | "audio" | "image";

// ---------------------------------------------------------------------------
// Production

export interface OutputFormat {
  width: number;
  height: number;
  fps: FrameRate;
  /** Platform target, checked by QA; the timeline may exceed it while editing. */
  maxDurationMs: number;
  platform: Platform;
}

export interface Production {
  schemaVersion: typeof PRODUCTION_SCHEMA_VERSION;
  id: string;
  name: string;
  /** Fixed at creation, as with carousels. */
  brandId: string;
  styleProfileId: string | null;
  workflow: Workflow;
  usageIntent: UsageIntent;
  /** Incremented by every applied change set. */
  revision: number;
  stage: ProductionStage;
  format: OutputFormat;
  brief: ProductionBrief;
  research: ResearchDossier | null;
  script: Script | null;
  storyboard: Storyboard | null;
  /** The registered media this production uses, by content hash. */
  media: MediaRef[];
  timeline: Timeline;
  voice: VoiceSettings | null;
  review: ReviewState;
  deliverables: Deliverable[];
  createdAt: string;
  updatedAt: string;
  /** How the current stage was reached when production-service advanced it; absent after a person sets the stage. */
  stageAdvance?: AutomaticAdvance;
}

/**
 * An automatic advance (#281, under #278): a stage or scene status that
 * production-service moved under a recorded policy. It is never an `Approval`
 * and is never shown as one (FD-H). The engine stamps the run and time from
 * the change set, atomically with the transition, and removes it when a
 * person changes that status or stage.
 */
export interface AutomaticAdvance {
  /** The policy that allowed it, e.g. `autopilot.realize@1`. */
  policy: string;
  /** The production-service run that committed it. */
  runId: string;
  at: string;
  /** SHA-256 fingerprints of the evidence it relied on (findings, checks, rights state). */
  evidence: string[];
}

export interface MediaRef {
  /** SHA-256 of the original's bytes, lower-case hex. */
  mediaId: string;
  role: MediaRole;
  label: string;
}

export interface Deliverable {
  id: string;
  label: string;
  format: OutputFormat;
}

// ---------------------------------------------------------------------------
// Brief

export const AUDIENCE_KNOWLEDGE = ["novice", "intermediate", "expert"] as const;

/** The Creative Brief of `src/types/creative-brief.ts`, extended for video. */
export interface ProductionBrief {
  objective?: BriefValue;
  audience?: BriefValue;
  centralMessage?: BriefValue;
  desiredResponse?: BriefValue;
  brandContext?: BriefValue;
  constraints: BriefItem[];
  visualDecisions: BriefItem[];
  assetRelationships: AssetRelationship[];
  platform: Platform;
  targetDurationMs: { min: number; max: number };
  tone: string[];
  callToAction?: BriefValue;
  mustInclude: BriefItem[];
  mustAvoid: BriefItem[];
  audienceKnowledge: (typeof AUDIENCE_KNOWLEDGE)[number];
  /** The brand's Video Playbook as it was when the video was made (#512); absent when it had none, or the creator left it out. Never changed after. */
  playbook?: VideoPlaybook;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Research

// The research dossier's types are shared with carousel research (#252) and
// live in ./research; they are re-exported here unchanged.
export { CLAIM_STATUSES, CLAIM_VERDICTS, SOURCE_KINDS, SOURCE_RELIABILITY } from "./research";
export type { Claim, ClaimEvidence, ClaimVerdict, ClaimVerification, ResearchDossier, ResearchSource } from "./research";

// ---------------------------------------------------------------------------
// Script

export const SCRIPT_ORIGINS = ["written", "generated", "transcribed"] as const;
export const HOOK_TECHNIQUES = ["question", "bold-claim", "story", "contrast", "statistic", "demonstration"] as const;
export const SECTION_ROLES = ["hook", "context", "point", "example", "transition", "summary", "cta"] as const;
export const SPEAKERS = ["narrator", "on-camera", "character"] as const;

export interface Script {
  /** Footage productions transcribe; script productions write or generate. */
  origin: (typeof SCRIPT_ORIGINS)[number];
  hookOptions: HookOption[];
  selectedHookId: string | null;
  sections: ScriptSection[];
  /**
   * The script's chapters, in order (#342). Absent for a script that has none.
   * Admission enforces that every chapter names at least one section, that
   * each section is known and belongs to at most one chapter, and that the
   * sections are listed in the script's order. A section may belong to no
   * chapter, and a chapter's sections need not be adjacent.
   */
  chapters?: ScriptChapter[];
  status: "draft" | "approved";
}

export interface ScriptChapter {
  id: string;
  title: string;
  sectionIds: string[];
}

export interface HookOption {
  id: string;
  text: string;
  technique: (typeof HOOK_TECHNIQUES)[number];
  rationale: string;
}

export interface ScriptSection {
  id: string;
  role: (typeof SECTION_ROLES)[number];
  lines: ScriptLine[];
}

export interface ScriptLine {
  id: string;
  speaker: (typeof SPEAKERS)[number];
  characterId?: string;
  text: string;
  claimIds: string[];
  delivery?: NarrationDirection;
  estimatedMs?: number;
  /** Footage only: where this line was actually spoken. */
  spoken?: SpokenAnchor;
  /**
   * Who last decided the line's words or claims, and in which change set
   * (#380): set by the engine whenever a change set leaves the line with
   * other words or other claims than it had, never by a change of its
   * delivery or planned timing, and kept when a line is moved unchanged.
   * Carried by undo, redo and a label restore like any document state.
   * Absent on a line from before schema 5, or one in a document a person
   * created whole, until a change set decides it; automatic production then
   * reads its author from its step ledger instead. Never supplied by a caller.
   */
  author?: Provenance;
}

export interface SpokenAnchor {
  mediaId: string;
  fromWordId: string;
  toWordId: string;
  takeGroupId?: string;
}

// ---------------------------------------------------------------------------
// Speech spine (extension types; no ASR or TTS runs in this slice)

/**
 * How a narrator says something (#510): a closed list, so a direction can never
 * carry words of its own to an engine. An engine that takes performance cues
 * is sent the tone's cue; it is never part of the script or a caption.
 */
export const NARRATION_TONES = ["curious", "warm", "amused", "dry", "reflective", "serious", "tense"] as const;
export type NarrationTone = (typeof NARRATION_TONES)[number];

/** Engine directions for one narrated line or scene (spec 07 §3). */
export interface NarrationDirection {
  /** Relative speaking rate, 0.8–1.25. */
  rate: number;
  /** The tone it is said in, until a later line has another (#510). */
  tone?: NarrationTone;
  pitchShift?: number;
  energy?: "calm" | "neutral" | "energetic";
  pausesMs?: Array<{ afterWordIndex: number; ms: number }>;
  emphasis?: number[];
  pronunciations?: Record<string, string>;
}

/** The narration engines a voice can name (#342): the hosted ElevenLabs API, or a local engine the person runs. */
export const NARRATION_ENGINES = ["elevenlabs", "local"] as const;
export type NarrationEngineName = (typeof NARRATION_ENGINES)[number];

export interface VoiceSettings {
  /** The engine's own voice identifier. */
  voiceId: string;
  defaultDirection: NarrationDirection;
  lexiconId: string | null;
  /** Which engine speaks with this voice (#342); absent on voices set before narration existed. */
  engine?: NarrationEngineName;
  /** The engine's model, when it has several. */
  model?: string;
}

/**
 * Word-timed speech, from ASR of footage (workflow A) or from TTS timings or
 * forced alignment of narration (workflow B). Stored beside the media it
 * describes, keyed by content hash and tool version, not in the production.
 */
export interface Transcript {
  mediaId: string;
  engine: string;
  language: string;
  words: TranscriptWord[];
  utterances: Array<{ id: string; wordIds: string[] }>;
  takeGroups?: Array<{ id: string; utteranceIds: string[]; recommended: string; reason: string }>;
  corrections: Array<{ wordId: string; text: string }>;
}

export interface TranscriptWord {
  id: string;
  text: string;
  /** Microseconds into the media's audio. */
  startUs: number;
  endUs: number;
  confidence?: number;
  kind: "word" | "filler" | "breath";
}

/** One synthesised rendition of one or more script lines. */
export interface NarrationTake {
  id: string;
  scriptLineIds: string[];
  voiceId: string;
  direction: NarrationDirection;
  /** The narration WAV in the asset ledger. */
  assetId: string;
  transcriptId: string;
  status: "candidate" | "selected" | "rejected";
}

// ---------------------------------------------------------------------------
// Storyboard (spec 04 §2)

export const STORY_PATTERNS = [
  "hook-problem-solution-cta",
  "list",
  "story",
  "explainer",
  "myth-vs-fact",
  "before-after",
  "custom",
] as const;
export const SCENE_PURPOSES = ["hook", "context", "point", "example", "evidence", "transition", "summary", "cta"] as const;
export const SCENE_STATUSES = [
  "proposed",
  "approved",
  "changes_requested",
  "rejected",
  "producing",
  "blocked",
  "realized",
  "final",
  "locked",
] as const;
export type SceneStatus = (typeof SCENE_STATUSES)[number];
export const VISUAL_MODES = [
  "a-roll",
  "a-roll-overlay",
  "b-roll",
  "animated-scene",
  "diagram",
  "illustration",
  "collage",
  "stock",
  "screen-recording",
  "title-card",
  "mixed",
] as const;
export const CAMERA_MOVES = ["static", "push-in", "pull-out", "pan", "punch-in"] as const;
export const SUBJECT_FRAMINGS = ["full", "subject-left", "subject-right", "subject-small"] as const;
export const SLOT_KINDS = ["video", "image", "audio", "music", "sfx", "illustration", "character"] as const;
export const SOURCING_ROUTES = ["user-library", "connector", "generate", "capture"] as const;
export const TEXT_ROLES = ["title", "key-point", "lower-third", "citation"] as const;

export interface Storyboard {
  id: string;
  scenes: Scene[];
  /** Absent until scenes exist to choose a hook from. */
  structure: StoryStructure | null;
  status: "draft" | "in-review" | "approved" | "locked";
}

export interface StoryStructure {
  pattern: (typeof STORY_PATTERNS)[number];
  hookSceneId: string;
  targetDurationMs: number;
  rationale: string;
  /** What the video's story is, as its writer planned it (#515); absent when no story was planned. */
  plan?: StoryPlan;
  /** How the whole video is cut and sounds (#554); absent for a video made before it, which keeps the cut it has. */
  direction?: VideoDirection;
  /** The creator's own music under the video (#559); absent, there is none but what they place by hand. */
  music?: VideoMusic;
  /** The motion graphics automatic production chose (#531). Only it chooses them; the engine keeps what a person then changed (`syncPlannedGraphics`). */
  graphics?: PlannedGraphic[];
  /** The motion graphics the creator asked for in words (#615). Automatic production answers each as it chooses any other, by the same rules of evidence, or says why it could not. */
  wishes?: GraphicWish[];
}

/** A motion graphic asked for in words, for some lines of one narrated scene. */
export interface GraphicWish {
  id: string;
  fromLineId: string;
  toLineId: string;
  what: string;
  /** The plan's graphics it is to take the place of. They come back, once, when nothing in the library can show it. */
  instead?: string[];
}

/**
 * A motion graphic in the plan (#531): what was chosen for a few lines of one
 * narrated scene, filled and in its look, and what the person changed of it
 * since. Its clip is laid out again from this by every pass. Its scene is that
 * of its first line. A graphic whose lines are gone is passed over.
 */
export interface PlannedGraphic {
  /** Also the id of its clip. */
  id: string;
  /** The first and the last of the lines it is about, in one scene. */
  fromLineId: string;
  toLineId: string;
  /** What those lines and the claims they cite said when its words were checked against them (`graphicBasis`). */
  basis: string;
  /** What kind of graphic it was when chosen. */
  kind: MotionCategory;
  /** The graphic as chosen; never changed afterwards. */
  graphic: MotionGraphic;
  /** The words of its lines it is complete on; absent, it starts with its first line. */
  landsOn?: string;
  why: string;
  /**
   * What the person changed on its clip: the graphic itself, whether its place in the picture is theirs (`placed`), and,
   * in frames, how far from `plannedAt` it begins and how long it is, as they left both when they changed either.
   */
  changed?: { graphic?: MotionGraphic; placed?: true; offset?: number; duration?: number };
  /** The person deleted its clip: it is never laid out again. */
  removed?: true;
}

/** How present music is under the narrator. */
export const MUSIC_LEVELS = ["quiet", "present"] as const;
export type MusicLevel = (typeof MUSIC_LEVELS)[number];

/** Music in the plan, laid out by automatic production and kept fitting the video. It leaves wherever the film plays by itself. */
export interface VideoMusic {
  mediaId: string;
  level: MusicLevel;
  /** The scenes it plays under; null for every narrated one. A scene that is gone is passed over. */
  scenes: string[] | null;
}

/** How much of the film's own sound is heard under narration: none, a room tone, or a presence. */
export const FILM_SOUNDS = ["off", "quiet", "present"] as const;
export type FilmSound = (typeof FILM_SOUNDS)[number];

/** How a whole video is cut and sounds (#554), realized scene by scene; a scene's own `cut` comes before it. */
export interface VideoDirection {
  filmSound: FilmSound;
  /** Whether the film's own words are captioned while they are heard. */
  dialogueCaptions: boolean;
  /** How long the last picture stays after the last word, and how much of that fades to black; null ends as before. */
  ending: { holdMs: number; fadeMs: number } | null;
  /** The season and episode are named on screen when the story moves to another one (#587). */
  episodes?: true;
}

/**
 * How one scene is cut (#554), in the plan and not on its clips, so automatic
 * production realizes it and keeps it through every later pass. Lines it
 * names that are gone, or not narrated, are passed over.
 */
export interface SceneCut {
  /** The silence the viewer hears after a narrated line, in place of the voice's own; after the scene's last line, before the next scene. */
  pauses?: Array<{ lineId: string; ms: number }>;
  /** A stretch of film that plays by itself, with its own sound: for a scene without lines. */
  moment?: SourceRange;
  /** Film kept before and after the words a scene quotes. */
  room?: { beforeMs: number; afterMs: number };
  /** The film's sound under this scene's narration, in place of the video's. */
  filmSound?: FilmSound;
  /** The narrator louder or quieter than usual in this scene, in decibels (#556). */
  voiceDb?: number;
  /** The film to show while a line is said, in place of what was chosen for it. */
  footage?: PinnedFootage[];
}

/** A moment of film for a narrated line: the stretch it lies in, its picture, and whether that picture is held. */
export interface PinnedFootage {
  lineId: string;
  source: SourceRange;
  atUs: number;
  hold?: true;
}

/** How a beat follows from the one before it; the first one opens. */
export const BEAT_LINKS = ["opening", "cause", "contrast", "discovery"] as const;
export const PICTURE_KINDS = ["still", "illustration"] as const;

/** The story a video tells: the question it raises, how it is seen, what happens in it and how it answers (#515). */
export interface StoryPlan {
  question: string;
  /** The point of view: what this video sees that a summary would not. */
  angle: string;
  beats: Array<{ beat: string; link: (typeof BEAT_LINKS)[number] }>;
  /** How the ending answers the question. */
  ending: string;
  /** Points a still from the footage or an original illustration would make clearer than moving footage. */
  pictures?: Array<{ kind: (typeof PICTURE_KINDS)[number]; shows: string }>;
}

export interface Scene {
  id: string;
  title: string;
  purpose: (typeof SCENE_PURPOSES)[number];
  scriptLineIds: string[];
  durationTargetMs: { min: number; max: number };
  visual: VisualPlan;
  audio: AudioPlan;
  captions: { presetId?: string; emphasisWordIds: string[]; hidden?: boolean };
  transitionIn?: TransitionRef;
  /** How it is cut (#554); absent leaves every choice to automatic production. */
  cut?: SceneCut;
  slots: AssetSlot[];
  status: SceneStatus;
  approvals: Approval[];
  /** Ids of review comments on this scene. */
  comments: string[];
  realization?: Realization;
  frames: StoryboardFrame[];
  provenance: Provenance;
  /** How the current status was reached when production-service advanced it; absent after any other status change. */
  advance?: AutomaticAdvance;
}

export interface VisualPlan {
  mode: (typeof VISUAL_MODES)[number];
  description: string;
  layers: LayerPlan[];
  camera?: { move: (typeof CAMERA_MOVES)[number]; onWordIds?: string[] };
  framing?: (typeof SUBJECT_FRAMINGS)[number];
  /** The pictures chosen for the scene's lines (#513): frames to hold and words to show while a line is said. */
  pictures?: ScenePicture[];
}

/**
 * A picture for one narrator line (#513). A `hold` is a frame of the film held
 * while the line is said, named by its source and moment, with why it is
 * worth looking at. A `card` is a few original words on the brand background.
 * A picture whose line is gone, or is not narrated, is not shown.
 */
export type ScenePicture =
  | { kind: "hold"; lineId: string; mediaId: string; frameUs: number; move: "none" | "push-in" | "pull-out"; purpose: string }
  | { kind: "card"; lineId: string; text: string };

export type LayerPlan =
  | { kind: "a-roll"; take: "selected" }
  | { kind: "media"; slotId: string; fit: "cover" | "contain"; kenBurns?: boolean }
  | { kind: "capability"; capability: CapabilityCall; layer: GraphicsLayer }
  | { kind: "scene-spec"; specId: string }
  | { kind: "text"; role: (typeof TEXT_ROLES)[number]; text: string; claimIds?: string[] };

export interface AudioPlan {
  musicCue?: { mood: string; intensity: "low" | "medium" | "high"; trackSlotId?: string };
  sfx: Array<{ at: SfxAnchor; intent: string; slotId?: string }>;
  ambience?: { intent: string; slotId?: string };
  voiceDirection?: NarrationDirection;
}

export type SfxAnchor = "scene-start" | { wordId: string } | { layerEvent: string };

export interface AssetSlot {
  id: string;
  need: string;
  kind: (typeof SLOT_KINDS)[number];
  sourcing: Array<(typeof SOURCING_ROUTES)[number]>;
  candidates: Array<{ assetId: string; score: number; reason: string }>;
  /** Must be one of the production's media once chosen. */
  selectedAssetId: string | null;
}

export interface Approval {
  by: "user";
  at: string;
  revision: number;
  scope: "plan" | "realization";
}

/**
 * A scene's realization: the timeline clips materialized from its plan.
 * `fingerprint`, `materializedAtRevision` and `diverged` are set by the engine
 * (#281). The fingerprint is the scene-relative digest of the clips the scene
 * owns when it was realized; `diverged` is true while the scene's clips differ
 * from it, as after a hand edit. Both are scene-relative, so a timing ripple
 * that moves the whole scene changes neither.
 */
export interface Realization {
  /** Timeline clips this scene owns; each carries the scene's id. */
  clipIds: string[];
  materializedAtRevision: number;
  fingerprint: string;
  diverged: boolean;
  /** How a narrated scene cut the new way (#554) laid its take, so its captions can follow the take however its clips are trimmed, split or moved since. */
  take?: LaidTake;
}

/** A take as realization laid it: each clip that played it, `at` frames after the scene's start, with the part of the take it played. */
export interface LaidTake {
  mediaId: string;
  pieces: Array<{ at: number; inUs: number; outUs: number }>;
}

export interface StoryboardFrame {
  id: string;
  /** Milliseconds from the start of the scene. */
  atMs: number;
  /** The rendered still in the asset ledger, once rendered. */
  assetId: string | null;
}

// ---------------------------------------------------------------------------
// Timeline (the merged research's edit decision document)

export const TRACK_KINDS = ["video", "graphics", "audio"] as const;
export const VIDEO_TRACK_ROLES = ["a-roll", "b-roll", "overlay"] as const;
export const AUDIO_TRACK_ROLES = ["voice", "music", "sfx", "ambience"] as const;
export const GRAPHICS_LAYERS = ["front", "behind-subject"] as const;
export type GraphicsLayer = (typeof GRAPHICS_LAYERS)[number];

export interface Timeline {
  /** Ordered bottom to top. */
  tracks: Track[];
  captions: { presetId: string | null; hidden: boolean } | null;
  audio: { masterLufs: number; ducking: DuckingPolicy };
  markers: Marker[];
  /** The video's transitions and effects (#615), each kept with what it is about and found again in the timeline when it is drawn (`picture/resolve.ts`). */
  picture?: PictureEdit[];
}

export interface DuckingPolicy {
  depthDb: number;
  attackMs: number;
  releaseMs: number;
}

export type Track =
  | { id: string; kind: "video"; role: (typeof VIDEO_TRACK_ROLES)[number]; hidden: boolean; clips: Array<VideoClip | StillClip> }
  | { id: string; kind: "graphics"; hidden: boolean; clips: GraphicsClip[] }
  | { id: string; kind: "audio"; role: (typeof AUDIO_TRACK_ROLES)[number]; muted: boolean; clips: AudioClip[] };

export interface ClipBase {
  id: string;
  /** Timeline frame at the production's frame rate. */
  start: number;
  /** Length in frames, at least 1. */
  duration: number;
  /** The storyboard scene that owns this clip, if any. */
  sceneId?: string;
  provenance: Provenance;
}

/** A range of a source file, in integer microseconds, `inUs < outUs`. */
export interface SourceRange {
  mediaId: string;
  inUs: number;
  outUs: number;
}

export interface VideoClip extends ClipBase {
  kind: "video";
  source: SourceRange;
  /** Constant playback speed; 1 is normal. */
  speed?: number;
  /** Crop in upright source pixels over the clip's frames. */
  framing?: Keyframe<Rect>[];
  effects?: EffectRef[];
  audio?: { gainDb: Keyframe<number>[]; fadeInFrames?: number; fadeOutFrames?: number };
  transitionIn?: TransitionRef;
}

export interface StillClip extends ClipBase {
  kind: "still";
  /** An image, or, with `frameUs`, the video the held frame is from. */
  mediaId: string;
  /**
   * A frame of a video held still (#513): the source time, in microseconds, of
   * the frame on screen. The clip names its source and moment, so its rights,
   * credits and collection are the video's own, and it has no sound.
   */
  frameUs?: number;
  /** Crop in upright source pixels over the clip's frames; the canvas shows the largest part of it in its own shape. */
  framing?: Keyframe<Rect>[];
  effects?: EffectRef[];
  transitionIn?: TransitionRef;
}

export interface GraphicsClip extends ClipBase {
  kind: "graphics";
  capability: CapabilityCall;
  layer: GraphicsLayer;
  renderCacheKey?: string;
  /**
   * On the clip of a graphic in the plan (#531): the frame, counted from its scene's start, that automatic production
   * wanted it to start at, before it was kept inside the scene; it may be negative. Set only by automatic production.
   */
  plannedAt?: number;
  transitionIn?: TransitionRef;
}

export interface AudioClip extends ClipBase {
  kind: "audio";
  source: SourceRange;
  speed?: number;
  gainDb: Keyframe<number>[];
  fadeInFrames?: number;
  fadeOutFrames?: number;
  processing?: { denoise?: number; eqPreset?: string; normalise?: boolean };
}

export type Clip = VideoClip | StillClip | GraphicsClip | AudioClip;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const EASINGS = ["linear", "ease-in", "ease-out", "ease-in-out", "hold"] as const;

/** A value at a frame relative to the clip's start (0 … duration). */
export interface Keyframe<T> {
  frame: number;
  value: T;
  /**
   * How the value travels from the previous keyframe to this one; absent means
   * `linear`. `hold` keeps the previous value until this frame, then steps.
   * On the first keyframe it has no effect. Before the first keyframe and
   * after the last the value is constant.
   */
  ease?: (typeof EASINGS)[number];
}

/** A versioned capability with parameters as plain JSON (spec 07 §5). */
export interface CapabilityCall {
  id: string;
  version: string;
  params: JsonValue;
}

export interface EffectRef {
  id: string;
  capability: CapabilityCall;
}

export interface TransitionRef {
  capability: CapabilityCall;
  durationFrames: number;
}

export interface Provenance {
  by: "user" | "agent" | "system";
  changeSetId: string;
  reason?: string;
}

export interface Marker {
  id: string;
  fromFrame: number;
  toFrame: number;
  note: string;
  kind: "note" | "question";
  by: "user" | "agent";
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

// ---------------------------------------------------------------------------
// Review (spec 04 §7)

export type ReviewTarget =
  | { kind: "production" }
  | { kind: "script-line"; lineId: string }
  | { kind: "scene"; sceneId: string }
  | { kind: "scene-element"; sceneId: string; elementId: string }
  | { kind: "time-range"; fromFrame: number; toFrame: number }
  | { kind: "clip"; clipId: string }
  | { kind: "asset"; assetId: string };

export interface ReviewComment {
  id: string;
  target: ReviewTarget;
  text: string;
  kind: "note" | "change-request" | "question";
  by: "user" | "agent";
  at: string;
  revision: number;
  resolution?: { by: "user" | "agent"; at: string; changeSetId?: string; note?: string };
}

export interface ReviewState {
  comments: ReviewComment[];
}
