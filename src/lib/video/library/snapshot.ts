/**
 * The library's snapshot read from the analyses on disk (#417, B2 of #398).
 * For each media of the given collections, each analyser's newest published
 * version is read; a media is in the snapshot once it has a transcript and
 * shots. `createSourceLibrary()` validates what is read here, so a damaged
 * file is refused there, with the media named.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { Transcript } from "@/types/production";
import type { LibrarySnapshot, MediaAnalysis, SourceCollection, AnalyserIdentity } from "@/types/source-library";
import { CollectionStore } from "../media/collections";
import type { MediaLocation, MediaRecord, MediaRegistry } from "../media/registry";
import { analysed, hearsFilm, SHOTS, SHOTS_FILE, SPEECH, SUBTITLES, TRANSCRIPT_FILE, type ShotsOutput, type SpeechOutput, type SubtitlesOutput } from "./analysers";
import { SCENES_EFFORT, SCENES_FILE, SCENES_ID, SCENES_MODEL, sceneOf, scenesFit, scenesIdentity, type ScenesOutput } from "./scenes";

/** The largest analysis file read; a feature film's transcript is a few megabytes. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;

/** Orders analyser versions: whole numbers by value, anything else after them by text. */
function newer(a: string, b: string): boolean {
  const [x, y] = [/^\d+$/.test(a) ? Number(a) : NaN, /^\d+$/.test(b) ? Number(b) : NaN];
  if (!Number.isNaN(x) && !Number.isNaN(y)) return x > y;
  if (Number.isNaN(x) !== Number.isNaN(y)) return Number.isNaN(x);
  return a > b;
}

/** The newest published version of each analyser id for a media; a transcript heard from a track that is not the film's is passed over (#544). */
async function publishedVersions(registry: MediaRegistry, record: MediaRecord): Promise<Map<string, string>> {
  const newest = new Map<string, string>();
  const names = await readdir(path.join(/*turbopackIgnore: true*/ registry.filesDir(record), "analysis")).catch(() => [] as string[]);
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
    if (!hearsFilm({ id, version }, record)) continue;
    const known = newest.get(id);
    if (known === undefined || newer(version, known)) newest.set(id, version);
  }
  return newest;
}

async function readJson<T>(registry: MediaRegistry, record: MediaLocation, identity: AnalyserIdentity, file: string): Promise<T | null> {
  const where = path.join(/*turbopackIgnore: true*/ registry.filesDir(record), "analysis", encodeURIComponent(`${identity.id}@${identity.version}`), file);
  const size = await stat(where).then((s) => s.size, () => -1);
  if (size < 0 || size > MAX_FILE_BYTES) return null;
  try {
    return JSON.parse(await readFile(where, "utf-8")) as T;
  } catch {
    return null;
  }
}

const sameIdentity = (a: unknown, b: AnalyserIdentity) => !!a && typeof a === "object" && (a as AnalyserIdentity).id === b.id && (a as AnalyserIdentity).version === b.version;

/**
 * The media's scene summaries made from exactly this transcript and these
 * shots (#419), or null when none were: every published version is read, and
 * one whose recorded inputs differ, whose scenes do not fit the shots, or
 * whose folder is not the version its own prompt version, model, effort and
 * inputs name (`scenesIdentity`, so a file cannot claim a version other than its
 * folder's) is passed over, so a stale, damaged or mislabelled file never
 * refuses the library. Of several that fit, the newest prompt version is read
 * and, at that version, the one the current model wrote, each scene with the
 * contract's fields only. With `writtenBy`, summaries written after that time
 * are passed over.
 */
