/**
 * A new, empty Edit Studio production (#150): a footage workflow at the
 * assembly stage, formatted as an Instagram Reel or a YouTube 16:9 video
 * (#282), with the tracks the Studio
 * page edits. It is pure, so the page and the tests make productions the same
 * way, and the store's admission stays the only judge of what is valid.
 *
 * Tracks are listed bottom to top, which is the order the render plan draws
 * picture layers and graphics in.
 */
import type { VideoPlaybook } from "@/types/playbook";
import { PRODUCTION_SCHEMA_VERSION, type Production, type VoiceSettings } from "@/types/production";

/** The tracks of a new production, by role; the Studio places media and graphics on them. */
export const STUDIO_TRACKS = {
  footage: "t-footage",
  images: "t-images",
  music: "t-music",
  titles: "t-titles",
  captions: "t-captions",
  /** Added by automatic production when it first places narration (#348). */
  narration: "t-narration",
  /** Added by automatic production above every other track, for the fade a video ends with (#554). */
  fade: "t-fade",
} as const;

/**
 * The formats a new production can be made in (#282). A YouTube video is a
 * 16:9 1920x1080 canvas whose length limit defaults to an hour, well inside
 * the document's four-hour bound.
 */
export const NEW_PRODUCTION_FORMATS = {
  "instagram-reel": {
    label: "Instagram Reel (9:16)",
    deliverable: "Instagram Reel",
    format: { width: 1080, height: 1920, fps: 30, maxDurationMs: 90_000, platform: "instagram-reel" },
    targetDurationMs: { min: 15_000, max: 90_000 },
  },
  youtube: {
    label: "YouTube video (16:9)",
    deliverable: "YouTube video",
    format: { width: 1920, height: 1080, fps: 30, maxDurationMs: 3_600_000, platform: "youtube" },
    targetDurationMs: { min: 30_000, max: 600_000 },
  },
} as const;
export type NewProductionFormat = keyof typeof NEW_PRODUCTION_FORMATS;

export interface NewProductionInput {
  /** A short safe identifier (`ID_PATTERN`). */
  id: string;
  name: string;
  /** ISO 8601 UTC creation time. */
  at: string;
  /** Defaults to an Instagram Reel. */
  format?: NewProductionFormat;
  /** The brand, fixed for the production's life; defaults to the default brand. */
  brandId?: string;
}

export function newEditProduction({ id, name, at, format: formatId = "instagram-reel", brandId = "default" }: NewProductionInput): Production {
  const chosen = NEW_PRODUCTION_FORMATS[formatId];
  const format = chosen.format;
  return {
    schemaVersion: PRODUCTION_SCHEMA_VERSION,
    id,
    name,
    brandId,
    styleProfileId: null,
    workflow: "footage",
    usageIntent: "commercial",
    revision: 0,
    stage: "assembly",
    format: { ...format },
    brief: {
      constraints: [],
      visualDecisions: [],
      assetRelationships: [],
      platform: format.platform,
      targetDurationMs: { ...chosen.targetDurationMs },
      tone: [],
      mustInclude: [],
      mustAvoid: [],
      audienceKnowledge: "novice",
      updatedAt: at,
    },
    research: null,
    script: null,
    storyboard: null,
    media: [],
    timeline: {
      tracks: [
        { id: STUDIO_TRACKS.footage, kind: "video", role: "a-roll", hidden: false, clips: [] },
        { id: STUDIO_TRACKS.images, kind: "video", role: "b-roll", hidden: false, clips: [] },
        { id: STUDIO_TRACKS.music, kind: "audio", role: "music", muted: false, clips: [] },
        { id: STUDIO_TRACKS.titles, kind: "graphics", hidden: false, clips: [] },
        { id: STUDIO_TRACKS.captions, kind: "graphics", hidden: false, clips: [] },
      ],
      captions: { presetId: null, hidden: false },
      audio: { masterLufs: -14, ducking: { depthDb: 12, attackMs: 80, releaseMs: 300 } },
      markers: [],
    },
    voice: null,
    review: { comments: [] },
    deliverables: [{ id: formatId === "youtube" ? "deliv-youtube" : "deliv-reel", label: chosen.deliverable, format: { ...format } }],
    createdAt: at,
    updatedAt: at,
  };
}

export interface NewAutopilotProductionInput extends NewProductionInput {
  /** The person's one instruction, normalized and at most `VIDEO_INSTRUCTION_MAX` characters (#498). */
  instruction: string;
  /** The intended length in seconds (#345), within the format's range; absent keeps the format's whole range. */
  durationSeconds?: number;
  /** The brand's narration default, snapshotted as the production's voice (#347); none when the brand has none. */
  voice?: VoiceSettings | null;
  /** The brand's Video Playbook, copied into the brief (#512); none when the brand has none or the person left it out. */
  playbook?: VideoPlaybook | null;
  /**
   * Whether the run is made from a source collection (#471): its production is
   * then a `hybrid` production, which may hold quoted lines anchored to the
   * collection's footage; otherwise a `script` production, which may not.
   */
  fromCollection?: boolean;
}

/** How far a stated length may stretch either way, as the brief's target range. */
const LENGTH_SPREAD = 0.15;

/** The seconds a person may ask for in a format: its target range, in whole seconds. */
export function durationRange(formatId: NewProductionFormat): { min: number; max: number } {
  const { min, max } = NEW_PRODUCTION_FORMATS[formatId].targetDurationMs;
  return { min: Math.ceil(min / 1000), max: Math.floor(max / 1000) };
}

/** The brief's target for a stated length: the length give or take 15%, kept inside the format's range. */
export function targetForDuration(formatId: NewProductionFormat, seconds: number): { min: number; max: number } {
  const { min, max } = NEW_PRODUCTION_FORMATS[formatId].targetDurationMs;
  return { min: Math.max(min, Math.round(seconds * (1 - LENGTH_SPREAD)) * 1000), max: Math.min(max, Math.round(seconds * (1 + LENGTH_SPREAD)) * 1000) };
}

/**
 * A production automatic production starts from (#283): the script workflow
 * at its first stage, or the hybrid workflow for a run made from a source
 * collection (#471), with the person's instruction as the brief's objective
 * and nothing else decided. Brand and format are fixed here, as for any
 * production; the run fills in the rest. The workflow is fixed for the
 * production's life.
 */
export function newAutopilotProduction(input: NewAutopilotProductionInput): Production {
  const base = newEditProduction(input);
  return {
    ...base,
    workflow: input.fromCollection ? "hybrid" : "script",
    stage: "brief",
    brief: {
      ...base.brief,
      objective: { value: input.instruction, source: "explicit", at: input.at },
      ...(input.playbook ? { playbook: input.playbook } : {}),
      ...(input.durationSeconds === undefined ? {} : { targetDurationMs: targetForDuration(input.format ?? "instagram-reel", input.durationSeconds) }),
    },
    voice: input.voice ?? null,
  };
}
