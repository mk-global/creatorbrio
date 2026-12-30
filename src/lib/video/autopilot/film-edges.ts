/**
 * Where a stretch of film begins and ends so that it cuts nobody off (#600).
 *
 * A transcript's word times can be a second out, so they only say which words
 * are meant. The film's own subtitles say between what times those words and
 * the ones beside them are, and how loud its speech is says where in between
 * nobody is heard. Pure over what was measured: `FilmHearing` measures it.
 */
import { VOICE_STEP_US, type FilmCue } from "@/lib/video/media/film-hearing";
import type { SourceRange, TranscriptWord } from "@/types/production";
import type { MediaAnalysis } from "@/types/source-library";

/** What was measured around a stretch: its subtitles and how loud its speech is for each VOICE_STEP_US from `fromUs`; null for what could not be. */
export interface HeardAround {
  cues: readonly FilmCue[] | null;
  voice: { fromUs: number; levels: readonly number[] } | null;
}

/** A stretch of film to play, and how long its sound may take to come in and to go without touching what is said, in milliseconds. */
export interface FilmEdges {
  source: SourceRange;
  inMs: number;
  outMs: number;
}

const MS = 1_000;
/** How long before and after it a stretch is measured, in microseconds: longer than the longest room, and than words are timed off. */
export const AROUND_US = 3_000_000;
/** A subtitle appears this little before what it says, at the most, or after it. */
const EARLY_US = 250 * MS;
const LATE_US = 200 * MS;
/** How long a quiet place is, how much further away one may be than a louder one, in dB a second, and what is kept of it before a word and after one. */
const PLACE_STEPS = 5;
const FARTHER_DB_S = 20;
const ATTACK_US = 60 * MS;
/** How far under its loudest a voice is when a word is over, in dB, for how many steps, and how long a last sound can take to die away. */
const DECAY_DB = 26;
const OVER_STEPS = 6;
const LONGEST_DECAY_US = 700 * MS;
/** The shortest piece of a shot worth showing at an edge, in microseconds. */
const FLASH_US = 500 * MS;
/** The usual edge of a clip's sound and the shortest one that does not click, in milliseconds. */
const EDGE_MS = 150;
const SHORTEST_EDGE_MS = 25;

/** The quietest place in a stretch, or its middle when nothing was measured there; `near` is where it would best be. */
function quietest(voice: HeardAround["voice"], from: number, to: number, near: number): number {
  if (to <= from) return from;
  const within = (us: number) => Math.min(to, Math.max(from, us));
  if (!voice) return within(near);
  let best = within(near);
  let cost = Infinity;
  for (let at = from; at <= to; at += VOICE_STEP_US) {
    const first = Math.floor((at - voice.fromUs) / VOICE_STEP_US) - Math.floor(PLACE_STEPS / 2);
    const levels = voice.levels.slice(Math.max(0, first), Math.max(0, first + PLACE_STEPS));
    if (levels.length === 0) continue;
    const c = Math.max(...levels) + (Math.abs(at - near) / 1_000_000) * FARTHER_DB_S;
    if (c < cost) [best, cost] = [at, c];
  }
  return Math.round(best);
}

/** When a voice that is speaking at `from` has died away, at the latest at `until`. */
function overBy(voice: HeardAround["voice"], from: number, until: number): number {
  if (!voice) return Math.min(from + 100 * MS, until);
  const step = (us: number) => Math.max(0, Math.round((us - voice.fromUs) / VOICE_STEP_US));
  const said = voice.levels.slice(step(from - 400 * MS), step(from) + 1);
  const limit = (said.length > 0 ? Math.max(...said) : -30) - DECAY_DB;
  const last = Math.min(step(until), voice.levels.length);
  for (let i = step(from); i < last; i++) {
    if (voice.levels.slice(i, i + OVER_STEPS).every((l) => l <= limit)) return Math.max(from, voice.fromUs + i * VOICE_STEP_US);
  }
  return until;
}

/** The line of the subtitles a word is in: the one it is timed in, or the nearest when it lies between two. */
function cueOf(cues: readonly FilmCue[], word: { startUs: number; endUs: number }): FilmCue | null {
  const middle = (word.startUs + word.endUs) / 2;
  const away = (c: FilmCue) => Math.max(0, c.startUs - middle, middle - c.endUs);
  const [near] = cues.filter((c) => away(c) <= 2 * EARLY_US).sort((a, b) => away(a) - away(b));
  return near ?? null;
}

