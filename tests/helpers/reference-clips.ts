/**
 * Synthetic videos to learn from (#529): moving footage with a red label that
 * comes in at a known moment, and a hard cut under it.
 */
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** 640x360 at 30 pictures a second, 4 s: the label is there from 1.0 s to 3.0 s, and the footage cuts at 2.0 s. */
export const CLIP = { seconds: 4, label: { from: 1, to: 3, x: 40, y: 270, width: 200, height: 50 }, cut: 2 } as const;

/** With `times`, the label comes again at those seconds in a longer video, and the footage never cuts; `rate` is its pictures a second. */
export async function makeReferenceClip(dir: string, name: string, times?: { seconds: number; at: readonly number[]; rate?: number }): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  const { x, y, width, height, from, to } = CLIP.label;
  const shown = (times?.at.map((t) => [t, t + 2]) ?? [[from, to]]).map(([a, b]) => `gte(t,${a}-0.001)*lt(t,${b}-0.001)`).join("+");
  const label = `drawbox=x=${x}:y=${y}:w=${width}:h=${height}:color=red:t=fill:enable='${shown}'`;
  const sources = times
    ? ["-f", "lavfi", "-t", String(times.seconds), "-i", `testsrc2=s=640x360:r=${times.rate ?? 30}`]
    : ["-f", "lavfi", "-t", String(CLIP.cut), "-i", "testsrc2=s=640x360:r=30", "-f", "lavfi", "-t", String(CLIP.seconds - CLIP.cut), "-i", "mandelbrot=s=640x360:r=30"];
  await run("ffmpeg", ["-v", "error", "-y", ...sources, "-filter_complex", `${times ? "[0]null" : "[0]setsar=1[a];[1]setsar=1[b];[a][b]concat=n=2"},format=yuv420p,${label}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-g", "60", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file]);
  return file;
}
