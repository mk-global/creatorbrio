/**
 * What a viewer really gets, beside what the plan asks for (#603): how much
 * of the film is left around a quotation and who speaks next, what is said in
 * the film where it is shown, for how long a chosen picture is seen, what is
 * heard in a moment of film, and who is named where. Read from the clips as
 * they lie, the film's own transcript and the narrator's takes, so a review
 * does not take a wish for a cut. Pure; what could not be read is left out.
 */
import { spokenLines } from "@/lib/video/autopilot/narration";
import { momentOf } from "@/lib/video/autopilot/scene-cut";
import type { LineFootage } from "@/lib/video/autopilot/footage-choice";
import type { HeardFilm } from "@/lib/video/media/film-hearing";
import { narratableClaimIds } from "@/lib/video/production/claims";
import { playedWords, spokenWords, type TakeWords } from "@/lib/video/production/narration";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { Clip, Production, Scene, SourceRange, TranscriptWord } from "@/types/production";
import type { MediaAnalysis, SourceLibrary } from "@/types/source-library";
import type { MediaUnderstanding } from "@/types/understanding";
import { flat } from "./draft";

/** Words that begin this soon after others leave no room between them, in milliseconds. */
const AT_ONCE_MS = 400;
/** How far around a shown stretch what is said still belongs to it, in microseconds. */
const AROUND_US = 4_000_000;
/** The most sentences of the film printed for a scene, and how long one may be. */
const SENTENCES = 6;
const SENTENCE_CHARS = 170;
/** A chosen picture that is gone for less than this of its line is not worth saying, in seconds. */
const MISSED_S = 1;
/** So many people named for the first time in one scene are hard to keep apart by ear. */
const MANY_NEW = 3;

export interface DeliveredInput {
  doc: Production;
  library: SourceLibrary | null;
  watched: readonly MediaUnderstanding[];
  /** The narrator's takes, word by word. */
  takes: TakeWords;
  /** The pictures an editor's call chose for lines, by scene id. */
  chosen: ReadonlyMap<string, readonly LineFootage[]>;
  /** What is heard in each moment of film, by scene id. */
  heard: ReadonlyMap<string, HeardFilm>;
  /** How loud the finished file is, in dB, one number for every `everyS` seconds. */
  levels?: { db: readonly number[]; everyS: number };
}

export interface Delivered {
  /** Facts of a scene for the line that names it, by scene id. */
  marks: ReadonlyMap<string, string[]>;
  /** What the film says where a scene shows it, by scene id. */
  said: ReadonlyMap<string, string>;
  /** Lines whose chosen picture is seen for only part of them, or never, by line id. */
  pictures: ReadonlyMap<string, string>;
  /** The frame each narrated line begins at, where the take says it, by line id. */
  begins: ReadonlyMap<string, number>;
  /** Who the narrator names, for the list of what was counted. */
  counted: string[];
}

const clipsOf = (doc: Production, sceneId: string): Clip[] => doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === sceneId));
const said = (analysis: MediaAnalysis): TranscriptWord[] => analysis.transcript.words.filter((w) => w.kind !== "breath");
const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`;
const cutAt = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, "")}…`);

/** The words a scene quotes, first to last, in the film's own time; null when they cannot be placed in one video. */
export function quotedRange(doc: Pick<Production, "script">, scene: Pick<Scene, "scriptLineIds">, library: SourceLibrary): SourceRange | null {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines.map((l) => [l.id, l] as const)));
  const spans = scene.scriptLineIds.flatMap((id) => {
    const anchor = lines.get(id)?.spoken;
    const span = anchor ? library.spanOf(anchor) : null;
    return span ? [span.range] : [];
  });
  if (spans.length === 0 || spans.some((r) => r.mediaId !== spans[0].mediaId)) return null;
  return { mediaId: spans[0].mediaId, inUs: Math.min(...spans.map((r) => r.inUs)), outUs: Math.max(...spans.map((r) => r.outUs)) };
}

/** What a clip of the film leaves around the words it was cut for. */
export interface RoomLeft {
  beforeMs: number;
  afterMs: number;
  /** How long after the words somebody speaks again in the film, and how long before them somebody spoke; null when nobody does. */
  nextMs: number | null;
  previousMs: number | null;
  /** Other words the clip plays before and after the quoted ones. */
  alsoBefore: string;
  alsoAfter: string;
}

