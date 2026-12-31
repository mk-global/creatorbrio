/**
 * The Thumbnail Library's records (#609), shared by the server and the page.
 *
 * Four things are kept apart, and never shown as one another:
 * - a REFERENCE is one picture somebody made, with what was understood of it;
 * - a PATTERN is a creative technique seen in references, in words of our own;
 * - a pattern's LAYOUT is where its parts stand: a sketch, not a design;
 * - a TEMPLATE is a layout a person opened, with words and colours to edit.
 */

import type { ImageValue } from "@/lib/video/motion/types";

/** What a reference's picture is. A frame is never called a thumbnail; one that is `shown` was presented inside a video, and cut out of it. */
export const PICTURE_KINDS = ["published", "picture", "cover", "frame", "shown"] as const;
export type PictureKind = (typeof PICTURE_KINDS)[number];

export const FIELDS = ["film_tv", "explainer", "science", "business", "history", "technology", "psychology", "wellness", "news", "sport", "gaming", "food", "travel", "lifestyle", "other"] as const;
export type Field = (typeof FIELDS)[number];

export const COMPOSITIONS = ["subject_left", "subject_right", "subject_centre", "split", "several", "full_scene", "object_alone", "words_only"] as const;
export type Composition = (typeof COMPOSITIONS)[number];

/** How a picture and its title share the work. */
export const TITLE_RELATIONS = ["completes", "contrasts", "illustrates", "repeats"] as const;
export type TitleRelation = (typeof TITLE_RELATIONS)[number];

export const TEXT_ROLES = ["none", "verdict", "question", "number", "name", "label", "quote", "statement"] as const;
export type TextRole = (typeof TEXT_ROLES)[number];

export const LEGIBILITY = ["clear", "partly", "lost"] as const;
export type Legibility = (typeof LEGIBILITY)[number];

/** What was understood of one reference. An interpretation, never a measurement of how it performed. */
export interface Study {
  /** The creative idea: what is shown and what it makes a viewer wonder. */
  idea: string;
  /** What a viewer expects the video to give. */
  promise: string;
  /** Why it might draw attention. */
  draws: string;
  /** How title and picture share the work; null without a title. */
  title: { relation: TitleRelation; how: string } | null;
  /** Words on the picture: how many, and what they do. */
  text: { words: number; role: TextRole };
  /** People who matter in it: 0, 1, 2, or 3 for more. */
  people: number;
  /** The feeling it shows or gives, in a word or two. */
  feeling: string;
  composition: Composition;
  field: Field;
  /** Whether its idea survives at the size a phone shows it. */
  small: Legibility;
}
export const STUDY_TEXTS = ["idea", "promise", "draws", "feeling"] as const;

/** What is measured of a picture on this computer, without a model. */
export interface Look {
  /** Of the picture's bytes. */
  bytes: string;
  /** 64 bits that nearly the same pictures share, in hexadecimal. */
  print: string;
  /** Its colours on a grid of 8 by 5, as `rrggbb` run together: what similar compositions are found by. */
  grid: string;
  /** Up to four colours it is made of, the largest first. */
  colours: string[];
  /** 0 to 100. */
  brightness: number;
  contrast: number;
  colourfulness: number;
}

/** What YouTube's own service said of a video. Kept at most 30 days, as its terms ask. */
export interface YouTubeFacts {
  views: number | null;
  publishedAt: string | null;
  seconds: number | null;
  /** When YouTube said it. */
  readAt: string;
}

/** What a thumbnail is in the video that shows it (#613). */
export const SHOWN_AS = ["example", "before", "after", "version", "in_progress", "concept", "passing"] as const;
export type ShownAs = (typeof SHOWN_AS)[number];

