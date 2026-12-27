/**
 * What was made for a scene before it was edited, and how much of it still
 * stands (#556): a take that says every line the scene still has is played
 * without the ones removed, and the footage chosen for a line stays while the
 * line is still about the same thing. So a small edit buys nothing it does
 * not need. Pure over the production's undo history.
 */
import { spokenWords } from "@/lib/video/production/narration";
import type { ProductionHistory } from "@/lib/video/production/changes";
import type { Production, Scene, ScriptLine } from "@/types/production";
import type { WordSpan } from "./take-pieces";

/** A scene as each earlier version still in the history had it, the latest first. */
export function* earlierScenes(history: Pick<ProductionHistory, "undo">, sceneId: string): Generator<{ doc: Production; scene: Scene }> {
  const seen = new Set<number>();
  for (const step of [...history.undo].reverse()) {
    for (const doc of [step.after, step.before]) {
      if (seen.has(doc.revision)) continue;
      seen.add(doc.revision);
      const scene = doc.storyboard?.scenes.find((s) => s.id === sceneId);
      if (scene) yield { doc, scene };
    }
  }
}

/** Where the lines a scene has now are in a take of the lines it had, when they are some of those, in order, said alike; else null. */
export function spansKept(now: readonly ScriptLine[], earlier: readonly ScriptLine[]): WordSpan[] | null {
  if (now.length === 0 || now.length >= earlier.length) return null;
  const spans: WordSpan[] = [];
  let at = 0;
  let i = 0;
  for (const line of earlier) {
    const words = spokenWords(line.text).length;
    const same = i < now.length && now[i].id === line.id;
    if (same) {
      if (now[i].text.trim() !== line.text.trim() || now[i].delivery?.tone !== line.delivery?.tone) return null;
      spans.push([at, at + words]);
      i++;
    }
    at += words;
  }
  return i === now.length ? spans : null;
}

export const spansText = (spans: readonly WordSpan[]): string => spans.map(([a, b]) => `${a}-${b}`).join(",");

/** The spans a narrate record keeps, or null when it names none a take of `words` words can have. */
export function spansFrom(value: string | undefined, words: number): WordSpan[] | null {
  if (!value || !/^\d+-\d+(,\d+-\d+)*$/.test(value)) return null;
  const spans = value.split(",").map((s) => s.split("-").map(Number) as [number, number]);
  return spans.every(([a, b], i) => a < b && b <= words && (i === 0 || spans[i - 1][1] <= a)) ? spans : null;
}

/** Words that say what a line is about; the short ones join them. */
const subject = (text: string) => new Set(spokenWords(text).map((w) => w.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "")).filter((w) => Array.from(w).length > 3));

/** Whether a line reworded is still about what it was, so the footage under it still shows it: at least half of the words that carry either are in both. */
export function sameSubject(a: string, b: string): boolean {
  if (a.trim() === b.trim()) return true;
  const [x, y] = [subject(a), subject(b)];
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared > 0 && shared * 2 >= Math.max(x.size, y.size);
}
