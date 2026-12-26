/**
 * What is kept of a reference video, and of the animations studied in it
 * (#529). Shared by the page and the server. No picture of a reference is ever
 * kept, and its place on this computer never leaves the server.
 */

export const REFERENCE_LIMITS = {
  /** The longest stretch one examination looks at. It limits an examination, never the video. */
  stretchUs: 8_000_000,
  shortestUs: 300_000,
  /** The most graphics one search makes. */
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
}

export interface ReferenceSearch {
  /** How many graphics to make at most. */
  count: number;
  /** What the person asked to look for; empty for the best ones. */
  ask: string;
  /** The brand its graphics are for; null for every brand. */
  brandId: string | null;
  /** The video was looked through, and what was found is among the animations. */
  looked: boolean;
  /** The animations it found, the best first. */
  found?: string[];
}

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

/** The most calls to Claude one search can make, what it makes included: two to look, and one study and five for each graphic. */
export const SEARCH_CALLS = 2;
export const mostCalls = (count: number): number => SEARCH_CALLS + count * 6;
/** The most a search that stopped can still make, with `left` of what it found not made yet. */
export const callsLeft = (search: Pick<ReferenceSearch, "count" | "looked">, left: number): number => mostCalls(search.looked ? left : search.count) - (search.looked ? SEARCH_CALLS : 0);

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
