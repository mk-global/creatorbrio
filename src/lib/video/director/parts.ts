/**
 * A part of a video as its editor writes it (#622): what is said, seen and
 * heard, one beat after another, and how that is laid on the timeline.
 *
 * A beat is a line of narration with the pictures under it, or a picture that
 * plays by itself: film with its own sound, a held frame, an image, a card or
 * nothing at all. Pictures, graphics and sounds are placed by the words they
 * belong to, so a part laid again with another voice keeps its cuts on them.
 *
 * Laying is pure: everything measured or paid for (`PartMaterial`) is found
 * first, by `write.ts`. The result is ordinary clips of the document, so the
 * editor, the preview and the export know nothing of parts, and a clip can
 * afterwards be changed like any other.
 */
import type { TakePiece } from "@/lib/video/narration/take-pieces";
import { TITLE_CARD_LIMITS } from "@/lib/video/capabilities/title-card";
import type { NewClip } from "@/lib/video/production/changes";
import { playedWords, spokenWords, wordCues, type TakeWord, type TimedWord } from "@/lib/video/production/narration";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import { CLOSENESS, framingFor, STILL_MOVES, type Closeness, type PictureSize, type StillMotion } from "@/lib/video/still-motion";
import type { MotionGraphic } from "@/lib/video/motion/types";
import { NARRATION_TONES, type FrameRate, type JsonValue, type NarrationDirection, type ScriptLine, type SpokenAnchor } from "@/types/production";
import { clock, isRecord, Reading, ToolRefusal, type Fields } from "@/lib/claude-session/read";

const S = 1_000_000;
/** The silence after a line when none is asked for. */
export const CAPTIONS = { id: "captions.timed", version: "1.0.0" } as const;
const TITLE_CARD = { id: "graphics.title-card", version: "1.0.0" } as const;
/** Not heard. */
const SILENT_DB = -96;

export const USUAL_PAUSE_SECONDS = 0.35;
/** How quickly film with its own sound comes and goes, so that a cut never clicks. */
const SOFT_EDGE_SECONDS = 0.05;
/** The most a film's sound is turned up or down to sit beside the narrator. */
const MOST_LEVELLING_DB = 14;
const PART_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** `level`: decibels beside the narrator's own loudness, 0 as loud; null silent. */
export type Level = number | null;

export type Picture =
  | { kind: "film"; film: string; fromUs: number }
  | { kind: "still"; film: string; atUs: number; motion: StillMotion }
  | { kind: "image"; image: string; motion: StillMotion }
  | { kind: "card"; title: string; subtitle: string }
  | { kind: "black" };

export interface PictureCue {
  picture: Picture;
  /** Words of the line it comes on; absent, with the line. */
  words?: string;
  /** Of film under narration. */
  level: Level;
  /** Of a picture over film that is heard: how long it stays; to the next one or the beat's end when absent. */
  seconds?: number;
}

export interface SayBeat {
  kind: "say";
  text: string;
  pauseAfter: number;
  pauses: Array<{ after: string; seconds: number }>;
  direction: Pick<NarrationDirection, "tone" | "energy"> & { rate?: number };
  voiceDb: number;
  captions: boolean;
  pictures: PictureCue[];
}
/** A narrator's line without what is seen under it. */
export type LineBeat = Omit<SayBeat, "pictures">;

export interface ShowBeat {
  kind: "show";
  picture: Picture;
  /** How long, in microseconds. */
  lengthUs: number;
  level: Level;
  /** The film's words it is played for, checked against its transcript. */
  quote: string;
  captions: boolean;
  fadeIn?: number;
  fadeOut?: number;
  /** Seen instead of the film while it is heard. */
  pictures: PictureCue[];
}

export type Beat = SayBeat | ShowBeat;

/** A moment of the part: a beat, some words in it, and seconds after that. */
export interface Anchor {
  beat: number;
  words?: string;
  offset: number;
}

export interface GraphicCue {
  graphic: string;
  values: Fields;
  at: Anchor;
  seconds?: number;
  speed?: number;
  place?: { x: number; y: number; scale: number };
}

