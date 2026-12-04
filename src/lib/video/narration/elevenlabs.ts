/**
 * The ElevenLabs narration engine (#347), against the API as documented on
 * 2026-12-04 (docs/architecture/video-narration.md lists the pages read).
 *
 * One section is one request to text to speech with timestamps, which returns
 * the audio with a timing per character of the text sent. The neighbouring
 * sections' text is sent for continuity; request ids are never chained, so a
 * change to one section never makes its neighbours' takes stale. The key is
 * read from the server environment only, sent only in the request header,
 * and never logged, stored, returned or given to a model.
 */
import { createHash } from "node:crypto";
import type { UsageIntent } from "@/types/production";
import { NarrationError, type NarrationEngine, type NarrationRequest, type NarrationTake } from "./types";
import { readWav } from "./wav";
import { spokenContext, spokenText, wordTimings } from "./words";

export const ELEVENLABS_KEY_ENV = "ELEVENLABS_API_KEY";
const API = "https://api.elevenlabs.io";
/** The API's default, documented as the most stable on long-form generation. */
export const ELEVENLABS_DEFAULT_MODEL = "eleven_multilingual_v2";
/** 24 kHz WAV: every paid plan may request it (44.1 kHz PCM and WAV need the Pro plan). */
export const ELEVENLABS_OUTPUT_FORMAT = "wav_24000";
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_ATTEMPTS = 3;
const MAX_AUDIO_BYTES = 64 * 1024 * 1024;

/**
 * Energy as the voice's stability: a calmer read is steadier, an energetic
 * one varies more. ElevenLabs' own default stability is 0.5.
 */
const STABILITY = { calm: 0.7, neutral: 0.5, energetic: 0.3 } as const;

const SAFE_CODE = /^[a-z][a-z0-9_]{0,47}$/;
const SAFE_PLAN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const FREE_STATUSES = new Set(["free", "free_disabled"]);

export interface ElevenLabsDeps {
  key: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

/** The provider's error code, only when it is a plain identifier; its message is never used. */
async function errorCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { detail?: { code?: unknown } };
    const code = body?.detail?.code;
    return typeof code === "string" && SAFE_CODE.test(code) ? code : null;
  } catch {
    return null;
  }
}

/** The documented error types (2026-12-04) as the architecture's failure classes, in CreatorBrio's words. */
export function classify(status: number, code: string | null): NarrationError {
  if (status === 401) return new NarrationError("configuration", "key_refused", `ElevenLabs refused the API key. Check ${ELEVENLABS_KEY_ENV} in .env.local and restart CreatorBrio`);
  if (status === 402) return new NarrationError("user-correctable", "insufficient_credits", "Your ElevenLabs account does not have enough credits for this narration. Add credits or raise the plan, then resume");
  if (status === 403) return new NarrationError("configuration", "not_permitted", "ElevenLabs does not allow this request for your account or key. Check the key's permissions");
  if (status === 404) return new NarrationError("user-correctable", "voice_not_found", "ElevenLabs does not know this voice. Choose another voice for the brand or the production");
  if (status === 429) return new NarrationError("transient", code === "concurrent_limit_exceeded" ? "busy" : "rate_limited", "ElevenLabs asked CreatorBrio to slow down; narration is retried later");
  if (status >= 500) return new NarrationError("transient", "provider_unavailable", "ElevenLabs is unavailable at the moment; narration is retried later");
  if (code === "unsupported_model") return new NarrationError("user-correctable", "unsupported_model", "ElevenLabs does not offer this model for this voice. Choose another model");
  if (code === "invalid_voice_settings") return new NarrationError("user-correctable", "invalid_voice_settings", "ElevenLabs refused the voice's direction. Change its rate or energy");
  return new NarrationError("permanent", "request_refused", `ElevenLabs refused the narration request${code ? ` (${code})` : ""}`);
}

/** A per-section seed, so the same text, voice and model ask for the same take. */
export function seedFor(text: string, voiceId: string, model: string): number {
  return createHash("sha256").update(JSON.stringify([text, voiceId, model])).digest().readUInt32BE(0);
}

export class ElevenLabsEngine implements NarrationEngine {
  readonly name = "elevenlabs" as const;
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  /** The plan the last preflight read, recorded in each take's provenance. */
  private plan: string | null = null;

