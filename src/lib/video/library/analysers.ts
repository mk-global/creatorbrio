/**
 * The source library's analysers (#417, B2 of #398): each is a kind of media
 * job (`src/lib/video/media/jobs.ts`) that writes one analysis of an imported
 * video into `objects/<mediaId>/analysis/<analyser>@<version>/`, built in
 * scratch and moved there whole. A new version writes beside the old one and
 * never rewrites it; the library reads each analyser's newest version.
 */
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Transcript } from "@/types/production";
import type { AnalyserIdentity, Shot } from "@/types/source-library";
import type { JobFailure, JobKind } from "../media/jobs";
import type { MediaRecord, MediaRegistry } from "../media/registry";
import { ioFailure } from "../media/io-failure";
import { ToolError } from "../media/tools";
import { detectShots, SCENE_THRESHOLD } from "./shots";
import { extractSubRip, parseSubRip, subtitleStreams, transcriptFromCues, type SubtitleStream } from "./subtitles";

export const SUBTITLES: AnalyserIdentity = { id: "creatorbrio.subtitles", version: "1" };
export const SHOTS: AnalyserIdentity = { id: "creatorbrio.shots", version: "1" };

/** The file each analyser writes. */
export const TRANSCRIPT_FILE = "transcript.json";
export const SHOTS_FILE = "shots.json";

/** What the subtitles analyser found: a transcript from one stream, or none, saying why. */
export interface SubtitlesOutput {
  stream: Pick<SubtitleStream, "index" | "codec" | "language"> | null;
  transcript: Transcript | null;
  /** Why there is no transcript; null when there is one. */
  none: "no-text-subtitles" | "no-words" | null;
}

export interface ShotsOutput {
  threshold: number;
  shots: Shot[];
}

export function analyserKey(identity: AnalyserIdentity): string {
  return `${identity.id}@${identity.version}`;
}

/** The folder an analyser version's files are published in. */
export function analysisDir(registry: MediaRegistry, mediaId: string, key: string): string {
  return path.join(/*turbopackIgnore: true*/ registry.objectDir(mediaId), "analysis", encodeURIComponent(key));
}

/** Analyses are for imported videos: generated media and sound or pictures alone have nothing to analyse. */
export function analysed(record: MediaRecord): boolean {
  return record.kind === "video" && record.provenance.origin.kind === "local-file" && Number.isInteger(record.facts.durationUs) && (record.facts.durationUs ?? 0) > 0;
}

/** A failure the analysers classify themselves. */
export class AnalysisFailure extends Error {
  constructor(
    readonly failureClass: JobFailure["failureClass"],
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "AnalysisFailure";
  }
}

function classifier(what: string): (error: unknown) => JobFailure {
  return (error) => {
    if (error instanceof AnalysisFailure) return { failureClass: error.failureClass, code: error.code, message: error.message };
    if (error instanceof ToolError) {
      if (error.reason === "missing") return { failureClass: "configuration", code: "tool_missing", message: error.message };
      if (error.reason === "timeout") return { failureClass: "transient", code: "timeout", message: error.message };
      if (error.reason === "aborted") return { failureClass: "transient", code: "interrupted", message: error.message };
      return { failureClass: "permanent", code: "tool_failed", message: `FFmpeg could not read this file's ${what}` };
    }
    const io = ioFailure(error);
    if (io) return io;
    return { failureClass: "permanent", code: "internal_error", message: `the ${what} could not be analysed` };
  };
}

/** Moves a finished scratch folder into place as the analyser version's folder, replacing a copy an interrupted job left. */
async function publishDir(registry: MediaRegistry, record: MediaRecord, key: string, dir: string): Promise<void> {
  const target = analysisDir(registry, record.mediaId, key);
  await mkdir(path.dirname(target), { recursive: true });
  await rm(target, { recursive: true, force: true });
  await rename(dir, target);
}

async function writeJson(dir: string, file: string, value: unknown): Promise<void> {
  await writeFile(path.join(/*turbopackIgnore: true*/ dir, file), JSON.stringify(value) + "\n", { mode: 0o644 });
}

/** The job's own record of what it wrote: counts only, never subtitle text. */
export type AnalysisSummary = { analyser: string; words?: number; sentences?: number; shots?: number; none?: string | null };

/** The subtitles analyser, as a media job kind; `identity` is the shipped one except in tests. */
export function subtitlesAnalyser(identity: AnalyserIdentity = SUBTITLES): JobKind<AnalysisSummary> {
  const key = analyserKey(identity);
  return {
    key,
    applies: analysed,
    async build(record, original, dir, signal) {
      const streams = await subtitleStreams(original, signal);
      let output: SubtitlesOutput = { stream: null, transcript: null, none: "no-text-subtitles" };
      if (streams.length > 0) {
        const stream = streams[0];
        const cues = parseSubRip(await extractSubRip(original, stream, signal));
        const transcript = await transcriptFromCues(record.mediaId, cues, record.facts.durationUs!, stream.language, identity.id, signal);
        const chosen = { index: stream.index, codec: stream.codec, language: stream.language };
        output = transcript.words.length > 0 ? { stream: chosen, transcript, none: null } : { stream: chosen, transcript: null, none: "no-words" };
      }
      await writeJson(dir, TRANSCRIPT_FILE, output);
      return { analyser: key, words: output.transcript?.words.length ?? 0, sentences: output.transcript?.utterances.length ?? 0, none: output.none };
    },
    publish: (registry, record, dir) => publishDir(registry, record, key, dir),
    classify: classifier("subtitles"),
  };
}

/** The shots analyser, as a media job kind; `identity` is the shipped one except in tests. */
export function shotsAnalyser(identity: AnalyserIdentity = SHOTS): JobKind<AnalysisSummary> {
  const key = analyserKey(identity);
  return {
    key,
    applies: analysed,
    async build(record, original, dir, signal) {
      const shots = await detectShots(original, record.facts.durationUs!, signal);
      await writeJson(dir, SHOTS_FILE, { threshold: SCENE_THRESHOLD, shots } satisfies ShotsOutput);
      return { analyser: key, shots: shots.length };
    },
    publish: (registry, record, dir) => publishDir(registry, record, key, dir),
    classify: classifier("pictures"),
  };
}

/** Every analyser the media jobs run, in the order they run for a media. */
export const ANALYSERS: readonly JobKind[] = [subtitlesAnalyser() as JobKind, shotsAnalyser() as JobKind];
