/** A conversation in the order it happened: what was said, and between it what Claude did. */
import type { SessionActivity, SessionMessage } from "@/lib/claude-session/types";
import type { Kind } from "../types";
import type { ProjectContext } from "./types";

export type TalkEntry = { kind: "message"; id: string; message: SessionMessage<ProjectContext> } | { kind: "work"; id: string; items: SessionActivity[] };

export function talkOf({ messages, activity }: { messages: readonly SessionMessage<ProjectContext>[]; activity: readonly SessionActivity[] }): TalkEntry[] {
  // What was done before the oldest message that is kept belongs to nothing that is shown.
  const from = messages[0]?.at ?? "";
  const all = [...messages.map((message) => ({ at: message.at, order: 1, message })), ...activity.filter((a) => a.at >= from).map((done) => ({ at: done.at, order: 0, done }))].sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order);
  const entries: TalkEntry[] = [];
  for (const one of all) {
    if ("message" in one) entries.push({ kind: "message", id: one.message.id, message: one.message });
    else {
      const last = entries.at(-1);
      if (last?.kind === "work") last.items.push(one.done);
      else entries.push({ kind: "work", id: `work-${one.done.at}-${entries.length}`, items: [one.done] });
    }
  }
  return entries;
}

/** What was done between two messages, in a few words. */
export function workWords(items: readonly SessionActivity[]): string {
  const saves = items.filter((i) => i.kind === "changed").length;
  const steps = `${items.length} ${items.length === 1 ? "step" : "steps"}`;
  return saves === 0 ? steps : `${steps}, ${saves} ${saves === 1 ? "save" : "saves"}`;
}

/** What a kind of thing is called on the page. */
export const KIND_WORDS: Record<Kind, string> = {
  document: "Document", carousel: "Carousel", slide_template: "Slide template", style: "Style", picture: "Picture",
  graphic: "Motion graphic", technique: "Technique", studied_video: "Studied video",
  thumbnail: "Thumbnail", thumbnail_template: "Thumbnail layout", thumbnail_example: "Thumbnail example", thumbnail_pattern: "Thumbnail pattern", thumbnail_lesson: "Thumbnail lesson",
  brand: "Brand", lesson: "Lesson", video: "Video", film: "Footage", moment: "Moment of footage", story: "Story",
};

/** The same, from an id. */
export const kindWords = (id: string): string => KIND_WORDS[id.split(":")[0] as Kind] ?? "Item";
