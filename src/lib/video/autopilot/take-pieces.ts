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
/** How far around the start of a word the quiet before it was looked for in a video started before #600. */
const AROUND_US = 250_000;
/** What is kept of the voice's quiet where a take now starts or ends at a line inside it. */
const EDGE_US = 120_000;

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

/** The quiet between a word and the one before it as videos started before #600 are cut: near the word's stated time, and where none is, the moment the word is said to start. */
function quietNear(words: readonly TakeWord[], index: number, quiet: readonly Quiet[]): Quiet {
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
 * Whether every place a take is cut to leave lines out is in a silence, with the words on both sides timed on their own
 * side of it (#600). Where one is not, no cut is clean: a scrap of the line is heard, or a word beside it is not.
 */
export function cutsCleanly(take: { durationUs: number; words: readonly TakeWord[] }, quiet: readonly Quiet[], spans: readonly WordSpan[]): boolean {
  const { words } = take;
  const said = spans.filter(([a, b]) => b > a);
  const edges = said.flatMap(([a, b], i) => (said[i - 1]?.[1] === a ? [] : [a]).concat(said[i + 1]?.[0] === b ? [] : [b])).filter((at) => at > 0 && at < words.length);
  const silences = silencesBefore(take, quiet, edges);
  return edges.every((at) => {
    const q = silences.get(at);
    return q !== undefined && words[at - 1].startUs < q.startUs && words[at].startUs >= q.startUs;
  });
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
 *
 * With `spans`, the take says more than the lines (#556): each line is the
 * words its span names, and what lies between two of them is left out. The
 * silence there is the longer of the two the voice left around it. A line
 * left out is only cut where the words are timed when no silence tells better,
 * which `cutsCleanly` says before a take is chosen for it.
 *
 * Without `measured`, a take is cut as it was before #600, so a video started
 * then keeps every pause it has (`quietNear`).
 */
export function takePieces(take: { durationUs: number; words: readonly TakeWord[] }, lines: readonly string[], pauses: ReadonlyMap<number, number>, quiet: readonly Quiet[], spans: readonly WordSpan[] | null = spansOf(take.words, lines), measured = true): TakePiece[] | null {
  const said = spans?.filter(([a, b]) => b > a) ?? [];
  if (!spans || said.length === 0) return null;
  const { words } = take;
  const silences = measured ? silencesBefore(take, quiet, spans.flat()) : new Map(spans.flat().flatMap((at) => (at > 0 && at < words.length ? [[at, quietNear(words, at, quiet)] as const] : [])));
  /** The silence before a word a cut is made at, or no time at all where it begins. */
  const before = (at: number): Quiet => silences.get(at) ?? { startUs: words[at].startUs, endUs: words[at].startUs };
  /** A time inside `q`, no later than a word timed inside it begins, so it is played with its own side. */
  const upTo = (us: number, q: Quiet, at: number) => (words[at].startUs >= q.startUs ? Math.min(us, words[at].startUs) : us);
  const pieces: TakePiece[] = [];
  const first = said[0][0];
  let from = 0;
  if (first > 0) {
    const q = before(first);
    // Never after the time of a word that is kept: what is played would not be known to say it.
    from = Math.min(q.endUs - Math.min(EDGE_US, q.endUs - q.startUs), words[first].startUs);
  }
  for (let i = 0; i < spans.length - 1; i++) {
    const at = spans[i][1];
    const next = spans[i + 1][0];
    const ms = pauses.get(i);
    if ((ms === undefined && next === at) || at === 0 || next >= words.length || spans[i][1] === spans[i][0]) continue;
    const apart = next !== at || !measured;
    if (!apart && !silences.has(at)) continue;
    const [after, into] = [before(at), before(next)];
    const [left, right] = [after.endUs - after.startUs, into.endUs - into.startUs];
    const wanted = ms !== undefined ? Math.round(ms * 1000) : Math.max(left, right);
    // What is kept of the voice's own quiet: half on each side, so its breath out and in stay with their words.
    const [kept, keptIn] = [Math.floor(Math.min(left, wanted) / 2), Math.floor(Math.min(right, wanted) / 2)];
    const inUs = apart ? Math.min(into.endUs - keptIn, words[next].startUs) : upTo(into.endUs - keptIn, into, next);
    // Never as far as the start of a word left out, which can be timed inside the quiet before it.
    let outUs = Math.min(apart ? Math.min(after.startUs + kept, words[at].startUs) : upTo(after.startUs + kept, after, at), inUs);
    // A word timed late, inside its own silence, is still played with what it was said with.
    if (!apart && words[at - 1].startUs >= outUs) outUs = Math.min(inUs, words[at - 1].startUs + 1);
    if (outUs <= from) continue;
    pieces.push({ inUs: from, outUs, gapUs: Math.max(0, wanted - kept - keptIn) });
    from = inUs;
  }
  const end = said[said.length - 1][1];
  let last = take.durationUs;
  if (end < words.length) {
    const q = before(end);
    last = Math.max(from + 1, Math.min(q.startUs + EDGE_US, q.endUs, words[end].startUs));
  }
  return pieces.length === 0 && from === 0 && last === take.durationUs ? null : [...pieces, { inUs: from, outUs: last, gapUs: 0 }];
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
