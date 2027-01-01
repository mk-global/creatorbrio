/** Lessons, as whoever makes a thumbnail uses them (#613). Pure, for the server and the page. */
import { ranked } from "./search";
import type { Lesson } from "./types";

export const lessonWords = (l: Pick<Lesson, "text" | "applies" | "examples" | "from">): string => [l.text, l.applies, l.from.video, ...l.examples.map((e) => e.what)].join(" ");

/**
 * The lessons worth telling whoever makes a thumbnail with these patterns for
 * this brief, the most fitting first, at most `most`: those that explain one
 * of the patterns, then those whose words fit the brief. What says how
 * something performed is left out, because nobody can check it from here. Two
 * that contradict each other may both be there: `applies` says when each holds.
 */
export function lessonsFor(lessons: readonly Lesson[], patternIds: readonly string[], brief = "", most = 12): Lesson[] {
  const usable = lessons.filter((l) => !l.performance);
  const fitting = brief.trim() === "" ? [] : ranked(usable, lessonWords, brief);
  const place = new Map(fitting.map((l, i) => [l.id, i]));
  const explains = usable.filter((l) => l.patterns.some((p) => patternIds.includes(p)));
  const first = [...explains].sort((a, b) => (place.get(a.id) ?? usable.length) - (place.get(b.id) ?? usable.length));
  return [...new Set([...first, ...fitting])].slice(0, most);
}

const RESTS = { seen: "seen in the examples", claimed: "a presenter's opinion", inferred: "a conclusion" } as const;
/** One lesson as a line for a model, with what it rests on and when it holds. */
export const lessonLine = (l: Lesson): string => `${l.text} [${RESTS[l.basis]}${l.applies ? `; holds: ${l.applies}` : ""}]`;
