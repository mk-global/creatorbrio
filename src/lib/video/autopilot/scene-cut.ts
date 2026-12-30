/**
 * What a production's plan says about its cut (#554): a new video's defaults,
 * the room around the words a scene quotes, what the film says in a stretch
 * of it, and the footage a person's or an editor's choice puts under a line.
 * Pure over the production and the source library.
 */
import { snapRange } from "@/lib/video/library/composition";
import type { TakeWord } from "@/lib/video/production/narration";
import type { Production, Scene, SourceRange, VideoDirection } from "@/types/production";
import type { MediaAnalysis, SourceLibrary } from "@/types/source-library";
import type { LineFootage } from "./footage-choice";

/** How a new video made from a source library is cut unless its plan says otherwise. */
export const DEFAULT_DIRECTION: VideoDirection = { filmSound: "quiet", dialogueCaptions: true, ending: { holdMs: 1_800, fadeMs: 1_000 } };
/** The film kept around quoted words in a video with a direction: enough after them to see how they land. */
export const DEFAULT_ROOM = { beforeMs: 500, afterMs: 1_100 } as const;
/** Kept clear of the neighbouring words, whose times are approximate, and the shortest piece of a shot worth showing at an edge, in microseconds. */
const CLEAR_US = 120_000;
const FLASH_US = 500_000;

export const directionOf = (doc: Production): VideoDirection | undefined => doc.storyboard?.structure?.direction;

/** How long the last picture stays after the last word, in milliseconds: at least as long as the fade, so nothing said fades away. */
export const holdOf = (ending: NonNullable<VideoDirection["ending"]>): number => Math.max(ending.holdMs, ending.fadeMs);

/** A scene that is a moment of film by itself: one with no lines whose cut names it. */
export const momentOf = (scene: Scene): SourceRange | null => (scene.scriptLineIds.length === 0 ? (scene.cut?.moment ?? null) : null);

/** The room a dialogue scene keeps, or null for one cut as before #554. */
export const roomOf = (doc: Production, scene: Scene): { beforeMs: number; afterMs: number } | null => scene.cut?.room ?? (directionOf(doc) ? DEFAULT_ROOM : null);

/**
 * The film a dialogue scene plays with `room` around the words it holds:
 * never into the words before or after them, and never ending or starting on
 * a flash of another shot.
 */
export function withRoom(analysis: MediaAnalysis, range: SourceRange, room: { beforeMs: number; afterMs: number }): SourceRange {
  const words = analysis.transcript.words.filter((w) => w.kind !== "breath");
  const held = words.filter((w) => w.startUs < range.outUs && w.endUs > range.inUs);
  if (held.length === 0) return range;
  const first = Math.min(...held.map((w) => w.startUs));
  const last = Math.max(...held.map((w) => w.endUs));
  const before = Math.max(0, ...words.filter((w) => w.startUs < first && !held.includes(w)).map((w) => Math.min(w.endUs + CLEAR_US, first)));
  const after = Math.min(analysis.durationUs, ...words.filter((w) => w.startUs >= last && !held.includes(w)).map((w) => Math.max(w.startUs - CLEAR_US, last)));
  let inUs = Math.max(before, first - room.beforeMs * 1000);
  let outUs = Math.min(after, last + room.afterMs * 1000);
  const cuts = analysis.shots.flatMap((s) => [s.startUs, s.endUs]);
  const starting = cuts.filter((c) => c > inUs && c <= first && c - inUs < FLASH_US);
  if (starting.length > 0) inUs = Math.max(...starting);
  const ending = cuts.filter((c) => c >= last && c < outUs && outUs - c < FLASH_US);
  if (ending.length > 0) outUs = Math.min(...ending);
  return { mediaId: range.mediaId, inUs, outUs };
}

/** The film a dialogue scene plays for the words it quotes, `said`: the whole sentences they are in, with `room` around those, or as before #554 without one. */
export function quotedFilm(library: SourceLibrary, said: SourceRange, room: { beforeMs: number; afterMs: number } | null): SourceRange {
  const snapped = snapRange(library, said);
  const analysis = library.analysis(snapped.mediaId);
  return room && analysis ? withRoom(analysis, snapped, room) : snapped;
}

