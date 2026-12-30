/**
 * What a scene's script lines show and what its narration says (#345, #348,
 * under #274): the part of a script that may be narrated, the one place that
 * decides it for automatic production and for the compiler.
 *
 * A held line (it cites a claim that may not be narrated now, see
 * `lineNarratable`) stays in the script but is never spoken and is left out of
 * its scene's caption; releasing it brings it back. A narrated scene's
 * captions come from its take's word timings (`takeSaysOnly`, `wordCues`);
 * a scene without a take heard is captioned from its script lines
 * (`captionShown`). Pure, and reading only the production and what it is
 * given, so it holds whether or not a run is going.
 */
import { STUDIO_TRACKS } from "./new-production";
import type { Clip, Production, Scene } from "@/types/production";
import { CAPTION_LIMITS, PHRASE_CHARS, captionWords } from "@/lib/video/capabilities/captions";
import { textLength } from "@/lib/video/capabilities/params";
import { captionPhrases } from "./caption-phrases";
import { spokenPhrases } from "./spoken-phrases";
import { captionTexts, isAutomaticCaption } from "./caption-source";
import { realizationDigest } from "./changes/realization";
import { lineNarratable, narratableClaimIds } from "./claims";

export { isAutomaticCaption, sceneCaptionSource, type CaptionSource } from "./caption-source";

/** A scene's script lines as its caption uses them: those it may show, and how many are held. */
export function sceneLines(doc: Production, scene: Scene, ok: ReadonlySet<string> = narratableClaimIds(doc)): { shown: string[]; held: number } {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const shown: string[] = [];
  let held = 0;
  for (const id of scene.scriptLineIds) {
    const line = lines.get(id);
    if (!line?.text) continue;
    if (lineNarratable(doc, line.claimIds, ok)) shown.push(line.text);
    else held += 1;
  }
  return { shown, held };
}

/** Whether a scene says words of its source footage. */
function quotesFilm(doc: Production, scene: Scene): boolean {
  const quoted = new Set((doc.script?.sections ?? []).flatMap((s) => s.lines).filter((l) => l.spoken).map((l) => l.id));
  return scene.scriptLineIds.some((id) => quoted.has(id));
}

/** The caption a scene shows: the text of its script lines that may be shown, in order. */
export function sceneCaption(doc: Production, scene: Scene): string {
  return sceneLines(doc, scene).shown.join(" ");
}

/**
 * Whether a moment of film (#554) is what its scene plays: a clip of that film in front, and no narration. A scene just
 * made into a moment still holds what it narrated or showed before, until the pass makes it again.
 */
function playsMoment(doc: Production, scene: Scene): boolean {
  const moment = scene.cut?.moment;
  if (!moment || scene.scriptLineIds.length > 0) return false;
  const own = doc.timeline.tracks.flatMap((track) => (track.clips as Clip[]).filter((c) => c.sceneId === scene.id).map((clip) => ({ track, clip })));
  return (
    !own.some(({ track }) => track.kind === "audio" && track.role === "voice") &&
    own.some(({ track, clip }) => track.kind === "video" && track.role === "a-roll" && clip.kind === "video" && clip.source.mediaId === moment.mediaId && clip.source.inUs < moment.outUs && clip.source.outUs > moment.inUs)
  );
}

/** What the compiler does with a captions clip: shows it as stored, or makes its cues again from the scene's text. */
export type CaptionShown = { kind: "stored" } | { kind: "derived"; text: string; alone: boolean };

/**
 * Whether `part` (words, as `captionWords` writes them) is a run of
 * consecutive words of `whole`. Nothing is a run of anything.
 */
function isRun(part: string, whole: string): boolean {
  return part === "" || ` ${whole} `.includes(` ${part} `);
}

/**
 * Whether captions show all that a scene's film says (#600): every line it quotes, in the film's own words and in order,
 * and what is said around them. Only in a video whose film is laid that way, which its track for the film's sound at cuts
 * tells: in any other, more words than the script's are those of a line deleted since.
 */
function saysMore(doc: Production, scene: Scene, words: string): boolean {
  if (!doc.timeline.tracks.some((t) => t.id === STUDIO_TRACKS.beside)) return false;
  const lines = (doc.script?.sections ?? []).flatMap((s) => s.lines).filter((l) => scene.scriptLineIds.includes(l.id));
  let at = 0;
  return lines.every((l) => {
    const said = ` ${captionWords(l.text)} `;
    const found = ` ${words} `.indexOf(said, at);
    at = found + said.length - 1;
    return found >= 0;
  });
}

/**
 * Whether the scene's clips are exactly what its realization made, decided
 * from content as `heldBy` does, never from the stored `diverged` flag: no
 * one has trimmed, split, nudged, re-timed or edited any of them since.
 */
function asRealized(doc: Production, scene: Scene): boolean {
  return scene.realization !== undefined && realizationDigest(doc, scene.id) === scene.realization.fingerprint;
}

