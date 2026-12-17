/**
 * Synthetic films for the scene summary tests (#419): a transcript from
 * sentences, shots that tile a media, an imported video with its transcript
 * and shots published as the analysers leave them, and a collection.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { analyserKey, SHOTS, SHOTS_FILE, SUBTITLES, TRANSCRIPT_FILE } from "@/lib/video/library/analysers";
import { CollectionStore } from "@/lib/video/media/collections";
import { MediaRegistry } from "@/lib/video/media/registry";
import type { Transcript } from "@/types/production";
import type { Shot } from "@/types/source-library";

export const S = 1_000_000;
export const sceneMediaId = (n: number) => createHash("sha256").update(`scene media ${n}`).digest("hex");

/** A transcript from sentences of words, each word a quarter second. */
export function transcript(mediaId: string, sentences: { at: number; words: string[] }[]): Transcript {
  const words: Transcript["words"] = [];
  const utterances: Transcript["utterances"] = [];
  for (const sentence of sentences) {
    const ids = sentence.words.map((text, i) => {
      const wordId = `w${String(words.length + 1).padStart(6, "0")}`;
      words.push({ id: wordId, text, startUs: sentence.at + i * 250_000, endUs: sentence.at + (i + 1) * 250_000, kind: "word" });
      return wordId;
    });
    utterances.push({ id: `s${String(utterances.length + 1).padStart(5, "0")}`, wordIds: ids });
  }
  return { mediaId, engine: SUBTITLES.id, language: "en", words, utterances, corrections: [] };
}

/** Shots of `seconds` each, tiling the media. */
export function shotsOf(...seconds: number[]): Shot[] {
  let at = 0;
  return seconds.map((s, i) => {
    const shot = { id: `t${String(i + 1).padStart(5, "0")}`, startUs: at, endUs: at + s * S };
    at += s * S;
    return shot;
  });
}

export const DIALOGUE = [
  { at: 1 * S, words: ["You're", "a", "jerk,", "Thom."] },
  { at: 5 * S, words: ["Look", "Celia,", "we", "have", "to", "go."] },
  { at: 13 * S, words: ["Ready", "the", "laser."] },
];
export const SHOTS_A = shotsOf(4, 4, 4, 4);

export const objectDir = (dataDir: string, mediaId: string) => path.join(dataDir, "video-media", "objects", mediaId);

/** An imported video with its transcript and shots published, as the analysers leave them. */
export async function analysedFilm(dataDir: string, mediaId: string, shots: Shot[], sentences = DIALOGUE): Promise<void> {
  const dir = objectDir(dataDir, mediaId);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "record.json"),
    JSON.stringify({
      version: 2,
      mediaId,
      kind: "video",
      originalName: "film.mkv",
      extension: ".mkv",
      sizeBytes: 1,
      importedAt: "2026-12-17T00:00:00.000Z",
      facts: { kind: "video", container: "fixture", durationUs: shots[shots.length - 1].endUs },
      provenance: { origin: { kind: "local-file" }, rights: { status: "usable", basis: "person-supplied", licence: null, attribution: null, decidedBy: "person" } },
    })
  );
  const place = (key: string) => path.join(dir, "analysis", encodeURIComponent(key));
  await mkdir(place(analyserKey(SUBTITLES)), { recursive: true });
  await mkdir(place(analyserKey(SHOTS)), { recursive: true });
  await writeFile(path.join(place(analyserKey(SUBTITLES)), TRANSCRIPT_FILE), JSON.stringify({ stream: null, transcript: transcript(mediaId, sentences), none: null }));
  await writeFile(path.join(place(analyserKey(SHOTS)), SHOTS_FILE), JSON.stringify({ threshold: 0.3, shots }));
}

/** A collection holding `media`, in that order. */
export async function filmCollection(dataDir: string, media: string[], collectionId = "film"): Promise<void> {
  const store = new CollectionStore(new MediaRegistry({ dataDir }));
  await store.create({ id: collectionId, title: "A Film", rights: { basis: "open-licence", licence: "CC BY 3.0", credits: ["(CC) Example"], use: "publishable", note: null } });
  for (const mediaId of media) await store.addMedia(collectionId, mediaId);
}