/** How long a stretch of film goes on after the last word said in it, in milliseconds; null when nobody speaks in it. */
export function afterWordsMs(analysis: MediaAnalysis, source: { inUs: number; outUs: number }): number | null {
  const ends = analysis.transcript.words.filter((w) => w.kind === "word" && w.startUs < source.outUs && w.endUs > source.inUs).map((w) => w.endUs);
  return ends.length > 0 ? Math.round(Math.max(0, source.outUs - Math.max(...ends)) / 1000) : null;
}

/**
 * The stretch of film around `atUs`, inside `within`, where nobody speaks, as
 * near `lengthUs` long as there is room for, clear of `avoid` and never
 * starting or ending on a flash of another shot; null when none is at least
 * `leastUs` long (#555). The nearest one is taken when words are said at `atUs`.
 */
export function wordlessAround(analysis: MediaAnalysis, within: { inUs: number; outUs: number }, atUs: number, lengthUs: number, leastUs: number, avoid: ReadonlyArray<{ inUs: number; outUs: number }>): SourceRange | null {
  const taken = [...analysis.transcript.words.filter((w) => w.kind !== "breath").map((w) => ({ from: w.startUs - CLEAR_US, to: w.endUs + CLEAR_US })), ...avoid.map((r) => ({ from: r.inUs, to: r.outUs }))].sort((a, b) => a.from - b.from);
  const end = Math.min(within.outUs, analysis.durationUs);
  const free: Array<{ from: number; to: number }> = [];
  let from = within.inUs;
  for (const t of [...taken, { from: end, to: end }]) {
    if (Math.min(t.from, end) - from >= leastUs) free.push({ from, to: Math.min(t.from, end) });
    from = Math.max(from, t.to);
  }
  const away = (f: { from: number; to: number }) => Math.max(0, f.from - atUs, atUs - f.to);
  const cuts = analysis.shots.flatMap((s) => [s.startUs, s.endUs]);
  for (const f of free.sort((a, b) => away(a) - away(b))) {
    const length = Math.min(lengthUs, f.to - f.from);
    // A little of what leads to the picture, then what follows from it.
    let inUs = Math.round(Math.min(Math.max(f.from, atUs - length / 3), f.to - length));
    let outUs = Math.round(inUs + length);
    const first = cuts.filter((c) => c > inUs && c - inUs < FLASH_US);
    if (first.length > 0) inUs = Math.max(...first);
    const last = cuts.filter((c) => c < outUs && outUs - c < FLASH_US);
    if (last.length > 0) outUs = Math.min(...last);
    if (outUs - inUs >= leastUs) return { mediaId: analysis.mediaId, inUs, outUs };
  }
  return null;
}

/** A stretch of film that plays by itself, or why there is none. */
export type FoundStretch = { source: SourceRange } | { source: null; why: string };

/**
 * The stretch of film around the picture at `atUs` in which nobody speaks
 * (#600), as `wordlessAround` finds one, but always with that picture in it: a
 * stretch beside it shows something nobody chose. It never begins or ends on a
 * flash of another shot either, unless the picture is in that shot.
 */
export function stretchHolding(analysis: MediaAnalysis, within: { inUs: number; outUs: number }, atUs: number, lengthUs: number, leastUs: number, avoid: ReadonlyArray<{ inUs: number; outUs: number }>): FoundStretch {
  const none = (why: string) => ({ source: null, why });
  const said = analysis.transcript.words.filter((w) => w.kind !== "breath").map((w) => ({ from: w.startUs - CLEAR_US, to: w.endUs + CLEAR_US }));
  const shown = avoid.map((r) => ({ from: r.inUs, to: r.outUs }));
  const holds = (t: { from: number; to: number }) => t.from <= atUs && atUs < t.to;
  if (atUs < within.inUs || atUs >= Math.min(within.outUs, analysis.durationUs)) return none("the picture is not in the moment");
  if (said.some(holds)) return none("somebody speaks while the picture is shown");
  if (shown.some(holds)) return none("the video shows the picture already");
  const taken = [...said, ...shown];
  const from = Math.max(within.inUs, ...taken.filter((t) => t.to <= atUs).map((t) => t.to));
  const to = Math.min(within.outUs, analysis.durationUs, ...taken.filter((t) => t.from > atUs).map((t) => t.from));
  const length = Math.min(lengthUs, to - from);
  let inUs = Math.round(Math.min(Math.max(from, atUs - length / 3), to - length));
  let outUs = Math.round(inUs + length);
  const cuts = analysis.shots.flatMap((s) => [s.startUs, s.endUs]);
  const first = cuts.filter((c) => c > inUs && c - inUs < FLASH_US && c <= atUs);
  if (first.length > 0) inUs = Math.max(...first);
  const last = cuts.filter((c) => c < outUs && outUs - c < FLASH_US && c > atUs);
  if (last.length > 0) outUs = Math.min(...last);
  return outUs - inUs >= leastUs ? { source: { mediaId: analysis.mediaId, inUs, outUs } } : none("too little time around the picture has nobody speaking in it");
}

