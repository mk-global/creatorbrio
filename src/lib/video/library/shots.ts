/**
 * Shots by FFmpeg's scene-change detection (#417, B2 of #398). A frame whose
 * scene score passes the threshold starts a new shot; the shots then tile the
 * media from start to end. Frames are scaled down before scoring, which keeps
 * a feature film's pass bounded without moving a cut: a cut is the time of
 * the first frame of the new shot, whatever its size.
 */
import type { Shot } from "@/types/source-library";
import { fileUrl, runTool } from "../media/tools";

/** The scene score a frame must pass to start a shot; part of the shots analyser's version. */
export const SCENE_THRESHOLD = 0.3;
const MAX_REPORT_BYTES = 32 * 1024 * 1024;

/** The times, in microseconds, of the frames FFmpeg reports in `metadata=print` output. Exported for tests. */
export function cutTimes(report: string): number[] {
  const times: number[] = [];
  for (const match of report.matchAll(/pts_time:(-?\d+(?:\.\d+)?)/g)) {
    const us = Math.round(Number(match[1]) * 1_000_000);
    if (Number.isFinite(us)) times.push(us);
  }
  return times;
}

/** Shots tiling `[0, durationUs)` from cut times; cuts at or outside the media's ends, and repeats, are ignored. Exported for tests. */
export function shotsFromCuts(cuts: number[], durationUs: number): Shot[] {
  const inside = [...new Set(cuts.filter((t) => t > 0 && t < durationUs))].sort((a, b) => a - b);
  const bounds = [0, ...inside, durationUs];
  return bounds.slice(1).map((endUs, i) => ({ id: `shot${String(i + 1).padStart(5, "0")}`, startUs: bounds[i], endUs }));
}

/** The shots of `file`'s first video stream. */
export async function detectShots(file: string, durationUs: number, signal: AbortSignal): Promise<Shot[]> {
  const filter = `scale=256:-2,select='gt(scene\\,${SCENE_THRESHOLD})',metadata=print:file=pipe\\\\:1`;
  const { stdout } = await runTool("ffmpeg", ["-nostdin", "-v", "error", "-i", fileUrl(file), "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", filter, "-f", "null", "-"], {
    // Decoding is the cost: a long film gets as long as it plays, and never less than ten minutes.
    timeoutMs: Math.max(10 * 60_000, Math.ceil(durationUs / 1000)),
    maxStdout: MAX_REPORT_BYTES,
    signal,
  });
  return shotsFromCuts(cutTimes(stdout), durationUs);
}
