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

/** A part of a take that is played, and the silence laid after it. */
export interface TakePiece {
  inUs: number;
  outUs: number;
  /** Silence after it before the next piece, in microseconds; 0 for the last one, which the scene's tail follows. */
  gapUs: number;
}

export interface Quiet {
  startUs: number;
  endUs: number;
}

/** The step the audio is read in, how quiet a step is to count, against the take's own loudness and at most, and the shortest quiet worth cutting in. */
const STEP_MS = 10;
const BELOW_SPEECH_DB = 34;
const QUIETEST_DBFS = -40;
const LEAST_QUIET_US = 60_000;
/** A word can be timed a little before or after its quiet ends, so the quiet before it is looked for this far around its start. */
const AROUND_US = 250_000;
/** What is kept of the voice's quiet where a take now starts or ends at a line inside it. */
const EDGE_US = 120_000;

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

/** The quiet between a word and the one before it; where none was found, the moment the word starts, so nothing said is lost. */
function quietBefore(words: readonly TakeWord[], index: number, quiet: readonly Quiet[]): Quiet {
  const { startUs } = words[index];
  const near = quiet.filter((q) => q.startUs > words[index - 1].startUs && q.startUs <= startUs && q.endUs >= startUs - AROUND_US);
  return near.sort((a, b) => b.endUs - b.startUs - (a.endUs - a.startUs))[0] ?? { startUs, endUs: startUs };
}

/** The words of a take, from the first to before the last, that say one line. */
export type WordSpan = readonly [from: number, to: number];

/** Where each line is in a take that says them one after another, or null when they are not the take's words. */
function spansOf(words: readonly TakeWord[], lines: readonly string[]): WordSpan[] | null {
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
 * With `spans`, the take says more than the lines (#556): each line is the
 * words its span names, and what lies between two of them is left out. The
 * silence there is the longer of the two the voice left around it.
 */
export function takePieces(take: { durationUs: number; words: readonly TakeWord[] }, lines: readonly string[], pauses: ReadonlyMap<number, number>, quiet: readonly Quiet[], spans: readonly WordSpan[] | null = spansOf(take.words, lines)): TakePiece[] | null {
  const said = spans?.filter(([a, b]) => b > a) ?? [];
  if (!spans || said.length === 0) return null;
  const pieces: TakePiece[] = [];
  const first = said[0][0];
  let from = 0;
  if (first > 0) {
    const q = quietBefore(take.words, first, quiet);
    from = Math.min(q.endUs - Math.min(EDGE_US, q.endUs - q.startUs), take.words[first].startUs);
  }
  for (let i = 0; i < spans.length - 1; i++) {
    const at = spans[i][1];
    const next = spans[i + 1][0];
    const ms = pauses.get(i);
    if ((ms === undefined && next === at) || at === 0 || next >= take.words.length || spans[i][1] === spans[i][0]) continue;
    const after = quietBefore(take.words, at, quiet);
    const before = next === at ? after : quietBefore(take.words, next, quiet);
    const [left, right] = [after.endUs - after.startUs, before.endUs - before.startUs];
    const wanted = ms !== undefined ? Math.round(ms * 1000) : Math.max(left, right);
    // What is kept of the voice's own quiet: half on each side, so its breath out and in stay with their words.
    const [kept, keptIn] = [Math.floor(Math.min(left, wanted) / 2), Math.floor(Math.min(right, wanted) / 2)];
    const inUs = Math.min(before.endUs - keptIn, take.words[next].startUs);
    // Never as far as the start of a word left out, which can be timed inside the quiet before it.
    const outUs = Math.min(after.startUs + kept, inUs, take.words[at].startUs);
    if (outUs <= from) continue;
    pieces.push({ inUs: from, outUs, gapUs: Math.max(0, wanted - kept - keptIn) });
    from = inUs;
  }
  const end = said[said.length - 1][1];
  let last = take.durationUs;
  if (end < take.words.length) {
    const q = quietBefore(take.words, end, quiet);
    last = Math.max(from + 1, Math.min(q.startUs + EDGE_US, q.endUs, take.words[end].startUs));
  }
  return pieces.length === 0 && from === 0 && last === take.durationUs ? null : [...pieces, { inUs: from, outUs: last, gapUs: 0 }];
}

/** How long the pieces play with their silences, in microseconds. */
export const piecesUs = (pieces: readonly TakePiece[]): number => pieces.reduce((sum, p) => sum + p.outUs - p.inUs + p.gapUs, 0);

/** A take's words at the times its pieces say them; a word whose start was left out is never lost, because pieces are cut before it. */
export function wordsInPieces(words: readonly TakeWord[], pieces: readonly TakePiece[]): TakeWord[] {
  let shift = 0;
  return pieces.flatMap((p) => {
    const offset = shift - p.inUs;
    shift += p.outUs - p.inUs + p.gapUs;
    return words.filter((w) => w.startUs >= p.inUs && w.startUs < p.outUs).map((w) => ({ text: w.text, startUs: w.startUs + offset, endUs: Math.min(w.endUs, p.outUs) + offset }));
  });
}
