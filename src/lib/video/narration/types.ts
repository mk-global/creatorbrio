/**
 * The narration engine contract (#347, architecture section 9, FD-P): one
 * interface every engine implements, the hosted ElevenLabs API first and a
 * local engine the person runs (#349) second. An engine narrates one script
 * section and returns WAV audio, one timing per word of the section's text as
 * written, and the take's provenance. Engines run only in the server.
 */
import type { NarrationDirection, NarrationEngineName, UsageIntent } from "@/types/production";

export interface NarrationRequest {
  /** The section's text exactly as the script holds it; timings name these words. */
  text: string;
  voiceId: string;
  /** The engine's model; the engine's default when absent. */
  model?: string;
  direction: NarrationDirection;
  /** The production's usage intent: an engine whose plan limits commercial use checks it itself, before it narrates. */
  usage: UsageIntent;
  /** The neighbouring sections' text, for continuity of delivery only. */
  previousText: string | null;
  nextText: string | null;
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
  /** Characters the provider counted for the take. */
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

/** A failure with CreatorBrio's own words: never a provider's message, a key or narration text. */
export class NarrationError extends Error {
  constructor(
    readonly failure: NarrationFailure,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "NarrationError";
  }
}

export interface NarrationEngine {
  readonly name: NarrationEngineName | "stand-in";
  /**
   * The engine is reachable, and its plan allows the production's use.
   * Returns the plan's name, if the engine has plans; throws a NarrationError
   * otherwise. `narrate` runs it itself the first time (once per engine and
   * usage, remembered), so a caller never has to remember to.
   */
  preflight(usage: UsageIntent, signal?: AbortSignal): Promise<{ plan: string | null }>;
  narrate(request: NarrationRequest): Promise<NarrationTake>;
}
