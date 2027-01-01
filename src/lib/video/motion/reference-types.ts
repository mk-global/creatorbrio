/**
 * What is kept of a reference video, and of the animations studied in it
 * (#529). Shared by the page and the server. No picture of a reference is ever
 * kept, and its place on this computer never leaves the server.
 */

export const REFERENCE_LIMITS = {
  /** The longest stretch one examination looks at. It limits an examination, never the video. */
  stretchUs: 8_000_000,
  shortestUs: 300_000,
  /** The highest number of techniques a person can ask for in one search, or name in it, and the most looked for in one video of a research. Only asking for all of them, which nothing does by itself, has no total (#606). */
  finds: 8,
  steps: 16,
  step: 300,
  summary: 700,
  ask: 500,
} as const;
/** How many graphics a search makes unless the person says another number. */
export const DEFAULT_FINDS = 5;

/** How an animation works, in plain words: what a designer needs to make another one that moves this way. */
export interface Technique {
  /** What kind of animation it is, never what this one says. */
  name: string;
  /** What happens and what it does for the viewer. The person's to correct. */
  summary: string;
  /** What moves, in order, each with its time from the graphic's own start. The person's to correct. */
  steps: string[];
  /** Arrangement, scale and character of the type, without any content. */
  look: string;
  over: "footage" | "full";
  /** What could not be seen for certain, or cannot be made the same way here. */
  notes: string[];
  /** When the graphic is there, from the start of the stretch. */
  fromUs: number;
  toUs: number;
  /** It was already there when the stretch began, or still there when it ended, so that arrival or exit was not seen. */
  startsBefore: boolean;
  endsAfter: boolean;
  /** The lines of it the person wrote; there once they corrected anything. */
  corrected?: string[];
}

/** How a technique is used, beside how it works (#608). */
export interface TechniqueUse {
  /** All of it is laid over or cut between the footage; false when the footage itself has to be changed. */
  drawn: boolean;
  /** What an editor sets when using it. */
  settings: { name: string; value: string; range: string }[];
  useWhen: string;
  avoidWhen: string;
  mood: string[];
  energy: "calm" | "medium" | "high";
}

/** What belongs to the reference and must not appear in a graphic: phrases read in it, and names, titles and marks. */
export interface LeftOut {
  words: string[];
  marks: string[];
}

export type StudyProblem = "no_graphic" | "unreadable" | "failed";

export interface ReferenceAnimation {
  id: string;
  startUs: number;
  endUs: number;
  /** What a search saw there; null when the person pointed at it. */
  why: string | null;
  technique: Technique | null;
  /** Changes with every study and correction. */
  revision: number;
  /** Why there is no technique, or no graphic from it. */
  problem: { code: StudyProblem; message: string } | null;
  /** The latest graphic made from it. */
  graphicId: string | null;
  /** Other moments of the video where a search for all graphics saw the same animation (#606). */
  alsoUs?: number[];
  /** What the library already has that works this way, so that nothing was made (#606): a graphic, or a technique that is described (#608). */
  covered?: { graphicId?: string; techniqueId?: string; name: string };
  /** Its graphic was not looked at after it was made (#606). */
  unseen?: true;
  /** What a look through the whole video found it to be (#608); absent for a moment the person pointed at. */
  found?: Discovery;
  /** How it is used, read with how it works (#608). */
  use?: TechniqueUse;
  /** The technique it is kept as in the library, because it changes the footage itself and is no graphic (#608). */
  techniqueId?: string;
}

/** One distinct technique of a video, before it is studied. */
export interface Discovery {
  area: Area;
  name: string;
  purpose: string;
  /** 1 to 5: how useful it is in other videos. */
  worth: number;
  /** The other designed moments that were taken for the same technique, so that a person can check it. */
  same: { atUs: number; what: string }[];
}

export interface ReferenceSearch {
  /** How many techniques to make at most; null for every one that fits (#606). */
  count: number | null;
  /** What the person asked to look for; empty for the best ones. */
  ask: string;
  /** Only techniques of these kinds (#608); absent for every kind. */
  areas?: Area[];
  /** The brand its graphics are for; null for every brand. */
  brandId: string | null;
  /** What was asked for has been chosen from what the video holds. */
  looked: boolean;
  /** The animations that were chosen, the best first. */
  found?: string[];
  /** Stretches of the video that could not be looked through, though it was tried twice. */
  missed?: Stretch[];
}
/**
 * What a creative technique is (#608): something designed that is drawn, how
 * one shot becomes the next, a treatment of a shot, or a decision of the
 * editor that nothing is drawn for.
 */
export const AREAS = ["graphic", "transition", "effect", "editing"] as const;
export type Area = (typeof AREAS)[number];

/** How a video is cut, measured on this computer (#608); lengths in seconds. A tenth of its shots is shorter than `shortShot` and a tenth longer than `longShot`. */
export interface FilmRhythm {
  seconds: number;
  shots: number;
  medianShot: number;
  shortShot: number;
  longShot: number;
  /** Changes from one picture to the next that are more than a bare cut. */
  changes: number;
}
export interface Stretch {
  startUs: number;
  endUs: number;
}

