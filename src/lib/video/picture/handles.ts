/**
 * How much more of a film can be shown beyond the cuts that have a transition
 * (#615): until its picture changes to another shot, goes black or ends.
 * Measured from the media's preview file, once for each place in this
 * process, and the same every time, so the editor and the export lay a
 * transition the same way. What cannot be measured is left out, and a picture
 * then stands still there.
 */
import type { Production } from "@/types/production";
import type { MediaRecord, MediaRegistry } from "@/lib/video/media/registry";
import { measureBlank } from "@/lib/video/media/blank-picture";
import { fileUrl, runTool } from "@/lib/video/media/tools";
import { CutFinder } from "@/lib/video/library/understanding/cuts";
import { RECIPE_LIMITS } from "./recipe";
import { handleKey, handlesNeeded, type FilmHandles } from "./resolve";

/** No transition needs more than this beyond a cut. */
const REACH_US = (RECIPE_LIMITS.seconds.max * 1_000_000) / 2;
/** Film read on either side, so that a cut is judged among its neighbours. */
const BESIDE_US = 700_000;
/** A shot change this near the cut is the cut itself. */
const SAME_US = 90_000;
/** Kept clear of the next shot. */
const CLEAR_US = 45_000;
const TIMEOUT_MS = 20_000;
const AT_ONCE = 4;
const MOST_KEPT = 5_000;

/** Where the picture changes to another shot between two moments of a file. */
async function cutsIn(file: string, fromUs: number, toUs: number, signal?: AbortSignal): Promise<number[]> {
  const finder = new CutFinder();
  const { stdout } = await runTool(
    "ffmpeg",
    ["-nostdin", "-v", "error", "-copyts", "-ss", (fromUs / 1e6).toFixed(6), "-to", (toUs / 1e6).toFixed(6), "-i", fileUrl(file), "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", "scale=256:-2,select='gte(scene\\,0)',metadata=print:key=lavfi.scene_score:file=pipe\\\\:1", "-f", "null", "-"],
    { timeoutMs: TIMEOUT_MS, maxStdout: 4 * 1024 * 1024, signal }
  );
  let us: number | null = null;
  for (const line of stdout.split("\n")) {
    const time = /pts_time:(-?\d+(?:\.\d+)?)/.exec(line);
    const score = /^lavfi\.scene_score=(\d+(?:\.\d+)?)/.exec(line);
    if (time) us = Math.round(Number(time[1]) * 1e6);
    else if (score && us !== null) finder.add(us, Number(score[1]));
  }
  return finder.end();
}

export async function measureHandle(file: string, durationUs: number, side: "after" | "before", us: number, canvas: { width: number; height: number }, signal?: AbortSignal): Promise<number> {
  const [from, to] = side === "after" ? [us, Math.min(durationUs, us + REACH_US)] : [Math.max(0, us - REACH_US), us];
  if (to <= from) return 0;
  const [cuts, blank] = await Promise.all([
    cutsIn(file, Math.max(0, from - BESIDE_US), Math.min(durationUs, to + BESIDE_US), signal),
    measureBlank(file, { inUs: from, outUs: to }, signal ?? new AbortController().signal, canvas),
  ]);
  if (side === "after") {
    const ends = [to, ...cuts.filter((c) => c >= us - SAME_US), ...blank.filter((b) => b.outUs > us).map((b) => b.inUs)];
    const end = Math.min(...ends);
    return Math.max(0, end - us - (end < to || end >= durationUs ? CLEAR_US : 0));
  }
  const begins = [from, ...cuts.filter((c) => c <= us + SAME_US), ...blank.filter((b) => b.inUs < us).map((b) => b.outUs)];
  const begin = Math.max(...begins);
  return Math.max(0, us - begin - (begin > from ? CLEAR_US / 3 : 0));
}

const measured = new Map<string, Promise<number>>();

/** What `compile` is told of the film beside a production's transitions; empty, and nothing is read, when it has none. */
export async function filmHandles(production: Production, media: ReadonlyMap<string, MediaRecord>, registry: Pick<MediaRegistry, "derivedPath">): Promise<FilmHandles> {
  const needed = handlesNeeded(production);
  const found = new Map<string, number>();
  const shape = `${production.format.width}x${production.format.height}`;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, needed.length) }, async () => {
      while (next < needed.length) {
        const { mediaId, side, us } = needed[next++];
        const record = media.get(mediaId);
        const durationUs = record?.facts.durationUs;
        if (record?.kind !== "video" || !durationUs) continue;
        const key = `${handleKey(mediaId, side, us)} ${shape}`;
        let work = measured.get(key);
        if (!work) {
          work = measureHandle(registry.derivedPath(record, "proxy.mp4"), durationUs, side, us, production.format);
          if (measured.size >= MOST_KEPT) measured.delete(measured.keys().next().value!);
          measured.set(key, work);
          // A failure is not an answer: it is measured again the next time.
          work.catch(() => measured.delete(key));
        }
        const room = await work.catch(() => null);
        if (room !== null) found.set(handleKey(mediaId, side, us), room);
      }
    })
  );
  return found;
}
