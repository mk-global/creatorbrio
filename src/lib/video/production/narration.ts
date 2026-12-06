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
import type { Clip, Production, Scene } from "@/types/production";
import { CAPTION_LIMITS, PHRASE_CHARS, captionWords } from "@/lib/video/capabilities/captions";
import { textLength } from "@/lib/video/capabilities/params";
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

/** The caption a scene shows: the text of its script lines that may be shown, in order. */
export function sceneCaption(doc: Production, scene: Scene): string {
  return sceneLines(doc, scene).shown.join(" ");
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
}

/** Each take's words by media id, as the compiler is given them from the transcripts kept beside the production. */
export type TakeWords = ReadonlyMap<string, readonly TakeWord[]>;

/** A word said at a timeline frame. */
export interface TimedWord {
  text: string;
  frame: number;
}

/** The words of a text as a take says them: split on white space, in NFC. */
export function spokenWords(text: string): string[] {
  return captionWords(text.normalize("NFC")).split(" ").filter(Boolean);
}

/**
 * Whether a take says only what its scene's lines that may be narrated say
 * now (`lines`, the scene's shown lines in order): its words are whole lines
 * of them, in the scene's order, each as it reads now. A line the take does
 * not say (one released or added since it was made) is passed over; a word of
 * a line held, deleted or rewritten since makes it false, and so does a take
 * with no words. This is what decides whether a take is heard.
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

/**
 * Caption cues from words said at timeline frames, inside the window from
 * `start` to `end`, with cue frames relative to the window: phrases of at most
 * PHRASE_CHARS characters that never cross a sentence, each shown from the
 * frame its first word is said (at least a frame after the one before) until
 * the next starts, the first from the window's start and the last to its end.
 * Words said outside the window are not in it. Every word is shown whole and
 * as the take says it, so null when that cannot be done within the captions
 * capability's limits (a word longer than a cue, more phrases than frames or
 * cues, too many words), and the caller shows nothing rather than cut a word.
 * Realization and the compiler both make a narrated scene's cues here, so a
 * scene as realization left it compiles exactly as stored.
 */
export function wordCues(words: readonly TimedWord[], start: number, end: number): Array<{ start: number; end: number; text: string }> | null {
  const length = end - start;
  const inside = words.filter((w) => w.frame >= start && w.frame < end);
  if (inside.length === 0 || length <= 0) return [];
  const phrases: Array<{ frame: number; words: string[] }> = [];
  let current: { frame: number; words: string[] } | null = null;
  for (const w of inside) {
    if (current && textLength([...current.words, w.text].join(" ")) > PHRASE_CHARS) {
      phrases.push(current);
      current = null;
    }
    current ??= { frame: w.frame, words: [] };
    current.words.push(w.text);
    if (SENTENCE_END.test(w.text)) {
      phrases.push(current);
      current = null;
    }
  }
  if (current) phrases.push(current);
  if (phrases.length > CAPTION_LIMITS.cues || phrases.length > length || inside.length > CAPTION_LIMITS.words) return null;
  const cues: Array<{ start: number; end: number; text: string }> = [];
  for (let i = 0; i < phrases.length; i++) {
    const text = phrases[i].words.join(" ");
    if (textLength(text) > CAPTION_LIMITS.text) return null;
    const at = i === 0 ? 0 : Math.min(length - (phrases.length - i), Math.max(cues[i - 1].start + 1, phrases[i].frame - start));
    if (i > 0) cues[i - 1].end = at;
    cues.push({ start: at, end: length, text });
  }
  return cues;
}

/**
 * The words a take clip plays, at the timeline frames they are said: each word
 * whose start lies inside the clip's source range, so a trim of the clip
 * leaves out exactly the words it cut away and a move takes its words along.
 */
export function playedWords(clip: { start: number; source: { inUs: number; outUs: number } }, words: readonly TakeWord[], fps: number): TimedWord[] {
  return words
    .filter((w) => w.startUs >= clip.source.inUs && w.startUs < clip.source.outUs)
    .map((w) => ({ text: w.text, frame: clip.start + Math.round(((w.startUs - clip.source.inUs) * fps) / 1_000_000) }));
}
