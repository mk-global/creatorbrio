/**
 * A finished video as Claude can watch it (#584): a picture every second and
 * a half on contact sheets, each with its time, and how loud it is. Made from
 * the video itself, so what the plan did not mean to show is seen too: a black
 * picture, another person, a face held too long. Nothing of it is kept.
 */
import path from "node:path";
import { probeFile } from "@/lib/video/media/facts";
import { fileUrl, runTool } from "@/lib/video/media/tools";
import type { ContentBlock } from "@/lib/video/library/understanding/caller";
import { asReference, videoSheets } from "@/lib/video/motion/reference";

/** The most pictures one watching holds, on sheets of sixteen: a video of half an hour is then seen every three seconds. */
const PICTURES = 640;
const EVERY_S = 1.5;
const ON_SHEET = 16;
/** Large enough to read a face and a caption, four across. */
const BOX = { w: 380, h: 380 } as const;

/** How many pictures a watching of a video this long holds: how long its reading may take follows them (`lookLimits`). */
export const picturesShown = (seconds: number): number => Math.min(PICTURES, Math.ceil(seconds / EVERY_S));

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

/**
 * What a review is given of the finished video at `file`, beside the cut in
 * writing. The file is one the server rendered, in its own data folder, which
 * the registry rightly refuses of a person: so it is read directly.
 */
export async function watchVideo(file: string, signal: AbortSignal): Promise<ContentBlock[]> {
  const video = await asReference(file, path.basename(file), await probeFile(file, signal));
  const seconds = video.durationUs / 1e6;
  const every = Math.max(EVERY_S, seconds / PICTURES);
  const [sheets, db] = await Promise.all([videoSheets(video, { every, most: PICTURES, onSheet: ON_SHEET, box: BOX, label: at }, signal), levels(file, seconds, signal)]);
  const quiet = silences(db);
  return [
    { type: "text", text: `THE FINISHED VIDEO, ${at(seconds)} long, a picture every ${every.toFixed(1)} seconds, left to right and down, each under its time.\nHow loud each half second is, in dB, from 0:00: ${db.join(" ")}\nNothing at all is heard: ${quiet.join(", ") || "nowhere"}` },
    ...sheets.flatMap((s): ContentBlock[] => [
      { type: "text", text: `Sheet ${s.code}, from ${at(s.from)}:` },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: s.bytes.toString("base64") } },
    ]),
  ];
}
