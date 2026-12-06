/**
 * Narration transcripts (#348, under #274): the word timings of each take
 * automatic production bought, kept beside the production as side files,
 * content-addressed by the take's media id (the SHA-256 of its audio):
 *
 *   data/video/<productionId>/transcripts/<mediaId>.json
 *
 * The same audio always has the same words, so an undo that brings a take
 * back brings back exactly its timings, and a file is written once and never
 * changed. Only the production-service writes them; the compiler's callers
 * read them (`takeWordsOf`), so the compiler knows what each take says. The
 * production store's collection does not touch this folder, and nothing here
 * is served over HTTP.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { TakeWord, TakeWords } from "@/lib/video/production/narration";
import { ID_PATTERN } from "@/lib/video/production/primitives";
import type { Production, Transcript } from "@/types/production";

const MEDIA_ID = /^[0-9a-f]{64}$/;
/** More words than any take the captions could show (CAPTION_LIMITS.words is 1,500 a clip); a file past it is not a transcript. */
const MAX_WORDS = 20_000;

function fileFor(storeRoot: string, productionId: string, mediaId: string): string {
  if (!ID_PATTERN.test(productionId)) throw new Error("not a production id");
  if (!MEDIA_ID.test(mediaId)) throw new Error("not a media id");
  return path.join(/*turbopackIgnore: true*/ storeRoot, productionId, "transcripts", `${mediaId}.json`);
}

/** Whether a value is a narration transcript of `mediaId`: words in order, each with text and a span in whole microseconds. */
export function isTranscript(value: unknown, mediaId: string): value is Transcript {
  if (typeof value !== "object" || value === null) return false;
  const t = value as Record<string, unknown>;
  if (t.mediaId !== mediaId || typeof t.engine !== "string" || typeof t.language !== "string") return false;
  if (!Array.isArray(t.words) || t.words.length === 0 || t.words.length > MAX_WORDS || !Array.isArray(t.utterances) || !Array.isArray(t.corrections)) return false;
  let last = 0;
  for (const w of t.words as unknown[]) {
    if (typeof w !== "object" || w === null) return false;
    const x = w as Record<string, unknown>;
    if (typeof x.id !== "string" || typeof x.text !== "string" || x.text.trim() === "" || /\s/u.test(x.text) || x.kind !== "word") return false;
    if (!Number.isSafeInteger(x.startUs) || !Number.isSafeInteger(x.endUs) || (x.startUs as number) < last || (x.endUs as number) < (x.startUs as number)) return false;
    last = x.startUs as number;
  }
  return true;
}

/** Stores a take's transcript under its media id; storing it again changes nothing. */
export async function writeTranscript(storeRoot: string, productionId: string, transcript: Transcript): Promise<void> {
  if (!isTranscript(transcript, transcript.mediaId)) throw new Error("not a narration transcript");
  const file = fileFor(storeRoot, productionId, transcript.mediaId);
  if ((await readTranscript(storeRoot, productionId, transcript.mediaId)) !== null) return;
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(transcript), { encoding: "utf8", mode: 0o600 });
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** A take's transcript, or null when there is none or the file is not one. */
export async function readTranscript(storeRoot: string, productionId: string, mediaId: string): Promise<Transcript | null> {
  let raw: string;
  try {
    raw = await readFile(fileFor(storeRoot, productionId, mediaId), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const value: unknown = JSON.parse(raw);
    return isTranscript(value, mediaId) ? value : null;
  } catch {
    return null;
  }
}

/** A transcript's words as the compiler reads them. */
export function wordsOf(transcript: Transcript): TakeWord[] {
  return transcript.words.map((w) => ({ text: w.text, startUs: w.startUs, endUs: w.endUs }));
}

/**
 * The words of every take the production's audio clips use, by media id: what
 * the compiler is given to decide what each take says (#348). A clip whose
 * media has no transcript here is simply absent, and the compiler treats a
 * narration take it has no words for as one it cannot vouch for.
 */
export async function takeWordsOf(storeRoot: string, production: Production): Promise<TakeWords> {
  const ids = new Set<string>();
  for (const track of production.timeline.tracks) if (track.kind === "audio") for (const clip of track.clips) ids.add(clip.source.mediaId);
  const words = new Map<string, readonly TakeWord[]>();
  for (const mediaId of ids) {
    if (!MEDIA_ID.test(mediaId)) continue;
    const transcript = await readTranscript(storeRoot, production.id, mediaId);
    if (transcript) words.set(mediaId, wordsOf(transcript));
  }
  return words;
}
