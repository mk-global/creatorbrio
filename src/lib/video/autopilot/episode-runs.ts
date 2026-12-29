/**
 * Where a video says which episode it shows, in runs made since #602: as the
 * film changes to another one, or, when something else is on screen then, at
 * the first moment of the same stretch that is free. It never stays over a
 * picture of another episode, and says the episode's title when the file's
 * name has one. A video made before is labelled by `episodeNamer`. Pure.
 */
import { FORBIDDEN_TEXT } from "@/lib/video/capabilities/params";
import { EPISODE_TITLE_LIMIT } from "@/lib/video/capabilities/episode-label";
import { mediaLabel } from "@/lib/video/studio/media-labels";
import { cut, LABEL_SECONDS, labeller, piecesOf, type NamedScene, type SceneLabel } from "./episode-labels";

/** The shortest time a label can be read in, and how far apart the moments are at which room is looked for, in seconds. */
const LEAST_SECONDS = 2.5;
const STEP_SECONDS = 0.5;
/** How long the film stays in an episode for the story to have moved there; anything shorter is a glance, unless it is most of its scene. */
const SETTLED_SECONDS = 5;
const MOST = 0.7;
/** The least time from one label to the next: a run of quick quotations is not a run of labels. */
const APART_SECONDS = 8;

/** Where a file's name goes on with how it was made, which is no part of a title. */
const RELEASE = /(?:^|[\s-]+)(?:\d{3,4}[pi]|4k|web-?(?:dl|rip)|blu-?ray|b[dr]-?rip|dvd(?:-?rip)?|hdtv|[xh] ?26[45]|hevc|repack|remux)(?![\p{L}\p{N}]).*$/iu;

/** The episode's title as its file names it, or undefined when that says none. */
function titleOf(fileName: string): string | undefined {
  const { title, episode } = mediaLabel(fileName);
  const clean = title.replace(new RegExp(FORBIDDEN_TEXT, "g"), "").replace(RELEASE, "").trim();
  return episode === null || title === episode || !/\p{L}/u.test(clean) ? undefined : cut(clean, EPISODE_TITLE_LIMIT);
}

/** As `episodeNamer`, whose answers it gives a length and a title. `room` is whether a label can lie somewhere for so long. */
export function episodeNamerByRun(files: ReadonlyMap<string, string>): (scene: NamedScene, room: (at: number, seconds?: number) => boolean) => SceneLabel | null {
  const labelOf = labeller(files);
  let named: string | null = null;
  let start = 0;
  let last = -Infinity;
  return ({ seconds, footage, keeps }, room) => {
    const from = start;
    start += seconds;
    const pieces = piecesOf(footage, seconds);
    const total = pieces.reduce((sum, p) => sum + p.length, 0) || 1;
    // Two files of one episode are one run: what is named is the episode.
    const runs: Array<{ text: string | null; mediaId: string | null; at: number; seconds: number }> = [];
    let at = 0;
    for (const { mediaId, length } of pieces) {
      const text = mediaId === null ? null : labelOf(mediaId);
      const lasts = (length / total) * seconds;
      const run = runs.at(-1);
      if (run && run.text === text) run.seconds += lasts;
      else runs.push({ text, mediaId, at, seconds: lasts });
      at += lasts;
    }
    if (keeps !== undefined) {
      const says = keeps?.text ?? (keeps && "takenOff" in keeps ? (runs.find((r) => r.text !== null)?.text ?? null) : null);
      if (says !== null) [named, last] = [says, from + keeps!.at];
      return null;
    }
    const share = (text: string) => runs.reduce((sum, r) => sum + (r.text === text ? r.seconds : 0), 0) / seconds;
    for (const run of runs) {
      if (run.text === null || run.text === named || (run.seconds < SETTLED_SECONDS && share(run.text) < MOST)) continue;
      for (let into = Math.max(0, last + APART_SECONDS - from - run.at); run.seconds - into >= LEAST_SECONDS; into += STEP_SECONDS) {
        const length = Math.min(LABEL_SECONDS, run.seconds - into);
        if (!room(run.at + into, length)) continue;
        [named, last] = [run.text, from + run.at + into];
        const title = titleOf(files.get(run.mediaId!) ?? "");
        return { text: run.text, at: run.at + into, seconds: length, ...(title ? { title } : {}) };
      }
    }
    return null;
  };
}
