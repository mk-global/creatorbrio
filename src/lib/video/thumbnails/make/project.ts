/**
 * The records of making thumbnails (#614), shared by the server and the page.
 *
 * A PROJECT is one video's packaging: what it is about, the pictures at hand
 * and a few CONCEPTS. A concept is one reason to click: its idea, its titles
 * and its design in VERSIONS, none of which is ever changed; going back only
 * says which one is current. A TEMPLATE is a design kept to begin others from.
 */
import type { Usage } from "../types";
import type { Design } from "./design";

/** In percent of a picture, from its upper left corner. */
export type Part = [x: number, y: number, w: number, h: number];

/**
 * Where a picture came from. `made` is the only kind a model drew; a cut-out
 * is part of the picture it was cut from, and nothing in it was drawn again.
 */
export const ASSET_KINDS = ["given", "film", "made", "cut", "logo"] as const;
export interface Asset {
  id: string;
  kind: (typeof ASSET_KINDS)[number];
  /** What it shows, or what its file is called. */
  name: string;
  width: number;
  height: number;
  /** Faces in it, as this computer finds them. */
  faces: Part[];
  from?: {
    /** The asset it was cut from, and the part of it that was taken. */
    asset?: string;
    part?: Part;
    video?: string;
    atUs?: number;
    mediaId?: string;
    /** What the image service was asked for. */
    prompt?: string;
    model?: string;
  };
  addedAt: string;
  /** Brought by a template, and not one the person gave for this video. */
  template?: true;
}

/** A project's pictures with those of a template that it does not have yet, marked as the template's. */
export const withTemplateAssets = (assets: readonly Asset[], theirs: readonly Asset[]): Asset[] => [...assets, ...theirs.filter((a) => !assets.some((o) => o.id === a.id)).map((a) => ({ ...a, template: true as const }))];

/** A picture a concept needs, and what came of it. */
export interface Wish {
  /** What the design calls it until it is there. */
  key: string;
  from: "film" | "given" | "find" | "make";
  /** `film`: its number on the sheets of the video. */
  frame?: number;
  /** `given`: the asset. */
  asset?: string;
  /** `find` and `make`: what to look for or make; otherwise what is wanted of it. */
  words: string;
  /** Only this part of it. */
  part?: Part;
  /** The subject without its background. */
  cut?: true;
  /** `make`: how it is to look, and its shape. */
  style?: "photorealistic" | "editorial" | "conceptual";
  shape?: "16:9" | "1:1" | "4:5";
  /** What it became, or why it could not be had. */
  got?: string;
  problem?: string;
}

export interface Version {
  id: string;
  /** The version it was made from. */
  parent: string | null;
  design: Design;
  /** What was done, in a few words. */
  said: string;
  by: "made" | "asked" | "hand";
  at: string;
}

export interface Concept {
  id: string;
  name: string;
  /** Why somebody would click, and how the picture says it. */
  idea: string;
  why: string;
  titles: string[];
  /** The title it is shown with. */
  title: string;
  patterns: { id: string; name: string }[];
  /** How the picture is to be arranged; for whoever designs it. */
  plan: string;
  wishes: Wish[];
  versions: Version[];
  current: string | null;
  /** The concept it is a variation of. */
  of?: string;
  /** How far it is: planned, its pictures ready, designed, or looked at once more. */
  state: "planned" | "pictured" | "designed" | "looked";
  problem?: string;
  createdAt: string;
}

/** One thing that was asked for in words, and what came of it. */
export interface Turn {
  id: string;
  conceptId: string;
  words: string;
  /** The part of the design it was about, when one was chosen. */
  layerId?: string;
  state: "working" | "done" | "failed" | "stopped";
  said: string;
  /** The names of the parts that were changed. */
  touched: string[];
  version?: string;
  /** Concepts it made. */
  made?: string[];
  /** A preference it seems to show, offered to be kept for the brand. */
  keep?: string;
  kept?: true;
  at: string;
  /** The process working on it; absent on a turn asked before it was recorded, which counts as left behind once nothing here works on it. */
  pid?: number;
}

/** What is known of the video, worked out once and used again for every further concept. */
export interface Story {
  about: string;
  /** What makes it worth a click: a contradiction, a consequence, a decision, a hidden mechanism. */
  interest: string;
  audience: string;
  feeling: string;
}

export const STAGES = ["waiting", "reading", "thinking", "pictures", "designing", "looking"] as const;
export interface Work {
  state: "running" | "done" | "stopped" | "failed";
  stage: (typeof STAGES)[number] | null;
  /** How many concepts are asked for, and anything the person said about them. */
  count: number;
  words: string;
  /** Whether the ideas asked for are stored, which decides what going on still owes; absent on a record from before it was kept, which is judged by what is waiting. */
  thought?: boolean;
  error: { code: string; message: string } | null;
  pid: number;
  startedAt: string;
}

export interface Brief {
  /** What the person said it is about. */
  words: string;
  title: string;
  /** The title is decided: concepts complete it and propose no other. */
  titleLocked: boolean;
  script: string;
  productionId: string | null;
  /** The name of a video on this computer; where it lies stays on the server. */
  video: string | null;
  /** A collection of the media library whose moments may be looked for. */
  collectionId: string | null;
  /** Patterns the person wants used. */
  patternIds: string[];
  /** A thumbnail to be made better. */
  rework: string | null;
  templateId: string | null;
}

export interface Project {
  id: string;
  name: string;
  brandId: string | null;
  brief: Brief;
  story: Story | null;
  assets: Asset[];
  /** The moments of the video that were looked at, by their number. */
  frames: { n: number; atUs: number }[];
  concepts: Concept[];
  talk: Turn[];
  work: Work | null;
  /** What could not be used, and what was done instead. */
  notes: string[];
  usage: Usage;
  ms: number;
  createdAt: string;
  updatedAt: string;
}

/** A project in a list: enough to show it. */
export interface ProjectCard {
  id: string;
  name: string;
  brandId: string | null;
  productionId: string | null;
  design: Design | null;
  title: string;
  concepts: number;
  work: Work | null;
  updatedAt: string;
}

export interface DesignTemplate {
  id: string;
  name: string;
  brandId: string | null;
  design: Design;
  /** Its pictures, kept with it. */
  assets: Asset[];
  createdAt: string;
}

export const MAKE_LIMITS = { words: 4_000, script: 60_000, title: 100, name: 80, ask: 1_000, given: 12, usual: 3, most: 6, concepts: 24, versions: 150, talk: 200, upload: 40 * 1024 * 1024 } as const;

export const currentOf = (concept: Concept): Version | null => concept.versions.find((v) => v.id === concept.current) ?? null;
/** What undoing leads to, and what doing it again does: the newest of what was made from the current version. */
export const before = (concept: Concept): string | null => {
  const parent = currentOf(concept)?.parent;
  return parent && concept.versions.some((v) => v.id === parent) ? parent : null;
};
export const after = (concept: Concept): string | null => concept.versions.filter((v) => v.parent === concept.current).at(-1)?.id ?? null;

/** Adds a version made from the current one. The oldest that nothing depends on any more go when there are too many. */
export function addVersion(concept: Concept, version: Omit<Version, "parent">): void {
  concept.versions.push({ ...version, parent: concept.current });
  concept.current = version.id;
  while (concept.versions.length > MAKE_LIMITS.versions) concept.versions.splice(1, 1);
}

export const assetAddress = (id: string, small = false): string => `/api/video/thumbnails/make/pictures/${id}${small ? "?small=1" : ""}`;