/**
 * The stretch a quotation is played in, with `room` around it: from before its
 * first word really begins until after its last one has really ended, and never
 * into what anyone says before or after. Where the next one speaks at once, it
 * ends between the two, with an edge short enough to leave the last word alone.
 */
export function quotationEdges(analysis: MediaAnalysis, range: SourceRange, room: { beforeMs: number; afterMs: number }, { cues: read, voice }: HeardAround): FilmEdges | null {
  const words = analysis.transcript.words.filter((w) => w.kind !== "breath");
  const inside = (w: TranscriptWord) => w.startUs < range.outUs && (w.endUs > range.inUs || w.startUs >= range.inUs);
  const firstAt = words.findIndex(inside);
  const lastAt = words.findLastIndex(inside);
  if (firstAt < 0) return null;
  const [first, last, before, after] = [words[firstAt], words[lastAt], words[firstAt - 1], words[lastAt + 1]];
  const cues = (read ?? []).filter((c) => c.kind === undefined);
  const [opens, closes] = [cueOf(cues, first), cueOf(cues, last)];
  const [ahead, behind] = [before && cueOf(cues, before), after && cueOf(cues, after)];

  // Where the first word begins: with its subtitle, unless something else is said in that before it.
  const startsLine = opens !== null && ahead !== opens;
  const begins = startsLine ? opens.startUs : first.startUs;
  const earlier = startsLine ? cues.filter((c) => c.endUs <= opens.startUs + EARLY_US && c !== opens).at(-1) : undefined;
  const lastBefore = Math.max(0, startsLine ? (earlier ? earlier.endUs : 0) : Math.min(before?.endUs ?? 0, begins), startsLine && !cues.length ? (before?.endUs ?? 0) : 0);
  let inUs: number;
  if (begins - room.beforeMs * MS >= lastBefore + LATE_US) inUs = begins - room.beforeMs * MS;
  else {
    // The one before is still heard, or has just stopped: between the two.
    const from = Math.max(0, Math.min(lastBefore, begins) - 2 * EARLY_US, begins - room.beforeMs * MS);
    inUs = quietest(voice, from, begins + (startsLine ? EARLY_US : LATE_US) / 2, begins - ATTACK_US / 2);
  }

  // Where the last word is over: heard, and at the latest where the next one is said.
  const endsLine = closes !== null && behind !== closes;
  const nextLine = endsLine ? cues.find((c) => c.startUs >= closes.endUs - LATE_US && c !== closes) : undefined;
  const next = Math.min(analysis.durationUs, endsLine ? (nextLine?.startUs ?? Infinity) : (after?.startUs ?? Infinity), !cues.length ? (after?.startUs ?? Infinity) : Infinity);
  const said = Math.max(last.startUs, Math.min(last.endUs, next));
  const over = overBy(voice, said, Math.min(next, said + LONGEST_DECAY_US));
  let outUs: number;
  if (next - over > 2 * LATE_US) outUs = Math.min(over + room.afterMs * MS, next - ATTACK_US);
  else {
    // The next one speaks at once. A subtitle can be a little late, so the quiet between them is looked for on both sides of it.
    // It can also be early, and then the transcript times the next word after it, with the quiet just before that word.
    const spoken = after ? Math.min(next + EARLY_US, after.startUs + ATTACK_US / 2) : 0;
    outUs = quietest(voice, Math.max(said - LATE_US, last.startUs + VOICE_STEP_US), Math.min(analysis.durationUs, Math.max(next + LATE_US / 2, spoken)), Math.min(next, over + ATTACK_US));
  }

  // Never beginning or ending on a flash of another shot, where that takes nothing of what is said.
  const cuts = analysis.shots.flatMap((s) => [s.startUs, s.endUs]);
  const starting = cuts.filter((c) => c > inUs && c <= begins - ATTACK_US && c - inUs < FLASH_US);
  if (starting.length > 0) inUs = Math.max(...starting);
  const ending = cuts.filter((c) => c >= over && c < outUs && outUs - c < FLASH_US);
  if (ending.length > 0) outUs = Math.min(...ending);
  if (outUs <= inUs) return null;
  const edge = (us: number) => Math.min(EDGE_MS, Math.max(SHORTEST_EDGE_MS, Math.floor(us / MS)));
  return { source: { mediaId: range.mediaId, inUs: Math.round(inUs), outUs: Math.round(outUs) }, inMs: edge(begins - inUs), outMs: edge(outUs - Math.min(over, outUs)) };
}