export interface SoundCue {
  source: { film: string } | { music: string };
  fromUs: number;
  at: Anchor;
  /** Absent: to the part's end. */
  seconds?: number;
  level: number;
  fadeIn: number;
  fadeOut: number;
}

export interface PartSpec {
  id: string;
  title: string;
  /** What it is for, for the person and for Claude later. */
  intent: string;
  beats: Beat[];
  graphics: GraphicCue[];
  sounds: SoundCue[];
}

// -- Reading -----------------------------------------------------------------

const PICTURE_FIELDS = ["film", "from", "at", "image", "card", "subtitle", "black", "move", "closeness", "focus"] as const;

function readPicture(r: Reading, o: Fields, where: string): Picture {
  const motion = (): StillMotion => {
    const move = r.oneOf(o, "move", where, STILL_MOVES) ?? "none";
    const closeness = r.oneOf(o, "closeness", where, Object.keys(CLOSENESS) as Closeness[]) ?? "gentle";
    const f = o.focus;
    const focus = Array.isArray(f) && f.length === 2 && f.every((n) => typeof n === "number" && n >= 0 && n <= 1) ? { x: f[0] as number, y: f[1] as number } : { x: 0.5, y: 0.42 };
    if (f !== undefined && f !== null && !Array.isArray(f)) r.problem(`${where}.focus`, "must be [across, down], each from 0 to 1");
    return { move, closeness, focus };
  };
  const given = ["film", "image", "card", "black"].filter((k) => o[k] !== undefined && o[k] !== null);
  if (given.length !== 1) {
    r.problem(where, "must show exactly one thing: film, image, card or black");
    return { kind: "black" };
  }
  if (given[0] === "image") return { kind: "image", image: r.text(o, "image", where, 80), motion: motion() };
  if (given[0] === "card") return { kind: "card", title: r.text(o, "card", where, TITLE_CARD_LIMITS.title), subtitle: r.text(o, "subtitle", where, TITLE_CARD_LIMITS.subtitle, false) };
  if (given[0] === "black") return { kind: "black" };
  const film = r.text(o, "film", where, 80);
  const at = r.time(o, "at", where);
  const from = r.time(o, "from", where);
  if ((at === undefined) === (from === undefined)) r.problem(where, 'needs "from" for film that plays, or "at" for one held frame of it');
  return at !== undefined ? { kind: "still", film, atUs: at, motion: motion() } : { kind: "film", film, fromUs: from ?? 0 };
}

function readLevel(r: Reading, o: Fields, where: string, usual: Level): Level {
  if (o.sound === undefined || o.sound === null) return usual;
  if (o.sound === "silent") return null;
  return r.number(o, "sound", where, -40, 12) ?? usual;
}

export const LINE_FIELDS = ["say", "pause_after", "pauses", "tone", "rate", "energy", "voice_db", "captions"] as const;

/** A narrator's line and how it is said; what is left out is as in `was`, or else as usual. */
export function readLine(r: Reading, o: Fields, where: string, was?: LineBeat): LineBeat {
  const rate = r.number(o, "rate", where, 0.7, 1.3);
  const tone = r.oneOf(o, "tone", where, NARRATION_TONES);
  const energy = r.oneOf(o, "energy", where, ["calm", "neutral", "energetic"] as const);
  const text = r.text(o, "say", where, 2_000, was === undefined).replace(/\s+/g, " ") || (was?.text ?? "");
  const pauses = r.list(o, "pauses", where, 20).map((p, i) => {
    const at = `${where}.pauses[${i}]`;
    const q = r.object(p, at, ["after", "seconds"]);
    return { after: r.text(q, "after", at, 200), seconds: r.number(q, "seconds", at, 0, 10) ?? USUAL_PAUSE_SECONDS };
  });
  return {
    kind: "say",
    text,
    pauseAfter: r.number(o, "pause_after", where, 0, 20) ?? was?.pauseAfter ?? USUAL_PAUSE_SECONDS,
    pauses: o.pauses === undefined || o.pauses === null ? (was ? inOtherWords(was, text).pauses : []) : pauses,
    direction: { ...was?.direction, ...(tone ? { tone } : {}), ...(energy ? { energy } : {}), ...(rate !== undefined ? { rate } : {}) },
    voiceDb: r.number(o, "voice_db", where, -12, 12) ?? was?.voiceDb ?? 0,
    captions: r.flag(o, "captions", where) ?? was?.captions ?? true,
  };
}

