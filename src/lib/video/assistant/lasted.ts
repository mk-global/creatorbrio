/**
 * What became of the assistant's earlier wordings (#603). A review of a
 * chapter may correct a line a look at the draft wrote, or put back what it
 * said before, because nothing the line cites bears the new words. The next
 * look read only that its change was made, and asked for the same words again:
 * 14 of 60 rewordings were gone in the next draft of four videos. So it is
 * told what each such line says now and why. Pure, over the video's history.
 */
import type { HistoryStep } from "@/lib/video/production/changes";
import type { Production } from "@/types/production";
import { flat, linesOf } from "./draft";
import type { AssistantTurn } from "./types";

/** A line automatic production corrected, put back or took out, and what its review found. */
export interface Correction {
  lineId: string;
  was: string;
  why: string;
}

const textsOf = (doc: Pick<Production, "script">) => new Map([...linesOf(doc.script?.sections ?? [])].map(([id, l]) => [id, l.text]));

export function changesGone(doc: Production, steps: readonly HistoryStep[], turns: readonly AssistantTurn[], corrections: readonly Correction[], label: (lineId: string) => string | null): string[] {
  const mine = new Set(turns.flatMap((t) => (t.changeSetId && t.state === "changed" && !t.undone ? [t.changeSetId] : [])));
  const isMine = (step: HistoryStep) => step.changeSetIds.some((id) => mine.has(id));
  const now = textsOf(doc);
  const texts = steps.map((s) => ({ step: s, before: textsOf(s.before), after: textsOf(s.after) }));
  const out: string[] = [];
  texts.forEach(({ step, before, after }, i) => {
    if (!isMine(step)) return;
    for (const [id, wrote] of after) {
      if (before.get(id) === wrote || now.get(id) === wrote) continue;
      const by = texts.slice(i + 1).find((t) => t.before.get(id) === wrote && t.after.get(id) !== wrote);
      // What the assistant changed again itself is its later change's to tell, and a line taken back with an undo was never lost to it.
      if (!by || isMine(by.step)) continue;
      const reads = now.get(id);
      const why = corrections.find((c) => c.lineId === id && c.was === wrote)?.why;
      const reason = by.step.runId === null ? "the creator changed it" : why ? `its chapter's review found: ${flat(why)}` : "automatic production corrected it when it reviewed the chapter";
      const at = label(id);
      out.push(`You wrote “${flat(wrote)}”. ${reads === undefined ? "The line was taken out" : `It reads “${flat(reads)}” now${at ? ` (${at})` : ""}`}, because ${reason}`);
    }
  });
  return out;
}

/** The lines whose words were changed again and again since they were first written, not counting what the creator typed. */
export function oftenCorrected(doc: Production, steps: readonly HistoryStep[], turns: readonly AssistantTurn[], label: (lineId: string) => string | null): string[] {
  const mine = new Set(turns.flatMap((t) => t.changeSetId ?? []));
  const times = new Map<string, number>();
  for (const step of steps) {
    if (step.runId === null && !step.changeSetIds.some((id) => mine.has(id))) continue;
    const before = textsOf(step.before);
    for (const [id, text] of textsOf(step.after)) if (before.has(id) && before.get(id) !== text) times.set(id, (times.get(id) ?? 0) + 1);
  }
  const there = textsOf(doc);
  const twice = [...times].filter(([id, n]) => n >= 2 && there.has(id)).flatMap(([id, n]) => (label(id) ? [`${label(id)} (${n} times)`] : []));
  return twice.length > 0 ? [`Lines corrected twice or more already: ${twice.join(", ")}.`] : [];
}
