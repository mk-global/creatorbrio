/**
 * Speech recognition for videos without text subtitles (#418, B2 of #398):
 * whisper.cpp, run locally like FFmpeg through the media tools' runner (no
 * shell, a deadline per step, bounded output, the job's abort), with the
 * model the operator names in CREATORBRIO_WHISPER_MODEL.
 *
 * The sound is extracted once to 16 kHz mono, on the media's own timeline,
 * and read in segments of about ten minutes, each its own file, cut inside a
 * silence so no word is split between two segments (`cutPoints`). Word times near a window's edge are too
 * loose for any rule that splits words by their times (a word heard in two
 * overlapping windows comes back at different times), and given the whole
 * file and a window, whisper.cpp reads past the window's end. The words
 * become one cue each for the subtitles' transcript builder, so a speech
 * transcript and a subtitles transcript follow the same rules.
 *
 * Narration's whisper.cpp wrapper (Session A's) is sized for one take; this
 * runner is the media's own, sized for a film.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Transcript } from "@/types/production";
import type { HeardWord } from "../narration/alignment";
import { parseWhisperWords, WHISPER_MODEL_ENV } from "../narration/whisper";
import { soundStream, type AudioFacts } from "../media/facts";
import { fileUrl, runTool, toolPath } from "../media/tools";
import { transcriptFromCues, type Cue } from "./subtitles";

/** How much sound one whisper.cpp call reads, and how far from its nominal end a silence to cut in is looked for. */
export const SEGMENT_MS = 10 * 60 * 1000;
export const SEARCH_MS = 60 * 1000;

/** What counts as a silence to cut in: quieter than this for at least this long; the looser one where a soundtrack leaves none. */
const SILENCE = { db: -35, seconds: 0.3 };
const QUIET = { db: -25, seconds: 0.15 };

/** No segment is longer than this many nominal segments: where no quiet is found by then, it is cut anyway. */
export const MAX_SEGMENT_FACTOR = 2;

/** The most whisper.cpp may print for one segment; a word line is about 50 bytes. */
const MAX_SEGMENT_OUTPUT = 4 * 1024 * 1024;

/** The language read; other languages are out of scope (#418). */
export const SPEECH_LANGUAGE = "en";

/** whisper.cpp heard more words in one segment than one segment can hold: not speech it can read. */
export class TooManyWords extends Error {
  constructor() {
    super("whisper.cpp heard more words in one segment than it can hold");
    this.name = "TooManyWords";
  }
}

export interface SpeechOptions {
  segmentMs?: number;
  searchMs?: number;
  env?: Readonly<Record<string, string | undefined>>;
  /** Where the extracted sound is kept while it is read; the system's temporary folder when absent. */
  tempDir?: string;
  /** The sound to hear, as the media's facts name it; the file's first when absent. */
  audio?: Pick<AudioFacts, "track">;
}

/** What the transcript was heard with. */
export interface SpeechSource {
  engine: "whisper.cpp";
  /** whisper.cpp's own version line, when it prints one. */
  engineVersion: string | null;
  model: string;
  modelSha256: string;
  segmentMs: number;
  /** Where each segment after the first begins, in milliseconds. */
  cutsMs: number[];
}

/** Why speech recognition cannot run here, as the job's configuration failure; null when it can. */
export async function speechUnready(env: Readonly<Record<string, string | undefined>> = process.env): Promise<{ code: "tool_missing" | "model_missing"; message: string } | null> {
  if (!toolPath("whisper-cli")) return { code: "tool_missing", message: "whisper.cpp (whisper-cli) is not installed" };
  const model = env[WHISPER_MODEL_ENV]?.trim() ?? "";
  if (!model) return { code: "model_missing", message: `no whisper.cpp model is set up: set ${WHISPER_MODEL_ENV} to a ggml model file and restart CreatorBrio` };
  if (!path.isAbsolute(model)) return { code: "model_missing", message: `${WHISPER_MODEL_ENV} must be an absolute path` };
  const isFile = await stat(model).then((s) => s.isFile(), () => false);
  if (!isFile) return { code: "model_missing", message: `the whisper.cpp model named by ${WHISPER_MODEL_ENV} is not a file` };
  return null;
}

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** How long the extracted sound lasts, in milliseconds. */
async function lengthMs(wav: string, signal: AbortSignal): Promise<number> {
  const { stdout } = await runTool("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", wav], { timeoutMs: 30_000, signal });
  const seconds = Number(stdout.trim());
  return Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds * 1000) : 0;
}

async function engineVersion(signal: AbortSignal): Promise<string | null> {
  const { stdout, stderrTail } = await runTool("whisper-cli", ["--version"], { timeoutMs: 10_000, signal }).catch(() => ({ stdout: "", stderrTail: "" }));
  const line = `${stdout}\n${stderrTail}`.split(/\r?\n/u).find((l) => /version/i.test(l));
  return line ? line.trim().slice(0, 120) : null;
}

