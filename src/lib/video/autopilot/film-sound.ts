/**
 * The film's own sound under narration (#554): heard as a room under the
 * voice, coming up where the narrator is quiet, and never where anyone in the
 * film speaks under the narrator, so two people are never heard at once. A
 * silence left on purpose is the film's: it plays there with all its sound. Written as the gain of
 * the footage's own clip, so the preview and the export play the same and the
 * sound stays with its picture when a person moves it.
 *
 * A run started since #582 (`source.steadySound`) has one steady sound under a
 * passage instead (`room-tone.ts`). `filmGain` is what every run before it was
 * made with, and stays as it is: changing it would change videos nobody asked
 * to change.
 */
import type { TakeWord } from "@/lib/video/production/narration";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import type { FilmSound, FrameRate, Keyframe, SourceRange, TranscriptWord } from "@/types/production";
import type { Shot } from "@/types/source-library";
import type { SceneShot } from "./picture-layout";

/** Not heard. */
export const SILENT_DB = -96;
/** The film's level under the voice and in its pauses, in dB of the film's own. */
const LEVELS: Record<Exclude<FilmSound, "off">, { under: number; open: number }> = { quiet: { under: -20, open: -10 }, present: { under: -14, open: -5 } };
/** Room around the film's words, whose times from subtitles are approximate, in seconds. */
export const BEFORE_WORD = 0.35;
export const AFTER_WORD = 0.45;
/** The shortest stretch between two of the film's words worth hearing, the shortest silence of the narrator the film comes up in, and how long a change of level takes, in seconds. */
const LEAST_HEARD = 1;
const LEAST_OPEN = 0.7;
/** The shortest silence of the narrator left to the film, words and all, in seconds: longer than the breath between two lines. */
const FILMS_OWN = 1.2;
/** The least of a held frame's shot worth letting go, and the shortest piece of another shot after it that is not a flash, in seconds. */
const LEAST_RELEASED = 0.8;
const FLASH = 0.5;
const RAMP = 0.2;

export interface Span {
  from: number;
  to: number;
}

/** The parts of `0` to `length` outside `spans`, at least `least` long. */
export function outside(spans: readonly Span[], length: number, least: number): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    if (s.from - at >= least) out.push({ from: at, to: s.from });
    at = Math.max(at, s.to);
  }
  if (length - at >= least) out.push({ from: at, to: length });
  return out;
}

/** When the narrator speaks in a scene, in seconds from its start: each run of words with no silence of `least` in it, which is by default one long enough for the film. */
export function voiceSpans(words: readonly TakeWord[], speechEndUs: number, least = LEAST_OPEN): Span[] {
  const spans: Span[] = [];
  words.forEach((w, i) => {
    const from = w.startUs / 1e6;
    // A word's end can hold the silence after it, so a word lasts no longer than one is ever said for.
    const to = Math.min(w.endUs, w.startUs + 900_000, words[i + 1]?.startUs ?? speechEndUs) / 1e6;
    const last = spans.at(-1);
    if (last && from - last.to < least) last.to = Math.max(last.to, to);
    else spans.push({ from, to });
  });
  return spans;
}

/**
 * The gain of a piece of film shown from `at` seconds into its scene for
 * `frames` frames, as keyframes: silent throughout when nothing of it may be
 * heard. `voice` is when the narrator speaks in the scene, `words` what is
 * said in the film.
 */
export function filmGain(sound: FilmSound, source: SourceRange, frames: number, at: number, voice: readonly Span[], words: readonly TranscriptWord[], fps: FrameRate): Keyframe<number>[] {
  const silent: Keyframe<number>[] = [{ frame: 0, value: SILENT_DB }];
  if (sound === "off") return silent;
  const level = LEVELS[sound];
  const length = frames / fps;
  const said = words.filter((w) => w.kind !== "breath" && w.endUs + AFTER_WORD * 1e6 > source.inUs && w.startUs - BEFORE_WORD * 1e6 < source.outUs).map((w) => ({ from: (w.startUs - source.inUs) / 1e6 - BEFORE_WORD, to: (w.endUs - source.inUs) / 1e6 + AFTER_WORD }));
  // Where the narrator is silent for long, nothing said, or sung, in the film competes with anything: muting it there would be a hole in the sound.
  const own = outside(voice.map((v) => ({ from: v.from - at, to: v.to - at })), Math.max(length, ...voice.map((v) => v.to - at)), FILMS_OWN);
  const over = said.flatMap((s) => outside(own.filter((o) => o.from < s.to && s.from < o.to).map((o) => ({ from: o.from - s.from, to: o.to - s.from })), s.to - s.from, 0.01).map((r) => ({ from: r.from + s.from, to: r.to + s.from })));
  const heard = outside(over, length, Math.min(LEAST_HEARD, length));
  if (heard.length === 0) return silent;
  const keys = new Map<number, number>();
  const key = (seconds: number, value: number) => keys.set(Math.max(0, Math.min(frames - 1, Math.round(seconds * fps))), value);
  for (const h of heard) {
    // From silence, except at the start of the piece, where the clip's own fade brings it in.
    if (h.from > 0) key(h.from, SILENT_DB);
    const spans = voice.map((v) => ({ from: v.from - at, to: v.to - at })).filter((v) => v.to > h.from && v.from < h.to);
    const open = outside(spans.map((v) => ({ from: v.from - h.from, to: v.to - h.from })), h.to - h.from, LEAST_OPEN).map((o) => ({ from: o.from + h.from, to: o.to + h.from }));
    const start = h.from + (h.from > 0 ? RAMP : 0);
    key(start, open.some((o) => o.from <= start && start < o.to) ? level.open : level.under);
    for (const o of open) {
      if (o.from > start) {
        key(o.from, level.under);
        key(o.from + RAMP, level.open);
      }
      if (o.to < h.to) {
        key(o.to - RAMP, level.open);
        key(o.to, level.under);
      }
    }
    if (h.to < length) {
      key(h.to - RAMP, open.some((o) => o.to >= h.to) ? level.open : level.under);
      key(h.to, SILENT_DB);
    }
  }
  if (!keys.has(0)) keys.set(0, SILENT_DB);
  return [...keys].sort((a, b) => a[0] - b[0]).map(([frame, value]) => ({ frame, value }));
}