/** The same line with another text: said the same way, with the pauses after words it still has. */
export function inOtherWords(beat: LineBeat, text: string): LineBeat {
  return text === beat.text ? beat : { ...beat, text, pauses: beat.pauses.filter((p) => findWords(spokenWords(text), p.after) >= 0) };
}

function readBeat(r: Reading, v: unknown, where: string): Beat {
  if (isRecord(v) && v.say !== undefined) {
    const o = r.object(v, where, [...LINE_FIELDS, "pictures"]);
    return {
      ...readLine(r, o, where),
      pictures: r.list(o, "pictures", where, 40).map((p, i) => {
        const at = `${where}.pictures[${i}]`;
        const q = r.object(p, at, [...PICTURE_FIELDS, "on_words", "sound"]);
        const words = r.text(q, "on_words", at, 200, false);
        return { picture: readPicture(r, q, at), level: readLevel(r, q, at, null), ...(words ? { words } : {}) };
      }),
    };
  }
  const o = r.object(v, where, [...PICTURE_FIELDS, "to", "seconds", "sound", "quote", "captions", "fade_in", "fade_out", "pictures"]);
  const picture = readPicture(r, o, where);
  const to = r.time(o, "to", where);
  const seconds = r.number(o, "seconds", where, 0.1, 600);
  let lengthUs = Math.round((seconds ?? 0) * S);
  if (picture.kind === "film" && to !== undefined) lengthUs = to - picture.fromUs;
  else if (to !== undefined) r.problem(`${where}.to`, 'is only for film that plays; say how long with "seconds"');
  if (lengthUs < 100_000) r.problem(where, picture.kind === "film" ? 'needs "to" after "from", or "seconds"' : 'needs "seconds"');
  const fadeIn = r.number(o, "fade_in", where, 0, 10);
  const fadeOut = r.number(o, "fade_out", where, 0, 10);
  const level = readLevel(r, o, where, 0);
  const pictures = r.list(o, "pictures", where, 40).map((p, i): PictureCue => {
    const at = `${where}.pictures[${i}]`;
    const q = r.object(p, at, [...PICTURE_FIELDS, "on_words", "seconds"]);
    const words = r.text(q, "on_words", at, 200, false);
    const stays = r.number(q, "seconds", at, 0.1, 600);
    const shown = readPicture(r, q, at);
    if (shown.kind === "black") r.problem(at, "cannot be black: film that is heard has to be covered by a picture");
    return { picture: shown, level: null, ...(words ? { words } : {}), ...(stays !== undefined ? { seconds: stays } : {}) };
  });
  if (pictures.length > 0 && (picture.kind !== "film" || level === null)) r.problem(`${where}.pictures`, "are only for film that is heard; otherwise write each picture as a beat");
  return {
    kind: "show",
    picture,
    lengthUs,
    pictures,
    level,
    quote: r.text(o, "quote", where, 2_000, false),
    captions: r.flag(o, "captions", where) ?? true,
    ...(fadeIn !== undefined ? { fadeIn } : {}),
    ...(fadeOut !== undefined ? { fadeOut } : {}),
  };
}

function readAnchor(r: Reading, v: unknown, where: string, beats: number): Anchor {
  const o = r.object(v ?? {}, where, ["beat", "words", "offset"]);
  const beat = r.number(o, "beat", where, 1, Math.max(1, beats)) ?? 1;
  const words = r.text(o, "words", where, 200, false);
  return { beat: Math.round(beat) - 1, offset: r.number(o, "offset", where, -60, 600) ?? 0, ...(words ? { words } : {}) };
}

