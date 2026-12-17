/**
 * The library's snapshot read from the analyses on disk (#417, B2 of #398).
 * For each media of the given collections, each analyser's newest published
 * version is read; a media is in the snapshot once it has a transcript and
 * shots. `createSourceLibrary()` validates what is read here, so a damaged
 * file is refused there, with the media named.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { LibrarySnapshot, MediaAnalysis, SourceCollection, AnalyserIdentity } from "@/types/source-library";
import { CollectionStore } from "../media/collections";
import type { MediaRegistry } from "../media/registry";
import { analysed, SHOTS, SHOTS_FILE, SUBTITLES, TRANSCRIPT_FILE, type ShotsOutput, type SubtitlesOutput } from "./analysers";

/** The largest analysis file read; a feature film's transcript is a few megabytes. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;

/** Orders analyser versions: whole numbers by value, anything else after them by text. */
function newer(a: string, b: string): boolean {
  const [x, y] = [/^\d+$/.test(a) ? Number(a) : NaN, /^\d+$/.test(b) ? Number(b) : NaN];
  if (!Number.isNaN(x) && !Number.isNaN(y)) return x > y;
  if (Number.isNaN(x) !== Number.isNaN(y)) return Number.isNaN(x);
  return a > b;
}

/** The newest published version of each analyser id for a media. */
async function publishedVersions(registry: MediaRegistry, mediaId: string): Promise<Map<string, string>> {
  const newest = new Map<string, string>();
  const names = await readdir(path.join(/*turbopackIgnore: true*/ registry.objectDir(mediaId), "analysis")).catch(() => [] as string[]);
  for (const name of names) {
    let key: string;
    try {
      key = decodeURIComponent(name);
    } catch {
      continue;
    }
    const at = key.lastIndexOf("@");
    if (at <= 0 || at === key.length - 1) continue;
    const [id, version] = [key.slice(0, at), key.slice(at + 1)];
    const known = newest.get(id);
    if (known === undefined || newer(version, known)) newest.set(id, version);
  }
  return newest;
}

async function readJson<T>(registry: MediaRegistry, mediaId: string, identity: AnalyserIdentity, file: string): Promise<T | null> {
  const where = path.join(/*turbopackIgnore: true*/ registry.objectDir(mediaId), "analysis", encodeURIComponent(`${identity.id}@${identity.version}`), file);
  const size = await stat(where).then((s) => s.size, () => -1);
  if (size < 0 || size > MAX_FILE_BYTES) return null;
  try {
    return JSON.parse(await readFile(where, "utf-8")) as T;
  } catch {
    return null;
  }
}

/** One media's analysis as published, or null while its transcript or shots are missing. */
export async function readAnalysis(registry: MediaRegistry, mediaId: string): Promise<MediaAnalysis | null> {
  const record = await registry.get(mediaId);
  if (!record || !analysed(record)) return null;
  const versions = await publishedVersions(registry, mediaId);
  const subtitlesVersion = versions.get(SUBTITLES.id);
  const shotsVersion = versions.get(SHOTS.id);
  if (subtitlesVersion === undefined || shotsVersion === undefined) return null;
  const transcriptBy: AnalyserIdentity = { id: SUBTITLES.id, version: subtitlesVersion };
  const shotsBy: AnalyserIdentity = { id: SHOTS.id, version: shotsVersion };
  const subtitles = await readJson<SubtitlesOutput>(registry, mediaId, transcriptBy, TRANSCRIPT_FILE);
  const shots = await readJson<ShotsOutput>(registry, mediaId, shotsBy, SHOTS_FILE);
  if (!subtitles?.transcript || !Array.isArray(shots?.shots)) return null;
  return {
    mediaId,
    durationUs: record.facts.durationUs!,
    transcript: subtitles.transcript,
    transcriptOrigin: "subtitles",
    shots: shots.shots,
    scenes: [],
    analysers: { transcript: transcriptBy, shots: shotsBy, scenes: null },
  };
}

/** The library's snapshot: the collections as given, and the analysis of every media in them that has one. */
export async function readLibrarySnapshot(registry: MediaRegistry, collections: readonly SourceCollection[]): Promise<LibrarySnapshot> {
  const analyses: MediaAnalysis[] = [];
  for (const collection of collections) {
    for (const mediaId of collection.mediaIds) {
      const analysis = await readAnalysis(registry, mediaId);
      if (analysis) analyses.push(analysis);
    }
  }
  return { collections: [...collections], analyses };
}

/**
 * The library's snapshot over the collections people created (#420): the
 * collection store's, each with the media its records name, so a media in no
 * collection is left out.
 */
export async function readStoredLibrarySnapshot(registry: MediaRegistry): Promise<LibrarySnapshot> {
  return readLibrarySnapshot(registry, await new CollectionStore(registry).list());
}
