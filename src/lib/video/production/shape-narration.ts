/**
 * Structural checks for narration directions and voice settings (spec 07 §3).
 * Shared by the script (per-line delivery), the storyboard (per-scene voice
 * direction) and the production's voice settings.
 */

import { LIMITS } from "./limits";
import { NARRATION_ENGINES, NARRATION_TONES } from "@/types/production";
import { array, at, has, id, int, isPlainObject, Issues, num, oneOf, pattern, shape, text, type AdmissionIssue } from "./primitives";

/** A narration model name, such as eleven_multilingual_v2 or kokoro. */
export const NARRATION_MODEL_PATTERN = new RegExp(`^[A-Za-z0-9][A-Za-z0-9._-]{0,${LIMITS.text.model - 1}}$`);

/**
 * The characters a new pronunciation word or respelling may not hold (#342):
 * every control character (C0 including tab and newline, DEL and C1 including
 * NEL), the zero-width and invisible format characters (U+180E, U+200B,
 * U+2060-U+2064, U+206A-U+206F, U+FEFF, and the interlinear annotation marks
 * U+FFF9-U+FFFB, #347), lone surrogates, which are not text at all (#347), the
 * bidirectional marks and overrides (U+061C, U+200E, U+200F, U+202A-U+202E,
 * U+2066-U+2069) and the line and paragraph separators (U+2028, U+2029).
 * Each hides or reorders what a person reads in a lexicon or changes where a
 * line ends. Zero-width non-joiner and joiner (U+200C, U+200D) and the soft
 * hyphen (U+00AD) are not here: Persian and the Indic scripts spell words with
 * them, and emoji sequences are joined by them.
 */
const PRONUNCIATION_REFUSED = /[\p{Cc}\u061c\u180e\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\p{Cs}]/u;

/**
 * A pronunciation's word or respelling as it enters: non-empty text of at
 * most `max` characters, none of them in `PRONUNCIATION_REFUSED`. Used where a
 * value comes in (a brand's narration default, an operation, a created
 * document), never when a stored document is read: admission keeps the
 * looser rule below, so a document written before this rule stays readable.
 */
export function isSafePronunciationText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max && !PRONUNCIATION_REFUSED.test(value);
}

/**
 * Punctuation at either end of a word. Narration matches a script's word by its
 * letters with the punctuation around it set aside (and kept around the
 * respelling), so a key holding punctuation at an end never matches: "Dr." is
 * written "Dr" and "U.S." is written "U.S" (src/lib/video/narration/words.ts).
 */
const EDGE_PUNCTUATION = /^\p{P}|\p{P}$/u;

/**
 * A pronunciation's word as it enters: `isSafePronunciationText`, no
 * whitespace at all, because narration splits a script on whitespace and a
 * key with a space in it could never match a word, and no punctuation at
 * either end, which could never match either.
 */
export function isSafePronunciationKey(value: unknown, max: number): value is string {
  return isSafePronunciationText(value, max) && !/\s/u.test(value) && !EDGE_PUNCTUATION.test(value);
}

const T = LIMITS.text;
const C = LIMITS.count;

export function checkNarrationDirection(issues: Issues, value: unknown, path: string): void {
  const o = shape(issues, value, path, ["rate"], ["tone", "pitchShift", "energy", "pausesMs", "emphasis", "pronunciations"]);
  if (!o) return;
  num(issues, o.rate, at(path, "rate"), 0.8, 1.25);
  if (has(o, "tone")) oneOf(issues, o.tone, at(path, "tone"), NARRATION_TONES);
  if (has(o, "pitchShift")) num(issues, o.pitchShift, at(path, "pitchShift"), -12, 12);
  if (has(o, "energy")) oneOf(issues, o.energy, at(path, "energy"), ["calm", "neutral", "energetic"]);
  if (has(o, "pausesMs")) {
    array(issues, o.pausesMs, at(path, "pausesMs"), C.pauses)?.forEach((p, i) => {
      const pp = at(at(path, "pausesMs"), i);
      const pause = shape(issues, p, pp, ["afterWordIndex", "ms"]);
      if (!pause) return;
      int(issues, pause.afterWordIndex, at(pp, "afterWordIndex"), 0, 100_000);
      int(issues, pause.ms, at(pp, "ms"), 1, 10_000);
    });
  }
  if (has(o, "emphasis")) {
    array(issues, o.emphasis, at(path, "emphasis"), C.emphasis)?.forEach((w, i) =>
      int(issues, w, at(at(path, "emphasis"), i), 0, 100_000)
    );
  }
  if (has(o, "pronunciations")) {
    const pr = o.pronunciations;
    if (!isPlainObject(pr)) {
      issues.add(at(path, "pronunciations"), "not_object", "expected an object of word to pronunciation");
    } else {
      const entries = Object.entries(pr);
      if (entries.length > C.pronunciations) {
        issues.add(at(path, "pronunciations"), "limit_exceeded", `at most ${C.pronunciations} entries are allowed`);
      }
      for (const [word, said] of entries.slice(0, C.pronunciations)) {
        text(issues, word, at(path, "pronunciations"), T.short);
        text(issues, said, at(path, "pronunciations"), T.pronunciation);
      }
    }
  }
}

