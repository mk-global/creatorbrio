/**
 * The conversation beside the editor (#556): what a creator asked, what
 * changed because of it, and what waits for their word. Read by the page and
 * the server, so nothing here imports either.
 */

/** What the creator was looking at when they asked. Every part is optional and checked against the production. */
export interface AssistantContext {
  /** Where the playhead was, in frames. */
  frame?: number;
  /** The clip that was selected. */
  clipId?: string;
  /** Words of the script that were highlighted. */
  words?: string;
}

export const ASSISTANT_LIMITS = { text: 2_000, words: 400, turns: 60 } as const;

/** What a review may hold (#557). */
export const ASSISTANT_MODEL = "claude-opus-5-6";
/** The most one watching of a draft may cost, with the pictures it chooses and one repair (#584). */
export const WATCH_CAP_USD = 4;
/** The most the reading of a whole video may cost (#557), which a look begins with, and how long it may take. */
export const REVIEW_CAP_USD = 2;
export const REVIEW_TIMEOUT_MS = 600_000;

/** What a look may cost in all, and its first call, which is shown every picture. */
export interface LookLimits {
  lookUsd: number;
  callUsd: number;
  callMs: number;
}

/** The pictures of a finished video a look at it was measured with: a video of about eight minutes. */
const PICTURES_MEASURED = 325;

/**
 * What an automatic look at a draft may use, for as many pictures as it is shown (#603). Its reading of them may use more
 * of the look the more there are, so a longer video is not read half-way; the look itself never costs more than
 * `WATCH_CAP_USD`, whatever the video's length: that is what the person agreed to, and only they can raise it.
 */
export function lookLimits(pictures: number): LookLimits {
  const callUsd = Math.min(WATCH_CAP_USD, Math.round(REVIEW_CAP_USD * Math.max(1, pictures / PICTURES_MEASURED) * 100) / 100);
  return { lookUsd: WATCH_CAP_USD, callUsd, callMs: Math.round((REVIEW_TIMEOUT_MS * callUsd) / REVIEW_CAP_USD) };
}

/** What came of watching a finished draft for automatic production (#584). */
export interface DraftReview {
  /** Why it could not be watched, in words for the creator; null when it was. */
  failed: string | null;
  /** The creator stopped it. */
  stopped: boolean;
  /** What was changed, written from the changes themselves; empty when nothing was. */
  changed: string[];
  /** What would still lose a viewer. */
  open: string[];
  /** What its calls cost; null when one of them did not say. */
  costUsd: number | null;
  /** Why it counts for nothing: Claude could not be started or the person's plan did not carry it (`refused`), or the video was changed since the file was made (`outdated`). */
  uncounted?: "refused" | "outdated";
}

export const REVIEW_LIMITS = { ideas: 7, changes: 10, watched: 14 } as const;

/** One improvement a review proposes, ready to be made. */
export interface ReviewIdea {
  id: string;
  title: string;
  /** Where it is; null for the whole video. */
  sceneId: string | null;
  problem: string;
  fix: string;
  /** What would change, written by the server from the change itself. */
  changes: string[];
  narration: AssistantTurn["narration"];
  /** It would lose a viewer, as one who watched the finished video saw it (#584). */
  serious?: true;
  /** It was made, and not taken back. */
  made: boolean;
}

export interface Review {
  /** What the video does well and keeps. */
  works: string;
  ideas: ReviewIdea[];
  /** The finished video was watched for it (#584), not only its cut read. */
  watched?: true;
  /** What is wrong that no change the assistant can make would put right. */
  open?: string[];
}

/** What an answer came to. */
export type TurnState =
  | "working"
  /** It changed the video, and automatic production follows. */
  | "changed"
  /** An answer in words, or a question back; nothing changed. */
  | "answered"
  /** The change is ready and waits for the creator to agree to what it costs or replaces. */
  | "asking"
  /** The creator said no to it. */
  | "declined"
  | "failed";

export type WorkStage = "reading" | "watching" | "reviewing" | "finding" | "changing";

export interface AssistantTurn {
  id: string;
  at: string;
  asked: string;
  /** Where the video stood when it was asked, as shown beside the question: "1:23, The apology". */
  about: string | null;
  state: TurnState;
  stage: WorkStage | null;
  /** The answer in the editor's words. */
  reply: string | null;
  /** What changed, or would, one plain sentence each, written by the server from the change itself. */
  changes: string[];
  /** What was asked for and could not be done, and why. */
  missed: string[];
  /** What it needs from the narrator's voice; null when nothing is narrated again. `standIn`: another voice, which costs nothing, speaks a draft for now (#584). */
  narration: { characters: number; scenes: number; paid: boolean; standIn?: true } | null;
  /** Why it asks before it changes anything. */
  asks: string | null;
  /** Something worth keeping for the brand's next videos, offered and never kept by itself. */
  lesson: string | null;
  /** What the creator said to that offer. */
  lessonAnswer?: "kept" | "left";
  /** The change set it was applied as, so one press can take it back while it is still the last step. */
  changeSetId: string | null;
  /** The creator took it back. */
  undone?: true;
  /** Automatic production asked for it, not the creator (#584). */
  automatic?: true;
  /** A creative director's look at the whole video (#557). */
  review?: Review;
  /** The video as it was before this change is kept by name and can be gone back to, also after later changes (#557). */
  kept?: true;
  error: string | null;
}

export interface AssistantView {
  turns: AssistantTurn[];
  /** The turn that can be taken back now: its change is still the last step. */
  undoable: string | null;
}
