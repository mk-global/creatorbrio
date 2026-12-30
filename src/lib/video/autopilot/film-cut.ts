/**
 * How the film a video plays with its own sound is cut (#600): where a
 * quotation and a moment of film begin and end, how loud each is played, and
 * how much of the film is heard before its picture comes and after it is
 * gone. Pure over what `FilmHearing` measured. Each stretch is measured once
 * and what was found is kept, so a scene never moves by itself.
 */
import { framesToSourceSpanUs, MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import type { FilmCue, HeardFilm } from "@/lib/video/media/film-hearing";
import type { FrameRate, SourceRange } from "@/types/production";
import type { MediaAnalysis } from "@/types/source-library";

/** What is kept of one stretch of film that plays with its own sound. */
export interface FilmCut {
  source: SourceRange;
  /** How long its sound takes to come in and to go, in milliseconds. */
  inMs: number;
  outMs: number;
  lufs: number | null;
  /** Practically all that is heard is a song or a score: its picture is shown with the sound of a room instead. */
  music?: true;
  /** What of the film can be heard before its picture and after it: nobody speaks or sings in it, and it is no score. */
  lead?: SourceRange;
  trail?: SourceRange;
}

const MS = 1_000;
/** How much of the film is heard before its picture comes and after it is gone, at the most and at the least, in microseconds. */
export const LEAD_US = 900 * MS;
export const TRAIL_US = 1_300 * MS;
const LEAST_BESIDE_US = 300 * MS;
/** A subtitle that ends or begins this near an edge belongs to the other side of it. */
const LOOSE_US = 250 * MS;
const CLEAR_US = 100 * MS;
/** How far before a moment a sudden sound still belongs to it, how early in it one is its beginning, and how long before one the moment begins. */
export const BLOW_BEFORE_US = 1_000 * MS;
const BLOW_EARLY_US = 600 * MS;
const BEFORE_BLOW_US = 300 * MS;
/** How near the end of a quotation a moment of the same film goes straight on from it. */
const JOINS_US = 1_000 * MS;
/** The usual edge of a moment's sound, and that of one which begins with a blow, in milliseconds. */
const MOMENT_EDGE_MS = 500;
const BLOW_EDGE_MS = 50;
/** The least of a moment worth showing, in microseconds. */
const LEAST_MOMENT_US = 1_000 * MS;

/** Whether anybody speaks or sings in a stretch, by its subtitles where it has some and by its transcript. A subtitle outlasts what it says, so one that began before the stretch only counts when it is sung. */
export function spokenIn(analysis: MediaAnalysis, cues: readonly FilmCue[] | null, from: number, to: number): boolean {
  if (analysis.transcript.words.some((w) => w.kind !== "breath" && w.startUs < to && w.endUs > from)) return true;
  return (cues ?? []).some((c) => c.kind !== "sound" && c.endUs > from && c.startUs < to && (c.kind === "sung" || c.startUs >= from));
}

/** What can be heard of the film before `atUs`: as much of LEAD_US as nobody speaks in, or null when that is too little. */
export function before(analysis: MediaAnalysis, cues: readonly FilmCue[] | null, mediaId: string, atUs: number): SourceRange | null {
  const ends = [
    ...analysis.transcript.words.filter((w) => w.kind !== "breath" && w.startUs < atUs).map((w) => w.endUs),
    ...(cues ?? []).filter((c) => c.kind !== "sound" && c.startUs < atUs).map((c) => (c.endUs <= atUs + LOOSE_US || c.kind === "sung" ? c.endUs : c.startUs)),
  ];
  const inUs = Math.max(0, atUs - LEAD_US, ...ends.map((e) => e + CLEAR_US));
  return atUs - inUs >= LEAST_BESIDE_US ? { mediaId, inUs: Math.round(inUs), outUs: Math.round(atUs) } : null;
}

/** What can be heard of the film after `atUs`, as `before`. */
export function after(analysis: MediaAnalysis, cues: readonly FilmCue[] | null, mediaId: string, atUs: number): SourceRange | null {
  const begins = [
    ...analysis.transcript.words.filter((w) => w.kind !== "breath" && w.endUs > atUs).map((w) => Math.max(atUs, w.startUs)),
    ...(cues ?? []).filter((c) => c.kind !== "sound" && c.endUs > atUs && (c.kind === "sung" || c.startUs >= atUs - CLEAR_US)).map((c) => Math.max(atUs, c.startUs)),
  ];
  const outUs = Math.min(analysis.durationUs, atUs + TRAIL_US, ...begins.map((b) => b - CLEAR_US));
  return outUs - atUs >= LEAST_BESIDE_US ? { mediaId, inUs: Math.round(atUs), outUs: Math.round(outUs) } : null;
}

/**
 * Where a moment of film begins and ends. One that comes straight after a
 * quotation of the same film goes on from it, so nothing that happens between
 * the two is lost. Else a blow, a door or a shout that belongs to it is heard
 * from before it begins, wherever the moment was cut, unless somebody speaks
 * there, and is never faded in.
 */
export function momentEdges(analysis: MediaAnalysis, cues: readonly FilmCue[] | null, moment: SourceRange, sudden: readonly number[], previous: SourceRange | null): Pick<FilmCut, "source" | "inMs" | "outMs"> {
  const follows = previous?.mediaId === moment.mediaId && Math.abs(moment.inUs - previous.outUs) <= JOINS_US && moment.outUs - previous.outUs >= LEAST_MOMENT_US;
  if (follows && (previous!.outUs >= moment.inUs || !spokenIn(analysis, cues, previous!.outUs, moment.inUs))) return { source: { ...moment, inUs: previous!.outUs }, inMs: 0, outMs: MOMENT_EDGE_MS };
  const blow = sudden.find((at) => at >= moment.inUs - BLOW_BEFORE_US && at <= moment.inUs + BLOW_EARLY_US);
  if (blow === undefined) return { source: moment, inMs: MOMENT_EDGE_MS, outMs: MOMENT_EDGE_MS };
  const from = Math.max(0, Math.min(moment.inUs, blow - BEFORE_BLOW_US));
  const inUs = from < moment.inUs && spokenIn(analysis, cues, from, moment.inUs) ? moment.inUs : from;
  return { source: { ...moment, inUs }, inMs: BLOW_EDGE_MS, outMs: MOMENT_EDGE_MS };
}

/** How far under the voice what happens in a moment is, in LU, and how far the narrator may be turned down to meet a quiet quotation, in dB. */
const MOMENT_UNDER = 2;
export const MOST_VOICE_DOWN = 4;

/**
 * How far down the narrator is played: enough to stand beside the quietest
 * quotation, and no more than a few dB. The film is never turned up instead,
 * because the Studio's preview cannot play a sound louder than its file.
 */
export function voiceDown(voiceLufs: number, quotations: ReadonlyArray<number | null>): number {
  const heard = quotations.filter((l): l is number => l !== null);
  return heard.length === 0 ? 0 : Math.round(2 * Math.min(MOST_VOICE_DOWN, Math.max(0, voiceLufs - Math.min(...heard)))) / 2;
}

/** The one level a stretch of film is played at, in dB: a quotation as loud as the narrator, a moment a little under. */
export const levelFor = (kind: "dialogue" | "moment", lufs: number | null, voiceLufs: number): number => (lufs === null ? 0 : Math.round(10 * Math.min(0, voiceLufs - (kind === "moment" ? MOMENT_UNDER : 0) - lufs)) / 10);

/** Sound of the film laid under the scene beside the one it belongs to: at its end, coming in, or at its start, going. */
export interface BesideSound {
  source: SourceRange;
  gainDb: number;
}

/** The last of a stretch in whole frames, ending exactly where the film's picture begins. */
export function leadIn(lead: SourceRange, pictureInUs: number, mostFrames: number, fps: FrameRate): SourceRange | null {
  const frames = Math.min(mostFrames, Math.floor(((pictureInUs - lead.inUs) * fps) / MICROSECONDS_PER_SECOND));
  return frames < 1 ? null : { mediaId: lead.mediaId, inUs: pictureInUs - framesToSourceSpanUs(frames, fps), outUs: pictureInUs };
}

/** The first of a stretch in whole frames, from exactly where the film's picture ended. */
export function trailOut(trail: SourceRange, pictureOutUs: number, mostFrames: number, fps: FrameRate): SourceRange | null {
  const frames = Math.min(mostFrames, Math.floor(((trail.outUs - pictureOutUs) * fps) / MICROSECONDS_PER_SECOND));
  return frames < 1 ? null : { mediaId: trail.mediaId, inUs: pictureOutUs, outUs: pictureOutUs + framesToSourceSpanUs(frames, fps) };
}

/** Whether what was heard is only a song or a score. */
export const isMusic = (heard: HeardFilm | null): boolean => heard?.kind === "music";

const isRange = (v: unknown): v is SourceRange => {
  const r = v as SourceRange | null;
  return typeof r === "object" && r !== null && typeof r.mediaId === "string" && Number.isSafeInteger(r.inUs) && Number.isSafeInteger(r.outUs) && r.inUs >= 0 && r.outUs > r.inUs;
};
/** Whether something read from a file is what was kept of a stretch. */
export function isFilmCut(value: unknown): value is FilmCut {
  const c = value as FilmCut | null;
  return typeof c === "object" && c !== null && isRange(c.source) && Number.isFinite(c.inMs) && Number.isFinite(c.outMs) && (c.lufs === null || Number.isFinite(c.lufs)) && (c.lead === undefined || isRange(c.lead)) && (c.trail === undefined || isRange(c.trail));
}
