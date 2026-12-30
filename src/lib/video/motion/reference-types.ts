/**
 * What is kept of a reference video, and of the animations studied in it
 * (#529). Shared by the page and the server. No picture of a reference is ever
 * kept, and its place on this computer never leaves the server.
 */

export const REFERENCE_LIMITS = {
  /** The longest stretch one examination looks at. It limits an examination, never the video. */
  stretchUs: 8_000_000,
  shortestUs: 300_000,
  /** The most graphics a search for a number of them makes. One for all of them has no total (#606). */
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
  /** Other moments of the video where a search for all graphics saw the same animation (#606). */
  alsoUs?: number[];
  /** The graphic of the library that already moves this way, so that none was made (#606). */
  covered?: { graphicId: string; name: string };
  /** Its graphic could not be looked at after it was made (#606). */
  unseen?: true;
}

export interface ReferenceSearch {
  /** How many graphics to make at most; null for every different one there is (#606). */
  count: number | null;
  /** What the person asked to look for; empty for the best ones. */
  ask: string;
  /** The brand its graphics are for; null for every brand. */
  brandId: string | null;
  /** The video was looked through, and what was found is among the animations. */
  looked: boolean;
  /** The animations it found, the best first. */
  found?: string[];
  /** Stretches of the video that could not be looked through, though it was tried twice. */
  missed?: Stretch[];
}
export interface Stretch {
  startUs: number;
  endUs: number;
}

/** Whether a search has still to come to an animation it found. */
export const isLeft = (a: Pick<ReferenceAnimation, "graphicId" | "problem" | "covered">): boolean => !a.graphicId && !a.problem && !a.covered;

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
/** The most a search for a number of graphics that stopped can still make, with `left` of what it found not made yet. */
export const callsLeft = (search: { count: number; looked: boolean }, left: number): number => mostCalls(search.looked ? left : search.count) - (search.looked ? SEARCH_CALLS : 0);
/** The most calls for each graphic when all are wanted: a study, a comparison with the library, and five to make it. */
export const CALLS_FOR_EACH = 7;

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

/** What came of a search for every graphic of a video (#606), in words for the person. */
export function foundReport({ ask, found = [], missed = [] }: Pick<ReferenceSearch, "ask" | "found" | "missed">, animations: readonly Pick<ReferenceAnimation, "id" | "graphicId" | "problem" | "covered" | "alsoUs" | "unseen">[]): string {
  const all = animations.filter((a) => found.includes(a.id));
  const n = (count: number, one: string, many: string) => (count === 0 ? [] : [`${count} ${count === 1 ? one : many}`]);
  const count = (is: (a: (typeof all)[number]) => boolean) => all.filter(is).length;
  const problem = (a: (typeof all)[number]) => (a.graphicId || a.covered ? null : (a.problem?.code ?? null));
  const parts = [
    ...n(count((a) => a.graphicId !== null), "is ready", "are ready"),
    ...n(count((a) => !a.graphicId && a.covered !== undefined), "moves like a graphic you already have", "move like graphics you already have"),
    ...n(count((a) => problem(a) === "no_graphic"), "was only footage on a closer look", "were only footage on a closer look"),
    ...n(count((a) => problem(a) !== null && problem(a) !== "no_graphic"), "could not be made and says why", "could not be made and say why"),
    ...n(count(isLeft), "is still to be made", "are still to be made"),
  ];
  const unseen = count((a) => a.graphicId !== null && a.unseen === true);
  const again = all.reduce((sum, a) => sum + (a.alsoUs?.length ?? 0), 0);
  const listed = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return [
    all.length === 0
      ? ask ? "I looked through the video and did not find what you described. Go to its moment and study that instead." : "I looked through the video and found no motion graphic."
      : `I found ${all.length === 1 ? "one graphic" : `${all.length} different graphics`}${ask ? " that fit what you described" : ""}${again > 0 ? `, used ${all.length + again} times in all` : ""}: ${listed}.`,
    ...(unseen > 0 ? [`${unseen === 1 ? "One" : unseen} could not be looked at after being made, so check ${unseen === 1 ? "it" : "them"} yourself.`] : []),
    ...(missed.length > 0 ? [`I could not look through ${missed.map((m) => `${clock(m.startUs)} to ${clock(m.endUs)}`).join(", ")}, so graphics there may be missing.`] : []),
  ].join(" ");
}