/** One time a video showed this thumbnail. The same one may be shown by several videos. */
export interface Showing {
  /** The kept record of that video, and which of its examples this is. */
  viewing: string;
  n: number;
  /** What the person calls the file. */
  video: string;
  /** The moment its picture was taken from, and from when to when it was on screen. */
  atUs: number;
  fromUs: number;
  untilUs: number;
  /** Where it stood in the video's picture, in percent from the upper left corner. */
  box: [x: number, y: number, w: number, h: number];
  as: ShownAs;
  /** The thumbnails of one video that belong together, such as an original and its improved version. */
  set: string | null;
  /** What hides a part of it, in a few words; empty when all of it can be seen. */
  covered: string;
  /** Where in the moment the thing that hides it stands, in percent of the video's picture. */
  over?: Showing["box"];
  /** What the presenter says of it: their claim, in short. */
  says: string;
  /** False while it is not certain that this is a thumbnail at all, or where it ends. */
  sure: boolean;
}

export interface ThumbnailReference {
  id: string;
  kind: PictureKind;
  /** The public video it belongs to. Its picture is shown from YouTube and never kept. */
  videoId: string | null;
  title: string | null;
  channel: string | null;
  /** A picture a person gave: what they call the file. */
  name: string | null;
  look: Look;
  facts?: YouTubeFacts;
  /** The videos it was shown in. */
  shown?: Showing[];
  /** The collections it came with. */
  sources: string[];
  study: Study | null;
  /** The parts of the study the person put right; studying again leaves them. */
  corrected?: string[];
  /** By which version of the study it was read. */
  studiedBy?: string;
  /** It looks the same as this one, whose study it shares. */
  sameAs?: string;
  patterns: string[];
  /** Techniques its study met that no pattern was made of yet. */
  drafts?: { key: string; name: string; what: string }[];
  /** The person asked for it to be studied anew; until then its study stands. */
  again?: true;
  /** Why it could not be studied. */
  problem: string | null;
  /** The person's verdict. A discarded one is kept out of everything, and stays so when it is met again. */
  verdict: "kept" | "discarded" | null;
  note: string;
  addedAt: string;
}

/** What a lesson rests on: what anybody can see in the pictures, what the presenter says, or what Claude concludes. */
export const BASES = ["seen", "claimed", "inferred"] as const;
export type Basis = (typeof BASES)[number];

/** Something a video teaches about thumbnails (#613). It stands beside others that say the opposite: each says when it holds, and none is a rule. */
export interface Lesson {
  id: string;
  text: string;
  basis: Basis;
  /** It says how something performed, which nobody can check from here. */
  performance?: true;
  /** What it is for, or when it holds; empty when that was not said. */
  applies: string;
  patterns: string[];
  /** What it was shown with. A video on YouTube gives no pictures, only their moments. */
  examples: { what: string; as: ShownAs; atUs: number; referenceId: string | null }[];
  /** Where it comes from: the kept record, its number there, and the moment. */
  from: { viewing: string; n: number; video: string; videoId: string | null; atUs: number };
  sources: string[];
  /** The parts the person put right. */
  corrected?: string[];
  addedAt: string;
}
export const LESSON_TEXTS = ["text", "applies"] as const;

export const SLOT_ROLES = ["background", "subject", "second", "object", "headline", "number", "label", "mark"] as const;
export type SlotRole = (typeof SLOT_ROLES)[number];
/** One part of a layout, in percent of the picture. */
export interface Slot {
  role: SlotRole;
  x: number;
  y: number;
  w: number;
  h: number;
  /** What goes there, in general words. */
  note: string;
}

/** A technique. Seen in one picture it is an idea, and only named and told; seen in a second it is written up. */
export interface Pattern {
  id: string;
  name: string;
  /** The family of related techniques it belongs to. */
  family: string;
  /** The technique, in a way any subject could use. */
  what: string;
  /** Why it may work. */
  why: string;
  /** How to make an original one. */
  make: string;
  /** When it would be the wrong choice. */
  avoid: string;
  /** What the title does beside it. */
  title: string;
  fits: Field[];
  layout: Slot[];
  /** What the person thinks of it, for every brand. */
  preference: "preferred" | "avoided" | null;
  corrected?: string[];
  createdAt: string;
  updatedAt: string;
}
export const PATTERN_TEXTS = ["name", "family", "what", "why", "make", "avoid", "title"] as const;
export type PatternText = (typeof PATTERN_TEXTS)[number];

