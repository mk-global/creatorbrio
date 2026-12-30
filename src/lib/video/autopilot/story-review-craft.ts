/**
 * The whole-story review by the rules of story (#601), for runs with the mark.
 * Its editor saw what was wrong and called it minor, and nothing minor was ever
 * acted on: here the first rewrite happens for any note. It is also told three
 * things nobody can count while reading: who is named and how often each comes
 * back, and where the narrator talks longest without a rest. They are printed
 * as facts, and no number of them is a rule. Pure.
 */
import type { VideoPlaybook } from "@/types/playbook";
import type { MediaUnderstanding } from "@/types/understanding";
import { edited } from "./prompt-edits";
import { speechMs } from "./scene-length";
import { untrustedBlock, type ScriptProposal } from "./script";
import { materialNotes, type StoryNote, storyEditorPrompt } from "./story-review";

/** What such a review names in place of `storyReviewVersion`: raised when the editor's prompt or what it reads changes. */
export const CRAFT_REVIEW_VERSION = "craft.1";

const EDITS = [
  ["Essay phrases, lists of possibilities and explained jokes do not", "Essay phrases, lists of possibilities and explained jokes do not, and neither do jokes or images that crowd one another: each needs plain telling around it"],
  [
    "- The times are estimates.",
    `- "What the draft does, counted", printed after it, is there to help you look, and no number in it is a fault. A name heard once, far from anything else that person does, may be a name the viewer did not need. A long stretch without a rest may be right, or may be where several events went by with room for none.
- The narrator has a view, and saying it is the point: never ask for an opinion to be softened, balanced or taken out.
- The times are estimates.`,
  ],
] as const;

export const craftStoryEditorPrompt = (playbook: VideoPlaybook | undefined): string => edited(storyEditorPrompt(playbook, true), EDITS.map(([from, to]) => [from, to]));

/** Whether a rewrite is asked for: the first for anything the editor noted, another only while something would lose the viewer. */
export const asksRewrite = (notes: readonly StoryNote[], round: number): boolean => (round === 0 ? notes.length > 0 : materialNotes(notes).length > 0);

/** A word of a name that tells one person from the others: never a title before it, or a word two of them share. */
const NOT_A_NAME = new Set(["the", "and", "of", "a", "an", "mr", "mrs", "ms", "miss", "dr", "doctor", "sir", "captain", "professor", "aunt", "uncle"]);
const wordsOf = (text: string) => text.split(/[^\p{L}\p{M}'’-]+/u).map((w) => w.replace(/['’]s?$/u, "")).filter((w) => w !== "");

/** Every person of the films who is known by a name, with the words that name only them. */
export function namedPeople(watched: readonly MediaUnderstanding[]): Array<{ name: string; words: string[] }> {
  const names = [...new Set(watched.flatMap((u) => u.story.people).filter((p) => p.named && p.name.trim() !== "").map((p) => p.name.trim()))];
  // "Mara" and "Mara Quill" are one person in two films.
  const people = names.filter((name) => !names.some((other) => other !== name && wordsOf(name).every((w) => wordsOf(other).includes(w)) && wordsOf(other).length > wordsOf(name).length));
  const words = people.map((name) => wordsOf(name).filter((w) => /^\p{Lu}/u.test(w) && !NOT_A_NAME.has(w.toLowerCase())));
  return people.flatMap((name, i) => {
    const own = words[i].filter((w) => !words.some((others, k) => k !== i && others.includes(w)));
    return own.length > 0 ? [{ name, words: own }] : [];
  });
}

const whole = (ms: number) => Math.round(ms / 1000);
/** The stretches named, and the shortest worth naming. */
const STRETCHES = 3;
const LONG_MS = 25_000;

/** What the draft does, counted (#601): the people the narrator names, and its longest stretches without a rest. A stretch ends where the writer left a silence, or the footage is heard. */
export function countedPart(draft: ScriptProposal, people: ReturnType<typeof namedPeople>, wpm: number): string {
  const named = new Map<string, Set<number>>();
  const stretches: Array<{ from: number; to: number; ms: number }> = [];
  let open: { from: number; to: number; ms: number } | null = null;
  const rest = () => {
    if (open) stretches.push(open);
    open = null;
  };
  let n = 0;
  let sections = 0;
  for (const section of draft.chapters.flatMap((c) => c.sections)) {
    sections += 1;
    if (section.kind) rest();
    for (const line of section.lines) {
      n += 1;
      if (line.quote) continue;
      const said = new Set(wordsOf(line.text));
      for (const p of people) if (p.words.some((w) => said.has(w))) named.set(p.name, (named.get(p.name) ?? new Set()).add(sections));
      const now: { from: number; to: number; ms: number } = open ?? { from: n, to: n, ms: 0 };
      open = { from: now.from, to: n, ms: now.ms + speechMs(line.text, wpm) };
      if (line.pauseMs) rest();
    }
  }
  rest();
  const longest = stretches.filter((s) => s.ms >= LONG_MS).sort((a, b) => b.ms - a.ms).slice(0, STRETCHES).sort((a, b) => a.from - b.from);
  const times = (count: number) => (count === 1 ? "in 1 section" : `in ${count} sections`);
  return [
    "",
    "",
    "What the draft does, counted:",
    untrustedBlock(
      [
        named.size === 0 ? "The narrator names nobody the notes know by name." : `The narrator names ${named.size} ${named.size === 1 ? "person" : "people"}: ${[...named].map(([name, at]) => `${name} (${times(at.size)})`).join(", ")}.`,
        longest.length === 0 ? `The narrator never talks for more than ${LONG_MS / 1000} seconds without a rest.` : `The narrator talks longest without a rest: ${longest.map((s) => `${s.from === s.to ? `L${s.from}` : `L${s.from} to L${s.to}`}, about ${whole(s.ms)} seconds`).join("; ")}.`,
      ].join("\n")
    ),
  ].join("\n");
}
