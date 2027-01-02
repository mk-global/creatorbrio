/** How loud a file is: over its length, and on the whole. */
import { probeFile } from "@/lib/video/media/facts";
import { fileUrl, runTool } from "@/lib/video/media/tools";

const RATE = 8_000;

const WINDOW_S = 0.5;

/** Quieter than this nothing is heard: not even the room the film was made in. */
const SILENT_DB = -55;

/** A silence shorter than this is a breath. */
const SILENT_S = 1;

export const at = (seconds: number): string => {
  const tenths = Math.round(seconds * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
};

/** How loud each half second is, in dB. */
async function levels(file: string, seconds: number, signal: AbortSignal): Promise<number[]> {
  const size = 2 * RATE * WINDOW_S;
  const out: number[] = [];
  let rest: Buffer = Buffer.alloc(0);
  await runTool("ffmpeg", ["-nostdin", "-v", "error", "-i", fileUrl(file), "-map", "0:a:0", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "pipe:1"], {
    timeoutMs: 300_000,
    signal,
    maxStdout: Math.ceil(2 * RATE * (seconds + 60)),
    onStdout: (chunk) => {
      const all = Buffer.concat([rest, chunk]);
      let from = 0;
      for (; from + size <= all.length; from += size) {
        let sum = 0;
        for (let i = from; i < from + size; i += 2) sum += all.readInt16LE(i) ** 2;
        out.push(Math.round(20 * Math.log10(Math.sqrt(sum / (size / 2)) / 32_768 + 1e-6)));
      }
      rest = Buffer.from(all.subarray(from));
    },
  });
  return out;
}

/** How loud a finished video is over time (#603), to compare its film with its narrator. */
export async function loudnessOf(file: string, signal: AbortSignal): Promise<{ db: number[]; everyS: number }> {
  const { durationUs } = await probeFile(file, signal);
  return { db: await levels(file, (durationUs ?? 0) / 1e6, signal), everyS: WINDOW_S };
}

/** The stretches in which nothing at all is heard. */
export function silences(db: readonly number[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < db.length; i++) {
    if (db[i] > SILENT_DB) continue;
    const from = i;
    while (i + 1 < db.length && db[i + 1] <= SILENT_DB) i++;
    if ((i + 1 - from) * WINDOW_S >= SILENT_S) out.push(`${at(from * WINDOW_S)}-${at((i + 1) * WINDOW_S)}`);
  }
  return out;
}

/** A sound file's integrated loudness in LUFS, measured on this computer, or null when it is silent. */
export async function measureLoudness(file: string, signal?: AbortSignal): Promise<number | null> {
  const { stderrTail } = await runTool("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-map", "0:a:0", "-af", "ebur128=framelog=quiet", "-f", "null", "-"], { timeoutMs: 120_000, ...(signal ? { signal } : {}) });
  const found = [...stderrTail.matchAll(/I:\s+(-?\d+(?:\.\d+)?) LUFS/g)].at(-1);
  const lufs = found ? Number(found[1]) : Number.NaN;
  return lufs > -70 ? lufs : null;
}
