/**
 * Dialogue verification (B3 of #398, #462): whether a placed dialogue clip
 * says the words it is anchored to. The clip's own source range is cut from
 * the original's sound, heard again with the source library's speech runner
 * (`hearSpeech`: English, no carried context, annotations of sounds left
 * out), and compared with the anchor's readable words by the narration
 * check's word difference.
 *
 * The contract's `VerifyDialogue` is given only the library, which holds no
 * file paths, so `createDialogueVerifier` closes over the media registry that
 * holds the originals. A check this environment cannot run is `not-run` with
 * its reason, never `passed`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { wordDifference } from "@/lib/video/autopilot/narration-check";
import { WHISPER_MODEL_ENV } from "@/lib/video/narration/whisper";
import type { MediaRegistry } from "@/lib/video/media/registry";
import { fileUrl, runTool, ToolError } from "@/lib/video/media/tools";
import type { DialogueCheck, VerifyDialogue } from "@/types/source-library";

import { hearSpeech, speechUnready, TooManyWords } from "./speech";

export const DIALOGUE_CHECK = { id: "creatorbrio.dialogue-check", version: "1" } as const;

/**
 * The share of the anchored words that may differ from what is heard before a
 * clip fails. Measured on the qualification films (#462, 69 sentences, each
 * snapped with handles): no clip shifted onto the next sentence or anchored to
 * its words scored below 0.67, while lines of four or more words heard
 * correctly scored at most 0.5 in 28 of 30 (names and contractions are heard
 * differently, so the narration check's 0.2 would fail a third of them).
 * Lines of one to three words passed only 16 of 39: recognition misses short
 * shouts, and a subtitle cue timed early leaves a clip short of its words, so
 * a failed short line is weaker evidence than a failed long one.
 */
export const MAX_DIALOGUE_DIFFERENCE = 0.5;

/** The longest clip checked: a dialogue clip is a line or an exchange, not a reel. */
export const MAX_DIALOGUE_US = 120_000_000;

/** Hears a short 16 kHz mono WAV file: the words it says, in order. */
export interface DialogueHearer {
  /** Why it cannot hear here (a missing tool or model), or null when it can. */
  unready(): Promise<string | null>;
  /** What hears, for the check's result: tool and model. */
  identity(): string;
  hear(wav: string, lengthMs: number, signal: AbortSignal): Promise<string[]>;
}

type Env = Readonly<Record<string, string | undefined>>;

/** The source library's speech runner, with the model the operator named. */
export function speechHearer(env: Env = process.env): DialogueHearer {
  const model = (env[WHISPER_MODEL_ENV] ?? "").trim();
  return {
    unready: async () => (await speechUnready(env))?.message ?? null,
    identity: () => `whisper.cpp:${path.basename(model)}`,
    hear: async (wav, lengthMs, signal) => (await hearSpeech(wav, model, lengthMs, signal)).map((w) => w.text),
  };
}

export interface DialogueVerifierOptions {
  registry: MediaRegistry;
  /** Defaults to the source library's speech runner. */
  hearer?: DialogueHearer;
  threshold?: number;
}

const never = new AbortController().signal;

/** A `VerifyDialogue` over the originals the registry holds. */
export function createDialogueVerifier(options: DialogueVerifierOptions): VerifyDialogue {
  const hearer = options.hearer ?? speechHearer();
  const threshold = options.threshold ?? MAX_DIALOGUE_DIFFERENCE;
  return async (library, clip, signal = never): Promise<DialogueCheck> => {
    const { source, anchor } = clip;
    const span = library.spanOf(anchor);
    if (!span) throw new RangeError("the clip's anchor names words the library does not have");
    if (source.mediaId !== anchor.mediaId) throw new RangeError("a dialogue clip's source and its anchor must name the same media");
    const analysis = library.analysis(source.mediaId)!;
    if (!Number.isSafeInteger(source.inUs) || !Number.isSafeInteger(source.outUs) || source.inUs < 0 || source.inUs >= source.outUs || source.outUs > analysis.durationUs) {
      throw new RangeError("the clip's source range must lie inside its media, in whole microseconds");
    }
    if (source.outUs - source.inUs > MAX_DIALOGUE_US) throw new RangeError(`a dialogue clip is checked only up to ${MAX_DIALOGUE_US / 1_000_000} s long`);

    const unready = await hearer.unready();
    if (unready) return { status: "not-run", reason: unready };
    const record = await options.registry.get(source.mediaId);
    if (!record) return { status: "not-run", reason: "the clip's media is not in this installation's media registry" };

    const expected = span.text;
    const result = (heard: string): DialogueCheck => {
      const difference = wordDifference(expected, heard);
      return { status: difference <= threshold ? "passed" : "failed", expected, heard, difference, threshold, transcriber: hearer.identity() };
    };
    // A media without sound says nothing.
    if (!record.facts.audio) return result("");

    const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-dialogue-"));
    try {
      const wav = path.join(dir, "clip.wav");
      const lengthMs = Math.ceil((source.outUs - source.inUs) / 1000);
      // Seeking before the input is exact for sound, and reads only what the clip needs.
      await runTool(
        "ffmpeg",
        ["-nostdin", "-v", "error", "-ss", `${source.inUs}us`, "-i", fileUrl(options.registry.originalPath(record)), "-t", `${source.outUs - source.inUs}us`, "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav],
        { timeoutMs: 120_000, signal }
      );
      return result((await hearer.hear(wav, lengthMs, signal)).join(" "));
    } catch (error) {
      if (error instanceof ToolError && error.reason === "aborted") throw error;
      if (error instanceof ToolError) return { status: "not-run", reason: `the clip's sound could not be heard (${error.reason})` };
      // More words than any clip this long holds: whisper.cpp ran away (as it can through music), so the clip is not heard saying its words.
      if (error instanceof TooManyWords) return { status: "failed", expected, heard: "", difference: 1, threshold, transcriber: hearer.identity() };
      throw error;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}