export function roomLeft(analysis: MediaAnalysis, clip: { inUs: number; outUs: number }, quoted: { inUs: number; outUs: number }): RoomLeft {
  const words = said(analysis);
  const next = words.find((w) => w.startUs >= quoted.outUs);
  const previous = words.findLast((w) => w.endUs <= quoted.inUs);
  const text = (from: number, to: number) => words.filter((w) => w.startUs >= from && w.endUs <= to).map((w) => w.text).join(" ");
  return {
    beforeMs: Math.round((quoted.inUs - clip.inUs) / 1000),
    afterMs: Math.round((clip.outUs - quoted.outUs) / 1000),
    nextMs: next ? Math.round((next.startUs - quoted.outUs) / 1000) : null,
    previousMs: previous ? Math.round((quoted.inUs - previous.endUs) / 1000) : null,
    alsoBefore: text(clip.inUs, quoted.inUs),
    alsoAfter: text(quoted.outUs, clip.outUs),
  };
}

/** The room a clip leaves, in words: never the room that was asked for. */
export function roomInWords(room: RoomLeft): string {
  const side = (ms: number) => (ms < 50 ? "nothing" : seconds(ms));
  const near = [
    room.previousMs !== null && room.previousMs < AT_ONCE_MS ? "somebody speaks right before them" : null,
    room.nextMs !== null && room.nextMs < AT_ONCE_MS ? "somebody speaks at once after them" : null,
  ].filter(Boolean);
  const also = [room.alsoBefore && `before them it also says “${cutAt(flat(room.alsoBefore), 120)}”`, room.alsoAfter && `after them it also says “${cutAt(flat(room.alsoAfter), 120)}”`].filter(Boolean);
  return `the film really plays ${side(room.beforeMs)} before and ${side(room.afterMs)} after the quoted words${room.afterMs < -50 ? ", and ends before the last of them is over" : ""}${near.length > 0 ? `; ${near.join(" and ")}, so there is no more to give there` : ""}${also.length > 0 ? `; ${also.join(", ")}` : ""}`;
}

/** The frame each narrated line of a scene begins at and is over by, from the words its takes play; null when they do not add up to its lines. */
function linesHeard(doc: Production, scene: Scene, takes: TakeWords, ok: ReadonlySet<string>): Map<string, { from: number; to: number }> | null {
  const clips = clipsOf(doc, scene.id);
  const voice = (doc.timeline.tracks.find((t) => t.id === STUDIO_TRACKS.narration)?.clips ?? []).filter((c) => c.sceneId === scene.id && c.kind === "audio") as Array<Extract<Clip, { kind: "audio" }>>;
  const words = voice.sort((a, b) => a.start - b.start).flatMap((c) => playedWords(c, takes.get(c.source.mediaId) ?? [], doc.format.fps));
  const lines = spokenLines(doc, scene, ok).map((l) => ({ id: l.id, words: spokenWords(l.text).length })).filter((l) => l.words > 0);
  if (words.length === 0 || words.length !== lines.reduce((n, l) => n + l.words, 0)) return null;
  const end = Math.max(...clips.map((c) => c.start + c.duration));
  const out = new Map<string, { from: number; to: number }>();
  let at = 0;
  for (const line of lines) {
    const from = words[at].frame;
    at += line.words;
    out.set(line.id, { from, to: words[at]?.frame ?? end });
  }
  return out;
}

/** How many of a line's frames show one of the shots its picture was chosen from. */
function framesOf(doc: Production, clips: readonly Clip[], line: { from: number; to: number }, shots: readonly SourceRange[]): number {
  const inside = (mediaId: string, us: number) => shots.some((s) => s.mediaId === mediaId && us >= s.inUs && us < s.outUs);
  let frames = 0;
  for (const c of clips) {
    if (c.kind !== "video" && !(c.kind === "still" && c.frameUs !== undefined)) continue;
    for (let f = Math.max(c.start, line.from); f < Math.min(c.start + c.duration, line.to); f++) {
      if (c.kind === "video" ? inside(c.source.mediaId, c.source.inUs + ((f - c.start) * 1_000_000) / doc.format.fps) : inside(c.mediaId, c.frameUs!)) frames++;
    }
  }
  return frames;
}

