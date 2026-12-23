/**
 * The narration engine contract (#347, architecture section 9, FD-P): one
 * interface every engine implements, the hosted ElevenLabs API first and a
 * local engine the person runs (#349) second. An engine narrates one script
 * section and returns WAV audio, one timing per word of the section's text as
 * written, and the take's provenance. Engines run only in the server.
 */
import type { NarrationDirection, NarrationEngineName, NarrationTone, UsageIntent } from "@/types/production";

/** A section's direction (#510): a direction, with the tone each part of the section is said in, by the word it starts at. */
export interface SectionDirection extends NarrationDirection {
  tones?: Array<{ atWordIndex: number; tone: NarrationTone }>;
}

export interface NarrationRequest {
  /** The section's text exactly as the script holds it; timings name these words. */
  text: string;
  voiceId: string;
  /** The engine's model; the engine's default when absent. */
  model?: string;
  direction: SectionDirection;
  /** The production's usage intent: an engine whose plan limits commercial use checks it itself, before it narrates. */
  usage: UsageIntent;
  /** The neighbouring sections' text, for continuity of delivery only. */
  previousText: string | null;
  nextText: string | null;
  /** `optional` keeps a take whose word timings cannot be read, with no words, instead of failing it after it was charged (#512): for a sample to listen to, never for a video. */
  timings?: "optional";
  signal?: AbortSignal;
}

/** One word of the request's text, as split on whitespace, with when it is spoken. */
export interface WordTiming {
  word: string;
  startMs: number;
  endMs: number;
}

export interface NarrationProvenance {
  engine: NarrationEngineName | "stand-in";
  model: string;
  voiceId: string;
  /** The provider plan the take was made under, when the engine has one. */
  plan: string | null;
  requestId: string | null;
  /**
   * Characters the provider charged for this narration: every request that
   * reached a success answer, counted from the answer's own cost header, or
   * else from the text sent. A request that fails before an answer is never
   * counted, and one that has an answer is never repeated by the engine.
   */
  characters: number;
  /** Direction the engine could not apply, named so a person is never told it was. */
  notApplied: string[];
}

export interface NarrationTake {
  /** 16-bit PCM WAV. */
  wav: Buffer;
  sampleRate: number;
  durationMs: number;
  words: WordTiming[];
  provenance: NarrationProvenance;
}

/**
 * The architecture's failure classes (section 11): a person can fix it, it
 * may pass on its own, the installation is set up wrongly, or retrying will
 * not help; and a stop, which is none of them: the run or the person stopped
 * the narration, so it is never retried and never reported as a failure.
 */
export type NarrationFailure = "user-correctable" | "transient" | "configuration" | "permanent" | "cancelled";

/**
 * A failure with CreatorBrio's own words: never a provider's message, a key or
 * narration text. `charactersCharged` is what the provider charged before the
 * failure, so a caller can meter it: a request that reached a success answer
 * was produced and billed whether or not its body arrived or could be used,
 * and an error answer charged nothing (0).
 *
 * `possiblyCharged` (#348) is a billed request that may have reached the
 * provider and has no answer (a stop or a timeout while it was out, or a
 * connection lost after it may have been sent): whether it was made and
 * charged is unknown, so a caller keeps what it reserved for it and the
 * engine never sends it again. `requestId` is the provider's id of the
 * request that failed, when its answer named one, for diagnosis only.
 */
export class NarrationError extends Error {
  readonly possiblyCharged: boolean;
  readonly requestId: string | null;

  constructor(
    readonly failure: NarrationFailure,
    readonly code: string,
    message: string,
    readonly charactersCharged = 0,
    extra: { possiblyCharged?: boolean; requestId?: string | null } = {}
  ) {
    super(message);
    this.name = "NarrationError";
    this.possiblyCharged = extra.possiblyCharged ?? false;
    this.requestId = extra.requestId ?? null;
  }

  /** The same failure, reporting what was charged before it. */
  charged(characters: number): NarrationError {
    return characters === this.charactersCharged ? this : new NarrationError(this.failure, this.code, this.message, characters, this);
  }

  /** The same failure, naming the provider's request id when it names none yet. */
  withRequestId(requestId: string | null): NarrationError {
    return requestId === null || this.requestId !== null ? this : new NarrationError(this.failure, this.code, this.message, this.charactersCharged, { possiblyCharged: this.possiblyCharged, requestId });
  }
}

/**
 * What an engine applies of a direction and where its word timings come from
 * (#349), declared so a caller knows before a take what the engine would send
 * and what it could never apply.
 */
export interface NarrationCapabilities {
  /** The speaking rates the engine accepts: a rate outside is sent clamped to them. */
  speed: { readonly min: number; readonly max: number };
  /** Whether the take applies a direction's energy, pitch shift, pauses and emphasis. */
  energy: boolean;
  pitchShift: boolean;
  pauses: boolean;
  emphasis: boolean;
  /** Whether a take is said in a direction's tones (#510). */
  tone: boolean;
  /** The take's word timings: the engine's own, the known text aligned to the audio, or made up by a stand-in. */
  wordTimings: "engine" | "alignment" | "synthetic";
  /** Whether CreatorBrio can list the engine's voices: the local engine's, when its server offers a list (#502); otherwise a voice is named by its id. Read by no fingerprint. */
  voiceListing: boolean;
}

export interface NarrationEngine {
  readonly name: NarrationEngineName | "stand-in";
  readonly capabilities: Readonly<NarrationCapabilities>;
  /**
   * The engine is reachable, and its plan allows the production's use.
   * Returns the plan's name, if the engine has plans; throws a NarrationError
   * otherwise. `narrate` runs it itself the first time (once per engine and
   * usage, remembered), so a caller never has to remember to. The local
   * engine (#349) has no plan: it checks its address and its alignment
   * before every narration instead.
   */
  preflight(usage: UsageIntent, signal?: AbortSignal): Promise<{ plan: string | null }>;
  narrate(request: NarrationRequest): Promise<NarrationTake>;
}
