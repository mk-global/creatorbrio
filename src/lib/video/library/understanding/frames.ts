/**
 * The pictures a video is watched by, and those kept of its moments and
 * people (#534): frames of the video's preview copy at given times, read in one pass.
 */
import { copyFile, mkdir, readdir } from "node:fs/promises";
import path from "node:path";

import { fileUrl, runTool } from "../../media/tools";
import { cutTimes } from "../shots";

/**
 * A preview copy keeps its source's timestamps, so a picture may be held for
 * seconds. It is read at this many frames a second, which repeats whatever is
 * on screen, so every time asked for has its picture within one step.
 */
const RATE = 100;
const REACH_S = 0.015;
/** Reading starts this long before the shot the first time is in. */
const LEAD_S = 1;
const REPORT_BYTES = 4 * 1024 * 1024;

/** The windows as one sum. FFmpeg refuses an expression nested deeper than 100, and each term of a plain a+b+c nests one deeper, so it is halved instead. */
function anyOf(windows: readonly string[]): string {
  if (windows.length === 1) return windows[0];
  const half = windows.length >> 1;
  return `(${anyOf(windows.slice(0, half))}+${anyOf(windows.slice(half))})`;
}

/**
 * Writes the picture on screen at each of `timesUs` (in order) into `dir` as
 * JPEGs `width` wide, and resolves with a file for each, in the same order. A time
 * past the last frame gets the last frame, and one before the first, where the
 * sound starts alone, the first. `sinceUs` is where the
 * shot the first time is in starts, or any shot before it: a shot starts with a
 * real frame, so a picture held since then, however long, is known when it comes.
 */
export async function extractFrames(file: string, timesUs: readonly number[], width: number, dir: string, signal: AbortSignal, sinceUs: number): Promise<string[]> {
  if (timesUs.length === 0) return [];
  await mkdir(dir, { recursive: true });
  const from = Math.max(0, sinceUs / 1_000_000 - LEAD_S);
  const until = timesUs[timesUs.length - 1] / 1_000_000 + 1;
  const wanted = timesUs.map((us) => us / 1_000_000 - from);
  const windows = anyOf(wanted.map((t) => `between(t,${t.toFixed(3)},${(t + REACH_S).toFixed(3)})`));
  // `fps` goes first, so there is a frame to choose at every time. The last one is held to the end, for sound that outlasts the picture. `print` passes over a frame that carries no metadata, so each one is given some.
  const { stdout } = await runTool(
    "ffmpeg",
    ["-nostdin", "-v", "error", "-ss", from.toFixed(3), "-to", until.toFixed(3), "-i", fileUrl(file), "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", `fps=${RATE}:start_time=0,tpad=stop=-1:stop_mode=clone,trim=end=${(until - from).toFixed(3)},select='${windows}',metadata=add:key=wanted:value=1,metadata=print:file=pipe\\\\:1,scale=${width}:-2`, "-fps_mode", "passthrough", "-q:v", "4", fileUrl(path.join(/*turbopackIgnore: true*/ dir, "f%06d.jpg"))],
    { timeoutMs: Math.max(10 * 60_000, Math.ceil((until - from) * 1000)), maxStdout: REPORT_BYTES, signal }
  );
  const shown = cutTimes(stdout).map((us) => us / 1_000_000);
  const files = (await readdir(dir)).filter((name) => /^f\d+\.jpg$/.test(name)).sort();
  const count = Math.min(shown.length, files.length);
  if (count === 0) throw new Error("the preview copy has no frame at these times");
  let at = 0;
  return wanted.map((t) => {
    while (at + 1 < count && shown[at] < t - 0.001) at++;
    return path.join(/*turbopackIgnore: true*/ dir, files[at]);
  });
}

/** Copies each frame to its own name in `dir`; one frame may be wanted under two names. */
export async function keepFrames(files: readonly string[], names: readonly string[], dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const [i, file] of files.entries()) await copyFile(file, path.join(/*turbopackIgnore: true*/ dir, names[i]));
}