/** A part as Claude wrote it; refused with everything that is wrong with it. */
export function readPart(input: unknown): PartSpec {
  const r = new Reading();
  const o = r.object(input, "the part", ["id", "title", "intent", "beats", "graphics", "sounds"]);
  const id = r.text(o, "id", "the part", 40);
  if (id && !PART_ID.test(id)) r.problem("the part's id", "must be small letters, digits and dashes, such as cold-open");
  const beats = r.list(o, "beats", "the part", 200).map((b, i) => readBeat(r, b, `beat ${i + 1}`));
  if (beats.length === 0) r.problem("the part", "has no beats");
  const graphics = r.list(o, "graphics", "the part", 60).map((v, i): GraphicCue => {
    const where = `graphics[${i}]`;
    const g = r.object(v, where, ["graphic", "values", "at", "seconds", "speed", "place"]);
    const seconds = r.number(g, "seconds", where, 0.3, 120);
    const speed = r.number(g, "speed", where, 0.25, 4);
    const p = g.place === undefined || g.place === null ? null : r.object(g.place, `${where}.place`, ["x", "y", "scale"]);
    return {
      graphic: r.text(g, "graphic", where, 80),
      values: g.values === undefined || g.values === null ? {} : r.object(g.values, `${where}.values`, Object.keys(isRecord(g.values) ? g.values : {})),
      at: readAnchor(r, g.at, `${where}.at`, beats.length),
      ...(seconds !== undefined ? { seconds } : {}),
      ...(speed !== undefined ? { speed } : {}),
      ...(p ? { place: { x: r.number(p, "x", where, -100, 100) ?? 0, y: r.number(p, "y", where, -100, 100) ?? 0, scale: r.number(p, "scale", where, 0.1, 3) ?? 1 } } : {}),
    };
  });
  const sounds = r.list(o, "sounds", "the part", 60).map((v, i): SoundCue => {
    const where = `sounds[${i}]`;
    const s = r.object(v, where, ["film", "music", "from", "at", "seconds", "sound", "fade_in", "fade_out"]);
    if ((s.film === undefined) === (s.music === undefined)) r.problem(where, "must name a film or a piece of music");
    const seconds = r.number(s, "seconds", where, 0.1, 1_800);
    return {
      source: s.film !== undefined ? { film: r.text(s, "film", where, 80) } : { music: r.text(s, "music", where, 80) },
      fromUs: r.time(s, "from", where) ?? 0,
      at: readAnchor(r, s.at, `${where}.at`, beats.length),
      ...(seconds !== undefined ? { seconds } : {}),
      level: r.number(s, "sound", where, -40, 12) ?? -12,
      fadeIn: r.number(s, "fade_in", where, 0, 30) ?? 0.5,
      fadeOut: r.number(s, "fade_out", where, 0, 30) ?? 0.5,
    };
  });
  const spec = { id, title: r.text(o, "title", "the part", 120), intent: r.text(o, "intent", "the part", 1_000, false), beats, graphics, sounds };
  r.done();
  return spec;
}

// -- Laying ------------------------------------------------------------------

/** A narration take as it is played: cut in its own silences, with the quiet asked for after it. */
export interface Voiced {
  /** Null when nobody spoke it: its times are estimated, and it is not heard. */
  mediaId: string | null;
  words: readonly TakeWord[];
  pieces: readonly TakePiece[];
  tailMs: number;
}

export interface FilmFacts {
  mediaId: string;
  durationUs: number;
  size: PictureSize;
  hasSound: boolean;
}

export interface PartMaterial {
  fps: FrameRate;
  canvas: PictureSize;
  accent: string;
  /** By beat. */
  voices: ReadonlyMap<number, Voiced>;
  /** By the name Claude used. */
  films: ReadonlyMap<string, FilmFacts>;
  images: ReadonlyMap<string, { mediaId: string; size: PictureSize }>;
  music: ReadonlyMap<string, { mediaId: string; durationUs: number; lufs: number | null }>;
  /** The brand's ground a card is read on. */
  background: string | null;
  /** By their place in the part. */
  graphics: ReadonlyArray<{ graphic: MotionGraphic; seconds: number }>;
  /** How loud the narrator is, in LUFS. */
  voiceLufs: number;
  /** How loud a stretch of film is; null when it cannot be measured. */
  loudness(mediaId: string, inUs: number, outUs: number): number | null;
  /** The film's words in a stretch, in its own time. */
  filmWords(mediaId: string, inUs: number, outUs: number): readonly TakeWord[];
  /** Where a beat's quotation is in the film. */
  quotes: ReadonlyMap<number, { text: string; anchor: SpokenAnchor | null }>;
}

