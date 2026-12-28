/**
 * The creator's own music under a video (#559), as the plan says it
 * (`StoryStructure.music`) and never as clips made by hand. It plays under
 * narrated scenes and goes where the film speaks for itself, with its own
 * score, so two pieces are never heard at once. After a passage of film it
 * goes on from where it was, begins again when it runs out, and leaves with
 * the video. Laid out again whenever the scenes move, so it always fits.
 *
 * Its level is set from what is measured: a mastered song is far louder than
 * a recorded voice, so a fixed gain would bury one narrator and lose under
 * another. The mix lowers it further while a voice is heard
 * (`timeline.audio.ducking`), and it is laid as low where a silence was left to
 * the film.
 */
import { canonicalJson, type ProductionOp } from "@/lib/video/production/changes";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { sceneSpan } from "@/lib/video/production/scene-span";
import { framesToSourceSpanUs, MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import { runTool } from "@/lib/video/media/tools";
import { LAID_MUSIC, musicByHand, SHORTEST_MUSIC_SECONDS } from "@/lib/video/studio/media-placement";
import type { AudioClip, Clip, Keyframe, MusicLevel, Production } from "@/types/production";
import { clipSlice } from "./fingerprint";
import { hasQuotedLine } from "./narration";
import { momentOf } from "./scene-cut";

/** How far under the narrator's own loudness the music is where nobody speaks, in LU; the ducking comes on top. */
const UNDER_VOICE: Record<MusicLevel, number> = { quiet: 9, present: 5 };
/** A narrator's usual loudness, for a video without a take to measure, and a mastered piece's, for one that cannot be measured. */
export const USUAL_VOICE_LUFS = -24;
const USUAL_MUSIC_LUFS = -14;
const GAIN = { min: -40, max: 6 } as const;
/** The shortest passage worth music, and one the person asked for by its scenes, how long it takes to come and go, how long to leave with the video, and the join where a piece begins again, in seconds. */
const LEAST = 6;
const LEAST_ASKED = 2;
const FADE = 1.5;
const LAST_FADE = 3;
const JOIN = 0.8;
/** How long the music takes to make room for the film, and to come back, in seconds. */
const DIP = 0.3;
/** The shortest piece that can carry a video, in microseconds. */
export const SHORTEST_MUSIC_US = SHORTEST_MUSIC_SECONDS * MICROSECONDS_PER_SECOND;

export interface MusicPiece {
  mediaId: string;
  durationUs: number;
  /** Its measured loudness, or null when it could not be measured. */
  lufs: number | null;
}

interface Stretch {
  from: number;
  to: number;
}

const musicClips = (doc: Production): AudioClip[] => doc.timeline.tracks.filter((t) => t.id === STUDIO_TRACKS.music).flatMap((t) => t.clips as AudioClip[]);

/** At and above this level the film's own sound was opened for a silence, and the shortest such stretch, in seconds, that is the film's and not a breath between two lines (`film-sound.ts`). */
const OPENED_DB = -12;
const LEAST_OPENED = 0.8;

/**
 * Where a silence inside a narrated scene was left to the film, whose own sound was opened for it (#554): its words, its
 * score or its quiet are what is meant to be heard there, so the music does not come up. In a scene with a steady sound
 * (#582) no picture's own sound is opened: there it is every silence between its takes, as it was before.
 */
export function filmsOwn(doc: Production): Stretch[] {
  const { fps } = doc.format;
  const open: Stretch[] = [];
  for (const track of doc.timeline.tracks) {
    // What is on the film's own track is a voice, which the mix lowers the music for by itself.
    if (track.kind !== "video" || track.role === "a-roll") continue;
    for (const clip of track.clips) {
      if (clip.kind !== "video" || !clip.audio) continue;
      const keys = clip.audio.gainDb;
      keys.forEach((k, i) => {
        const next = keys[i + 1];
        if (k.value >= OPENED_DB && (next === undefined || next.value >= OPENED_DB)) open.push({ from: clip.start + k.frame, to: clip.start + (next?.frame ?? clip.duration) });
      });
    }
  }
  const clips = (trackId: string) => doc.timeline.tracks.filter((t) => t.id === trackId).flatMap((t): readonly Clip[] => t.clips);
  for (const sceneId of new Set(clips(STUDIO_TRACKS.room).map((c) => c.sceneId))) {
    const span = sceneId === undefined ? null : sceneSpan(doc, sceneId);
    if (!span) continue;
    let at = span.start;
    for (const voice of clips(STUDIO_TRACKS.narration).filter((c) => c.sceneId === sceneId).sort((a, b) => a.start - b.start)) {
      if (voice.start > at) open.push({ from: at, to: voice.start });
      at = Math.max(at, voice.start + voice.duration);
    }
    if (span.end > at) open.push({ from: at, to: span.end });
  }
  const joined: Stretch[] = [];
  for (const o of open.sort((a, b) => a.from - b.from)) {
    const last = joined.at(-1);
    if (last && o.from - last.to <= fps / 2) last.to = Math.max(last.to, o.to);
    else joined.push({ ...o });
  }
  return joined.filter((o) => o.to - o.from >= LEAST_OPENED * fps);
}

/** A piece's level from `from` for `duration` frames: `gain`, and `depth` lower in the stretches the film has to itself. */
function levels(gain: number, depth: number, from: number, duration: number, films: readonly Stretch[], fps: number): Keyframe<number>[] {
  const keys = new Map<number, number>([[0, gain]]);
  const ramp = Math.round(DIP * fps);
  for (const f of films) {
    const start = f.from - from;
    const end = f.to - from;
    if (end <= 0 || start >= duration) continue;
    if (start > 0) {
      const before = Math.max(0, start - ramp);
      if (!keys.has(before)) keys.set(before, gain);
    }
    keys.set(Math.max(0, start), gain - depth);
    if (end < duration) keys.set(end, gain - depth);
    if (end + ramp < duration) keys.set(end + ramp, gain);
  }
  return [...keys].sort((a, b) => a[0] - b[0]).map(([frame, value]) => ({ frame, value }));
}

/** The passages music plays under: runs of narrated scenes the plan gives it, in the order they are seen. */
export function musicStretches(doc: Production): Stretch[] {
  const music = doc.storyboard?.structure?.music;
  if (!music) return [];
  const only = music.scenes ? new Set(music.scenes) : null;
  const out: Stretch[] = [];
  let open = false;
  for (const scene of doc.storyboard?.scenes ?? []) {
    const span = sceneSpan(doc, scene.id);
    if (!span) continue;
    const { start: from, end: to } = span;
    const plays = (!only || only.has(scene.id)) && !hasQuotedLine(doc, scene) && !momentOf(scene);
    if (plays && open) out[out.length - 1].to = to;
    else if (plays) out.push({ from, to });
    open = plays;
  }
  return out.filter((s) => s.to - s.from >= (only ? LEAST_ASKED : LEAST) * doc.format.fps);
}

/** The music clips the plan asks for now. */
function desired(doc: Production, piece: MusicPiece, level: MusicLevel, voiceLufs: number | null): Array<Omit<AudioClip, "provenance">> {
  const fps = doc.format.fps;
  const frames = (seconds: number) => Math.round(seconds * fps);
  const length = Math.floor((piece.durationUs * fps) / MICROSECONDS_PER_SECOND);
  const gain = Math.round(Math.max(GAIN.min, Math.min(GAIN.max, (voiceLufs ?? USUAL_VOICE_LUFS) - UNDER_VOICE[level] - (piece.lufs ?? USUAL_MUSIC_LUFS))) * 10) / 10;
  const end = Math.max(0, ...doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => !c.id.startsWith(LAID_MUSIC)).map((c) => c.start + c.duration)));
  const out: Array<Omit<AudioClip, "provenance">> = [];
  const films = filmsOwn(doc);
  let at = 0;
  for (const stretch of musicStretches(doc)) {
    // What is left of the piece is not worth coming in for.
    if (length - at < frames(LEAST)) at = 0;
    for (let from = stretch.from; from < stretch.to; ) {
      const duration = Math.min(stretch.to - from, length - at);
      const inUs = framesToSourceSpanUs(at, fps);
      const first = from === stretch.from;
      // Nor is it worth beginning again for the last moments of a passage: it ends with the piece.
      const last = stretch.to - (from + duration) < frames(LEAST);
      const fades = [first ? (from === 0 && at === 0 ? 0 : FADE) : JOIN, last ? (stretch.to >= end ? LAST_FADE : FADE) : JOIN].map((s) => Math.min(frames(s), Math.floor(duration / 2)));
      out.push({
        kind: "audio",
        id: `${LAID_MUSIC}${out.length + 1}`,
        start: from,
        duration,
        source: { mediaId: piece.mediaId, inUs, outUs: inUs + framesToSourceSpanUs(duration, fps) },
        gainDb: levels(gain, doc.timeline.audio.ducking.depthDb, from, duration, films, fps),
        ...(fades[0] > 0 ? { fadeInFrames: fades[0] } : {}),
        ...(fades[1] > 0 ? { fadeOutFrames: fades[1] } : {}),
      });
      from += duration;
      at = (at + duration) % length;
      if (last) break;
    }
  }
  return out;
}

