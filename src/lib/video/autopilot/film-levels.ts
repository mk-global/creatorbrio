/**
 * How loud and how tonal a stretch of a file's sound is over time (#582),
 * measured on this computer from the samples FFmpeg decodes, to choose the
 * steady sound under a passage (`room-tone.ts`). Only the stretch is read, once,
 * from the film's own sound track.
 */
import { soundStream, type AudioFacts } from "@/lib/video/media/facts";
import { fileUrl, runTool } from "@/lib/video/media/tools";
import type { SourceRange } from "@/types/production";
import { LEVEL_STEP_S, type Heard } from "./room-tone";
import { BEEPS, NOTES, tonality } from "./tonal";

/** Holds what is below 8 kHz, so all of BEEPS. */
const RATE = 16_000;
const STEP = Math.round(RATE * LEVEL_STEP_S);
/** A stretch is a few seconds long, so one that takes longer is on a drive that does not answer. */
const TIMEOUT_MS = 20_000;
/** What a step without any sound counts as, in dBFS. */
const SILENT_DBFS = -100;

/** The RMS level of each LEVEL_STEP_S of a stretch, in dBFS, and how tonal it is; nothing in any of them when there is no sound in it. Fails as `runTool` does. */
export async function measureLevels(file: string, audio: AudioFacts, range: Pick<SourceRange, "inUs" | "outUs">, signal?: AbortSignal): Promise<Heard> {
  const chunks: Buffer[] = [];
  const args = ["-nostdin", "-v", "error", "-ss", `${range.inUs}us`, "-i", fileUrl(file), "-t", `${range.outUs - range.inUs}us`, "-map", `0:${soundStream(audio)}`, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"];
  await runTool("ffmpeg", args, { timeoutMs: TIMEOUT_MS, onStdout: (chunk) => chunks.push(chunk), ...(signal ? { signal } : {}) });
  const pcm = Buffer.concat(chunks);
  const samples = Float64Array.from({ length: Math.floor(pcm.length / 2) }, (_, i) => pcm.readInt16LE(i * 2) / 32_768);
  const levels = Array.from({ length: Math.floor(samples.length / STEP) }, (_, step) => {
    const sum = samples.subarray(step * STEP, (step + 1) * STEP).reduce((total, x) => total + x * x, 0);
    return Math.max(SILENT_DBFS, 10 * Math.log10(sum / STEP + 1e-12));
  });
  return { levels, tones: tonality(samples, RATE, NOTES), beeps: tonality(samples, RATE, BEEPS) };
}
