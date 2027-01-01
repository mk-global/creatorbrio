/** What the Motion Graphics Library keeps of a graphic, and what the page and the server exchange about it (#528). */
import type { PictureRecipe } from "@/types/picture";
import type { LayoutWarning } from "./layout";
import type { Area, LearnedFrom, TechniqueUse } from "./reference-types";
import type { MotionDesign, MotionValues, StyleOverride } from "./types";

/** How many described techniques are read in one call for what a video can use them for (#615). */
export const TECHNIQUES_A_CALL = 6;

export const CATEGORIES = ["character", "title", "lower-third", "timeline", "comparison", "statistic", "quote", "list", "explainer", "wellness", "transition", "effect", "other"] as const;
export type MotionCategory = (typeof CATEGORIES)[number];

/** What a graphic is for, in words an editor, a person or later an automatic one, can choose by. */
export interface MotionEditorial {
  /** What it does for the viewer. */
  purpose: string;
  /** When it is the right choice. */
  useWhen: string;
  /** When it is not. */
  avoidWhen: string;
  mood: string[];
  energy: "calm" | "medium" | "high";
}

/** Everything about how a graphic looks and what it says by default; what a version keeps. */
export interface MotionContent {
  design: MotionDesign;
  values: MotionValues;
  style: StyleOverride;
  speed: number;
}

export interface MotionVersion {
  revision: number;
  /** What was asked for, or what was done, in words. */
  note: string;
  by: "starter" | "assistant" | "person";
  at: string;
  content: MotionContent;
}

export interface LibraryGraphic {
  format: 1;
  id: string;
  name: string;
  description: string;
  category: MotionCategory;
  tags: string[];
  editorial: MotionEditorial;
  /** A name the person groups graphics under. */
  collection: string | null;
  favourite: boolean;
  /** The brand it was made for; null for every brand. */
  brandId: string | null;
  /** The graphic it is a variation of. */
  parentId: string | null;
  origin: "starter" | "created" | "variation";
  /** The animation in a video its technique was learned from (#529). */
  learnedFrom?: LearnedFrom;
  revision: number;
  content: MotionContent;
  /** How the current state came to be; absent for a graphic's first. */
  latest?: { note: string; by: MotionVersion["by"] };
  /** How often the current state was put right after it was first shown, so a page that shows it knows to draw it again. */
  polished?: number;
  /** Earlier states, the oldest first; bounded. */
  versions: MotionVersion[];
  createdAt: string;
  updatedAt: string;
}

/** A graphic as the library's cards need it. */
export type GraphicSummary = Pick<LibraryGraphic, "id" | "name" | "description" | "category" | "tags" | "collection" | "favourite" | "brandId" | "parentId" | "origin" | "revision" | "updatedAt"> & { durationSeconds: number };

/** A graphic as its own page needs it: its versions without their content. */
export type GraphicView = Omit<LibraryGraphic, "versions"> & { versions: Omit<MotionVersion, "content">[] };

/** What a person may change of how a graphic is filed. */
export type GraphicDetails = Partial<Pick<LibraryGraphic, "name" | "description" | "category" | "tags" | "collection" | "favourite" | "brandId">>;
/** What a person may set of a graphic by hand. */
export type MotionByHand = Partial<Pick<MotionContent, "values" | "style" | "speed">>;

/** A graphic as a document to show in a sandboxed frame. */
export interface MotionPreviewView {
  html: string;
  frames: number;
  fps: number;
  posterFrame: number;
  /** What does not fit, as the layout found it. */
  warnings: LayoutWarning[];
}

/** `study` reads one animation in a reference video; `search` finds the best ones in a whole video and makes each (#529). */
export type JobKind = "create" | "change" | "variation" | "study" | "search" | "research" | "techniques";
/** The kinds that make one graphic. */
export type MakeKind = Exclude<JobKind, "study" | "search" | "research" | "techniques">;
export type JobStage = "waiting" | "searching" | "watching" | "overloaded" | "choosing" | "studying" | "comparing" | "finding" | "designing" | "checking" | "looking" | "saving" | "applying";
export interface MotionJob {
  id: string;
  kind: JobKind;
  instruction: string;
  brandId: string | null;
  /** The graphic it changes or varies. */
  graphicId: string | null;
  /** The reference video it is about, and the animation in it; a search names no animation. For a research, the one it is working on now. */
  reference?: { id: string; animationId: string | null };
  /** It changes or varies a graphic that was learned from a video, and is compared with that video. */
  compared?: true;
  /** How many graphics a search makes, or how many parts of the video or videos are looked through first, and how many are done with. */
  progress?: { done: number; total: number; of?: "videos" | "parts" | "techniques" };
  /** A search for every different graphic of the video (#606). */
  all?: true;
  /** The video is on the web, so Gemini watches it (#530). */
  web?: true;
  /** The research into a subject it works on (#530). */
  researchId?: string;
  status: "running" | "done" | "failed" | "cancelled";
  stage: JobStage;
  /** The graphic it made or changed, once saved: before its last look, so it can already be used. */
  resultId: string | null;
  error: { code: string; message: string } | null;
  /** What the maker says about it, for the person. */
  note: string | null;
  /** What it has used so far; absent before its first call. */
  usage?: MotionUsage;
  createdAt: string;
  updatedAt: string;
}

/** Calls to Claude on the person's subscription, and what they would have cost at list prices: an estimate, never a bill. */
export interface MotionUsage {
  calls: number;
  estimatedUsd: number;
  /** Of `calls`, those stopped before they said what they used. */
  unpriced: number;
  /** Of `unpriced`, those stopped because they did not run on the plan alone. */
  outside?: number;
  /** Requests to Gemini to watch public videos (#530), answered or not. */
  watched?: number;
}
/** What the requests of one calendar month (UTC) used. */
export interface MonthUsage extends MotionUsage {
  month: string;
  requests: number;
}

/**
 * What a described technique came to in the editor (#615): a recipe the
 * picture is drawn with, or how it is done with the editor's ordinary
 * changes, or why it cannot be done here yet. `misses` says what of the
 * technique a recipe leaves out.
 */
export interface TechniqueWorks {
  /** The version of what was asked for it (`RECIPE_VERSION`). */
  version: number;
  recipe?: PictureRecipe;
  misses?: string;
  how?: string;
  cannot?: string;
}

/**
 * A technique the library knows but has no template of (#608): it changes the
 * footage itself, or is a decision of the editor. It says exactly how it works
 * and what can be set, and is never offered as something that can be rendered.
 */
export interface LibraryTechnique {
  format: 1;
  id: string;
  area: Exclude<Area, "graphic">;
  name: string;
  /** What happens, and what it does for the viewer. */
  summary: string;
  /** When an editor would reach for it. */
  purpose: string;
  /** What moves or changes, in order, each with its time. */
  steps: string[];
  look: string;
  notes: string[];
  /** How long it took where it was read. */
  seconds: number;
  use: Omit<TechniqueUse, "drawn">;
  /** What the editor can do with it (#615); absent while nobody has looked. */
  works?: TechniqueWorks;
  /** Where it was seen, the first one being where it was read; the videos stay where they are. */
  seenIn: LearnedFrom[];
  favourite: boolean;
  createdAt: string;
  updatedAt: string;
}