export async function readScenes(
  registry: MediaRegistry,
  record: MediaLocation,
  inputs: { transcript: AnalyserIdentity; shots: AnalyserIdentity },
  shots: ShotsOutput["shots"],
  writtenBy?: string
): Promise<{ scenes: MediaAnalysis["scenes"]; by: AnalyserIdentity } | null> {
  const names = await readdir(path.join(/*turbopackIgnore: true*/ registry.filesDir(record), "analysis")).catch(() => [] as string[]);
  let best: { scenes: MediaAnalysis["scenes"]; by: AnalyserIdentity; prompt: string; current: boolean } | null = null;
  for (const name of names) {
    let key: string;
    try {
      key = decodeURIComponent(name);
    } catch {
      continue;
    }
    if (!key.startsWith(`${SCENES_ID}@`) || key.length === SCENES_ID.length + 1) continue;
    const by: AnalyserIdentity = { id: SCENES_ID, version: key.slice(SCENES_ID.length + 1) };
    const output = await readJson<ScenesOutput>(registry, record, by, SCENES_FILE);
    if (!output || !sameIdentity(output.inputs?.transcript, inputs.transcript) || !sameIdentity(output.inputs?.shots, inputs.shots)) continue;
    if (writtenBy !== undefined && typeof output.writtenAt === "string" && output.writtenAt > writtenBy) continue;
    if (typeof output.promptVersion !== "string" || typeof output.model !== "string") continue;
    // A file records the effort it was made at; one written before that was recorded was made at the run's effort.
    const effort = typeof output.effort === "string" ? output.effort : SCENES_EFFORT;
    if (scenesIdentity(output.inputs.transcript, output.inputs.shots, output.model, output.promptVersion, effort).version !== by.version || !scenesFit(output.scenes, shots)) continue;
    // The newest prompt version, then the current model's, then the larger version, so the choice never depends on the order folders are listed in.
    const current = output.model === SCENES_MODEL;
    const better = !best || newer(output.promptVersion, best.prompt) || (output.promptVersion === best.prompt && (current !== best.current ? current : by.version > best.by.version));
    if (better) best = { scenes: output.scenes.map(sceneOf), by, prompt: output.promptVersion, current };
  }
  return best && { scenes: best.scenes, by: best.by };
}

/**
 * The media's transcript: from its own text subtitles when they hold one,
 * otherwise from speech recognition (#418), which runs only when there are
 * no text subtitles to read; null while neither has published one.
 */
async function readTranscript(
  registry: MediaRegistry,
  record: MediaLocation,
  versions: Map<string, string>
): Promise<{ transcript: Transcript; transcriptOrigin: MediaAnalysis["transcriptOrigin"]; by: AnalyserIdentity } | null> {
  const subtitlesVersion = versions.get(SUBTITLES.id);
  if (subtitlesVersion !== undefined) {
    const by: AnalyserIdentity = { id: SUBTITLES.id, version: subtitlesVersion };
    const output = await readJson<SubtitlesOutput>(registry, record, by, TRANSCRIPT_FILE);
    if (output?.transcript) return { transcript: output.transcript, transcriptOrigin: "subtitles", by };
  }
  const speechVersion = versions.get(SPEECH.id);
  if (speechVersion === undefined) return null;
  const by: AnalyserIdentity = { id: SPEECH.id, version: speechVersion };
  const output = await readJson<SpeechOutput>(registry, record, by, TRANSCRIPT_FILE);
  return output?.transcript ? { transcript: output.transcript, transcriptOrigin: "speech-recognition", by } : null;
}

/** One media's analysis as published, or null while its transcript or shots are missing. */
export async function readAnalysis(registry: MediaRegistry, mediaId: string, scenesWrittenBy?: string): Promise<MediaAnalysis | null> {
  const record = await registry.get(mediaId);
  if (!record || !analysed(record)) return null;
  const versions = await publishedVersions(registry, record);
  const shotsVersion = versions.get(SHOTS.id);
  if (shotsVersion === undefined) return null;
  const shotsBy: AnalyserIdentity = { id: SHOTS.id, version: shotsVersion };
  const heard = await readTranscript(registry, record, versions);
  const shots = await readJson<ShotsOutput>(registry, record, shotsBy, SHOTS_FILE);
  if (!heard || !Array.isArray(shots?.shots)) return null;
  const { transcript, transcriptOrigin, by: transcriptBy } = heard;
  const scenes = await readScenes(registry, record, { transcript: transcriptBy, shots: shotsBy }, shots.shots, scenesWrittenBy);
  return {
    mediaId,
    durationUs: record.facts.durationUs!,
    transcript,
    transcriptOrigin,
    shots: shots.shots,
    scenes: scenes?.scenes ?? [],
    analysers: { transcript: transcriptBy, shots: shotsBy, scenes: scenes?.by ?? null },
  };
}

/**
 * The library's snapshot: the collections as given, and the analysis of every media in them that has one. With
 * `scenesWrittenBy`, only the scene summaries there were at that time: they arrive by themselves, and a video in
 * production keeps reading its footage as it did when it was started.
 */
export async function readLibrarySnapshot(registry: MediaRegistry, collections: readonly SourceCollection[], scenesWrittenBy?: string): Promise<LibrarySnapshot> {
  const analyses: MediaAnalysis[] = [];
  for (const collection of collections) {
    for (const mediaId of collection.mediaIds) {
      const analysis = await readAnalysis(registry, mediaId, scenesWrittenBy);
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