export interface LaidClip {
  track: string;
  clip: NewClip;
}

/** A stretch of a take as it lies on the timeline, in frames from where its line begins. */
export interface PlayedPiece {
  at: number;
  duration: number;
  inUs: number;
  outUs: number;
}

/** A narrator's line as it was laid: what it takes to say it in another voice, in the same place. */
export interface LaidLine {
  /** How it is said. */
  beat: LineBeat;
  /** Null when nobody spoke it. */
  mediaId: string | null;
  clips: string[];
  pieces: PlayedPiece[];
  /** From the part's start, and how long it is with the silence after it. */
  at: number;
  frames: number;
}

export interface LaidPart {
  /** Starts count from the part's own start. */
  clips: LaidClip[];
  lines: ScriptLine[];
  /** How the narrator's were laid, by their ids. */
  said: Record<string, LaidLine>;
  frames: number;
  /** Where each beat is. */
  beats: Array<{ from: number; to: number }>;
  /** What Claude should know of how it was laid. */
  notes: string[];
}

const plain = (word: string) => word.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The index of the first word of `wanted` in `words`, or -1: letters and digits only, so punctuation never matters. */
export function findWords(words: readonly string[], wanted: string): number {
  const all = words.map(plain);
  const want = spokenWords(wanted).map(plain).filter(Boolean);
  if (want.length === 0) return -1;
  for (let i = 0; i + want.length <= all.length; i++) if (want.every((w, j) => all[i + j] === w)) return i;
  return -1;
}

/** A take as it is played from a frame on: its pieces, when its words are said, and how long all of it is. */
export function playedFrom(voice: Voiced, from: number, fps: FrameRate): { pieces: PlayedPiece[]; words: TimedWord[]; frames: number } {
  const frames = (us: number) => Math.round((us * fps) / S);
  let us = 0;
  const words: TimedWord[] = [];
  const pieces = voice.pieces.map(({ inUs, outUs, gapUs }) => {
    const at = frames(us);
    words.push(...playedWords({ start: from + at, source: { inUs, outUs } }, voice.words, fps, "clip"));
    us += outUs - inUs + gapUs;
    return { at, duration: Math.max(1, frames(outUs - inUs)), inUs, outUs };
  });
  return { pieces, words, frames: Math.max(1, frames(us + voice.tailMs * 1000)) };
}

/** What captions show of these words between two frames, or null when they cannot be shown whole. */
export function captionsOf(words: readonly TimedWord[], from: number, to: number, voice: "narrator" | "film", accent: string, fps: FrameRate): JsonValue | null {
  const cues = wordCues(words, from, to, fps);
  return cues && cues.length > 0 ? { preset: "sentence", position: "lower", wrap: "balanced", voice, accent, cues } : null;
}

interface Segment {
  beat: number;
  from: number;
  picture: Picture;
  level: Level;
  /** A beat of its own: film with its sound in front. */
  show?: ShowBeat;
}

const clampDb = (db: number) => Math.round(Math.min(Math.max(db, SILENT_DB), 24) * 10) / 10;