export interface Silence {
  startMs: number;
  endMs: number;
}

/** The silences in FFmpeg's `silencedetect` report, in order. */
export function parseSilences(report: string): Silence[] {
  const out: Silence[] = [];
  let start: number | null = null;
  for (const line of report.split(/\r?\n/u)) {
    const begins = /silence_start: (-?\d+(?:\.\d+)?)/u.exec(line);
    if (begins) start = Math.max(0, Math.round(Number(begins[1]) * 1000));
    const ends = /silence_end: (\d+(?:\.\d+)?)/u.exec(line);
    if (ends && start !== null) {
      out.push({ startMs: start, endMs: Math.round(Number(ends[1]) * 1000) });
      start = null;
    }
  }
  return out;
}

/**
 * Where a media of `durationMs` is cut into segments, inside a silence so no
 * word is split, and never more than MAX_SEGMENT_FACTOR segments apart: near
 * every `segmentMs`, at the middle of the longest `silences` within
 * `searchMs` of it, else of the longest `quiet` (a looser threshold, for a
 * soundtrack that is never silent) there, else at the first of either after
 * it and before the longest segment ends, else where the longest segment
 * ends, which may split a word. Cuts are strictly increasing and inside the media.
 */
export function cutPoints(durationMs: number, segmentMs: number, searchMs: number, silences: readonly Silence[], quiet: readonly Silence[] = []): number[] {
  const cuts: number[] = [];
  const middle = (s: Silence) => Math.round((s.startMs + s.endMs) / 2);
  const longest = (list: readonly Silence[]) => list.reduce<Silence | null>((best, s) => (!best || s.endMs - s.startMs > best.endMs - best.startMs ? s : best), null);
  let last = 0;
  for (let nominal = segmentMs; nominal < durationMs; nominal = last + segmentMs) {
    const limit = last + MAX_SEGMENT_FACTOR * segmentMs;
    if (durationMs <= limit && ![...silences, ...quiet].some((s) => middle(s) > last && middle(s) < durationMs)) break;
    const within = (list: readonly Silence[]) => list.filter((s) => middle(s) > last && middle(s) < Math.min(durationMs, limit));
    const near = (list: readonly Silence[]) => within(list).filter((s) => Math.abs(middle(s) - nominal) <= searchMs);
    const after = [...within(silences), ...within(quiet)].filter((s) => middle(s) > nominal).sort((x, y) => middle(x) - middle(y))[0] ?? null;
    const chosen = longest(near(silences)) ?? longest(near(quiet)) ?? after;
    const cut = chosen ? middle(chosen) : limit;
    if (cut >= durationMs) break;
    cuts.push(cut);
    last = cut;
  }
  return cuts;
}

/** The longest annotation whisper.cpp writes for a sound, in words, such as "(speaking in foreign language)". */
const MAX_ANNOTATION_WORDS = 8;

/**
 * The words actually spoken: whisper.cpp's annotations of sounds, in square
 * brackets or parentheses over one or more of its words ("[MUSIC PLAYING]",
 * "(suspenseful music)"), and music notes, are left out. An opening bracket
 * that does not close within MAX_ANNOTATION_WORDS words is kept as speech.
 */
export function spokenWords<W extends { text: string }>(words: readonly W[]): W[] {
  const out: W[] = [];
  for (let i = 0; i < words.length; i++) {
    const text = words[i].text.trim();
    if (/^[♪♫]+$/u.test(text)) continue;
    const open = text.startsWith("[") ? "]" : text.startsWith("(") ? ")" : null;
    if (open) {
      let end = -1;
      for (let j = i; j < Math.min(words.length, i + MAX_ANNOTATION_WORDS); j++) {
        if (words[j].text.trim().replace(/[.,!?;:]+$/u, "").endsWith(open)) {
          end = j;
          break;
        }
      }
      if (end >= 0) {
        i = end;
        continue;
      }
    }
    out.push(words[i]);
  }
  return out;
}

/**
 * The words spoken in one short 16 kHz mono WAV file, each with when it was
 * heard in milliseconds into the file, read with `model` as every speech
 * transcript is: English, one word per segment, no text from one window
 * conditioning the next (`-mc 0`, which keeps whisper.cpp from repeating a
 * line through music), and whisper.cpp's annotations of sounds left out.
 * Throws a ToolError for the tool's own failures and `TooManyWords` past the
 * output bound; the caller checks `speechUnready` first.
 */
