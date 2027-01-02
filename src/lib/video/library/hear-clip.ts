/**
 * Hearing one stretch of a film: its sound is cut from the original and heard
 * with the source library's speech runner (`hearSpeech`: English, no carried
 * context, annotations of sounds left out).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { WHISPER_MODEL_ENV } from "@/lib/video/narration/whisper";
import { soundStream, type AudioFacts } from "@/lib/video/media/facts";
import type { SourceRange } from "@/types/production";
import { fileUrl, runTool } from "@/lib/video/media/tools";
import { hearSpeech, speechUnready } from "./speech";

/** The longest stretch heard at once. */
export const MAX_DIALOGUE_US = 120_000_000;

/** Hears a short 16 kHz mono WAV file: the words it says, in order. */
export interface DialogueHearer {
  /** Why it cannot hear here (a missing tool or model), or null when it can. */
  unready(): Promise<string | null>;
  hear(wav: string, lengthMs: number, signal: AbortSignal): Promise<string[]>;
}

type Env = Readonly<Record<string, string | undefined>>;

/** The source library's speech runner, with the model the operator named. */
export function speechHearer(env: Env = process.env): DialogueHearer {
  const model = (env[WHISPER_MODEL_ENV] ?? "").trim();
  return {
    unready: async () => (await speechUnready(env))?.message ?? null,
    hear: async (wav, lengthMs, signal) => (await hearSpeech(wav, model, lengthMs, signal)).map((w) => w.text),
  };
}

const never = new AbortController().signal;

/** Cuts a clip's sound from its original as the WAV file a hearer reads. Seeking before the input is exact for sound, and reads only what the clip needs. */
async function cutSound(file: string, audio: AudioFacts, source: SourceRange, wav: string, signal: AbortSignal): Promise<void> {
  await runTool(
    "ffmpeg",
    ["-nostdin", "-v", "error", "-ss", `${source.inUs}us`, "-i", fileUrl(file), "-t", `${source.outUs - source.inUs}us`, "-map", `0:${soundStream(audio)}`, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav],
    { timeoutMs: 120_000, signal }
  );
}

/** What is said in a stretch of a film, heard on its own (#603), or null when nothing here can hear it. Heard as part of a whole mix, whisper.cpp leaves the film's own people out. */
export async function hearClip(file: string, audio: AudioFacts, source: SourceRange, signal: AbortSignal = never, hearer: DialogueHearer = speechHearer()): Promise<string[] | null> {
  if (source.outUs - source.inUs > MAX_DIALOGUE_US || (await hearer.unready())) return null;
  const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-dialogue-"));
  try {
    const wav = path.join(dir, "clip.wav");
    await cutSound(file, audio, source, wav, signal);
    return await hearer.hear(wav, Math.ceil((source.outUs - source.inUs) / 1000), signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