/** What makes the timeline's music the plan's: nothing when it already is, or when the person's own hand is on it. */
export function musicOps(doc: Production, piece: MusicPiece | null, voiceLufs: number | null): ProductionOp[] {
  if (musicByHand(doc)) return [];
  const music = doc.storyboard?.structure?.music;
  const wanted = music && piece ? desired(doc, piece, music.level, voiceLufs) : [];
  const have = musicClips(doc);
  const same = new Set(have.filter((c) => wanted.some((w) => canonicalJson(w) === canonicalJson(clipSlice(c)))).map((c) => c.id));
  const ops: ProductionOp[] = have.filter((c) => !same.has(c.id)).map((c) => ({ op: "removeClip", clipId: c.id, ripple: false }));
  const added = wanted.filter((w) => !same.has(w.id));
  if (added.length > 0 && !doc.timeline.tracks.some((t) => t.id === STUDIO_TRACKS.music)) ops.push({ op: "addTrack", track: { id: STUDIO_TRACKS.music, kind: "audio", role: "music", muted: false, clips: [] }, index: doc.timeline.tracks.length });
  return [...ops, ...added.map((clip): ProductionOp => ({ op: "insertClip", trackId: STUDIO_TRACKS.music, clip }))];
}

/** A sound file's integrated loudness in LUFS, measured on this computer, or null when it is silent. */
export async function measureLoudness(file: string, signal?: AbortSignal): Promise<number | null> {
  const { stderrTail } = await runTool("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-map", "0:a:0", "-af", "ebur128=framelog=quiet", "-f", "null", "-"], { timeoutMs: 120_000, ...(signal ? { signal } : {}) });
  const found = [...stderrTail.matchAll(/I:\s+(-?\d+(?:\.\d+)?) LUFS/g)].at(-1);
  const lufs = found ? Number(found[1]) : Number.NaN;
  return lufs > -70 ? lufs : null;
}