export async function hearSpeech(file: string, model: string, lengthMs: number, signal: AbortSignal): Promise<HeardWord[]> {
  // A generous bound: whisper.cpp reads a medium model faster than real time on the machines CreatorBrio runs on.
  const { stdout } = await runTool("whisper-cli", ["-m", model, "-f", file, "-ml", "1", "-sow", "-mc", "0", "-np", "-l", SPEECH_LANGUAGE], {
    timeoutMs: Math.max(300_000, lengthMs * 3),
    maxStdout: MAX_SEGMENT_OUTPUT,
    signal,
  });
  const heard = parseWhisperWords(stdout);
  if (heard === null) throw new TooManyWords();
  return spokenWords(heard);
}

/** When a word heard from `startMs` to `endMs` starts: at the end of a silence it starts in and outlasts, or as heard. */
export function speechAfter(silences: readonly Silence[], startMs: number, endMs: number): number {
  const inside = silences.find((s) => s.startMs <= startMs && startMs < s.endMs);
  return inside && inside.endMs < endMs ? inside.endMs : startMs;
}

/**
 * The media's speech as a transcript, read with the configured model, and
 * what it was read with. Throws a ToolError for the tools' own failures; the
 * caller checks `speechUnready` first.
 */
export async function transcribeSpeech(
  original: string,
  mediaId: string,
  durationUs: number,
  engine: string,
  signal: AbortSignal,
  options: SpeechOptions = {}
): Promise<{ transcript: Transcript; source: SpeechSource }> {
  const env = options.env ?? process.env;
  const model = (env[WHISPER_MODEL_ENV] ?? "").trim();
  const segmentMs = options.segmentMs ?? SEGMENT_MS;
  const searchMs = options.searchMs ?? SEARCH_MS;
  const durationMs = Math.ceil(durationUs / 1000);
  const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ options.tempDir ?? tmpdir(), "creatorbrio-speech-"));
  try {
    const wav = path.join(dir, "speech.wav");
    // One pass over the sound, bounded by the film's length: FFmpeg decodes far faster than real time.
    // first_pts=0 keeps the media's timeline: a sound stream that starts late is padded with silence, not moved to 0.
    await runTool("ffmpeg", ["-nostdin", "-v", "error", "-i", fileUrl(original), "-map", `0:${soundStream(options.audio)}`, "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], {
      timeoutMs: Math.max(120_000, durationMs),
      signal,
    });
    // The sound may end before the picture: nothing is read past its end.
    const soundMs = Math.min(durationMs, await lengthMs(wav, signal));
    const detect = async (level: { db: number; seconds: number }) =>
      parseSilences(
        (
          await runTool("ffmpeg", ["-nostdin", "-hide_banner", "-i", wav, "-af", `silencedetect=noise=${level.db}dB:d=${level.seconds}`, "-f", "null", "-"], {
            timeoutMs: Math.max(120_000, durationMs),
            stderrTailBytes: 16 * 1024 * 1024,
            signal,
          })
        ).stderrTail
      );
    const silences = await detect(SILENCE);
    const quiet = await detect(QUIET);
    const cutsMs = cutPoints(soundMs, segmentMs, searchMs, silences, quiet);
    const bounds = [0, ...cutsMs, soundMs];
    const cues: Cue[] = [];
    let previousUs = 0;
    for (let i = 0; i + 1 < bounds.length; i++) {
      // A segment's file starts where the silence it begins in ends: whisper.cpp dates its first words from the file's start.
      const to = bounds[i + 1];
      const from = Math.min(to, silences.find((s) => s.startMs <= bounds[i] && bounds[i] < s.endMs)?.endMs ?? bounds[i]);
      if (to - from < 100) continue;
      // Each segment is its own file: given the whole file and a window, whisper.cpp reads past the window's end.
      const part = path.join(dir, "segment.wav");
      await runTool("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", wav, "-ss", `${from}ms`, "-t", `${to - from}ms`, "-c:a", "pcm_s16le", part], { timeoutMs: 120_000, signal });
      for (const word of await hearSpeech(part, model, to - from, signal)) {
        // Times are the segment's own; they are held inside it and in order, whatever whisper.cpp reported,
        // and a word said to start in a silence it outlasts starts where the silence ends (whisper.cpp dates a
        // segment's first word from the segment's start).
        const heardFrom = speechAfter(silences, from + word.startMs, from + word.endMs);
        const startUs = Math.max(previousUs, Math.min(to * 1000, heardFrom * 1000));
        const endUs = Math.max(startUs, Math.min(to * 1000, durationUs, (from + word.endMs) * 1000));
        cues.push({ startUs, endUs, text: word.text });
        previousUs = startUs;
      }
    }
    const transcript = await transcriptFromCues(mediaId, cues, durationUs, SPEECH_LANGUAGE, engine, signal);
    const source: SpeechSource = {
      engine: "whisper.cpp",
      engineVersion: await engineVersion(signal),
      model: path.basename(model),
      modelSha256: await sha256(model),
      segmentMs,
      cutsMs,
    };
    return { transcript, source };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
