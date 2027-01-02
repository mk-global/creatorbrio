/**
 * The words of a narration take: when each is said, whether the script still
 * says them, and the captions made of them (#348). Pure, and reading only what
 * it is given.
 */
import { CAPTION_LIMITS, captionWords } from "@/lib/video/capabilities/captions";
import { textLength } from "@/lib/video/capabilities/params";
import { spokenPhrases } from "./spoken-phrases";

/** The generator narration takes are registered under (the media registry declares it). */
export const NARRATION_GENERATOR_ID = "creatorbrio.narration";

/** One word of a narration take, as its transcript holds it: when it is said, in microseconds into the take's audio. */
export interface TakeWord {
  text: string;
  startUs: number;
  endUs: number;
  /** Whose turn of a conversation it is said in (#602), for words of a film that are captioned as said by somebody. */
  turn?: string;
}

/** Each take's words by media id, as the compiler is given them from the transcripts kept beside the production. */
export type TakeWords = ReadonlyMap<string, readonly TakeWord[]>;

/** A word said at a timeline frame. */
export interface TimedWord {
  text: string;
  frame: number;
  /** The frame its caption is gone by, when what says it ends well before the next words (#554). */
  until?: number;
  turn?: string;
}

/** How long a caption stays after what says it has ended, in seconds: longer than any silence between scenes a take keeps by itself. */
const CAPTION_STAYS_SECONDS = 0.7;

/** The words of a text as a take says them: split on white space, in NFC. */
export function spokenWords(text: string): string[] {
  return captionWords(text.normalize("NFC")).split(" ").filter(Boolean);
}

/**
 * Whether a take is heard: its words are whole lines of `lines` (the scene's
 * lines), in order. A line it does not say is passed over; a word of a line
 * deleted or rewritten since, or no words, makes it false.
 */
export function takeSaysOnly(take: readonly TakeWord[], lines: readonly string[]): boolean {
  const said = take.map((w) => w.text.normalize("NFC"));
  if (said.length === 0) return false;
  let at = 0;
  for (const line of lines) {
    const words = spokenWords(line);
    if (words.length > 0 && at + words.length <= said.length && words.every((w, i) => said[at + i] === w)) at += words.length;
  }
  return at === said.length;
}

/** About how long a word takes to say, in seconds, to tell the silence after it from the next word's start. */
const SAID_SECONDS = 0.35;

/**
 * Caption cues, relative to the window `start` to `end`, from the words said
 * inside it, in phrases as somebody follows speech (`spokenPhrases`): each from
 * the frame its first word is said, the first from the window's start, and the
 * last to its end, or until what says it is over (`TimedWord.until`), so no
 * caption stands through a pause (#554). Null when every word cannot be shown
 * whole within the captions limits.
 */
export function wordCues(words: readonly TimedWord[], start: number, end: number, fps: number): Array<{ start: number; end: number; text: string }> | null {
  const length = end - start;
  const inside = words.filter((w) => w.frame >= start && w.frame < end);
  if (inside.length === 0 || length <= 0) return [];
  const phrases = spokenPhrases(inside, (a, b) => (b.frame - a.frame) / fps - SAID_SECONDS);
  if (phrases.length > CAPTION_LIMITS.cues || phrases.length > length || inside.length > CAPTION_LIMITS.words) return null;
  const cues: Array<{ start: number; end: number; text: string }> = [];
  for (let i = 0; i < phrases.length; i++) {
    const text = phrases[i].map((w) => w.text).join(" ");
    if (textLength(text) > CAPTION_LIMITS.text) return null;
    const at = i === 0 ? 0 : Math.min(length - (phrases.length - i), Math.max(cues[i - 1].start + 1, phrases[i][0].frame - start));
    if (i > 0) cues[i - 1].end = Math.min(cues[i - 1].end, at);
    cues.push({ start: at, end: Math.max(at + 1, Math.min(length, (phrases[i].at(-1)!.until ?? end) - start)), text });
  }
  return cues;
}

/**
 * The words a take clip plays, at the timeline frames they are said: each word
 * whose start lies inside the clip's source range, so a trim of the clip
 * leaves out exactly the words it cut away and a move takes its words along.
 * `until` says when their captions are gone by (#554): a while after the clip
 * ends, or after each word of a film, which goes on in silence.
 */
export function playedWords(clip: { start: number; source: { inUs: number; outUs: number } }, words: readonly TakeWord[], fps: number, until: "clip" | "word" | null = null): TimedWord[] {
  const at = (us: number) => clip.start + Math.round(((us - clip.source.inUs) * fps) / 1_000_000);
  const stays = Math.round(CAPTION_STAYS_SECONDS * fps);
  return words.filter((w) => w.startUs >= clip.source.inUs && w.startUs < clip.source.outUs).map((w) => ({ text: w.text, frame: at(w.startUs), ...(w.turn !== undefined ? { turn: w.turn } : {}), ...(until ? { until: at(until === "word" ? Math.min(w.endUs, clip.source.outUs) : clip.source.outUs) + stays } : {}) }));
}
