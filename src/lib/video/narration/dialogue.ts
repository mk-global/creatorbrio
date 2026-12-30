/**
 * What Eleven v4 is sent and how its timings are read (#510), against the
 * API as documented on 2026-12-23 (docs/architecture/video-narration.md lists
 * the pages read). Pure: the ElevenLabs engine sends it.
 *
 * v4 is narrated through Text to Dialogue with one narrator. It has no speed,
 * style or speaker boost; it takes at most 100 characters of the text before
 * and after, and is reliable up to 2,000 characters a request. Its delivery is
 * steered by cues in square brackets written into the text ("[curious] ").
 *
 * A cue is never the script's word. It is added here, to the request alone,
 * from a closed list of tones, and the take's words are named from the text
 * without it, so it is never captioned, matched or shown. A square bracket a
 * script holds is sent as a round one, so no script text can become a cue.
 */
import { NARRATION_TONES, type NarrationDirection, type NarrationTone } from "@/types/production";
import { NarrationError, type SectionDirection } from "./types";
import type { CharacterAlignment, SpokenText } from "./words";

/** The most characters of one request, cues included, that ElevenLabs documents as reliable. */
export const DIALOGUE_MAX_CHARS = 2_000;
/** The most of the text before and after that a dialogue request may carry. */
export const DIALOGUE_CONTEXT_CHARS = 100;

/**
 * Each tone as the cue v4 reads: plain-language directions, short and about the voice only. v4 has no speed to set, so
 * the pace a tone is said at is part of its cue (#601); one word alone left a joke and a loss to the same tempo.
 */
export const TONE_CUES: Readonly<Record<NarrationTone, string>> = {
  curious: "[curious, light, a little quicker]",
  warm: "[warm, gentle, unhurried]",
  amused: "[amused, light, quick]",
  dry: "[dry, deadpan, unhurried]",
  reflective: "[quiet, reflective, slower]",
  serious: "[serious, plain, steady pace]",
  tense: "[low, tense, measured pace]",
};
/** Raised when a cue's words change: a take directed by one names it (`dialogueDelivery`), and one bought under the words before is still its scene's take (`earlierNarrateInputs`). The first, before #601, named none. */
export const TONE_CUES_VERSION = 2;

/** The tones a section is spoken in, by the word each starts at: its lines' own, or one for all of it. A tone that repeats the one before it is left out. */
export function tonesOf(direction: SectionDirection | NarrationDirection): Array<{ atWordIndex: number; tone: NarrationTone }> {
  const given = "tones" in direction && direction.tones ? direction.tones : direction.tone ? [{ atWordIndex: 0, tone: direction.tone }] : [];
  const kept: Array<{ atWordIndex: number; tone: NarrationTone }> = [];
  for (const t of [...given].sort((a, b) => a.atWordIndex - b.atWordIndex)) {
    if ((NARRATION_TONES as readonly string[]).includes(t.tone) && kept.at(-1)?.tone !== t.tone) kept.push({ atWordIndex: t.atWordIndex, tone: t.tone });
  }
  return kept;
}

/** A section's text as v4 may be sent it: the same characters in the same places, a square bracket as a round one. */
export function withoutBrackets(text: string): string {
  return text.replace(/\[/gu, "(").replace(/\]/gu, ")");
}

/** The text to send: the spoken text with each tone's cue before the word it starts at. */
export function cuedText(spoken: SpokenText, tones: ReadonlyArray<{ atWordIndex: number; tone: NarrationTone }>): string {
  const chars = [...withoutBrackets(spoken.text)];
  const out: string[] = [];
  let from = 0;
  for (const { atWordIndex, tone } of tones) {
    const word = spoken.words[atWordIndex];
    if (!word) continue;
    out.push(chars.slice(from, word.start).join(""), `${TONE_CUES[tone]} `);
    from = word.start;
  }
  out.push(chars.slice(from).join(""));
  return out.join("");
}

const isSpace = (c: string) => /^\s$/u.test(c);
const letters = (chars: readonly string[]) => chars.flatMap((c, i) => (isSpace(c) ? [] : [{ c, i }]));

/**
 * The provider's character timings as timings of the spoken text alone. The
 * documentation does not say whether a cue is timed, so both answers are
 * read: one that covers the text sent with its cues, whose cue characters are
 * passed over, and one that covers the text without them. Spaces are not
 * compared, since leaving a cue out may leave its space; a space takes the end
 * of the character before it. Anything else is refused, never guessed at.
 */
export function timingsWithoutCues(spoken: SpokenText, tones: ReadonlyArray<{ atWordIndex: number; tone: NarrationTone }>, alignment: CharacterAlignment): CharacterAlignment {
  const plain = [...withoutBrackets(spoken.text)];
  const { characters, startsSeconds, endsSeconds } = alignment;
  const refuse = () => new NarrationError("permanent", "alignment_mismatch", "the narration's timings do not match the text it was given");
  if (startsSeconds.length !== characters.length || endsSeconds.length !== characters.length || !characters.every((c) => typeof c === "string")) throw refuse();
  const heard = letters(characters);
  const wanted = letters(plain);
  const same = (at: ReadonlyArray<{ c: string }>) => at.length === heard.length && at.every((x, k) => x.c === heard[k].c);
  let timed: number[] | null = null;
  if (same(wanted)) timed = heard.map((h) => h.i);
  else {
    // With the cues: which of the sent letters belong to the text, in order.
    const cued: Array<{ c: string; own: boolean }> = [];
    let from = 0;
    const push = (text: string[], own: boolean) => text.forEach((c) => !isSpace(c) && cued.push({ c, own }));
    for (const { atWordIndex, tone } of tones) {
      const word = spoken.words[atWordIndex];
      if (!word) continue;
      push(plain.slice(from, word.start), true);
      push([...TONE_CUES[tone]], false);
      from = word.start;
    }
    push(plain.slice(from), true);
    if (same(cued)) timed = heard.flatMap((h, k) => (cued[k].own ? [h.i] : []));
  }
  if (!timed) throw refuse();
  const starts: number[] = [];
  const ends: number[] = [];
  let next = 0;
  for (const c of plain) {
    if (isSpace(c)) {
      const before = ends.at(-1) ?? 0;
      starts.push(before);
      ends.push(before);
      continue;
    }
    starts.push(startsSeconds[timed[next]]);
    ends.push(endsSeconds[timed[next]]);
    next += 1;
  }
  return { characters: [...spoken.text], startsSeconds: starts, endsSeconds: ends };
}
