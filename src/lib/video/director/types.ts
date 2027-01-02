/**
 * The director (#622): one Claude session that owns a video from the brief to
 * the finished edit, and goes on with it in conversation. The production's own
 * timeline is the only record of the video; what is here is everything else
 * that has to outlive the session: what was asked, what was said, Claude's
 * notebook, what it answered to a finding, and what was spent.
 *
 * Shared by the server and the page, so it imports nothing that runs.
 */
import type { SessionActivity, SessionMessage, SessionRecord, SessionState } from "@/lib/claude-session/types";
import type { NewProductionFormat } from "@/lib/video/production/new-production";
import type { DirectionRule } from "@/types/playbook";

export interface DirectorBrief {
  /** `make`: the whole video, until it is finished. `help`: what the person asks for, one thing after another, in a video they make themselves. */
  task: "make" | "help";
  instruction: string;
  format: NewProductionFormat;
  /** What was asked for, in seconds; `asked` when the person set the range themselves. Null leaves the length to Claude. */
  length: { seconds: number; min: number; max: number; asked: boolean } | null;
  narrated: boolean;
  /** The footage it may use; null for a video from a topic, or one made by hand. */
  source: { collectionId: string; mediaIds: string[] } | null;
  /** The brand's rules as they were at the start, then this video's own. */
  rules: DirectionRule[];
}

/** What the person was looking at when they said something, as Claude is told it. */
export interface DirectorContext {
  seconds?: number;
  clipId?: string;
  words?: string;
}
/** The same as the page sends it. */
export type SaidAt = Omit<DirectorContext, "seconds"> & { frame?: number };
export type DirectorMessage = SessionMessage<DirectorContext>;
export type DirectorActivity = SessionActivity;

export const FINDING_LEVELS = ["must", "should", "note"] as const;
export type FindingLevel = (typeof FINDING_LEVELS)[number];

/** Something a check measured. It never changes the video: Claude decides what to do about it. */
export interface DirectorFinding {
  /** The same for the same problem in the same place, so an answer to it holds. */
  id: string;
  level: FindingLevel;
  about: string;
  /** Seconds of the video. */
  from?: number;
  to?: number;
  part?: string;
  /** What was seen or measured. */
  evidence: string;
}

export interface AcceptedFinding {
  id: string;
  /** What was found when it was answered: the answer holds for that and not for something worse. */
  about: string;
  reason: string;
  at: string;
}

/** Something the script states, and where it was read; the quotation was found there by the server. */
export interface Fact {
  id: string;
  statement: string;
  quote: string;
  from: { kind: "film"; mediaId: string; inUs: number; outUs: number } | { kind: "page"; url: string; title: string };
}

/** Money for narration, in characters as the engine bills them. */
export interface NarrationAccount {
  cap: number;
  used: number;
  /** May have been charged; never sent again. */
  uncertain: number;
  /** By take, while it is asked for. */
  reserved: Record<string, number>;
  /** The person changed what they allow, and Claude has not been told yet. */
  unheard?: true;
}

/** `id` is the production's. */
export interface DirectorRecord extends SessionRecord<DirectorContext> {
  brief: DirectorBrief;
  narration: NarrationAccount;
  facts: Fact[];
  findings: { revision: number; renderId: string | null; at: string; list: DirectorFinding[] } | null;
  accepted: AcceptedFinding[];
  /** The latest render Claude asked for; `fromFrame` is where in the video a render of a stretch begins. */
  render: { renderId: string; revision: number; draft: boolean; fromFrame?: number; /** Each part as it was then, and where, in seconds. */ parts: Record<string, { state: string; from: number; to: number }> } | null;
  /** The latest one of the whole video, which the person can play. */
  whole: { renderId: string; revision: number; draft: boolean } | null;
  /** What each part was when Claude last watched it in a file (`partState`). */
  watched: Record<string, string>;
  /** The narration whose facts a fresh pair of eyes last checked, as its digest. */
  factsChecked: string | null;
  finished: { revision: number; at: string; summary: string } | null;
  /** The store's generation Claude last saw, to tell it what others changed since. */
  seenGeneration: number;
  /**
   * Clips and lines of the person's that Claude changed last, as they asked, by
   * the change set that did and then by the thing: the change set that was the
   * person's. Absent until there is one.
   */
  taken?: Record<string, Record<string, string>>;
  /** The name Claude gave the video last; absent until it gave one. */
  named?: string;
}

/** How a video stands, for the list of videos. */
export interface DirectedState {
  task: DirectorBrief["task"];
  state: SessionState;
  working: boolean;
  /** The revision Claude finished, when it has. */
  finished: number | null;
  collectionId: string | null;
}

/** What the page is given. */
export interface DirectorView {
  /** The video's revision when this was read, so the editor knows when Claude changed it; null when it cannot be read. */
  revision: number | null;
  state: SessionState;
  held: DirectorRecord["held"];
  working: boolean;
  brief: Pick<DirectorBrief, "task" | "instruction" | "length" | "narrated" | "source" | "rules">;
  messages: DirectorMessage[];
  activity: DirectorActivity[];
  notes: string;
  findings: (DirectorFinding & { accepted?: string })[];
  /** The findings are of the video as it is now. */
  findingsCurrent: boolean;
  /** Whether it was measured at all. */
  measured: boolean;
  /** Whether a voice of the video's own is set up for its narration. */
  ownVoice: boolean;
  facts: Fact[];
  spent: { usd: number; allowanceUsd: number };
  narration: { cap: number; used: number; uncertain: number } | null;
  /** Parts heard in a draft's voice, or in none yet. */
  draftParts: number;
  whole: DirectorRecord["whole"];
  finished: DirectorRecord["finished"];
}

export const DIRECTOR_LIMITS = { message: 6_000, facts: 400, accepted: 200, words: 400 } as const;
