/**
 * The source library's analysers (#417, B2 of #398): each is a kind of media
 * job (`src/lib/video/media/jobs.ts`) that writes one analysis of an imported
 * video into `analysis/<analyser>@<version>/` in the media's files folder
 * (`MediaRegistry.filesDir`), built in scratch and moved there whole. A new version writes beside the old one and
 * never rewrites it; the library reads each analyser's newest version.
 */
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Transcript } from "@/types/production";
import type { AnalyserIdentity, Shot } from "@/types/source-library";
import type { JobFailure, JobKind } from "../media/jobs";
import type { MediaLocation, MediaRecord, MediaRegistry } from "../media/registry";
import { ioFailure } from "../media/io-failure";
import { ToolError } from "../media/tools";
import { detectShots, SCENE_THRESHOLD } from "./shots";
import { speechUnready, TooManyWords, transcribeSpeech, type SpeechOptions, type SpeechSource } from "./speech";
import { extractSubRip, parseSubRip, subtitleStreams, transcriptFromCues, type SubtitleStream } from "./subtitles";

export const SUBTITLES: AnalyserIdentity = { id: "creatorbrio.subtitles", version: "1" };
export const SHOTS: AnalyserIdentity = { id: "creatorbrio.shots", version: "1" };
/** Speech recognition, for videos without text subtitles (#418); the model it used is recorded in each transcript. It hears the file's first sound track. */
export const SPEECH: AnalyserIdentity = { id: "creatorbrio.speech", version: "1" };
/** What ends the version of speech heard from another track than the first. */
const LATER_TRACK = ".later-track";
/**
 * The same, for videos whose film sound is not the file's first track (#544). A version of its own, so the transcript of
 * every other video, and what was paid for and made from it, keeps the version it has.
 */
export const SPEECH_LATER_TRACK: AnalyserIdentity = { id: SPEECH.id, version: `${SPEECH.version}${LATER_TRACK}` };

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

/**
 * What speech recognition found: a transcript heard with `source`; for a
 * video without sound or in which no words were heard, a transcript with no
 * words (the contract's "a media with no speech"), saying why; and none for
 * a video whose text subtitles are its transcript.
 */
export interface SpeechOutput {
  source: SpeechSource | null;
  transcript: Transcript | null;
  /** Why no words were heard; null when some were. */
  none: "has-text-subtitles" | "no-audio" | "no-words" | null;
}

export interface ShotsOutput {
  threshold: number;
  shots: Shot[];
}

export function analyserKey(identity: AnalyserIdentity): string {
  return `${identity.id}@${identity.version}`;
}

/** The folder an analyser version's files are published in. */
export function analysisDir(registry: MediaRegistry, record: MediaLocation, key: string): string {
  return path.join(/*turbopackIgnore: true*/ registry.filesDir(record), "analysis", encodeURIComponent(key));
}

/** Analyses are for imported videos: generated media and sound or pictures alone have nothing to analyse. */
export function analysed(record: MediaRecord): boolean {
  return record.kind === "video" && record.provenance.origin.kind === "local-file" && Number.isInteger(record.facts.durationUs) && (record.facts.durationUs ?? 0) > 0;
}

/** Whether an analyser version is speech heard from another track than the file's first (#544). */
export function heardLaterTrack(by: AnalyserIdentity): boolean {
  return by.id === SPEECH.id && by.version.endsWith(LATER_TRACK);
}

/** Whether an analyser version reads the film's sound in this media: speech was heard either from the first track or from a later one, and the rest hear nothing. */
export function hearsFilm(by: AnalyserIdentity, record: MediaRecord): boolean {
  return by.id !== SPEECH.id || heardLaterTrack(by) === (record.facts.audio?.track ?? 0) > 0;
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
    if (error instanceof TooManyWords) return { failureClass: "permanent", code: "too_many_words", message: error.message };
    if (error instanceof ToolError) {
      if (error.reason === "missing") return { failureClass: "configuration", code: "tool_missing", message: error.message };
      if (error.reason === "timeout") return { failureClass: "transient", code: "timeout", message: error.message };
      if (error.reason === "aborted") return { failureClass: "transient", code: "interrupted", message: error.message };
      return { failureClass: "permanent", code: "tool_failed", message: what === "speech" ? "FFmpeg or whisper.cpp could not read this file's speech" : `FFmpeg could not read this file's ${what}` };
    }
    const io = ioFailure(error);
    if (io) return io;
    return { failureClass: "permanent", code: "internal_error", message: `the ${what} could not be analysed` };
  };
}

/** Moves a finished scratch folder into place as the analyser version's folder, replacing a copy an interrupted job left. */
async function publishDir(registry: MediaRegistry, record: MediaRecord, key: string, dir: string): Promise<void> {
  const target = analysisDir(registry, record, key);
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

/**
 * The speech analyser, as a media job kind: a video with a text subtitle
 * stream it could read is never transcribed, and one without sound has no
 * transcript. It hears the film's own sound, and `identity` says for which
 * videos: `SPEECH` or `SPEECH_LATER_TRACK`. `options` are for tests.
 */
export function speechAnalyser(identity: AnalyserIdentity = SPEECH, options: SpeechOptions = {}): JobKind<AnalysisSummary> {
  const key = analyserKey(identity);
  return {
    key,
    applies: (record) => analysed(record) && hearsFilm(identity, record),
    async build(record, original, dir, signal) {
      let output: SpeechOutput;
      if ((await subtitleStreams(original, signal)).length > 0) output = { source: null, transcript: null, none: "has-text-subtitles" };
      else if (!record.facts.audio) output = { source: null, transcript: await transcriptFromCues(record.mediaId, [], record.facts.durationUs!, "en", identity.id, signal), none: "no-audio" };
      else {
        const unready = await speechUnready(options.env);
        if (unready) throw new AnalysisFailure("configuration", unready.code, unready.message);
        const { transcript, source } = await transcribeSpeech(original, record.mediaId, record.facts.durationUs!, identity.id, signal, { tempDir: dir, audio: record.facts.audio, ...options });
        output = { source, transcript, none: transcript.words.length > 0 ? null : "no-words" };
      }
      await writeJson(dir, TRANSCRIPT_FILE, output);
      return { analyser: key, words: output.transcript?.words.length ?? 0, sentences: output.transcript?.utterances.length ?? 0, none: output.none };
    },
    publish: (registry, record, dir) => publishDir(registry, record, key, dir),
    classify: classifier("speech"),
  };
}

/** Every analyser the media jobs run, in the order they run for a media: speech, the slow one, last. */
export const ANALYSERS: readonly JobKind[] = [subtitlesAnalyser() as JobKind, shotsAnalyser() as JobKind, speechAnalyser() as JobKind, speechAnalyser(SPEECH_LATER_TRACK) as JobKind];
