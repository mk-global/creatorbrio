/**
 * The workspace: everything CreatorBrio keeps, as Claude finds, opens, looks
 * at and saves it. Nothing is stored twice for it. Each kind of thing stays in
 * its own store, and says here how it is listed, read, drawn and written;
 * versions, stale saves and where something came from are the same for all of
 * them (`saving.ts`).
 */
import type { Block } from "@/lib/claude-session/tool";
import type { Fields } from "@/lib/claude-session/read";
import type { ApiContext } from "@/lib/video/production/api/handlers";

export const KINDS = [
  "document", "carousel", "slide_template", "style", "picture",
  "graphic", "technique", "studied_video",
  "thumbnail", "thumbnail_template", "thumbnail_example", "thumbnail_pattern", "thumbnail_lesson",
  "brand", "lesson", "video", "film", "moment", "story",
] as const;
export type Kind = (typeof KINDS)[number];

/** One thing that can be found. Its id is its kind and its own id: "carousel:…". */
export interface Item {
  id: string;
  kind: Kind;
  name: string;
  /** What it is, in a line. */
  note: string;
  /** What it is found by, its name and note included. */
  text: string;
  /** The brand it belongs to; null for every brand. */
  brandId: string | null;
  /** When it last changed; null where that says nothing. */
  at: string | null;
}

/** Who works with the workspace, and on what. */
export interface Desk {
  ctx: ApiContext;
  /** Who is saving, as the history says it: "Claude in <conversation>" or "your own Claude". */
  by: string;
  /** The brand new work belongs to unless another is named. */
  brandId: string | null;
  signal: AbortSignal;
  /** A file the caller names, or a refusal: a conversation reaches only its project's folder. */
  file(name: string, mostBytes: number): Promise<Buffer>;
  /** Whether an address may be read, or a refusal. */
  address(address: string): void;
  /** Addresses that stand in what was read from outside. */
  found?(addresses: readonly string[]): void;
}

export interface Opened {
  name: string;
  /** What is in it, for Claude. */
  text: string;
  blocks?: Block[];
}

/** One state of something that can be saved. */
export interface State<C> {
  version: string;
  name: string;
  brandId: string | null;
  content: C;
}

/** What a kind that Claude can save has to say; `C` is its whole content, in the form it is saved in. */
export interface Savable<C = unknown> {
  /** How its content is written. */
  guide(desk: Desk): Promise<string>;
  /** As it is now, or null when it is not there. */
  state(desk: Desk, id: string): Promise<State<C> | null>;
  /** The whole content a save of `id` would leave: what was given, checked, over what is there. Both are null for something new. Refuses what cannot be used. */
  complete(desk: Desk, given: Fields, now: State<C> | null, id: string | null): Promise<C>;
  /** Writes it, and answers its id. Throws `Stale` when it is not at `expected` any more. `expected` is null for something new. */
  write(desk: Desk, id: string | null, content: C, how: { expected: string | null; brandId: string | null; reason: string }): Promise<string>;
  /** What was measured in it that Claude should know: words that do not fit. */
  findings?(desk: Desk, content: C): Promise<string[]>;
  /** Versions its own store kept from before the workspace. */
  earlier?(desk: Desk, id: string): Promise<Array<{ version: string; at: string; by: string; reason: string; content: C }>>;
}

export interface LookOptions {
  /** Which parts: slides by number, moments of a film or a graphic by time. */
  at: string[];
}

export interface KindOf {
  kind: Kind;
  /** What it is, for Claude. */
  what: string;
  /** Changes whenever its items may have. */
  stamp(ctx: ApiContext): Promise<string>;
  items(ctx: ApiContext): Promise<Item[]>;
  open(desk: Desk, id: string): Promise<Opened | null>;
  look?(desk: Desk, id: string, options: LookOptions): Promise<Block[] | null>;
  /** The picture it is, or one of its pictures, as it can be used in other work. */
  picture?(desk: Desk, id: string, at: string | null): Promise<{ bytes: Buffer; name: string } | null>;
  /** The drawing of a content that is not saved yet. */
  draw?(desk: Desk, content: unknown, options: LookOptions): Promise<Block[]>;
  // Each kind's content is its own; what is stored and given back goes through the kind itself.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  save?: Savable<any>;
  /** Deletes it, for the person only; false when it was not there. Only what has no screen of its own that does. */
  remove?(id: string): Promise<boolean>;
}

/** It was changed since it was opened. */
export class Stale extends Error {}

export const idOf = (kind: Kind, own: string): string => `${kind}:${own}`;
/** An item id taken apart, or null. */
export function partsOf(id: string): { kind: Kind; own: string } | null {
  const at = id.indexOf(":");
  const kind = KINDS.find((k) => k === id.slice(0, at));
  const own = id.slice(at + 1);
  return kind && own.length > 0 && own.length <= 300 ? { kind, own } : null;
}

/** An item, found by its name twice as strongly as by what is written in it. */
export const item = (kind: Kind, own: string, { name, note = "", text = "", brandId = null, at = null }: { name: string; note?: string; text?: string; brandId?: string | null; at?: string | null }): Item => {
  const short = note.replace(/\s+/g, " ").trim();
  return { id: idOf(kind, own), kind, name, note: short.length > 240 ? `${short.slice(0, 239)}…` : short, text: `${name}. ${name}. ${short}. ${text}`, brandId, at };
};
