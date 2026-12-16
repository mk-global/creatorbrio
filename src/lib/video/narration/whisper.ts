/**
 * whisper.cpp, the operator's speech recognizer (#348, #349): it checks that
 * a take says its scene's words (the narration check), and times the words of
 * a take whose engine gives no timings (the local engine). It runs through the
 * media tools' runner, with the provider keys removed from its environment,
 * after FFmpeg resamples the take to the 16 kHz mono WAV it reads; its output
 * is bounded and treated as data.
 */
import { statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runTool, toolPath } from "@/lib/video/media/tools";
import type { HeardWord } from "./alignment";

/** The whisper.cpp model: an absolute path to a ggml model file. */
export const WHISPER_MODEL_ENV = "CREATORBRIO_WHISPER_MODEL";
const TRANSCRIBE_TIMEOUT_MS = 5 * 60_000;
/** The most of whisper.cpp's word-by-word output read, and the most words kept from it. */
const MAX_WORDS_OUTPUT = 2 * 1024 * 1024;
export const MAX_HEARD_WORDS = 20_000;
/** The most characters of one heard word kept: a longer one is not a word anyone said. */
const MAX_HEARD_WORD_CHARS = 64;

export type Readiness = { ok: true; identity: string } | { ok: false; reason: string };

export interface Transcriber {
  /** Whether the check can run here, and what identifies its transcription (tool and model) for the check's fingerprint. */
  ready(): Promise<Readiness>;
  /** The words heard in the audio file. */
  transcribe(file: string, signal?: AbortSignal): Promise<string>;
}

/** Times the words of a take (#349). */
export interface WordTranscriber {
  /** Whether it can run here, answered at once; the reason names settings, never a path. */
  readiness(): Readiness;
  /** The words heard in a WAV take, each with when it was heard. */
  words(wav: Buffer, signal?: AbortSignal): Promise<HeardWord[]>;
}

type Env = Readonly<Record<string, string | undefined>>;

/** Whether whisper.cpp, FFmpeg and the model named by WHISPER_MODEL_ENV are here, and the transcriber's identity when they are. */
export function whisperReadiness(env: Env = process.env): Readiness {
  const model = env[WHISPER_MODEL_ENV]?.trim() ?? "";
  if (!toolPath("whisper-cli")) return { ok: false, reason: "whisper.cpp (whisper-cli) is not installed" };
  if (!toolPath("ffmpeg")) return { ok: false, reason: "FFmpeg is not installed, so the narration cannot be prepared for whisper.cpp" };
  if (!model) return { ok: false, reason: `no whisper.cpp model is set up: set ${WHISPER_MODEL_ENV} to a ggml model file and restart CreatorBrio` };
  if (!path.isAbsolute(model)) return { ok: false, reason: `${WHISPER_MODEL_ENV} must be an absolute path` };
  let size: number | null = null;
  try {
    const info = statSync(/*turbopackIgnore: true*/ model);
    if (info.isFile()) size = info.size;
  } catch {
    size = null;
  }
  if (size === null) return { ok: false, reason: `the whisper.cpp model named by ${WHISPER_MODEL_ENV} is not a file` };
  return { ok: true, identity: `whisper.cpp:${path.basename(model)}:${size}` };
}

const TIME = String.raw`(\d{2,}):(\d{2}):(\d{2})[.,](\d{3})`;
const SEGMENT = new RegExp(String.raw`^\[${TIME} --> ${TIME}\]\s?(.*)$`);
const ms = (h: string, m: string, s: string, milli: string) => ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(milli);

/**
 * The words in whisper.cpp's output with one segment per word (`-ml 1 -sow`):
 * `[hh:mm:ss.mmm --> hh:mm:ss.mmm]  word` per line. Lines of any other form
 * are passed over; each word is cut to MAX_HEARD_WORD_CHARS; null when there
 * are more than MAX_HEARD_WORDS.
 */
export function parseWhisperWords(stdout: string): HeardWord[] | null {
  const words: HeardWord[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const match = SEGMENT.exec(line.trim());
    if (!match) continue;
    const text = [...match[9].trim()].slice(0, MAX_HEARD_WORD_CHARS).join("");
    if (text === "") continue;
    if (words.length === MAX_HEARD_WORDS) return null;
    words.push({ text, startMs: ms(match[1], match[2], match[3], match[4]), endMs: ms(match[5], match[6], match[7], match[8]) });
  }
  return words;
}

/** whisper.cpp through the media tools' runner, with the model the operator named. */
export function whisperTranscriber(env: Env = process.env): Transcriber & WordTranscriber {
  const model = env[WHISPER_MODEL_ENV]?.trim() ?? "";
  /** Resamples `file` for whisper.cpp in a private folder, runs it with `args`, and returns what it printed. */
  const run = async (dir: string, file: string, args: string[], maxStdout: number, signal?: AbortSignal) => {
    const wav = path.join(dir, "speech.wav");
    // whisper.cpp reads 16 kHz mono 16-bit WAV.
    await runTool("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], { timeoutMs: TRANSCRIBE_TIMEOUT_MS, ...(signal ? { signal } : {}) });
    const { stdout } = await runTool("whisper-cli", ["-m", model, "-f", wav, ...args, "-np", "-l", "auto"], { timeoutMs: TRANSCRIBE_TIMEOUT_MS, maxStdout, ...(signal ? { signal } : {}) });
    return stdout;
  };
  const inPrivateDir = async <T>(work: (dir: string) => Promise<T>): Promise<T> => {
    const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-narration-check-"));
    try {
      return await work(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  return {
    readiness: () => whisperReadiness(env),
    ready: async () => whisperReadiness(env),
    transcribe: (file, signal) => inPrivateDir((dir) => run(dir, file, ["-nt"], 256 * 1024, signal)),
    words: (wav, signal) =>
      inPrivateDir(async (dir) => {
        const take = path.join(dir, "take.wav");
        await writeFile(take, wav, { mode: 0o600 });
        // One segment per word, split only between words, each with its own timestamps.
        const words = parseWhisperWords(await run(dir, take, ["-ml", "1", "-sow"], MAX_WORDS_OUTPUT, signal));
        if (words === null) throw new Error("whisper.cpp heard more words than any narration holds");
        return words;
      }),
  };
}