/** Lays a part on the timeline, from frame 0. Throws a `ToolRefusal` with everything that cannot be laid. */
export function layPart(part: PartSpec, m: PartMaterial): LaidPart {
  const { fps } = m;
  const frames = (us: number) => Math.round((us * fps) / S);
  const secs = (s: number) => Math.round(s * fps);
  const clips: LaidPart["clips"] = [];
  const lines: ScriptLine[] = [];
  const notes: string[] = [];
  const beats: LaidPart["beats"] = [];
  const problems: string[] = [];
  const segments: Segment[] = [];
  /** Pictures in front of film that is heard. */
  const covers: Array<{ beat: number; from: number; to: number; picture: Picture }> = [];
  /** The words of each beat, at the frames they are said. */
  const said: TimedWord[][] = [];
  const laidLines: LaidPart["said"] = {};
  const put = (track: string, clip: NewClip) => void clips.push({ track, clip: { ...clip, sceneId: part.id } as NewClip });

  /** Film's gain so that it sounds `level` decibels beside the narrator. */
  const filmDb = (film: FilmFacts, inUs: number, outUs: number, level: number): number => {
    const lufs = m.loudness(film.mediaId, inUs, outUs);
    const levelled = lufs === null ? 0 : Math.min(Math.max(m.voiceLufs - lufs, -MOST_LEVELLING_DB), MOST_LEVELLING_DB);
    return clampDb(levelled + level);
  };

  let at = 0;
  part.beats.forEach((beat, i) => {
    const from = at;
    if (beat.kind === "say") {
      const voice = m.voices.get(i)!;
      const { mediaId } = voice;
      const { pieces, words, frames: takes } = playedFrom(voice, from, fps);
      const ids = mediaId === null ? [] : pieces.map((_, j) => `${part.id}-v${i + 1}-${j + 1}`);
      if (mediaId !== null) pieces.forEach((p, j) => put(STUDIO_TRACKS.narration, { id: ids[j], kind: "audio", start: from + p.at, duration: p.duration, source: { mediaId, inUs: p.inUs, outUs: p.outUs }, gainDb: [{ frame: 0, value: beat.voiceDb }] }));
      at = from + takes;
      said.push(words);
      const id = `${part.id}-l${i + 1}`;
      lines.push({ id, speaker: "narrator", text: beat.text, claimIds: [] });
      const { pictures: _pictures, ...how } = beat;
      void _pictures;
      laidLines[id] = { beat: how, mediaId, clips: ids, pieces, at: from, frames: takes };
      beat.pictures.forEach((cue, j) => {
        const where = cue.words ? findWords(words.map((w) => w.text), cue.words) : 0;
        if (where < 0) return void problems.push(`beat ${i + 1} does not say "${cue.words}", where picture ${j + 1} comes in`);
        const frame = cue.words && where > 0 ? words[where].frame : from;
        const last = segments.at(-1);
        if (last && frame < last.from) return void problems.push(`picture ${j + 1} of beat ${i + 1} comes before the one in front of it`);
        if (last && frame === last.from) segments.pop();
        segments.push({ beat: i, from: frame, picture: cue.picture, level: cue.level });
      });
      // Nothing new is shown as the line begins: what was on screen stays, and film that had the word goes on without its sound.
      if (!segments.some((s) => s.from === from)) {
        const held = segments.findLast((s) => s.from < from);
        if (!held) problems.push(`nothing is seen as beat ${i + 1} begins: give it a picture, or {"black": true}`);
        else if (held.show && held.picture.kind === "film") {
          segments.splice(segments.indexOf(held) + 1, 0, { beat: i, from, level: null, picture: { kind: "film", film: held.picture.film, fromUs: held.picture.fromUs + held.show.lengthUs } });
        }
      }
      if (beat.captions && words.length > 0) caption(`${part.id}-c${i + 1}`, words, from, at, "narrator");
    } else {
      at = from + Math.max(1, frames(beat.lengthUs));
      segments.push({ beat: i, from, picture: beat.picture, level: beat.level, show: beat });
      const film = beat.picture.kind === "film" ? m.films.get(beat.picture.film)! : null;
      const heard = film && beat.level !== null && beat.picture.kind === "film" ? m.filmWords(film.mediaId, beat.picture.fromUs, beat.picture.fromUs + beat.lengthUs) : [];
      const words = beat.picture.kind === "film" ? playedWords({ start: from, source: { inUs: beat.picture.fromUs, outUs: beat.picture.fromUs + beat.lengthUs } }, heard, fps, "word") : [];
      said.push(words);
      const quote = m.quotes.get(i);
      const text = quote?.text ?? "";
      if (text) lines.push({ id: `${part.id}-l${i + 1}`, speaker: "on-camera", text, claimIds: [], ...(quote?.anchor ? { spoken: quote.anchor } : {}) });
      if (beat.captions && words.length > 0) caption(`${part.id}-c${i + 1}`, words, from, at, "film");
      const coverFrom = (cue: PictureCue, j: number): number | null => {
        if (!cue.words) return from;
        const where = findWords(words.map((w) => w.text), cue.words);
        if (where >= 0) return where === 0 ? from : words[where].frame;
        problems.push(`the film does not say "${cue.words}" in beat ${i + 1}, where picture ${j + 1} comes in`);
        return null;
      };
      if (beat.pictures.length > 0 && film && !film.hasSound) problems.push(`film ${beat.picture.kind === "film" ? beat.picture.film : ""} has no sound, so nothing of beat ${i + 1} goes on under other pictures: show them as beats of their own`);
      const starts = beat.pictures.map(coverFrom);
      beat.pictures.forEach((cue, j) => {
        const start = starts[j];
        if (start === null) return;
        const next = starts.slice(j + 1).find((s) => s !== null) ?? at;
        const to = Math.min(next, at, cue.seconds === undefined ? at : start + Math.max(1, secs(cue.seconds)));
        if (to <= start) return void problems.push(`picture ${j + 1} of beat ${i + 1} has no time before the one after it`);
        covers.push({ beat: i, from: start, to, picture: cue.picture });
      });
    }
    beats.push({ from, to: at });
  });
  const end = at;

  function caption(id: string, words: readonly TimedWord[], from: number, to: number, voice: "narrator" | "film"): void {
    const params = captionsOf(words, from, to, voice, m.accent, fps);
    if (!params) return void notes.push(`the words of ${id} cannot be captioned whole, so they have no captions`);
    put(STUDIO_TRACKS.captions, { id, kind: "graphics", start: from, duration: to - from, layer: "front", capability: { ...CAPTIONS, params } });
  }

  segments.forEach((segment, i) => lay(`${part.id}-p${i + 1}`, segment, segments[i + 1]?.from ?? end));
  covers.forEach(({ to, ...cover }, i) => lay(`${part.id}-o${i + 1}`, { ...cover, level: null }, to));

  function lay(id: string, segment: Segment, to: number): void {
    const duration = to - segment.from;
    if (duration <= 0) return;
    const { picture, show } = segment;
    const base = { id, start: segment.from, duration };
    if (picture.kind === "film") {
      const film = m.films.get(picture.film)!;
      // Rounded from the length on the timeline, so the two always agree.
      const source = { mediaId: film.mediaId, inUs: picture.fromUs, outUs: picture.fromUs + framesToSourceSpanUs(duration, fps) };
      if (source.outUs > film.durationUs) return void problems.push(`film ${picture.film} ends at ${clock(film.durationUs)}, before the ${(duration / fps).toFixed(1)} s from ${clock(picture.fromUs)} that are needed`);
      const heard = segment.level !== null && film.hasSound;
      const fade = (asked: number | undefined) => Math.min(Math.floor(duration / 2), secs(asked ?? SOFT_EDGE_SECONDS));
      put(show && heard ? STUDIO_TRACKS.footage : STUDIO_TRACKS.images, {
        ...base,
        kind: "video",
        source,
        ...(film.hasSound
          ? { audio: { gainDb: [{ frame: 0, value: heard ? filmDb(film, source.inUs, source.outUs, segment.level!) : SILENT_DB }], ...(heard ? { fadeInFrames: fade(show?.fadeIn), fadeOutFrames: fade(show?.fadeOut) } : {}) } }
          : {}),
      });
      if (show && segment.level !== null && !film.hasSound) notes.push(`film ${picture.film} has no sound`);
      return;
    }
    if (picture.kind === "still" || picture.kind === "image") {
      const shown = picture.kind === "still" ? m.films.get(picture.film)! : m.images.get(picture.image)!;
      const framing = framingFor(picture.motion, shown.size, m.canvas, duration);
      put(STUDIO_TRACKS.images, { ...base, kind: "still", mediaId: shown.mediaId, ...(picture.kind === "still" ? { frameUs: picture.atUs } : {}), ...(framing.length > 0 ? { framing } : {}) });
      return;
    }
    if (picture.kind === "card") {
      if (m.background) put(STUDIO_TRACKS.images, { ...base, kind: "still", mediaId: m.background });
      put(STUDIO_TRACKS.titles, { ...base, id: `${id}-t`, kind: "graphics", layer: "front", capability: { ...TITLE_CARD, params: { title: picture.title, subtitle: picture.subtitle, align: "center", scrim: false } } });
    }
  }

  const frameOf = (anchor: Anchor, what: string): number => {
    let frame = beats[anchor.beat].from;
    if (anchor.words) {
      const words = said[anchor.beat];
      const where = findWords(words.map((w) => w.text), anchor.words);
      if (where < 0) problems.push(`beat ${anchor.beat + 1} does not say "${anchor.words}", where ${what} comes in`);
      else frame = words[where].frame;
    }
    return Math.min(Math.max(0, frame + secs(anchor.offset)), end - 1);
  };
  /** The first of `tracks` with room for the clip. */
  const free = (tracks: readonly string[], start: number, duration: number) => tracks.find((t) => !clips.some(({ track, clip }) => track === t && clip.start < start + duration && start < clip.start + clip.duration));

  part.graphics.forEach((cue, i) => {
    const { graphic, seconds } = m.graphics[i];
    const start = frameOf(cue.at, `graphic ${i + 1}`);
    const wanted = Math.max(1, secs(cue.seconds ?? seconds));
    const duration = Math.min(wanted, end - start);
    if (duration < wanted) notes.push(`graphic ${i + 1} ends with the part, after ${(duration / fps).toFixed(1)} s of its ${(wanted / fps).toFixed(1)} s`);
    const track = free([STUDIO_TRACKS.motion, STUDIO_TRACKS.labels], start, duration);
    if (!track) return void problems.push(`graphic ${i + 1} would be a third one on screen at the same time`);
    put(track, { id: `${part.id}-g${i + 1}`, kind: "graphics", start, duration, layer: "front", capability: { id: "graphics.motion", version: "1.0.0", params: graphic as unknown as JsonValue } });
  });

  part.sounds.forEach((cue, i) => {
    const start = frameOf(cue.at, `sound ${i + 1}`);
    const film = "film" in cue.source ? m.films.get(cue.source.film)! : null;
    const music = "music" in cue.source ? m.music.get(cue.source.music)! : null;
    const { mediaId, durationUs } = film ?? music!;
    const room = frames(durationUs - cue.fromUs);
    const duration = Math.min(cue.seconds === undefined ? end - start : secs(cue.seconds), end - start, room);
    if (duration < 1) return void problems.push(`sound ${i + 1} begins after its recording ends`);
    if (room < (cue.seconds === undefined ? end - start : secs(cue.seconds))) notes.push(`sound ${i + 1} ends after ${(duration / fps).toFixed(1)} s, where its recording does`);
    const inUs = cue.fromUs;
    const outUs = Math.min(durationUs, inUs + framesToSourceSpanUs(duration, fps));
    const lufs = film ? m.loudness(mediaId, inUs, outUs) : music!.lufs;
    const value = clampDb((lufs === null ? 0 : Math.min(Math.max(m.voiceLufs - lufs, -30), MOST_LEVELLING_DB)) + cue.level);
    const track = free(music ? [STUDIO_TRACKS.music, STUDIO_TRACKS.sounds] : [STUDIO_TRACKS.room, STUDIO_TRACKS.beside, STUDIO_TRACKS.sounds], start, duration);
    if (!track) return void problems.push(`sound ${i + 1} would be one too many at the same time`);
    const fade = (seconds: number) => Math.min(Math.floor(duration / 2), secs(seconds));
    put(track, { id: `${part.id}-s${i + 1}`, kind: "audio", start, duration, source: { mediaId, inUs, outUs }, gainDb: [{ frame: 0, value }], fadeInFrames: fade(cue.fadeIn), fadeOutFrames: fade(cue.fadeOut) });
  });

  if (problems.length > 0) throw new ToolRefusal(`Nothing was changed. ${problems.join("; ")}.`);
  return { clips, lines, said: laidLines, frames: end, beats, notes };
}
