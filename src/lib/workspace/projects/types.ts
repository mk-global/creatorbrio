/** A project: one lasting conversation with Claude and the work made in it (#634). Shared by the server and the pages, so it imports nothing that runs. */
import type { SessionActivity, SessionMessage, SessionRecord, SessionState } from "@/lib/claude-session/types";
import type { Kind } from "../types";

/** What goes along with the person's words. */
export interface ProjectContext {
  /** Files they added, by their names in the project's folder. */
  files?: string[];
  /** Things they chose from CreatorBrio. */
  items?: Array<{ id: string; name: string }>;
}

/** Something the project works on, by its id. It stays in its own store, and may belong to several projects. */
export interface ProjectItem {
  id: string;
  /** As it was called when it was saved last; what it is called now is in its store. */
  name: string;
  /** Made or changed here, or brought in by the person. */
  how: "made" | "given";
  at: string;
}

export interface ProjectRecord extends SessionRecord<ProjectContext> {
  name: string;
  /** Goes with the person's words, so that nothing that only looks like them is taken for them: no page, file or script can know it. */
  voice: string;
  /** The person named it: Claude leaves it alone. */
  named?: true;
  /** The brand new work is for; null for none in particular. */
  brandId: string | null;
  /** The person changed the brand, and Claude was not told yet. */
  rebranded?: true;
  items: ProjectItem[];
  /** The version of each item Claude saw or saved last, to tell it what changed since. */
  seen: Record<string, string>;
}

export const PROJECT_LIMITS = { name: 120, items: 400, filesAtOnce: 20, itemsAtOnce: 20 } as const;
/** What one piece of work, from a message until Claude rests, may use of the plan, as the API would price it. */
export const PIECE_USD = 25;

/** How a project stands, for the list. */
export interface ProjectSummary {
  id: string;
  name: string;
  brandId: string | null;
  updatedAt: string;
  state: SessionState;
  working: boolean;
  /** The beginning of what was said last. */
  last: string;
  items: ProjectItem[];
}

export interface ProjectView {
  id: string;
  name: string;
  brandId: string | null;
  createdAt: string;
  updatedAt: string;
  state: SessionState;
  held: SessionRecord["held"];
  working: boolean;
  /** What Claude is writing right now. */
  writing: string;
  messages: SessionMessage<ProjectContext>[];
  /** So many more were said before them. */
  earlier: number;
  activity: SessionActivity[];
  notes: string;
  items: ProjectItem[];
  usedUsd: number;
}

/** An item of the project as it is now. */
export interface ProjectWork extends ProjectItem {
  kind: Kind;
  note: string;
  /** Null when it is not there any more. */
  version: string | null;
  /** It has a drawing to show. */
  drawn: boolean;
  /** It can go back to earlier versions. */
  kept: boolean;
  /** Where the person edits it in CreatorBrio; null where there is no editor for it. */
  editor: string | null;
}

/** A file in the project's folder. */
export interface ProjectFile {
  name: string;
  bytes: number;
  at: string;
}
