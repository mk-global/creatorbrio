/**
 * A new, empty Edit Studio production (#150): a hybrid workflow, so it can
 * also be narrated (#622), at the assembly stage, formatted as an Instagram Reel or a YouTube 16:9 video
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
  /** Added when a person first places a sound that is not music, so that it never counts as the video's music (#559). */
  sounds: "t-sounds",
  /** Added by automatic production above the captions, for the motion graphics it chose (#531). */
  motion: "t-motion",
  /** Added by automatic production above the titles, for the season and episode it names (#587). */
  labels: "t-labels",
  /** Added by automatic production beside the narration, for the steady sound of the film's place under it (#582). */
  room: "t-room",
  /** Added by automatic production beside that one, for film heard a little before its picture comes and after it is gone (#600). */
  beside: "t-beside",
} as const;

/** What the brand background automatic production lays under title cards is listed as among a production's media. */
export const BACKGROUND_LABEL = "Brand background";

/**
 * The longest YouTube video a person may ask for, in seconds (#558): half
 * an hour (#586). Raise it only once a longer script has been written for real. Every bound and message follows from this figure.
 */
export const YOUTUBE_LONGEST_SECONDS = 1_800;

/**
 * The formats a new production can be made in (#282). A YouTube video is a
 * 16:9 1920x1080 canvas whose length limit defaults to an hour, well inside
 * the document's four-hour bound. `askSeconds` is the lengths a person may ask
 * for (#558); `targetDurationMs` is the target of a production no length was
 * asked for.
 */
export const NEW_PRODUCTION_FORMATS = {
  "instagram-reel": {
    label: "Instagram Reel (9:16)",
    deliverable: "Instagram Reel",
    format: { width: 1080, height: 1920, fps: 30, maxDurationMs: 90_000, platform: "instagram-reel" },
    targetDurationMs: { min: 15_000, max: 90_000 },
    askSeconds: { min: 15, max: 90 },
  },
  youtube: {
    label: "YouTube video (16:9)",
    deliverable: "YouTube video",
    format: { width: 1920, height: 1080, fps: 30, maxDurationMs: 3_600_000, platform: "youtube" },
    targetDurationMs: { min: 30_000, max: 600_000 },
    askSeconds: { min: 30, max: YOUTUBE_LONGEST_SECONDS },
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
    workflow: "hybrid",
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
  /** The intended length in seconds (#345), within the format's range; absent keeps the format's own target. */
  durationSeconds?: number;
  /** The shortest and longest it may run, in seconds (#558), in place of the usual spread around `durationSeconds`. */
  durationRange?: SecondsRange;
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

/** A shortest and a longest length, in whole seconds. */
export interface SecondsRange {
  min: number;
  max: number;
}

/** The seconds a person may ask for in a format. */
export function durationRange(formatId: NewProductionFormat): SecondsRange {
  return { ...NEW_PRODUCTION_FORMATS[formatId].askSeconds };
}

/** The brief's target for a stated length, in milliseconds: the length give or take 15%, kept inside the format's range. */
export function targetForDuration(formatId: NewProductionFormat, seconds: number): { min: number; max: number } {
  const { min, max } = durationRange(formatId);
  return { min: Math.max(min, Math.round(seconds * (1 - LENGTH_SPREAD))) * 1000, max: Math.min(max, Math.round(seconds * (1 + LENGTH_SPREAD))) * 1000 };
}

/**
 * The least room between the shortest and the longest length a person sets
 * (#558): what the usual spread leaves on one side alone, which is all a
 * length at the end of its format's range has. A script is refused outside
 * its target, so a narrower one mostly buys refusals.
 */
export function leastRangeWidth(seconds: number): number {
  return Math.floor(seconds * LENGTH_SPREAD);
}

/** Why a shortest and longest length cannot be used with a length of `seconds`, or null: outside the format, not around the length, or too close together. */
export function rangeProblem(formatId: NewProductionFormat, seconds: number, range: SecondsRange): "format" | "length" | "narrow" | null {
  const ask = durationRange(formatId);
  if (range.min < ask.min || range.max > ask.max) return "format";
  if (range.min > seconds || range.max < seconds) return "length";
  return range.max - range.min < leastRangeWidth(seconds) ? "narrow" : null;
}

/**
 * The length a video is written to, in seconds: the one asked for, or the
 * middle of the range set around it (#558), which is what the script's words
 * and the playbook's balance are counted from (`scriptBudget`, `playbookFacts`).
 */
export function aimedSeconds(seconds: number, range: SecondsRange | null | undefined): number {
  return range ? Math.round((range.min + range.max) / 2) : seconds;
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
  const { durationSeconds: seconds, durationRange: range } = input;
  const target = seconds === undefined ? null : range ? { min: range.min * 1000, max: range.max * 1000 } : targetForDuration(input.format ?? "instagram-reel", seconds);
  return {
    ...base,
    workflow: input.fromCollection ? "hybrid" : "script",
    stage: "brief",
    brief: {
      ...base.brief,
      objective: { value: input.instruction, source: "explicit", at: input.at },
      ...(input.playbook ? { playbook: input.playbook } : {}),
      ...(target ? { targetDurationMs: target } : {}),
    },
    voice: input.voice ?? null,
  };
}