/**
 * What the compiler shows for a captions clip, the one rule for it, which the
 * Outline's mark (through `sceneCaptionSource`) follows too. `siblings` is how
 * many captions clips the clip's scene owns, itself included.
 *
 * An automatic caption (`isAutomaticCaption`) shows the scene's lines that may
 * be narrated, `text` below, in every run state, without a pass:
 * - Whose cues already say `text`, in any timing, it shows as stored.
 * - In a scene exactly as its realization made it, the clip is the one the
 *   pass made, so a line rewritten, deleted, held or released since is shown
 *   by making the cues again from `text` over the clip's own length (nothing
 *   when none may be narrated).
 * - In a scene edited by hand (a clip of it trimmed, split, nudged, re-timed
 *   or changed since the pass made them, or none ever realized), the caption
 *   keeps its words while they are still a run of consecutive words of
 *   `text`, so no word of a line held, deleted or rewritten is shown by it.
 *   In a quotation laid by the rules of #600 it also keeps them while it
 *   shows every line the scene still quotes: its film is not laid again, so
 *   what it says of a line taken out since is still heard.
 *   When they are not, because a line it shows changed or is held, it is made
 *   again from `text` if it is the scene's only captions clip (which can bring
 *   back words a trim cut away), and shows nothing if the scene has several.
 *   Automatic production never realizes a hand-edited scene again, so a line
 *   released or added later appears there only after the person undoes the
 *   edit or edits the caption in the Inspector.
 *
 * Any other captions clip (words a person or an agent wrote) shows as stored,
 * except that while its scene has a held line it shows `text` too if it is the
 * scene's only captions clip, and nothing if there are several, so a held line
 * is never in the picture or the sidecars and the text is never repeated. A
 * move, a trim, a split or a re-timing writes no words, so such an edit leaves
 * a clip automatic (`keepAutomaticCaptions`). The compiler leaves a clip whose
 * made-again cues equal its stored ones as stored.
 */
export function captionShown(doc: Production, clip: Clip, siblings: number, ok: ReadonlySet<string> = narratableClaimIds(doc)): CaptionShown {
  const stored: CaptionShown = { kind: "stored" };
  if (clip.kind !== "graphics" || clip.sceneId === undefined || !doc.script) return stored;
  const scene = doc.storyboard?.scenes.find((s) => s.id === clip.sceneId);
  if (!scene) return stored;
  // A moment of film (#554) has no lines of its own: once it plays its film, its captions are the film's words, and no script line can be held in them.
  if (playsMoment(doc, scene)) return stored;
  const { shown, held } = sceneLines(doc, scene, ok);
  const text = shown.join(" ");
  const wanted = captionWords(text);
  const texts = captionTexts(clip);
  const words = texts === null ? null : captionWords(texts.join(" "));
  const alone = siblings <= 1;
  if (!isAutomaticCaption(doc, clip)) {
    if (held === 0 || words === wanted) return stored;
    return { kind: "derived", text, alone };
  }
  if (words === null || words === wanted) return stored;
  // A quotation's captions are the film's words as they are said (#554): beside a person's own caption, those said in what it leaves free.
  if (directsCut(doc, scene) && quotesFilm(doc, scene) && (isRun(words, wanted) || (held === 0 && saysMore(doc, scene, words)))) return stored;
  if (asRealized(doc, scene)) return { kind: "derived", text, alone };
  return isRun(words, wanted) ? stored : { kind: "derived", text, alone };
}

// ---------------------------------------------------------------------------
// Narration (#348)

/** The generator automatic production registers its narration takes under (the media registry declares it). */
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

/** How a scene's captions are broken into phrases: as thoughts, at the video's frame rate, and with `spoken` as somebody follows speech (#602). */
export interface Phrased {
  fps: number;
  spoken?: true;
}

/** How a stored captions clip's phrases were made: one that says who speaks (#602) is made again the same way. */
export function phrasedAs(clip: Clip, phrased: Phrased | null): Phrased | null {
  const params = clip.kind === "graphics" ? clip.capability.params : null;
  return phrased && typeof params === "object" && params !== null && "voice" in params ? { ...phrased, spoken: true } : phrased;
}

/** How long a caption stays after what says it has ended, in seconds: longer than any silence between scenes a take keeps by itself. */
const CAPTION_STAYS_SECONDS = 0.7;

/**
 * Whether a scene is cut the way #554 directs: in a video with a direction, or with a cut of its own. Its captions are
 * phrased as thoughts, end with what says them and follow its take's pieces, and nothing beside it shows again the film
 * it plays. Any other scene is cut as it was before.
 */
export const directsCut = (doc: Production, scene: Pick<Scene, "cut">): boolean => doc.storyboard?.structure?.direction !== undefined || scene.cut !== undefined;

