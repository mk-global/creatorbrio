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
export const REVIEW_LIMITS = { ideas: 7, changes: 10 } as const;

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
  /** It was made, and not taken back. */
  made: boolean;
}

export interface Review {
  /** What the video does well and keeps. */
  works: string;
  ideas: ReviewIdea[];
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

export type WorkStage = "reading" | "reviewing" | "finding" | "changing";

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
  /** What it needs from the narrator's voice; null when nothing is narrated again. */
  narration: { characters: number; scenes: number; paid: boolean } | null;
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