/**
 * A scene's shots with each held frame let go where a silence left on purpose
 * begins over it: the film moves on from that very frame, with its own sound,
 * so the silence is the film's and not a stopped picture without any. The
 * frame is then held still, because a moving picture would jump as it is let
 * go. `film` gives a video's length, its shots and where it is known to have no
 * picture, which no frame is let go into (#581): it is held longer, so that the
 * film ends where its picture does, or for good. Film that goes on from the
 * frame is part of what it is let go into, or the same moment would play twice.
 * Null keeps its frames held. `within` its own shot (#615), a frame is let go
 * no longer than that shot lasts: whoever chose it chose what is seen in it,
 * and a silence is no reason to cut to somebody else.
 */
export function releaseHolds(shots: readonly SceneShot[], voice: readonly Span[], fps: FrameRate, film: (mediaId: string) => { durationUs: number; shots: readonly Shot[]; blank?: readonly SourceRange[] } | null, { within = false }: { within?: boolean } = {}): SceneShot[] {
  const total = shots.reduce((sum, s) => sum + s.frames, 0) / fps;
  const silences = outside(voice, total, FILMS_OWN);
  const out: SceneShot[] = [];
  /** How far a video can be shown from a moment in it before it has no picture. */
  const pictureUntil = (mediaId: string, fromUs: number) => Math.min(Infinity, ...(film(mediaId)?.blank ?? []).filter((b) => b.outUs > fromUs).map((b) => Math.max(fromUs, b.inUs)));
  const goesOn = (shot: SceneShot | undefined, mediaId: string, fromUs: number) => shot?.kind === "film" && shot.source.mediaId === mediaId && Math.abs(shot.source.inUs - fromUs) < 1_000_000 / fps;
  let at = 0;
  for (const [i, shot] of shots.entries()) {
    at += shot.frames;
    const last = out.at(-1);
    // The film that went on from a frame let go before it goes on in one piece.
    if (last?.kind === "film" && last.released && goesOn(shot, last.source.mediaId, last.source.inUs)) {
      const frames = last.frames + shot.frames;
      out[out.length - 1] = { ...last, frames, source: { ...last.source, outUs: last.source.inUs + framesToSourceSpanUs(frames, fps) } };
      continue;
    }
    const quiet = shot.kind === "hold" ? silences.find((s) => s.from < at / fps && s.to >= at / fps - 0.01) : undefined;
    const video = shot.kind === "hold" && quiet ? film(shot.mediaId) : null;
    if (shot.kind !== "hold" || !quiet || !video) {
      out.push(shot);
      continue;
    }
    const after = goesOn(shots[i + 1], shot.mediaId, shot.frameUs) ? shots[i + 1].frames : 0;
    const until = after > 0 ? Math.min(video.durationUs, pictureUntil(shot.mediaId, shot.frameUs)) : pictureUntil(shot.mediaId, shot.frameUs);
    let frames = Math.min(shot.frames, Math.round((at / fps - quiet.from) * fps), Math.floor(((until - shot.frameUs) * fps) / 1e6) - after);
    const own = within ? video.shots.map((s) => s.endUs).filter((c) => c > shot.frameUs) : [];
    if (own.length > 0) frames = Math.min(frames, Math.floor(((Math.min(...own) - shot.frameUs) * fps) / 1e6) - after);
    if (frames < LEAST_RELEASED * fps) {
      out.push(shot);
      continue;
    }
    const ends = () => shot.frameUs + framesToSourceSpanUs(frames, fps);
    const cut = video.shots.map((s) => s.endUs).filter((c) => c > shot.frameUs && c < ends());
    // Held a little longer rather than let go into a flash of the next shot.
    const flash = cut.find((c) => ends() - c < FLASH * 1e6);
    if (flash !== undefined) frames = Math.floor(((flash - shot.frameUs) * fps) / 1e6);
    if (frames < LEAST_RELEASED * fps || cut.some((c) => c - shot.frameUs < FLASH * 1e6) || ends() > video.durationUs) {
      out.push(shot);
      continue;
    }
    if (shot.frames > frames) out.push({ kind: "hold", frames: shot.frames - frames, mediaId: shot.mediaId, frameUs: shot.frameUs });
    out.push({ kind: "film", frames, source: { mediaId: shot.mediaId, inUs: shot.frameUs, outUs: ends() }, released: true });
  }
  return out;
}
