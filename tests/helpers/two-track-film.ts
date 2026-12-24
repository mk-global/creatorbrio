/**
 * A synthetic film with two sound tracks (#544), made with FFmpeg: the film's
 * own in 5.1, silent for its first second and then a 1500 Hz tone, and a
 * commentary in stereo, a 300 Hz tone throughout. Which one was read is told
 * from the tone.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { fileUrl, toolPath } from "@/lib/video/media/tools";

const run = promisify(execFile);
export const FILM_HZ = 1500;
export const COMMENTARY_HZ = 300;
export const FILM_SECONDS = 4;

/** Makes the film in `dir`; the track that comes first is the file's default, and neither has a title. */
export async function twoTrackFilm(dir: string, name: string, first: "commentary" | "film"): Promise<string> {
  const out = path.join(dir, name);
  const sine = (hz: number) => ["-f", "lavfi", "-i", `sine=frequency=${hz}:sample_rate=48000:duration=${FILM_SECONDS}`];
  await run(toolPath("ffmpeg")!, [
    "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=160x90:r=24:d=${FILM_SECONDS}`, ...sine(COMMENTARY_HZ), ...sine(FILM_HZ),
    "-filter_complex", "[1:a]volume=4,aformat=channel_layouts=stereo[commentary];[2:a]volume=4,volume=0:enable='lt(t,1)',pan=5.1|FC=c0[film]",
    "-map", "0:v", ...(first === "commentary" ? ["-map", "[commentary]", "-map", "[film]"] : ["-map", "[film]", "-map", "[commentary]"]),
    "-metadata:s:a", "language=eng", "-disposition:a:0", "default", "-disposition:a:1", "0",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", fileUrl(out),
  ]);
  return out;
}

/** The tone of a file's first sound track between two times, in Hz, from how often it crosses zero. */
export async function toneOf(file: string, fromS = 1.5, toS = 2.5): Promise<number> {
  const { stdout } = await run(toolPath("ffmpeg")!, ["-nostdin", "-v", "error", "-i", fileUrl(file), "-map", "0:a:0", "-af", `atrim=${fromS}:${toS}`, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { encoding: "buffer", maxBuffer: 1 << 24 });
  const samples = new Int16Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length - (stdout.length % 2)));
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) if (samples[i] >= 0 !== samples[i - 1] >= 0) crossings++;
  return (crossings * 16_000) / (2 * samples.length);
}