/** The words of a text as a take says them: split on white space, in NFC. */
export function spokenWords(text: string): string[] {
  return captionWords(text.normalize("NFC")).split(" ").filter(Boolean);
}

/**
 * Whether a take is heard: its words are whole lines of `lines` (the scene's
 * lines that may be narrated now), in order. A line it does not say is passed
 * over; a word of a line held, deleted or rewritten since, or no words, makes
 * it false.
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

const SENTENCE_END = /[.!?…]["'”’)\]]*$/u;

/** About how long a word takes to say, in seconds, to tell the silence after it from the next word's start. */
const SAID_SECONDS = 0.35;

/** Words as their sentences, in order. */
function sentencesOf(words: readonly TimedWord[]): TimedWord[][] {
  const sentences: TimedWord[][] = [[]];
  for (const w of words) {
    sentences[sentences.length - 1].push(w);
    if (SENTENCE_END.test(w.text)) sentences.push([]);
  }
  return sentences.filter((s) => s.length > 0);
}

/** A sentence's words in the parts a silence longer than a caption stays breaks it into (#555): what comes after a pause is not read before it. */
function betweenSilences(sentence: readonly TimedWord[], breath: (before: TimedWord, after: TimedWord) => number): TimedWord[][] {
  const parts: TimedWord[][] = [];
  for (const w of sentence) {
    const last = parts.at(-1);
    if (last && breath(last[last.length - 1], w) <= CAPTION_STAYS_SECONDS) last.push(w);
    else parts.push([w]);
  }
  return parts;
}

/** Phrases as they were before #554: filled to PHRASE_CHARS characters, never across a sentence. */
function evenPhrases(words: readonly TimedWord[]): TimedWord[][] {
  return sentencesOf(words).flatMap((sentence) => {
    const phrases: TimedWord[][] = [];
    for (const w of sentence) {
      const last = phrases.at(-1);
      if (last && textLength([...last, w].map((x) => x.text).join(" ")) <= PHRASE_CHARS) last.push(w);
      else phrases.push([w]);
    }
    return phrases;
  });
}

/**
 * Caption cues, relative to the window `start` to `end`, from the words said
 * inside it: phrases of at most PHRASE_CHARS characters that never cross a
 * sentence, each from the frame its first word is said, the first from the
 * window's start, or with `asSaid` from its own first word, and the last to
 * its end, or until what says it is over (`TimedWord.until`), so no caption
 * stands through a pause (#554). Null when
 * every word cannot be shown whole within the captions limits. `phrased` breaks
 * them as thoughts instead (`captionPhrases`; `directsCut` decides it), at
 * the video's frame rate. Realization and the compiler both use it, so a scene
 * as realization left it compiles exactly as stored.
 */
export function wordCues(words: readonly TimedWord[], start: number, end: number, phrased: Phrased | null = null, asSaid = false): Array<{ start: number; end: number; text: string }> | null {
  const length = end - start;
  const inside = words.filter((w) => w.frame >= start && w.frame < end);
  if (inside.length === 0 || length <= 0) return [];
  const breath = (a: TimedWord, b: TimedWord) => (b.frame - a.frame) / phrased!.fps - SAID_SECONDS;
  const phrases = phrased?.spoken ? spokenPhrases(inside, breath) : phrased ? captionPhrases(sentencesOf(inside).flatMap((s) => betweenSilences(s, breath)), breath) : evenPhrases(inside);
  if (phrases.length > CAPTION_LIMITS.cues || phrases.length > length || inside.length > CAPTION_LIMITS.words) return null;
  const cues: Array<{ start: number; end: number; text: string }> = [];
  for (let i = 0; i < phrases.length; i++) {
    const text = phrases[i].map((w) => w.text).join(" ");
    if (textLength(text) > CAPTION_LIMITS.text) return null;
    const at = i === 0 && !asSaid ? 0 : Math.min(length - (phrases.length - i), Math.max(i === 0 ? 0 : cues[i - 1].start + 1, phrases[i][0].frame - start));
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
 * ends, or after each word of a film, which goes on in silence; absent, they
 * stand as they did before.
 */
export function playedWords(clip: { start: number; source: { inUs: number; outUs: number } }, words: readonly TakeWord[], fps: number, until: "clip" | "word" | null = null): TimedWord[] {
  const at = (us: number) => clip.start + Math.round(((us - clip.source.inUs) * fps) / 1_000_000);
  const stays = Math.round(CAPTION_STAYS_SECONDS * fps);
  return words.filter((w) => w.startUs >= clip.source.inUs && w.startUs < clip.source.outUs).map((w) => ({ text: w.text, frame: at(w.startUs), ...(w.turn !== undefined ? { turn: w.turn } : {}), ...(until ? { until: at(until === "word" ? Math.min(w.endUs, clip.source.outUs) : clip.source.outUs) + stays } : {}) }));
}
