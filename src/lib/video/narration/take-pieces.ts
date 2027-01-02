/**
 * One narration take played with other silences than it was recorded with
 * (#554): cut inside the quiet between two words and laid out again, so a
 * pause costs nothing and changes no word. Pure over the take's words and its
 * quiet stretches; the audio is read once, to find them.
 *
 * A pause is the whole silence the viewer hears after a line: a longer one
 * than the voice left opens a real gap between two pieces of the take, where
 * the film's sound can come up, and a shorter one leaves some of its quiet out.
 */
import { readWav } from "@/lib/video/narration/wav";
import { spokenWords, type TakeWord } from "@/lib/video/production/narration";
import { silencesBefore, type Quiet } from "./take-times";

/** A part of a take that is played, and the silence laid after it. */
export interface TakePiece {
  inUs: number;
  outUs: number;
  /** Silence after it before the next piece, in microseconds; 0 for the last one, which the scene's tail follows. */
  gapUs: number;
}

/** The step the audio is read in, how quiet a step is to count, against the take's own loudness and at most, and the shortest quiet worth cutting in. */
const STEP_MS = 10;

const BELOW_SPEECH_DB = 34;

const QUIETEST_DBFS = -40;

const LEAST_QUIET_US = 60_000;

export type { Quiet };

/** The quiet stretches of a take's audio, in order: those well under its own speech, so a soft voice is not taken for silence. */
export function quietIn(wav: Buffer): Quiet[] {
  const { sampleRate, channels, dataOffset, dataBytes } = readWav(wav);
  const perStep = Math.max(1, Math.round((sampleRate * STEP_MS) / 1000));
  const samples = Math.floor(dataBytes / 2 / channels);
  const levels: number[] = [];
  for (let at = 0; at < samples; at += perStep) {
    const end = Math.min(samples, at + perStep);
    let sum = 0;
    for (let i = at; i < end; i++) for (let c = 0; c < channels; c++) sum += (wav.readInt16LE(dataOffset + (i * channels + c) * 2) / 32768) ** 2;
    levels.push(10 * Math.log10(sum / ((end - at) * channels) + 1e-12));
  }
  const loud = [...levels].sort((a, b) => b - a)[Math.floor(levels.length / 10)] ?? 0;
  const limit = Math.min(QUIETEST_DBFS, loud - BELOW_SPEECH_DB);
  const us = (step: number) => Math.round((Math.min(samples, step * perStep) * 1_000_000) / sampleRate);
  const quiet: Quiet[] = [];
  for (let i = 0; i < levels.length; i++) {
    if (levels[i] > limit) continue;
    let end = i;
    while (end < levels.length && levels[end] <= limit) end++;
    if (us(end) - us(i) >= LEAST_QUIET_US) quiet.push({ startUs: us(i), endUs: us(end) });
    i = end;
  }
  return quiet;
}

/** The words, from the first to before the last, that say each line of a take, or null when the lines are not the take's words. */
function spansOf(words: readonly TakeWord[], lines: readonly string[]): Array<readonly [from: number, to: number]> | null {
  const said = lines.map(spokenWords);
  const all = said.flat();
  if (all.length !== words.length || all.some((w, i) => words[i].text.normalize("NFC") !== w)) return null;
  let at = 0;
  return said.map((l) => [at, (at += l.length)] as const);
}

/**
 * The pieces a take is played in so that the silence after line `i` of
 * `lines` is `pauses.get(i)` milliseconds, or null when it is played whole:
 * no pause between two lines, or lines that are not the take's words. The
 * silence after the last line is the scene's to keep, not the take's.
 *
 * Every cut is made inside a silence measured between the two lines, on
 * whichever side of the word's stated time it is; where there is none, the
 * voice ran on and no pause is made there (#600): a pause in the middle of a
 * word is worse than none.
 */
export function takePieces(take: { durationUs: number; words: readonly TakeWord[] }, lines: readonly string[], pauses: ReadonlyMap<number, number>, quiet: readonly Quiet[]): TakePiece[] | null {
  const { words } = take;
  const spans = spansOf(words, lines);
  if (!spans) return null;
  const silences = silencesBefore(take, quiet, spans.flat());
  const pieces: TakePiece[] = [];
  let from = 0;
  for (const [i, [start, at]] of spans.entries()) {
    const ms = pauses.get(i);
    const q = silences.get(at);
    if (ms === undefined || !q || at === start) continue;
    const wanted = Math.round(ms * 1000);
    // What is kept of the voice's own quiet: half on each side, so its breath out and in stay with their words.
    const kept = Math.floor(Math.min(q.endUs - q.startUs, wanted) / 2);
    /** A time inside the silence, no later than a word timed inside it begins, so it is played with its own side. */
    const upTo = (us: number) => (words[at].startUs >= q.startUs ? Math.min(us, words[at].startUs) : us);
    const inUs = upTo(q.endUs - kept);
    let outUs = Math.min(upTo(q.startUs + kept), inUs);
    // A word timed late, inside its own silence, is still played with what it was said with.
    if (words[at - 1].startUs >= outUs) outUs = Math.min(inUs, words[at - 1].startUs + 1);
    if (outUs <= from) continue;
    pieces.push({ inUs: from, outUs, gapUs: Math.max(0, wanted - 2 * kept) });
    from = inUs;
  }
  return pieces.length === 0 ? null : [...pieces, { inUs: from, outUs: take.durationUs, gapUs: 0 }];
}

/** What is kept of a take's own quiet before its first word and at most after its last (#600): enough for the breath in and the last sound's end. */
const OPENING_US = 60_000;

const CLOSING_US = 250_000;

/**
 * A take played so that `heardMs` is the whole silence after its last word (#600), its own closing silence and, when a
 * voice comes next, that take's opening one included: a voice that leaves more than was asked for is cut into, and one
 * that leaves less has the rest laid after it.
 */
export function withHeardEnd(take: { durationUs: number; words: ReadonlyArray<{ startUs: number }> }, pieces: readonly TakePiece[] | null, quiet: readonly Quiet[], heardMs: number, voiceNext: boolean): { pieces: TakePiece[]; tailMs: number } {
  const out = (pieces ?? [{ inUs: 0, outUs: take.durationUs, gapUs: 0 }]).map((p) => ({ ...p }));
  const [first, last] = [out[0], out[out.length - 1]];
  const opening = quiet.find((q) => q.startUs <= first.inUs && first.inUs < q.endUs);
  // Never past the time a word is known by: a take is only heard while every word of it lies in what is played.
  if (opening) first.inUs = Math.max(first.inUs, Math.min(opening.endUs - OPENING_US, take.words.find((w) => w.startUs >= first.inUs)?.startUs ?? 0));
  const wanted = Math.max(0, heardMs * 1000 - (voiceNext ? OPENING_US : 0));
  // Its sound can end a step or two before the file does.
  const closing = quiet.findLast((q) => q.startUs < last.outUs && last.outUs <= q.endUs + 2 * STEP_MS * 1000 && q.startUs > last.inUs);
  const lastWord = take.words.findLast((w) => w.startUs < last.outUs)?.startUs ?? 0;
  if (closing) last.outUs = Math.min(last.outUs, Math.max(closing.startUs + Math.min(CLOSING_US, wanted), lastWord + 1));
  return { pieces: out, tailMs: Math.max(0, Math.round((wanted - (closing ? last.outUs - closing.startUs : 0)) / 1000)) };
}