export function checkVoice(issues: Issues, value: unknown, path: string): void {
  const o = shape(issues, value, path, ["voiceId", "defaultDirection", "lexiconId"], ["engine", "model"]);
  if (!o) return;
  id(issues, o.voiceId, at(path, "voiceId"));
  checkNarrationDirection(issues, o.defaultDirection, at(path, "defaultDirection"));
  if (o.lexiconId !== null) id(issues, o.lexiconId, at(path, "lexiconId"));
  if (has(o, "engine")) oneOf(issues, o.engine, at(path, "engine"), NARRATION_ENGINES);
  if (has(o, "model")) pattern(issues, o.model, at(path, "model"), NARRATION_MODEL_PATTERN, "a model name of letters, digits, '.', '-' or '_'");
}

// ---------------------------------------------------------------------------
// Entry checks (#342)
//
// Admission above is the rule for every document, including one stored before
// the stricter pronunciation rule existed, so a stored production always
// loads. The checks below hold what comes IN to `isSafePronunciationText`'s
// rule: an operation that sets a narration direction, and a whole document a
// person creates. They read untrusted, unvalidated input defensively and say
// nothing about anything else wrong with it, which admission reports.

/** A word as an issue names it: as written, with every character the rule refuses escaped, and short. */
export function named(word: string): string {
  const refused = new RegExp(PRONUNCIATION_REFUSED.source, "gu");
  const shown = JSON.stringify(word).replace(refused, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return shown.length > 40 ? `${shown.slice(0, 39)}…"` : shown;
}

/** Why a pronunciation word is refused, naming it, for an issue or an API error. */
export function pronunciationWordRefusal(word: string): string {
  return `the word ${named(word)} must be one word of at most ${T.short} characters, without spaces, control, zero-width or text-direction characters, and without punctuation at either end (a word is matched without the punctuation around it, so write "Dr" for "Dr.")`;
}

/** Why a pronunciation's respelling is refused, naming its word, for an issue or an API error. */
export function pronunciationSaidRefusal(word: string): string {
  return `the pronunciation of ${named(word)} must be at most ${T.pronunciation} characters on one line, without control, zero-width or text-direction characters`;
}

/**
 * One narration direction's pronunciations as they enter: each word and
 * respelling must pass `isSafePronunciationText`, and a word must be one
 * word, since narration matches a script's words split on whitespace, with
 * the punctuation around them set aside: a key holding whitespace, or
 * punctuation at either end, could never match.
 */
export function checkNarrationDirectionEntry(issues: Issues, direction: unknown, path: string): void {
  if (!isPlainObject(direction) || !isPlainObject(direction.pronunciations)) return;
  const where = at(path, "pronunciations");
  for (const [word, said] of Object.entries(direction.pronunciations).slice(0, C.pronunciations)) {
    if (!isSafePronunciationKey(word, T.short)) issues.add(where, "invalid_value", pronunciationWordRefusal(word));
    if (!isSafePronunciationText(said, T.pronunciation)) issues.add(where, "invalid_value", pronunciationSaidRefusal(word));
  }
}

/** A voice entering: its default direction. */
export function checkVoiceEntry(issues: Issues, voice: unknown, path: string): void {
  if (isPlainObject(voice)) checkNarrationDirectionEntry(issues, voice.defaultDirection, at(path, "defaultDirection"));
}

/** A script line entering: its delivery. */
export function checkLineEntry(issues: Issues, line: unknown, path: string): void {
  if (isPlainObject(line)) checkNarrationDirectionEntry(issues, line.delivery, at(path, "delivery"));
}

/** A script section entering: every line's delivery. */
export function checkSectionEntry(issues: Issues, section: unknown, path: string): void {
  if (!isPlainObject(section) || !Array.isArray(section.lines)) return;
  section.lines.slice(0, C.linesPerSection).forEach((line, i) => checkLineEntry(issues, line, at(at(path, "lines"), i)));
}

/** A scene's audio plan entering, or a patch to it: its voice direction. */
export function checkAudioEntry(issues: Issues, audio: unknown, path: string): void {
  if (isPlainObject(audio)) checkNarrationDirectionEntry(issues, audio.voiceDirection, at(path, "voiceDirection"));
}

/** Every narration direction in a whole document a person sends, as the refusals of the entry rule. */
export function narrationEntryIssues(input: unknown): AdmissionIssue[] {
  const issues = new Issues();
  if (!isPlainObject(input)) return [];
  checkVoiceEntry(issues, input.voice, "voice");
  const sections = isPlainObject(input.script) && Array.isArray(input.script.sections) ? input.script.sections : [];
  sections.slice(0, C.sections).forEach((section, i) => checkSectionEntry(issues, section, at("script.sections", i)));
  const scenes = isPlainObject(input.storyboard) && Array.isArray(input.storyboard.scenes) ? input.storyboard.scenes : [];
  scenes.slice(0, C.scenes).forEach((scene, i) => {
    if (isPlainObject(scene)) checkAudioEntry(issues, scene.audio, at(at("storyboard.scenes", i), "audio"));
  });
  return issues.list;
}
