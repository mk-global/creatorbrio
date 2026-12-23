/**
 * What the usage report is made from and what it says (#514): how a video's
 * time is shared between the narrator, the film and original work, measured
 * on the compiled render plan. How each number is worked out is in
 * `docs/architecture/video-usage-report.md`.
 *
 * Every length on the timeline is in whole frames, so the parts always add up
 * to the whole. The report describes a video; it never judges its rights and
 * never stops an export.
 */
import type { FrameRate } from "@/types/production";
import type { PlaybookPictures } from "@/types/playbook";

/** Where a media the plan uses came from, as far as its records say (`originOf`). */
export type UsageOrigin = "source" | "narration" | "graphic" | "own" | "unknown";

/** When words are said in a media, in its own time. */
export interface UsageSpeech {
  words: ReadonlyArray<{ startUs: number; endUs: number }>;
  /** Where a sentence ends, in order: places an excerpt can stop without cutting a line. */
  sentenceEndsUs: readonly number[];
  /** Whether each word was timed by listening; false for words spread over a subtitle's time on screen. */
  exact: boolean;
}

/** What the measurement needs to know of one media. */
export interface UsageMedia {
  origin: UsageOrigin;
  /** Its name, as the person reads it. */
  label: string;
  /** Absent when there is no transcript of it, or none was needed. */
  speech?: UsageSpeech;
  /** Whether its picture may be partly transparent, so what is under it may show through. */
  seeThrough?: boolean;
}

/** `estimated` when some of the number rests on something not measured, such as film with no transcript. */
export interface Measure {
  frames: number;
  basis: "measured" | "estimated";
}

export const SOUND_KEYS = ["narrator", "dialogue", "otherSource", "otherSound", "none"] as const;
export type SoundKey = (typeof SOUND_KEYS)[number];
export const PICTURE_USE_KEYS = ["dialogue", "moving", "stills", "graphics", "other", "unknown", "black"] as const;
export type PictureUseKey = (typeof PICTURE_USE_KEYS)[number];

/** A stretch of the timeline showing or playing one unbroken passage of a source, however it is cut. */
export interface Passage {
  startFrame: number;
  endFrame: number;
  mediaId: string;
  /** The clip it starts in. */
  clipId: string;
}

export interface Excerpts {
  count: number;
  /** How much of the source is used, each moment counted once however often it is shown. */
  distinctUs: number;
  longest: Passage | null;
}

export type UsageNoteKind = "no_transcript" | "subtitle_times" | "own_sound" | "unknown_origin" | "see_through";

export interface UsageSuggestion {
  kind: "long_quote" | "repeat" | "long_stretch" | "target";
  /** What was seen. */
  text: string;
  /** What could be done about it. */
  action: string;
  /** Where to look. */
  frame: number;
  clipId: string | null;
}

/** What the video's playbook aims for, in percents of its length. */
export interface UsageTargets {
  sound: { narrator: number; dialogue: number; withoutSpeech: number };
  pictures?: PlaybookPictures;
}

export interface UsageReport {
  fps: FrameRate;
  durationFrames: number;
  /** Every frame in exactly one, in the order of `SOUND_KEYS`: the first that applies. */
  sound: Record<SoundKey, Measure>;
  /** Frames with no words of the narrator or the film: the last three kinds of sound together. An estimate when some of it is the person's own sound, which may hold words. */
  withoutSpeech: Measure;
  /** Frames in which the narrator speaks over the film's own words, counted above as the narrator. */
  overlapFrames: number;
  /** Every frame in exactly one, by the frontmost picture. */
  picture: Record<PictureUseKey, Measure>;
  /** Everything taken from a source: its dialogue footage, moving footage and stills. */
  sourcePicture: Measure;
  excerpts: Excerpts;
  quotes: Excerpts;
  targets: UsageTargets | null;
  suggestions: UsageSuggestion[];
  /** What the numbers could not be sure of, and for which media. */
  notes: Array<{ kind: UsageNoteKind; labels: string[] }>;
}
