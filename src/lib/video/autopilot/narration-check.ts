/**
 * The narration check (#348, under #274): each placed take is transcribed
 * again with the operator's whisper.cpp and the words heard are compared with
 * the words its scene says. A check this environment cannot run (no
 * whisper-cli, no model, no FFmpeg to resample the take) is reported as not
 * run, never as passed.
 *
 * The comparison is word edit distance over the scene's words, after both
 * sides are reduced to lowercase letters and digits. Speech recognition hears
 * numerals, hyphenation and respelled names differently from how they are
 * written, so a take is reported only when more than MAX_WORD_DIFFERENCE of
 * its words differ; the measured share is kept as the step's evidence.
 */
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runTool, toolPath } from "@/lib/video/media/tools";

export const NARRATION_CHECK = { id: "creatorbrio.narration-check", version: "1" } as const;
/** The whisper.cpp model the check uses: an absolute path to a ggml model file. */
export const WHISPER_MODEL_ENV = "CREATORBRIO_WHISPER_MODEL";
/** The share of the scene's words that may differ from what is heard before the check reports the take. */
export const MAX_WORD_DIFFERENCE = 0.2;
const TRANSCRIBE_TIMEOUT_MS = 5 * 60_000;

export type Readiness = { ok: true; identity: string } | { ok: false; reason: string };

export interface Transcriber {
  /** Whether the check can run here, and what identifies its transcription (tool and model) for the check's fingerprint. */
  ready(): Promise<Readiness>;
  /** The words heard in the audio file. */
  transcribe(file: string, signal?: AbortSignal): Promise<string>;
}

type Env = Readonly<Record<string, string | undefined>>;

/** whisper.cpp through the media tools' runner, with the model the operator named. */
export function whisperTranscriber(env: Env = process.env): Transcriber {
  const model = env[WHISPER_MODEL_ENV]?.trim() ?? "";
  return {
    async ready() {
      if (!toolPath("whisper-cli")) return { ok: false, reason: "whisper.cpp (whisper-cli) is not installed" };
      if (!toolPath("ffmpeg")) return { ok: false, reason: "FFmpeg is not installed, so the narration cannot be prepared for whisper.cpp" };
      if (!model) return { ok: false, reason: `no whisper.cpp model is set up: set ${WHISPER_MODEL_ENV} to a ggml model file and restart CreatorBrio` };
      if (!path.isAbsolute(model)) return { ok: false, reason: `${WHISPER_MODEL_ENV} must be an absolute path` };
      const info = await stat(/*turbopackIgnore: true*/ model).catch(() => null);
      if (!info?.isFile()) return { ok: false, reason: `the whisper.cpp model named by ${WHISPER_MODEL_ENV} is not a file` };
      return { ok: true, identity: `whisper.cpp:${path.basename(model)}:${info.size}` };
    },
    async transcribe(file, signal) {
      const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-narration-check-"));
      try {
        const wav = path.join(dir, "speech.wav");
        // whisper.cpp reads 16 kHz mono 16-bit WAV.
        await runTool("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], { timeoutMs: TRANSCRIBE_TIMEOUT_MS, ...(signal ? { signal } : {}) });
        const { stdout } = await runTool("whisper-cli", ["-m", model, "-f", wav, "-nt", "-np", "-l", "auto"], { timeoutMs: TRANSCRIBE_TIMEOUT_MS, maxStdout: 256 * 1024, ...(signal ? { signal } : {}) });
        return stdout;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

/** Lowercase letters and digits, one word per whitespace or hyphen; apostrophes are dropped. */
export function comparableWords(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean);
}

/** The share of the written words that differ from the heard ones: word edit distance over the written count, at most 1. */
export function wordDifference(written: string, heard: string): number {
  const a = comparableWords(written);
  const b = comparableWords(heard);
  if (a.length === 0) return b.length === 0 ? 0 : 1;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = row;
  }
  return Math.min(1, previous[b.length] / a.length);
}
