/**
 * Synthetic clips for the speech tests (#418, #462): a grey picture with
 * speech from macOS's `say` (where it exists), a 440 Hz tone, or no sound,
 * and optionally an English SubRip subtitle stream, made with FFmpeg.
 */
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { toolPath } from "@/lib/video/media/tools";

const run = promisify(execFile);

/** macOS's speech synthesizer, the only speech source the tests use; null elsewhere. */
export const SAY = process.platform === "darwin" ? "/usr/bin/say" : null;

export interface SpokenClipOptions {
  /** What `say` speaks, starting 1 s in; without it the sound is a tone, or nothing when `silent`. */
  text?: string;
  seconds: number;
  subtitles?: boolean;
  silent?: boolean;
  /** The sound's length when it differs from the picture's. */
  audioSeconds?: number;
  /** How late the sound stream starts, in seconds. */
  audioOffset?: number;
}

/** Makes the clip in `dir` and returns its path. Needs FFmpeg, and `say` for `text`. */
export async function spokenClip(dir: string, name: string, options: SpokenClipOptions): Promise<string> {
  const ffmpeg = toolPath("ffmpeg")!;
  const out = path.join(dir, name);
  const inputs = ["-f", "lavfi", "-i", `color=gray:s=160x90:r=24:d=${options.seconds}`];
  const maps = ["-map", "0:v"];
  if (options.text) {
    const spoken = path.join(dir, `${name}.aiff`);
    await run(SAY!, ["-o", spoken, options.text]);
    inputs.push(...(options.audioOffset ? ["-itsoffset", String(options.audioOffset)] : []), "-i", spoken);
    maps.push("-filter_complex", `[1:a]adelay=1000|1000,apad=whole_dur=${options.audioSeconds ?? options.seconds}[a]`, "-map", "[a]");
  } else if (!options.silent) {
    inputs.push("-f", "lavfi", "-i", `sine=frequency=440:duration=${options.seconds}`);
    maps.push("-map", "1:a");
  }
  if (options.subtitles) {
    const srt = path.join(dir, `${name}.srt`);
    await writeFile(srt, "1\n00:00:01,000 --> 00:00:02,500\nOpen the door.\n");
    inputs.push("-i", srt);
    maps.push("-map", `${inputs.filter((a) => a === "-i").length - 1}:s`, "-c:s", "srt", "-metadata:s:s:0", "language=eng");
  }
  const length = options.audioSeconds ? [] : ["-t", String(options.seconds)];
  await run(ffmpeg, ["-v", "error", "-y", ...inputs, ...maps, "-c:v", "libx264", "-pix_fmt", "yuv420p", ...(options.silent ? [] : ["-c:a", "aac"]), ...length, out]);
  return out;
}
