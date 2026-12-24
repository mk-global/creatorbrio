/**
 * The shots a video is watched by (#539): the library's own, cut again where
 * they miss a cut between pictures of similar brightness, as in dark scenes.
 *
 * The stored shots take a frame that differs much from the one before
 * (`SCENE_THRESHOLD`). Here a frame starts a shot when it differs far more
 * than its neighbours do, and hardly any of them half as much: where frames
 * repeat, every few frames of a movement stand out, and so do those of a
 * flickering light. Every stored cut stays a cut, and the stored shots
 * and the scenes made from them are left as they are.
 */
import type { Shot } from "@/types/source-library";
import { fileUrl, runTool } from "../../media/tools";

/** The least scene score of a cut, and how many times the middle score around it that has to be. */
const LEAST = 0.03;
const TIMES = 6;
/** The frames either side its neighbours' middle score is of, and those among which it is the highest. */
const AROUND = 12;
const PEAK = 6;
/** So many of its neighbours with over half its score make it one of many, and no cut. */
const MANY = 3;
/** A cut closer than this to another is that one. */
const SAME_US = 200_000;

/** Judges each frame once those after it are known, holding only the frames around it, however long the video. Exported for tests. */
export class CutFinder {
  readonly cuts: number[] = [];
  private readonly frames: { us: number; score: number }[] = [];
  /** The frame to be judged next, among those held. */
  private at = 0;

  add(us: number, score: number): void {
    this.frames.push({ us, score });
    if (this.frames.length - this.at > AROUND) this.judge();
  }

  end(): number[] {
    while (this.at < this.frames.length) this.judge();
    return this.cuts;
  }

  private judge(): void {
    const { at, frames } = this;
    const { us, score } = frames[at];
    if (score > LEAST) {
      const before = frames.slice(Math.max(0, at - AROUND), at).map((f) => f.score);
      const after = frames.slice(at + 1, at + 1 + AROUND).map((f) => f.score);
      const sorted = [...before, ...after].sort((a, b) => a - b);
      const middle = sorted.length === 0 ? 0 : (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
      if (score > TIMES * middle && sorted.filter((s) => s > score / 2).length < MANY && before.slice(-PEAK).every((s) => s < score) && after.slice(0, PEAK).every((s) => s <= score)) this.cuts.push(us);
    }
    if (at < AROUND) this.at++;
    else frames.shift();
  }
}

/** The cuts of `file`'s first video stream by that rule. The scores are read as they come and never held together: a film of three hours has hundreds of thousands. */
export async function findCuts(file: string, durationUs: number, signal: AbortSignal): Promise<number[]> {
  const finder = new CutFinder();
  let rest = "";
  let us: number | null = null;
  const filter = "scale=256:-2,select='gte(scene\\,0)',metadata=print:key=lavfi.scene_score:file=pipe\\\\:1";
  await runTool("ffmpeg", ["-nostdin", "-v", "error", "-i", fileUrl(file), "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", filter, "-f", "null", "-"], {
    timeoutMs: Math.max(10 * 60_000, Math.ceil(durationUs / 1000)),
    maxStdout: Number.MAX_SAFE_INTEGER,
    signal,
    onStdout: (chunk) => {
      const lines = (rest + chunk.toString("latin1")).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const time = /pts_time:(-?\d+(?:\.\d+)?)/.exec(line);
        const score = /^lavfi\.scene_score=(\d+(?:\.\d+)?)/.exec(line);
        if (time) us = Math.round(Number(time[1]) * 1_000_000);
        else if (score && us !== null) finder.add(us, Number(score[1]));
      }
    },
  });
  return finder.end();
}

/** The stored shots and these cuts together. Every stored cut is one of theirs. */
export function viewingShots(stored: readonly Shot[], cuts: readonly number[]): Shot[] {
  const shots: Shot[] = [];
  let next = 0;
  for (const { startUs, endUs } of stored) {
    let from = startUs;
    const add = (to: number) => shots.push({ id: `v${String(shots.length + 1).padStart(5, "0")}`, startUs: from, endUs: (from = to) });
    for (; next < cuts.length && cuts[next] < endUs; next++) if (cuts[next] - from >= SAME_US && endUs - cuts[next] >= SAME_US) add(cuts[next]);
    add(endUs);
  }
  return shots;
}

/** Whether a viewing's shots are this video's: they tile it, and every stored cut is one of theirs. */
export function shotsFit(shots: unknown, stored: readonly Shot[]): shots is Shot[] {
  if (!Array.isArray(shots) || shots.length === 0 || stored.length === 0) return false;
  let at = stored[0].startUs;
  for (const shot of shots as Shot[]) {
    if (typeof shot?.id !== "string" || shot.startUs !== at || !(shot.endUs > at)) return false;
    at = shot.endUs;
  }
  const starts = new Set((shots as Shot[]).map((s) => s.startUs));
  return at === stored[stored.length - 1].endUs && stored.every((s) => starts.has(s.startUs));
}
