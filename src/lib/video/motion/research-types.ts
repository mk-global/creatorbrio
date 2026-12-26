/**
 * Researching a subject for motion graphics (#530): successful channels in it
 * and videos of theirs, the techniques that are worth having, and an original
 * graphic of each. Shared by the page and the server.
 */
import { makeCalls } from "./reference-types";

export const RESEARCH_LIMITS = {
  subject: 200,
  /** The most videos one research watches. */
  videos: 6,
  /** The most of one channel among them. */
  perChannel: 2,
  /** The most graphics it makes. */
  graphics: 10,
} as const;
export const DEFAULT_RESEARCH_GRAPHICS = 6;

export interface ResearchVideo {
  videoId: string;
  /** As YouTube says it, never as the search did. */
  title: string;
  channel: string;
  /** Why the channel, and why this video: what the search found out. */
  channelWhy: string;
  why: string;
  /** The reference it is studied as. */
  referenceId: string;
  /** How many graphics were seen in it; null until it was looked through. */
  seen: number | null;
  /** Why it could not be looked through. */
  problem: string | null;
  /** It gave no answer that could be used, which another try may. */
  again?: true;
}

/** A technique that was chosen, and the graphic made of it. */
export interface ResearchPick {
  animationId: string;
  referenceId: string;
  startUs: number;
  endUs: number;
  kind: string;
  /** What was seen there by the one who watched it: the only thing that one is told of it again. */
  seen: string;
  /** Why it was chosen, for the person. */
  why: string;
  /** Other places where the same technique was seen. */
  alsoIn: { referenceId: string; atUs: number }[];
  graphicId: string | null;
  problem: string | null;
  /** What the person decided about the graphic; null until they have. */
  verdict: "kept" | "discarded" | null;
}

export interface ResearchView {
  id: string;
  subject: string;
  /** The brand its graphics are for; null for every brand. */
  brandId: string | null;
  count: number;
  /** Null until they were looked for. */
  videos: ResearchVideo[] | null;
  /** Null until all videos were looked through and the techniques chosen. */
  picks: ResearchPick[] | null;
  createdAt: string;
  updatedAt: string;
}

/** Whether something of it is left to do. */
export const unfinished = ({ videos, picks }: Pick<ResearchView, "videos" | "picks">): boolean => videos === null || (picks === null && videos.length > 0) || (picks ?? []).some((p) => !p.graphicId && !p.problem);

/** Why a research that is finished made nothing, in words for the person; null when it chose something or is not that far. */
export function nothingMade({ videos, picks }: Pick<ResearchView, "videos" | "picks">): string | null {
  if (videos?.length === 0) return "I found no public videos on this subject that could be studied. Say it in other words, or name a video yourself.";
  if (!videos || picks?.length !== 0) return null;
  if (videos.every((v) => v.problem)) return "None of the videos I found could be opened. Each says why.";
  return videos.some((v) => v.seen) ? "Nothing in these videos was worth adding to what your library has." : "I found no motion graphics worth learning from in these videos.";
}

/** The most calls to Claude a research makes: one to find videos, one to choose, and five for each graphic. */
export const researchCalls = (count: number): number => 2 + makeCalls(count);
/** The most requests to Gemini: one for each video, and one for each graphic. */
export const researchWatches = (count: number): number => RESEARCH_LIMITS.videos + count;