export const SOURCE_KINDS = ["videos", "channel", "pictures", "folder", "video_file", "research"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** Something that was asked for and did not become a reference. */
export interface LeftOutItem {
  what: string;
  why: string;
}

export interface Usage {
  calls: number;
  /** At list prices, as the CLI reports it: a measure of plan use, never a bill. */
  estimatedUsd: number;
  /** Requests to Gemini's free service, for videos on YouTube. */
  watched?: number;
  /** Calls stopped because they had begun to run on something other than the plan, such as paid extra usage. */
  outside?: number;
}

/** One request to learn from something, with how far it got. */
export interface Source {
  id: string;
  kind: SourceKind;
  name: string;
  /** What the person gave: an address, a place on this computer, or words. */
  request: string;
  /** What the person wants from a video they named. */
  wish?: string;
  /** The kept record of the video it looked inside. */
  viewing?: string;
  /** The most references to take. */
  limit: number;
  status: "running" | "done" | "stopped" | "failed";
  stage: "waiting" | "finding" | "watching" | "taking" | "looking" | "studying" | "patterns" | null;
  /** References it brought, those already known included. */
  found: number;
  /** Of them, those that needed no study: known before, or the same picture. */
  known: number;
  studied: number;
  /** Those that could not be studied; each says why. */
  unstudied?: number;
  /** Patterns that were new to the library, and known ones it added examples to. */
  newPatterns: number;
  metPatterns: number;
  /** What it taught about thumbnails, in lessons. */
  lessons?: number;
  leftOut: LeftOutItem[];
  /** What was found out about the request, in words, such as how complete a channel is. */
  note: string | null;
  error: { code: string; message: string } | null;
  usage: Usage;
  /** How long the work took, waiting aside. */
  ms: number;
  createdAt: string;
  updatedAt: string;
}

/** A layout a person opened, with everything in it to change. */
export interface TemplatePart extends Slot {
  id: string;
  /** Its words; empty for a part that holds a picture. */
  text: string;
  /** Which of the template's colours it is drawn in. */
  colour: "ground" | "ink" | "accent";
  /** The picture that stands in it: a photograph or a moment of a video in the person's own media library. */
  picture: ImageValue | null;
}
export interface Template {
  id: string;
  name: string;
  /** The pattern it was begun from. */
  patternId: string | null;
  brandId: string | null;
  colours: { ground: string; ink: string; accent: string };
  font: string;
  parts: TemplatePart[];
  createdAt: string;
  updatedAt: string;
}

/** A source as the page reads it, and the library: pictures' own bytes are never in it. */
export interface ThumbnailLibraryView {
  references: ThumbnailReference[];
  patterns: Pattern[];
  sources: Source[];
  lessons: Lesson[];
  templates: Template[];
  /** Whether a YouTube key is set, with which a channel's whole list and public views can be read. */
  youtube: boolean;
  /** Whether Gemini is set up, which watches a public YouTube video. */
  watches: boolean;
}

export const LIMITS = {
  upload: 60,
  parts: 14,
  /** References of one request, and what the page offers. */
  perRequest: 500,
  usual: 50,
  choices: [25, 50, 100, 200, 500],
  request: 600,
  note: 600,
  text: 400,
  name: 80,
} as const;

export const hasWords = (role: SlotRole): boolean => role === "headline" || role === "number" || role === "label";

/** The address of a video's picture on YouTube: `large` may not exist for an old one, `usual` always does. */
export const youtubePicture = (videoId: string, size: "large" | "usual" = "usual"): string => `https://i.ytimg.com/vi/${videoId}/${size === "large" ? "maxresdefault" : "hqdefault"}.jpg`;