/** What is said in stretches of a video, word by word, as a caption shows it: as corrected, and one word at a time where a correction put several in the place of one. */
export function wordsSaid(analysis: MediaAnalysis, ranges: ReadonlyArray<{ inUs: number; outUs: number }>): TakeWord[] {
  const corrected = new Map(analysis.transcript.corrections.map((c) => [c.wordId, c.text]));
  return analysis.transcript.words
    .filter((w) => w.kind !== "breath" && ranges.some((r) => w.startUs >= r.inUs && w.endUs <= r.outUs))
    .flatMap(({ id, text, startUs, endUs }): TakeWord[] => {
      const words = (corrected.get(id) ?? text).split(" ");
      if (words.length === 1) return [{ text: words[0], startUs, endUs }];
      // Each for as much of the time as it has of the letters.
      const size = words.reduce((sum, w) => sum + w.length, 0);
      let said = 0;
      const at = () => Math.round(startUs + ((endUs - startUs) * said) / size);
      return words.map((w) => {
        const from = at();
        said += w.length;
        return { text: w, startUs: from, endUs: at() };
      });
    });
}

/**
 * What is heard in a clip of film that plays `quoted` (#603): everything said in it, except words of another sentence
 * most of which lies outside the clip. A transcript can time such a word just inside the edge where it is never heard.
 */
export function wordsHeard(analysis: MediaAnalysis, clip: { inUs: number; outUs: number }, quoted: ReadonlyArray<{ inUs: number; outUs: number }>): TakeWord[] {
  const { transcript } = analysis;
  const within = (w: { startUs: number; endUs: number }, r: { inUs: number; outUs: number }) => w.startUs >= r.inUs && w.endUs <= r.outUs;
  const inClip = new Set(transcript.words.filter((w) => within(w, clip)).map((w) => w.id));
  const outside = new Set(transcript.utterances.filter((u) => 2 * u.wordIds.filter((id) => inClip.has(id)).length < u.wordIds.length).flatMap((u) => u.wordIds));
  const words = transcript.words.filter((w) => !outside.has(w.id) || quoted.some((r) => within(w, r)));
  return wordsSaid({ ...analysis, transcript: { ...transcript, words } }, [clip, ...quoted]);
}

/** The footage of a scene's lines: what was chosen for them, with what its plan puts there in its place. */
export function withPinned(scene: Scene, chosen: readonly LineFootage[]): LineFootage[] {
  const pinned = scene.cut?.footage ?? [];
  if (pinned.length === 0) return [...chosen];
  const lines = new Set(pinned.map((p) => p.lineId));
  return [
    ...chosen.filter((l) => !lines.has(l.lineId)),
    ...pinned.map(({ lineId, source, atUs, hold }): LineFootage => ({ lineId, moments: [{ ...source, momentId: `pinned-${lineId}`, picture: 1, atUs, ...(hold ? { hold } : {}) }], why: "", pinned: true })),
  ];
}

/** The silences a scene's plan asks for, by the place of its line among `lineIds`. */
export function pausesOf(scene: Scene, lineIds: readonly string[]): Map<number, number> {
  return new Map((scene.cut?.pauses ?? []).flatMap((p): Array<[number, number]> => (lineIds.includes(p.lineId) ? [[lineIds.indexOf(p.lineId), p.ms]] : [])));
}

/** What a scene's pauses add to the length its words are expected to take, in milliseconds: each beyond the breath every estimate counts. */
export function pausesMs(scene: Scene, lineIds: readonly string[], breathMs: number): number {
  return [...pausesOf(scene, lineIds).values()].reduce((sum, ms) => sum + Math.max(0, ms - breathMs), 0);
}