  constructor(private readonly deps: ElevenLabsDeps) {
    if (deps.key.trim() === "") throw new NarrationError("configuration", "engine_not_configured", `ElevenLabs is not set up: add ${ELEVENLABS_KEY_ENV} to .env.local and restart CreatorBrio`);
    this.fetch = deps.fetch ?? fetch;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.timeoutMs = deps.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  /** One request, retried with backoff only while the failure is transient. */
  private async send(pathname: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    let failure: NarrationError | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (signal?.aborted) throw new NarrationError("transient", "cancelled", "the narration was stopped");
      let response: Response;
      try {
        const timeout = AbortSignal.timeout(this.timeoutMs);
        response = await this.fetch(`${API}${pathname}`, {
          ...init,
          headers: { ...(init.headers as Record<string, string>), "xi-api-key": this.deps.key },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          redirect: "error",
        });
      } catch {
        if (signal?.aborted) throw new NarrationError("transient", "cancelled", "the narration was stopped");
        failure = new NarrationError("transient", "unreachable", "ElevenLabs could not be reached; narration is retried later");
        if (attempt < MAX_ATTEMPTS) await this.sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      if (response.ok) return response;
      failure = classify(response.status, await errorCode(response));
      if (failure.failure !== "transient" || attempt === MAX_ATTEMPTS) throw failure;
      await this.sleep(1000 * 2 ** (attempt - 1));
    }
    throw failure!;
  }

  async preflight(usage: UsageIntent, signal?: AbortSignal): Promise<{ plan: string | null }> {
    const response = await this.send("/v1/user/subscription", { method: "GET" }, signal);
    const body = (await response.json().catch(() => null)) as { tier?: unknown; status?: unknown } | null;
    const tier = typeof body?.tier === "string" && SAFE_PLAN.test(body.tier) ? body.tier : null;
    const status = typeof body?.status === "string" ? body.status : null;
    if (tier === null || status === null) throw new NarrationError("permanent", "subscription_unreadable", "CreatorBrio could not read your ElevenLabs plan, so it cannot tell whether this production may use it");
    // The terms (1(c)) allow a free plan only non-commercial use.
    if ((tier === "free" || FREE_STATUSES.has(status)) && usage !== "personal") {
      throw new NarrationError("user-correctable", "free_plan", `Your ElevenLabs plan is free, and its terms allow free plans only non-commercial use. This production is marked ${usage}: choose a paid ElevenLabs plan, or mark the production personal`);
    }
    this.plan = tier;
    return { plan: tier };
  }

  async narrate(request: NarrationRequest): Promise<NarrationTake> {
    const model = request.model ?? ELEVENLABS_DEFAULT_MODEL;
    const pronunciations = request.direction.pronunciations ?? {};
    const spoken = spokenText(request.text, pronunciations);
    if (spoken.words.length === 0) throw new NarrationError("permanent", "nothing_to_say", "the section has no words to narrate");
    const previous = spokenContext(request.previousText, pronunciations);
    const next = spokenContext(request.nextText, pronunciations);
    const body = {
      text: spoken.text,
      model_id: model,
      voice_settings: { stability: STABILITY[request.direction.energy ?? "neutral"], similarity_boost: 0.75, style: 0, use_speaker_boost: true, speed: request.direction.rate },
      ...(previous ? { previous_text: previous } : {}),
      ...(next ? { next_text: next } : {}),
      seed: seedFor(spoken.text, request.voiceId, model),
      apply_text_normalization: "auto",
    };
    const response = await this.send(
      `/v1/text-to-speech/${encodeURIComponent(request.voiceId)}/with-timestamps?output_format=${ELEVENLABS_OUTPUT_FORMAT}`,
      { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) },
      request.signal
    );
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES * 2) throw new NarrationError("permanent", "audio_too_large", "the narration audio is larger than CreatorBrio accepts");
    const json = (await response.json().catch(() => null)) as { audio_base64?: unknown; alignment?: { characters?: unknown; character_start_times_seconds?: unknown; character_end_times_seconds?: unknown } | null } | null;
    if (typeof json?.audio_base64 !== "string" || json.audio_base64.length > (MAX_AUDIO_BYTES * 4) / 3 + 4) throw new NarrationError("permanent", "unexpected_answer", "ElevenLabs answered without usable audio");
    const a = json.alignment;
    if (!a || !Array.isArray(a.characters) || !Array.isArray(a.character_start_times_seconds) || !Array.isArray(a.character_end_times_seconds)) {
      throw new NarrationError("permanent", "no_timings", "ElevenLabs answered without timings for the narration");
    }
    const wav = Buffer.from(json.audio_base64, "base64");
    const facts = readWav(wav);
    const words = wordTimings(spoken, { characters: a.characters as string[], startsSeconds: a.character_start_times_seconds as number[], endsSeconds: a.character_end_times_seconds as number[] });
    const cost = Number(response.headers.get("character-cost"));
    const requestId = response.headers.get("request-id");
    const notApplied = [
      ...(request.direction.pitchShift ? ["pitch shift"] : []),
      ...(request.direction.pausesMs?.length ? ["pauses"] : []),
      ...(request.direction.emphasis?.length ? ["emphasis"] : []),
    ];
    return {
      wav,
      sampleRate: facts.sampleRate,
      durationMs: facts.durationMs,
      words,
      provenance: {
        engine: "elevenlabs",
        model,
        voiceId: request.voiceId,
        plan: this.plan,
        requestId: requestId && /^[A-Za-z0-9_-]{1,100}$/.test(requestId) ? requestId : null,
        characters: Number.isInteger(cost) && cost >= 0 ? cost : [...spoken.text].length,
        notApplied,
      },
    };
  }
}
