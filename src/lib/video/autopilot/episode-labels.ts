/**
 * Which scenes say on screen where in a series they are (#587), worked out
 * from the finished cut: where the film settles into an episode that is not
 * the one last named, from the scene's start when one episode holds it, or
 * further on when it opens on a glance at another. Few on purpose: a label
 * that comes with every cut is decoration. Pure.
 */
import { EPISODE_LABEL_LIMIT } from "@/lib/video/capabilities/episode-label";
import { FORBIDDEN_TEXT, textLength } from "@/lib/video/capabilities/params";
import { mediaLabel } from "@/lib/video/studio/media-labels";
import type { SceneFootage } from "./materialize";

/** How long a label stays, how long a scene must be to carry one, and the least time from one label to the next, in seconds. */
export const LABEL_SECONDS = 3.5;
const LEAST_SCENE_SECONDS = 4;
const APART_SECONDS = 12;
/** An episode holds a scene that shows at least this share of it, from its first picture on. */
const HOLDS = 0.7;
/** How long the film stays in an episode further into a scene for the story to have moved there, in seconds: anything shorter is a glance. */
const SETTLED_SECONDS = 10;

/** A label and where in its scene it begins, in seconds. */
export interface SceneLabel {
  text: string;
  at: number;
  /** How long it stays when it is not `LABEL_SECONDS`, and the episode's title, in a run made since #602 (`episode-runs.ts`). */
  seconds?: number;
  title?: string;
}

export interface Episode {
  /** The series as the file names it, or null when it does not. */
  series: string | null;
  season: number;
  episode: number;
}

const CODE = /(?<![a-z0-9])s(\d{1,2})[ ._-]?e(\d{1,3})(?!\d)/i;

/** What a file's name says it is, or null for one without a clear "S02E05": the numbers in "Relay 4x100" are no episode. */
export function episodeOf(fileName: string): Episode | null {
  const { series, episode } = mediaLabel(fileName);
  const code = CODE.exec(fileName);
  // A file with two episodes does not say which of them a picture is from.
  if (!code || /^(?:[ ._-]?e\d|-\d)/i.test(fileName.slice(code.index + code[0].length)) || episode !== `S${code[1].padStart(2, "0")}E${code[2].padStart(2, "0")}`) return null;
  return { series, season: Number(code[1]), episode: Number(code[2]) };
}

/** A series as it is compared: files write one with and without capitals, dots and brackets. */
const plain = (series: string) => series.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A text of at most `most` characters, cut after a whole word when it is longer. */
export function cut(text: string, most: number): string {
  const letters = Array.from(text);
  return letters.length <= most ? text : `${letters.slice(0, most - 1).join("").replace(/\s+\S*$/, "")}…`;
}

/** What a scene shows, one piece of film or other picture after another, each with its share of the scene. */
export function piecesOf(footage: SceneFootage | null, seconds: number): Array<{ mediaId: string | null; length: number }> {
  if (!footage) return [];
  if ("source" in footage) return [{ mediaId: footage.source.mediaId, length: seconds }];
  return footage.kind === "footage"
    ? footage.pieces.map((p) => ({ mediaId: p.mediaId, length: p.outUs - p.inUs }))
    : footage.shots.map((s) => ({ mediaId: s.kind === "film" ? s.source.mediaId : s.kind === "hold" ? s.mediaId : null, length: s.frames }));
}

/** The videos a scene settles into, and where in it each begins: one that holds it, from where a label of it lies over nothing else, and those it stays in further on. */
function settled(footage: SceneFootage | null, seconds: number): Array<{ mediaId: string; at: number }> {
  if (!footage) return [];
  if ("source" in footage) return [{ mediaId: footage.source.mediaId, at: 0 }];
  const shown = piecesOf(footage, seconds);
  const total = shown.reduce((sum, s) => sum + s.length, 0);
  const runs: Array<{ mediaId: string | null; from: number; length: number }> = [];
  let from = 0;
  for (const { mediaId, length } of shown) {
    const last = runs.at(-1);
    if (last?.mediaId === mediaId) last.length += length;
    else runs.push({ mediaId, from, length });
    from += length;
  }
  const first = shown[0]?.mediaId ?? null;
  const holds = first !== null && shown.reduce((sum, s) => sum + (s.mediaId === first ? s.length : 0), 0) >= total * HOLDS;
  const lasts = (r: { length: number }) => (r.length / total) * seconds;
  // A label at its start would lie over what a first glance is cut to.
  const held = holds ? runs.find((r) => r.mediaId === first && (lasts(r) >= LABEL_SECONDS || runs.length === 1)) : undefined;
  return runs.flatMap((r) => (r.mediaId !== null && (r === held || lasts(r) >= SETTLED_SECONDS) ? [{ mediaId: r.mediaId, at: (r.from / total) * seconds }] : []));
}

/**
 * A scene as it is asked about. `keeps`: the label a scene that is not laid out again shows, null for none, or the one the
 * person took off it, without its text where that was not kept.
 */
export interface NamedScene {
  seconds: number;
  footage: SceneFootage | null;
  keeps?: SceneLabel | { text: string | null; at: number; takenOff: true } | null;
}

/** What a label says of each film the video shows, by media id, from the names of their files; null of one that names no episode. When they are of more than one series, it names the series too. */
export function labeller(files: ReadonlyMap<string, string>): (mediaId: string) => string | null {
  const episodes = new Map([...files].map(([mediaId, name]) => [mediaId, episodeOf(name)] as const));
  const series = new Map<string, string>();
  for (const e of episodes.values()) if (e?.series && !series.has(plain(e.series))) series.set(plain(e.series), e.series.replace(new RegExp(FORBIDDEN_TEXT, "g"), ""));
  const labelOf = (e: Episode | null | undefined): string | null => {
    // Season 0 is where files keep specials, which no viewer knows by that number.
    if (!e || e.season === 0) return null;
    const label = `Season ${e.season}, Episode ${e.episode}`;
    if (series.size < 2) return label;
    return e.series ? `${cut(series.get(plain(e.series))!, EPISODE_LABEL_LIMIT - textLength(label) - 2)}: ${label}` : null;
  };
  return (mediaId) => labelOf(episodes.get(mediaId));
}

/**
 * Says of one scene after another, in the order they play, the label it is given and where, or null: one at most. `files` are the names of the
 * films the video shows, by media id. `room` is whether a scene can carry a label there; when it cannot, the next place
 * the film settles into that episode may.
 */
export function episodeNamer(files: ReadonlyMap<string, string>): (scene: NamedScene, room: (at: number) => boolean) => SceneLabel | null {
  const labelOf = labeller(files);
  let named: string | null = null;
  let at = 0;
  let last = -Infinity;
  return ({ seconds, footage, keeps }, room) => {
    const start = at;
    at += seconds;
    const places = settled(footage, seconds).flatMap(({ mediaId, at: into }) => {
      const text = labelOf(mediaId);
      return text === null ? [] : [{ text, at: into }];
    });
    if (keeps !== undefined) {
      const says = keeps?.text ?? (keeps && "takenOff" in keeps ? (places[0]?.text ?? null) : null);
      if (says !== null) [named, last] = [says, start + keeps!.at];
      return null;
    }
    if (seconds < LEAST_SCENE_SECONDS) return null;
    const label = places.find((p) => p.text !== named && start + p.at - last >= APART_SECONDS && room(p.at));
    if (!label) return null;
    [named, last] = [label.text, start + label.at];
    return label;
  };
}
