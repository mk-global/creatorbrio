/**
 * The steady sound under a passage (#582): one stretch of the film's own room,
 * without words and without music anyone named, laid under a whole narrated
 * scene at one level. The pictures' own sound stays closed there, so nothing
 * jumps where a picture changes, two people are never heard at once, and a
 * silence sounds like a room. The mix lowers it under the voice, as it does
 * music.
 *
 * Stretches are ranked and not refused by how loud they are: a loud one is
 * turned down and a quiet one is played as it is, never turned up, because the
 * Studio's preview cannot play a sound louder than its file. Pure: how loud a
 * stretch is comes from `hear`.
 */
import { framesToSourceSpanUs, MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import type { FilmSound, FrameRate, SourceRange, TranscriptWord } from "@/types/production";
import type { Moment } from "@/types/understanding";
import { AFTER_WORD, BEFORE_WORD, outside, type Span } from "./film-sound";
import type { SceneShot } from "./picture-layout";

/** The sound of a scene's place: a stretch of film at one level, played again from its start at each of the frames `at`, from the scene's first. */
export interface RoomBed {
  source: SourceRange;
  gainDb: number;
  at: number[];
}

/** A stretch of a video nothing is said in, in seconds. `edge`: before its first word or after its last, where opening titles and credits can be. */
export interface FreeStretch extends Span {
  edge: boolean;
}

/** How loud a stretch of a media is, in dBFS for each LEVEL_STEP_S; empty when it has no sound, null when it cannot be read now. */
export type Hear = (range: SourceRange) => Promise<number[] | null>;
export const LEVEL_STEP_S = 0.1;

/** How far under the narrator's own loudness the room is where nobody speaks, in dB; the ducking comes on top. */
const UNDER_VOICE: Record<Exclude<FilmSound, "off">, number> = { quiet: 29, present: 23 };
/** How far one loud moment of it may stand over its usual level, in dB. */
const PEAK_OVER = 14;
/** The shortest stretch that can be repeated, the longest one used and the shortest last piece, in seconds. */
const LEAST_STRETCH = 1.5;
const LONGEST = 12;
const LEAST_PIECE = 0.5;
/** Below this, in dBFS, a file holds no sound at all. */
const NO_SOUND_DB = -80;
/** How many stretches are heard for a scene in its own films, and with those of the scenes beside it. */
const HEARD_OWN = 8;
const HEARD_IN_ALL = 12;
/** How long the sound takes to go and to come where it begins again, in frames on each side: too short to notice, long enough not to click. */
export const JOIN_FRAMES = 2;

/** What notes call sung or played music. In lower case, so that a surname such as Singer is not one; a word that only sounds like it costs one stretch. */
const MUSIC = /\b(?:songs?|sings?|singers?|singing|sang|sung|lyrics?|soundtracks?|music|musical|musicians?|melod(?:y|ies)|tunes?|choirs?|chorus|orchestras?|piano|guitars?|violins?|humming)\b/;
/** The same words where a sentence begins, but for the one that is also a surname. */
const MUSIC_FIRST = /(?:^|[.!?:;]\s+)(?:Songs?|Singing|Sung|Lyrics|Soundtrack|Music|Musicians?|Melody|Choir|Orchestra|Piano|Guitar|Violin|Humming)\b/;

/** The moments of a watched video whose notes name a song, a singer or music, whoever is said to make it. */
export function songRanges(mediaId: string, moments: ReadonlyArray<Pick<Moment, "startUs" | "endUs" | "seen" | "reading" | "people" | "said">>): SourceRange[] {
  const named = (text: string) => MUSIC.test(text) || MUSIC_FIRST.test(text);
  return moments.filter((m) => [m.seen, m.reading, ...m.people.map((p) => p.who), ...m.said.map((s) => s.by ?? "")].some(named)).map((m) => ({ mediaId, inUs: m.startUs, outUs: m.endUs }));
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
  /** What speaks against it before it is heard, in the dB its unevenness is counted in. */
  against: number;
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
  const starts = Array.from({ length: 2 * HEARD_OWN + 1 }, (_, i) => first + (i - HEARD_OWN) * LONGEST).filter((from, i) => i === HEARD_OWN || (from >= stretch.from && from + used <= stretch.to));
  return starts.map((from) => ({ from, to: from + used, edge: stretch.edge, away: awayFrom({ from, to: from + used }) }));
};

/** The stretches of the films some shots show, best first by what is known without hearing them: long enough, and near what is on screen in the silence. */
function candidates(shots: readonly SceneShot[], silence: Span, length: number, fps: FrameRate, free: (mediaId: string) => readonly FreeStretch[]): Candidate[] {
  const wanted = Math.min(LONGEST, length);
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
        const used = to - from;
        const repeated = 4 * Math.log2(Math.max(1, wanted / used));
        const heardAgain = used < silence.to - silence.from ? 10 : 0;
        return {
          source: { mediaId, inUs: Math.ceil(from * MICROSECONDS_PER_SECOND), outUs: Math.floor(to * MICROSECONDS_PER_SECOND) },
          against: repeated + heardAgain + 3 * Math.log2(1 + away / 10) + (edge ? 30 : 0),
        };
      })
    )
    .sort((a, b) => a.against - b.against);
}

const percentile = (sorted: readonly number[], p: number) => sorted[Math.floor(p * (sorted.length - 1))];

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
 * any sound that can lie under a voice. `unread`: some might, and cannot be
 * read now.
 */
export async function roomUnder({ sound, shots, beside, voice, fps, voiceLufs, free, hear }: RoomScene): Promise<RoomBed | "none" | "unread"> {
  const frames = shots.reduce((sum, s) => sum + s.frames, 0);
  const length = frames / fps;
  const silence = longestSilence(voice, length);
  const target = voiceLufs - UNDER_VOICE[sound];
  let heard = 0;
  let unread = false;
  const best = async (from: readonly SceneShot[], limit: number): Promise<RoomBed | null> => {
    let found: { source: SourceRange; gainDb: number; against: number } | null = null;
    for (const { source, against } of candidates(from, silence, length, fps, free)) {
      // What is left can only be worse than what was found.
      if (heard >= limit || (found && against >= found.against)) break;
      heard += 1;
      const levels = await hear(source);
      if (levels === null) unread = true;
      const sorted = [...(levels ?? [])].sort((a, b) => a - b);
      if (sorted.length === 0 || percentile(sorted, 0.1) < NO_SOUND_DB) continue;
      const usual = percentile(sorted, 0.5);
      const loudest = sorted[sorted.length - 1];
      const all = against + loudest - percentile(sorted, 0.1) + Math.max(0, target - usual);
      if (found && all >= found.against) continue;
      found = { source, gainDb: Math.round(Math.min(0, target - usual, target + PEAK_OVER - loudest) * 10) / 10, against: all };
    }
    return found && { source: found.source, gainDb: found.gainDb, at: beginnings(frames, Math.floor(((found.source.outUs - found.source.inUs) * fps) / MICROSECONDS_PER_SECOND), voice, fps) };
  };
  const own = await best(shots, HEARD_OWN);
  if (own) return own;
  // Film of its own that may do is worth waiting for: another scene's would then stay for good.
  if (unread) return "unread";
  for (const other of beside) {
    const found = await best(other, HEARD_IN_ALL);
    if (found) return found;
  }
  return unread ? "unread" : "none";
}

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
