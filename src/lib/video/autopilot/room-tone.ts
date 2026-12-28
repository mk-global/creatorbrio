/**
 * The steady sound under a passage (#582): one stretch of the film's own room,
 * without words and without music, laid under a whole narrated scene at one
 * level. The pictures' own sound stays closed there, so nothing
 * jumps where a picture changes, two people are never heard at once, and a
 * silence sounds like a room. The mix lowers it under the voice, as it does
 * music.
 *
 * A stretch without words is often scored, and a score that loops under a voice
 * is worse than no sound: what sounds tonal (`tonal.ts`) is never used. Nor is
 * what is far too loud or uneven for a room, such as a crowd or one bang. The rest
 * are ranked, plain, quiet and even before long: a loud one is turned down and a
 * quiet one is played as it is, never turned up, because the Studio's preview
 * cannot play a sound louder than its file. Pure: how a stretch sounds comes
 * from `hear`.
 */
import { framesToSourceSpanUs, MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import type { FilmSound, FrameRate, SourceRange, TranscriptWord } from "@/types/production";
import type { Moment } from "@/types/understanding";
import { AFTER_WORD, BEFORE_WORD, outside, type Span } from "./film-sound";
import type { SceneShot } from "./picture-layout";
import { TONE_PIECE_S, TONE_STEP_S } from "./tonal";

/** The sound of a scene's place: a stretch of film at one level, played again from its start at each of the frames `at`, from the scene's first. */
export interface RoomBed {
  source: SourceRange;
  gainDb: number;
  at: number[];
  /** Nearly nothing is heard of it, and no film near had more. */
  faint?: true;
}

/** A stretch of a video nothing is said in, in seconds. `edge`: before its first word or after its last, where opening titles and credits can be. */
export interface FreeStretch extends Span {
  edge: boolean;
}

/** How a stretch sounds: its level in dBFS for each LEVEL_STEP_S and how tonal it is in dB for each TONE_STEP_S (`tonality`), among the notes of music and among beeps. Empty when it has no sound. */
export interface Heard {
  levels: number[];
  tones: number[];
  beeps: number[];
}
/** How a stretch of a media sounds; null when it cannot be read now. */
export type Hear = (range: SourceRange) => Promise<Heard | null>;
export const LEVEL_STEP_S = 0.1;

/** How far under the narrator's own loudness the room is where nobody speaks, in dB; the ducking comes on top. */
const UNDER_VOICE: Record<Exclude<FilmSound, "off">, number> = { quiet: 29, present: 23 };
/** How far one loud moment of it may stand over its usual level, in dB. */
const PEAK_OVER = 14;
/** What must be turned down further, or has a moment further over its quiet ones, in dB, is an event and no room: it is never used, because it would come round with every repeat. */
const MOST_DOWN = 20;
const MOST_UNEVEN = 20;
/** The shortest stretch that can be repeated, the longest one used and the shortest last piece, in seconds. */
const LEAST_STRETCH = 1.5;
const LONGEST = 12;
const LEAST_PIECE = 0.5;
/** A stretch shorter than this is heard to repeat even when nothing happens in it, in seconds: only for want of another. */
const A_BEAT = 3;
/** Below this, in dBFS, a file holds no sound at all, and a sound played below the other is nearly none. */
const NO_SOUND_DB = -80;
const FAINT_DB = -60;
/**
 * How tonal plain noise is, and how tonal the most tonal moment of a stretch may be. Over whole stretches of real films
 * noise measured 4.5 dB, rooms 6.7 to 12 and scores 13.4 to 28.8, but a score that comes in halfway, or lies under a
 * noise, hides in such an average from about 9 up: so every piece of a stretch is held to this, not its average.
 */
const PLAIN_TONE = 5;
const MOST_TONAL = 9;
/** The same for beeps: in the higher band the plain rooms of real films measured 6.3 to 9.6 dB, and a beep heard in one 19.4. */
const MOST_BEEPING = 12;
/** A stretch this near one that held nothing but music is probably scored too, in seconds. */
const SAME_SCORE = 45;
/** How many stretches are heard for a scene in its own films, and with those of the scenes beside it: about one in six is plain. */
const HEARD_OWN = 24;
const HEARD_IN_ALL = 36;
/** How many parts of a long stretch are offered on each side of the one nearest the picture. */
const PARTS_BESIDE = 8;
/** How long the sound takes to go and to come where it begins again, in frames on each side: too short to notice, long enough not to click. */
export const JOIN_FRAMES = 2;

/** What notes call sung or played music. In lower case, so that a surname such as Singer is not one; a word that only sounds like it costs one stretch. */
const MUSIC = /\b(?:songs?|sings?|singers?|singing|sang|sung|lyrics?|soundtracks?|music|musical|musicians?|melod(?:y|ies)|tunes?|choirs?|chorus|orchestras?|piano|guitars?|violins?|humming|vocals|vocalists?)\b/;
/** The same words where a sentence begins, but for the one that is also a surname. */
const MUSIC_FIRST = /(?:^|[.!?:;]\s+)(?:Songs?|Singing|Sung|Lyrics|Soundtrack|Music|Musicians?|Melody|Choir|Orchestra|Piano|Guitar|Violin|Humming|Vocals|Vocalists?)\b/;
/** A label that begins with that surname and goes on as one does not: "Singer (radio)", "Singer in the bar". */
const SINGER_LABEL = /^Singers?\s+[(\[a-z]/;

/** The moments of a watched video whose notes name a song, a singer or music, whoever is said to make it. */
export function songRanges(mediaId: string, moments: ReadonlyArray<Pick<Moment, "startUs" | "endUs" | "seen" | "reading" | "people" | "said">>): SourceRange[] {
  const named = (text: string) => MUSIC.test(text) || MUSIC_FIRST.test(text);
  const label = (text: string) => named(text) || SINGER_LABEL.test(text);
  return moments.filter((m) => [m.seen, m.reading].some(named) || [...m.people.map((p) => p.who), ...m.said.map((s) => s.by ?? "")].some(label)).map((m) => ({ mediaId, inUs: m.startUs, outUs: m.endUs }));
}

/** The stretches of a video that can lie under a voice: clear of every word in its transcript, spoken or sung, and of `closed`, its titles and named songs. */
export function freeStretches(film: { durationUs: number; words: readonly TranscriptWord[] }, closed: ReadonlyArray<Pick<SourceRange, "inUs" | "outUs">>): FreeStretch[] {
  const seconds = (us: number) => us / MICROSECONDS_PER_SECOND;
  const said = film.words.filter((w) => w.kind !== "breath");
  const first = Math.min(...said.map((w) => w.startUs));
  const last = Math.max(...said.map((w) => w.endUs));
  const taken = [...said.map((w) => ({ from: seconds(w.startUs) - BEFORE_WORD, to: seconds(w.endUs) + AFTER_WORD })), ...closed.map((r) => ({ from: seconds(r.inUs), to: seconds(r.outUs) }))];
  return outside(taken, seconds(film.durationUs), LEAST_STRETCH).map((s) => ({ ...s, edge: said.length > 0 && (s.to <= seconds(first) || s.from >= seconds(last)) }));
}

/** The longest silence of a scene, or, without one, its middle. */
function longestSilence(voice: readonly Span[], length: number): Span {
  const [longest] = outside(voice, length, 0.01).sort((a, b) => b.to - b.from - (a.to - a.from));
  return longest ?? { from: length / 2, to: length / 2 };
}

interface Candidate {
  source: SourceRange;
  /** What speaks against it before it is heard, in the dB its unevenness is counted in: where it is, and the least its length can cost. */
  where: number;
  least: number;
}

/** How far apart two spans are, in seconds. */
const between = (a: Span, b: Span) => Math.max(0, a.from - b.to, b.from - a.to);

/**
 * The parts of a stretch worth hearing, each with how far it is from a picture: all of a short one, and of a long one the
 * part nearest the picture and those before and after it, because one of them can hold a noise or no sound at all.
 */
const partsOf = (shown: ReadonlyArray<{ film: Span; away: number }>) => (stretch: FreeStretch): Array<FreeStretch & { away: number }> => {
  const awayFrom = (part: Span) => Math.min(...shown.map((s) => s.away + between(s.film, part)));
  const used = Math.min(stretch.to - stretch.from, LONGEST);
  const [near] = [...shown].sort((a, b) => a.away + between(a.film, stretch) - (b.away + between(b.film, stretch)));
  const first = Math.min(Math.max(stretch.from, (near.film.from + near.film.to - used) / 2), stretch.to - used);
  const starts = Array.from({ length: 2 * PARTS_BESIDE + 1 }, (_, i) => first + (i - PARTS_BESIDE) * LONGEST).filter((from, i) => i === PARTS_BESIDE || (from >= stretch.from && from + used <= stretch.to));
  return starts.map((from) => ({ from, to: from + used, edge: stretch.edge, away: awayFrom({ from, to: from + used }) }));
};

/** What a stretch's length costs under a scene: how often it is heard again, and more where the longest silence outlasts it or it comes round like a beat. */
function shortness(seconds: number, silence: Span, length: number): number {
  const wanted = Math.min(LONGEST, length);
  if (seconds >= wanted) return 0;
  return 6 * Math.log2(wanted / seconds) + (seconds < silence.to - silence.from ? 10 : 0) + (seconds < A_BEAT ? 20 : 0);
}

/** The stretches of the films some shots show, best first by what is known without hearing them: long enough, and near what is on screen in the silence. */
function candidates(shots: readonly SceneShot[], silence: Span, length: number, fps: FrameRate, free: (mediaId: string) => readonly FreeStretch[]): Candidate[] {
  let at = 0;
  const shown = shots.flatMap((shot): Array<{ mediaId: string; film: Span; away: number }> => {
    const from = at / fps;
    at += shot.frames;
    if (shot.kind === "card") return [];
    const away = between({ from, to: at / fps }, silence);
    if (shot.kind === "hold") return [{ mediaId: shot.mediaId, film: { from: shot.frameUs / MICROSECONDS_PER_SECOND, to: shot.frameUs / MICROSECONDS_PER_SECOND }, away }];
    return [{ mediaId: shot.source.mediaId, film: { from: shot.source.inUs / MICROSECONDS_PER_SECOND, to: shot.source.outUs / MICROSECONDS_PER_SECOND }, away }];
  });
  return [...new Set(shown.map((s) => s.mediaId))]
    .flatMap((mediaId) =>
      free(mediaId).flatMap(partsOf(shown.filter((s) => s.mediaId === mediaId))).map(({ from, to, edge, away }): Candidate => {
        const where = 2 * Math.log2(1 + away / 10) + (edge ? 30 : 0);
        return { source: { mediaId, inUs: Math.ceil(from * MICROSECONDS_PER_SECOND), outUs: Math.floor(to * MICROSECONDS_PER_SECOND) }, where, least: where + shortness(to - from, silence, length) };
      })
    )
    .sort((a, b) => a.least - b.least);
}

const percentile = (sorted: readonly number[], p: number) => sorted[Math.floor(p * (sorted.length - 1))];

/** The measure of each piece, or of one beside it when that is more. */
const widest = (pieces: readonly number[]) => pieces.map((_, n) => Math.max(...pieces.slice(Math.max(0, n - 1), n + 2)));

interface Part {
  source: SourceRange;
  gainDb: number;
  faint: boolean;
  /** Good enough that no other scene's film is asked for a better one: neither nearly nothing nor so short that it is heard to repeat. */
  good: boolean;
  against: number;
}

/**
 * The best part of a stretch that was heard, for a scene that wants `target` dBFS: every part of it, a piece at a time,
 * that is not tonal anywhere, so what comes before a score begins can be used, and neither too loud nor too uneven for a
 * room. Null when there is none.
 */
function bestPart({ source }: Candidate, { levels, tones, beeps }: Heard, target: number, wanted: number, cost: (seconds: number) => number): Part | null {
  let best: Part | null = null;
  // A piece is as tonal as the ones it runs into: the first moment of a note is too short to show in its own.
  const around = widest(tones);
  const beeping = widest(beeps);
  around.forEach((_, first) => {
    let tonal = PLAIN_TONE;
    for (let last = first; last < around.length; last++) {
      tonal = Math.max(tonal, around[last]);
      if (tonal > MOST_TONAL || beeping[last] > MOST_BEEPING) return;
      const from = first * TONE_STEP_S;
      const to = last * TONE_STEP_S + TONE_PIECE_S;
      const sorted = levels.slice(Math.round(from / LEVEL_STEP_S), Math.round(to / LEVEL_STEP_S)).sort((a, b) => a - b);
      if (sorted.length === 0 || percentile(sorted, 0.1) < NO_SOUND_DB) continue;
      const usual = percentile(sorted, 0.5);
      const loudest = sorted[sorted.length - 1];
      const gainDb = Math.round(Math.min(0, target - usual, target + PEAK_OVER - loudest) * 10) / 10;
      const uneven = loudest - percentile(sorted, 0.1);
      if (gainDb < -MOST_DOWN || uneven > MOST_UNEVEN) continue;
      const faint = usual + gainDb < Math.min(FAINT_DB, target - 1);
      // How far it is from the level wanted counts both ways: what must be turned down far is an event, not a room, and what is too quiet cannot be turned up.
      const against = cost(to - from) + 2 * (tonal - PLAIN_TONE) + uneven + Math.abs(target - usual) + (faint ? 10 : 0);
      if (best && against >= best.against) continue;
      const inUs = source.inUs + from * MICROSECONDS_PER_SECOND;
      best = { source: { ...source, inUs, outUs: Math.min(source.outUs, inUs + (to - from) * MICROSECONDS_PER_SECOND) }, gainDb, faint, good: !faint && to - from >= Math.min(A_BEAT, wanted), against };
    }
  });
  return best;
}

export interface RoomScene {
  sound: Exclude<FilmSound, "off">;
  shots: readonly SceneShot[];
  /** The film the scenes beside it show, the nearest scene's first, for a scene whose own films have nothing. */
  beside: ReadonlyArray<readonly SceneShot[]>;
  /** When the narrator speaks, in seconds from the scene's start, less every breath: where the sound can begin again unheard. */
  voice: readonly Span[];
  fps: FrameRate;
  /** The narrator's measured loudness, in LUFS. */
  voiceLufs: number;
  free: (mediaId: string) => readonly FreeStretch[];
  hear: Hear;
}

/**
 * The sound of a scene's place. `none`: none of the film has a stretch with
 * a steady sound, and without music or beeps, that can lie under a voice. `unread`: some
 * might, and cannot be read now.
 */
export async function roomUnder({ sound, shots, beside, voice, fps, voiceLufs, free, hear }: RoomScene): Promise<RoomBed | "none" | "unread"> {
  const frames = shots.reduce((sum, s) => sum + s.frames, 0);
  const length = frames / fps;
  const silence = longestSilence(voice, length);
  const target = voiceLufs - UNDER_VOICE[sound];
  // Films that did not answer, which are not asked again, and stretches heard already.
  const unread = new Set<string>();
  const heard = new Set<string>();
  const best = async (from: readonly SceneShot[], limit: number): Promise<Part | null> => {
    let found: Part | null = null;
    const scored: SourceRange[] = [];
    let left = candidates(from, silence, length, fps, free);
    while (heard.size < limit) {
      // What is left can only be worse than what was found.
      left = left.filter((c) => !unread.has(c.source.mediaId) && !heard.has(keyOf(c.source)) && (!found || c.least < found.against));
      const next = left.find(({ source }) => !scored.some((s) => s.mediaId === source.mediaId && Math.max(s.inUs - source.outUs, source.inUs - s.outUs) < SAME_SCORE * MICROSECONDS_PER_SECOND)) ?? left[0];
      if (!next) break;
      const sounds = await hear(next.source);
      if (sounds === null) {
        unread.add(next.source.mediaId);
        continue;
      }
      heard.add(keyOf(next.source));
      const part = bestPart(next, sounds, target, length, (seconds) => next.where + shortness(seconds, silence, length));
      if (!part && (sounds.tones.some((tone) => tone > MOST_TONAL) || sounds.beeps.some((tone) => tone > MOST_BEEPING))) scored.push(next.source);
      if (part && (!found || part.against < found.against)) found = part;
    }
    return found;
  };
  let chosen = await best(shots, HEARD_OWN);
  // Film of its own that may do is worth waiting for: another scene's would then stay for good.
  if (!chosen && unread.size > 0) return "unread";
  if (unread.size === 0) {
    for (const other of beside) {
      if (chosen?.good) break;
      const found = await best(other, HEARD_IN_ALL);
      if (!chosen || found?.good || (chosen.faint && found?.faint === false)) chosen = found;
    }
  }
  if (!chosen) return unread.size > 0 ? "unread" : "none";
  const { source, gainDb, faint } = chosen;
  return { source, gainDb, at: beginnings(frames, Math.floor(((source.outUs - source.inUs) * fps) / MICROSECONDS_PER_SECOND), voice, fps), ...(faint ? { faint } : {}) };
}

const keyOf = (source: SourceRange) => `${source.mediaId}:${source.inUs}`;

/**
 * The frames a stretch of `whole` frames begins at to fill `frames` frames: as
 * few times as it can, and where the narrator speaks over the join, so it is
 * not heard. One is in a silence only when no other way fills the scene, as
 * when the silence lasts longer than the stretch.
 */
export function beginnings(frames: number, whole: number, voice: readonly Span[], fps: FrameRate): number[] {
  // No piece is so short that it is only a click.
  const least = Math.min(Math.round(LEAST_PIECE * fps), Math.floor(whole / 2));
  const spoken = new Uint8Array(frames + 1);
  for (const v of voice) spoken.fill(1, Math.max(0, Math.ceil(v.from * fps) + JOIN_FRAMES), Math.max(0, Math.floor(v.to * fps) - JOIN_FRAMES + 1));
  // The best way to fill the scene up to each frame: how many joins it takes, one that is heard counting for more than any number that are not, and then how even its pieces are, which never outweighs a join.
  const cost = new Float64Array(frames + 1).fill(Infinity);
  const from = new Int32Array(frames + 1);
  cost[0] = 0;
  for (let to = 1; to <= frames; to++) {
    for (let at = Math.max(0, to - whole); at <= to - least; at++) {
      const total = cost[at] + ((to - at) / frames) ** 2 / 2;
      if (total < cost[to]) [cost[to], from[to]] = [total, at];
    }
    if (to < frames) cost[to] += spoken[to] ? 1 : frames;
  }
  // A scene shorter than the shortest piece is one piece.
  const out = frames > least ? [] : [0];
  for (let at = frames; at > 0 && out[0] !== 0; at = from[at]) out.unshift(from[at]);
  return out;
}

/** The pieces a bed plays over `frames` frames, each with where it starts and what of the film it plays. */
export function roomPieces(bed: RoomBed, frames: number, fps: FrameRate): Array<{ at: number; frames: number; source: SourceRange }> {
  return bed.at.map((at, i) => {
    const length = (bed.at[i + 1] ?? frames) - at;
    return { at, frames: length, source: { ...bed.source, outUs: bed.source.inUs + framesToSourceSpanUs(length, fps) } };
  });
}
