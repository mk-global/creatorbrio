/**
 * What a stretch of a film sounds like and what its own subtitles say there
 * (#600), measured locally on the original: a cut is then made where a word
 * has ended, a moment is known to be a song before it is played, and a
 * quotation says what was said. Everything here can be missing, a tool, a
 * drive or a subtitle track, and then says so with null: a video is made
 * without it, never stopped by it.
 */
import type { SourceRange } from "@/types/production";

/**
 * `music` when a song or score is practically all that is heard, `effects`
 * when something sudden or loud is, `room` for a place with nobody speaking,
 * `silence` when nothing is.
 */
export type FilmSoundKind = "silence" | "room" | "effects" | "music";

export interface HeardFilm {
  kind: FilmSoundKind;
  /** Integrated loudness, or null when too little is heard to measure. */
  lufs: number | null;
  /** When something is suddenly much louder than what came before it, in the time of its media, in order: a blow, a door, a shout. */
  onsets?: number[];
}

/** One line of the film's own subtitles, in the time of its media. */
export interface FilmCue {
  startUs: number;
  endUs: number;
  /** What it says, or null where only its time could be read. */
  text: string | null;
  /** What it says is sung, or is a sound that is heard and nothing anyone says. */
  kind?: "sung" | "sound";
}

export interface FilmHearing {
  /** What is heard in a stretch; null when it cannot be measured here. */
  heard(range: SourceRange, signal?: AbortSignal): Promise<HeardFilm | null>;
  /** The subtitle lines that touch a stretch, in order; null when the media has none that can be read. */
  cues(range: SourceRange, signal?: AbortSignal): Promise<FilmCue[] | null>;
  /** How loud speech is for each VOICE_STEP_US of a stretch, in dBFS: what comes from the centre, where a film has one, else all of it. Null when it cannot be read here. */
  voice?(range: SourceRange, signal?: AbortSignal): Promise<number[] | null>;
}

/** The step speech is measured in, in microseconds. */
export const VOICE_STEP_US = 10_000;
