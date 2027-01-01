/** A conversation in the order it happened: what was said, and between it what Claude did. */
import type { SessionActivity, SessionMessage } from "@/lib/claude-session/types";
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