/** Whether a search has still to come to an animation it found. */
export const isLeft = (a: Pick<ReferenceAnimation, "graphicId" | "problem" | "covered" | "techniqueId">): boolean => !a.graphicId && !a.problem && !a.covered && !a.techniqueId;

/** A reference as the page sees it. */
export interface ReferenceView {
  id: string;
  name: string;
  /** A public video on the web (#530); null for one on this computer. */
  web: { videoId: string; channel: string } | null;
  /** How long it is; null for a video on the web nobody has watched whole. */
  durationUs: number | null;
  /** The upright size of its picture. */
  width: number;
  height: number;
  search: ReferenceSearch | null;
  /** What is known of the whole video, once it was looked through (#608): it is never looked through again. */
  film: { rhythm: FilmRhythm | null } | null;
  animations: ReferenceAnimation[];
  createdAt: string;
  updatedAt: string;
}

/** What a graphic says of the reference it was learned from; it stands by itself when the reference is forgotten. */
export interface LearnedFrom {
  referenceId: string;
  animationId: string;
  /** The video's file name, or its title. */
  name: string;
  /** The public video it was, and whose. */
  web?: { videoId: string; channel: string };
  startUs: number;
  endUs: number;
  technique: string;
}

/**
 * About how many calls to Claude learning from a video takes (#608): one for
 * every four minutes of it and one to sort what was seen, unless that is known
 * already, and then two for every three techniques, which are made several
 * together. An estimate for the person; what bounds a run is in `learning.ts`.
 */
export const learnCalls = (techniques: number, lookSeconds: number | null = null): number => (lookSeconds === null ? 0 : Math.ceil(lookSeconds / 252) + 1) + Math.ceil((techniques * 2) / 3);

/** The most calls a search makes by itself to find what videos can use the described techniques for (#615); the rest waits for the button. */
export const SEARCH_WORKS_CALLS = 12;

/** The most requests to Gemini: one to look through a public video, and one for each graphic found. An overloaded Gemini may be asked each of them again. */
export const watchCalls = (count: number, looked = false): number => count + (looked ? 0 : 1);
/** The most calls to Claude that making this many graphics takes. */
export const makeCalls = (count: number): number => count * 5;

/** A moment of a video as people write it: 1:23.4 */
export function clock(us: number): string {
  const tenths = Math.round(us / 1e5);
  const [h, m, s] = [Math.floor(tenths / 36_000), Math.floor(tenths / 600) % 60, (tenths % 600) / 10];
  return `${h > 0 ? `${h}:${String(m).padStart(2, "0")}` : m}:${s.toFixed(1).padStart(4, "0")}`;
}

type Reported = Pick<ReferenceAnimation, "id" | "graphicId" | "problem" | "covered" | "techniqueId" | "unseen">;
/** What came of what was asked of a video, in words for the person. */
export function foundReport({ ask, count, found = [], missed = [] }: Pick<ReferenceSearch, "ask" | "found" | "missed"> & { count?: number | null }, animations: readonly Reported[]): string {
  const all = animations.filter((a) => found.includes(a.id));
  const n = (count: number, one: string, many: string) => (count === 0 ? [] : [`${count} ${count === 1 ? one : many}`]);
  const sum = (is: (a: Reported) => boolean) => all.filter(is).length;
  const problem = (a: Reported) => (a.graphicId || a.covered || a.techniqueId ? null : (a.problem?.code ?? null));
  const parts = [
    ...n(sum((a) => a.graphicId !== null), "is ready to use", "are ready to use"),
    ...n(sum((a) => !a.graphicId && a.techniqueId !== undefined), "is a technique for your footage or your cut", "are techniques for your footage and your cut"),
    ...n(sum((a) => !a.graphicId && !a.techniqueId && a.covered !== undefined), "is something you already have", "are something you already have"),
    ...n(sum((a) => problem(a) === "no_graphic"), "was not there on a closer look", "were not there on a closer look"),
    ...n(sum((a) => problem(a) !== null && problem(a) !== "no_graphic"), "could not be made and says why", "could not be made and say why"),
    ...n(sum(isLeft), "is still to be made", "are still to be made"),
  ];
  const unseen = sum((a) => a.graphicId !== null && a.unseen === true);
  const listed = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return [
    all.length === 0
      ? ask ? "Nothing in this video answers what you asked for. You can ask for something else, or go to a moment and study that." : "There is nothing new of this kind to learn from this video."
      : `${all.length === 1 ? "One technique" : `${all.length} techniques`}${ask ? " that fit what you asked for" : ""}: ${listed}.`,
    ...(count && all.length > 0 && all.length < count ? ["The video holds no more of that."] : []),
    ...(unseen > 0 ? [`${unseen === 1 ? "One" : unseen} could not be looked at after being made, so check ${unseen === 1 ? "it" : "them"} yourself.`] : []),
    ...(missed.length > 0 ? [`I could not look through ${missed.map((m) => `${clock(m.startUs)} to ${clock(m.endUs)}`).join(", ")}, so something there may be missing.`] : []),
  ].join(" ");
}
