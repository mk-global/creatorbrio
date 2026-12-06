/**
 * A deterministic narration engine for tests and offline runs (#347): the
 * same request always gives the same quiet tone and the same word timings,
 * each word as long as its letters at the direction's rate, with no network
 * and no cost. It is never offered to a person as a voice.
 */
import { NarrationError, type NarrationEngine, type NarrationRequest, type NarrationTake } from "./types";
import { writeWav } from "./wav";
import { normalizedText, spokenText } from "./words";

const SAMPLE_RATE = 16_000;
const MS_PER_LETTER = 60;
const MIN_WORD_MS = 180;
const GAP_MS = 60;

export class StandInNarrationEngine implements NarrationEngine {
  readonly name = "stand-in" as const;
  /** Every request this engine was given, for tests. */
  readonly requests: NarrationRequest[] = [];

  constructor(private readonly options: { plan?: string; refuse?: NarrationError } = {}) {}

  async preflight(): Promise<{ plan: string | null }> {
    if (this.options.refuse) throw this.options.refuse;
    return { plan: this.options.plan ?? null };
  }

  async narrate(request: NarrationRequest): Promise<NarrationTake> {
    if (this.options.refuse) throw this.options.refuse;
    this.requests.push(request);
    const { text, pronunciations } = normalizedText(request.text, request.direction.pronunciations);
    const spoken = spokenText(text, pronunciations);
    if (spoken.words.length === 0) throw new NarrationError("permanent", "nothing_to_say", "the section has no words to narrate");
    const rate = request.direction.rate;
    let at = 0;
    const words = spoken.words.map((w) => {
      const length = Math.max(MIN_WORD_MS, Math.round(((w.end - w.start) * MS_PER_LETTER) / rate));
      const timing = { word: w.word, startMs: at, endMs: at + length };
      at += length + GAP_MS;
      return timing;
    });
    const durationMs = at;
    const samples = new Int16Array(Math.round((durationMs / 1000) * SAMPLE_RATE));
    for (const w of words) {
      for (let i = Math.round((w.startMs / 1000) * SAMPLE_RATE); i < Math.round((w.endMs / 1000) * SAMPLE_RATE) && i < samples.length; i++) {
        samples[i] = Math.round(1200 * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE));
      }
    }
    return {
      wav: writeWav(samples, SAMPLE_RATE),
      sampleRate: SAMPLE_RATE,
      durationMs,
      words,
      provenance: { engine: "stand-in", model: request.model ?? "stand-in", voiceId: request.voiceId, plan: this.options.plan ?? null, requestId: null, characters: [...spoken.text].length, notApplied: [] },
    };
  }
}