/** Each sentence said in some stretches of film or just around them, in order, with who says it where that is sure. */
export function sentencesIn(library: SourceLibrary, watched: ReadonlyMap<string, MediaUnderstanding>, stretches: readonly SourceRange[], without: SourceRange | null): string[] {
  const out = new Map<string, string>();
  for (const { mediaId, inUs, outUs } of stretches) {
    const analysis = library.analysis(mediaId);
    if (!analysis) continue;
    const words = new Map(analysis.transcript.words.map((w) => [w.id, w]));
    const speakers = watched.get(mediaId)?.moments.flatMap((m) => m.said) ?? [];
    for (const u of analysis.transcript.utterances) {
      const own = u.wordIds.flatMap((id) => words.get(id) ?? []).filter((w) => w.kind !== "breath");
      if (own.length === 0) continue;
      const [from, to] = [own[0].startUs, own[own.length - 1].endUs];
      if (to <= inUs - AROUND_US || from >= outUs + AROUND_US) continue;
      if (without && without.mediaId === mediaId && from < without.outUs && to > without.inUs) continue;
      const by = speakers.find((s) => s.sure && s.by && s.startUs < to && s.endUs > from)?.by;
      out.set(`${mediaId} ${u.id}`, `${by ? `${flat(by)}: ` : ""}“${cutAt(flat(own.map((w) => w.text).join(" ")), SENTENCE_CHARS)}”`);
    }
  }
  return [...out.values()];
}

/** The ways each person of the story can be named, each belonging to one of them only. */
function namesOf(watched: readonly MediaUnderstanding[]): Map<string, string> {
  const people = new Set(watched.flatMap((u) => u.story.people.filter((p) => p.named).map((p) => flat(p.name))));
  const owners = new Map<string, Set<string>>();
  for (const name of people) for (const part of name.split(/[\s"“”()]+/)) {
    if (!/^\p{Lu}[\p{L}'’-]{2,}$/u.test(part)) continue;
    owners.set(part, (owners.get(part) ?? new Set()).add(name));
  }
  // The same person is often written in two ways, one of them longer.
  const longest = (names: Set<string>) => [...names].sort((a, b) => b.length - a.length)[0];
  return new Map([...owners].flatMap(([part, names]): Array<[string, string]> => ([...names].every((n) => longest(names).includes(n)) ? [[part, longest(names)]] : [])));
}

/** Who the narrator names, where, and which scenes bring in several people at once. */
function peopleNamed(doc: Production, watched: readonly MediaUnderstanding[], ok: ReadonlySet<string>): string[] {
  const names = namesOf(watched);
  const scenes = doc.storyboard?.scenes ?? [];
  const where = new Map<string, number[]>();
  scenes.forEach((scene, i) => {
    const words = new Set(spokenLines(doc, scene, ok).flatMap((l) => l.text.match(/\p{L}[\p{L}'’-]*/gu) ?? []).map((w) => w.replace(/['’]s?$/u, "")));
    for (const name of new Set([...words].flatMap((w) => names.get(w) ?? []))) where.set(name, [...(where.get(name) ?? []), i + 1]);
  });
  if (where.size === 0) return [];
  const first = new Map<number, string[]>();
  for (const [name, at] of where) first.set(at[0], [...(first.get(at[0]) ?? []), name]);
  const crowded = [...first].filter(([, who]) => who.length >= MANY_NEW).sort(([a], [b]) => a - b);
  return [
    `People the narrator names, and in which scenes: ${[...where].map(([name, at]) => `${name} ${at.map((n) => `S${n}`).join(", ")}`).join("; ")}.`,
    ...(crowded.length > 0 ? [`Named for the first time together: ${crowded.map(([n, who]) => `S${n} brings in ${who.length} (${who.join(", ")})`).join("; ")}.`] : []),
  ];
}

const HEARD: Record<HeardFilm["kind"], string> = { music: "a song or a score, and little else", effects: "sudden or loud sounds", room: "only the sound of the place", silence: "nothing" };

const middle = (values: readonly number[]): number | null => (values.length === 0 ? null : [...values].sort((a, b) => a - b)[values.length >> 1]);

export function deliveredFacts({ doc, library, watched, takes, chosen, heard, levels }: DeliveredInput): Delivered {
  const marks = new Map<string, string[]>();
  const film = new Map<string, string>();
  const pictures = new Map<string, string>();
  const begins = new Map<string, number>();
  const ok = narratableClaimIds(doc);
  const notes = new Map(watched.map((u) => [u.mediaId, u]));
  const { fps } = doc.format;
  /** How loud the file is while some clips play, in dB. */
  const loud = (clips: readonly Clip[]): number | null => {
    if (!levels) return null;
    return middle(clips.flatMap((c) => levels.db.slice(Math.ceil(c.start / fps / levels.everyS), Math.floor((c.start + c.duration) / fps / levels.everyS)).filter((db) => db > -60)));
  };
  const narrator = loud((doc.timeline.tracks.find((t) => t.id === STUDIO_TRACKS.narration)?.clips ?? []) as Clip[]);

  for (const scene of doc.storyboard?.scenes ?? []) {
    const clips = clipsOf(doc, scene.id);
    const footage = clips.filter((c): c is Extract<Clip, { kind: "video" }> => c.kind === "video");
    const quoted = library ? quotedRange(doc, scene, library) : null;
    const facts: string[] = [];
    if (quoted) {
      const clip = footage.find((c) => c.source.mediaId === quoted.mediaId && c.source.inUs < quoted.outUs && c.source.outUs > quoted.inUs);
      const analysis = library!.analysis(quoted.mediaId);
      if (clip && analysis) facts.push(roomInWords(roomLeft(analysis, clip.source, quoted)));
    }
    if (momentOf(scene)) {
      const sound = heard.get(scene.id);
      const own = loud(footage);
      const louder = own !== null && narrator !== null ? own - narrator : null;
      const level = louder === null ? null : Math.abs(louder) < 2 ? "as loud as the narrator" : `${Math.abs(Math.round(louder))} dB ${louder > 0 ? "louder" : "quieter"} than the narrator`;
      if (sound || level) facts.push([sound ? `heard in it: ${HEARD[sound.kind]}` : "its sound is", level].filter(Boolean).join(sound ? ", " : " "));
    }
    if (facts.length > 0) marks.set(scene.id, facts);

    const near = library ? sentencesIn(library, notes, footage.map((c) => c.source), quoted) : [];
    if (near.length > 0) film.set(scene.id, near.slice(0, SENTENCES).join(" "));

    const lines = linesHeard(doc, scene, takes, ok);
    if (!lines) continue;
    for (const [id, { from }] of lines) begins.set(id, from);
    const pinned = new Map((scene.cut?.footage ?? []).map((f) => [f.lineId, [{ mediaId: f.source.mediaId, atUs: f.atUs }]]));
    const picked = new Map((chosen.get(scene.id) ?? []).map((l) => [l.lineId, l.moments.map((m) => ({ mediaId: m.mediaId, atUs: m.atUs }))]));
    for (const [id, line] of lines) {
      const wanted = pinned.get(id) ?? picked.get(id) ?? [];
      const shots = wanted.flatMap(({ mediaId, atUs }): SourceRange[] => {
        const shot = (notes.get(mediaId)?.shots ?? library?.analysis(mediaId)?.shots ?? []).find((s) => atUs >= s.startUs && atUs < s.endUs);
        return shot ? [{ mediaId, inUs: shot.startUs, outUs: shot.endUs }] : [];
      });
      // A card or a graphic in its place was somebody's choice, and is printed as what it is.
      if (shots.length === 0 || scene.visual.pictures?.some((p) => p.lineId === id)) continue;
      const seen = framesOf(doc, clips, line, shots) / fps;
      const lasts = (line.to - line.from) / fps;
      if (lasts - seen < MISSED_S) continue;
      pictures.set(id, seen < 0.2 ? "the picture chosen for it is not seen" : `the picture chosen for it is seen for ${seconds(seen * 1000)} of its ${seconds(lasts * 1000)}, then other film`);
    }
  }
  return { marks, said: film, pictures, begins, counted: peopleNamed(doc, watched, ok) };
}
