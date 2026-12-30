/**
 * The ElevenLabs narration engine (#347), against the API as documented on
 * 2026-12-04 (docs/architecture/video-narration.md lists the pages read).
 *
 * One section is one request, which returns the audio with a timing per
 * character: to text to speech with timestamps, or, for Eleven v4 (#510), to
 * Text to Dialogue with timestamps with one narrator (`dialogue.ts`). A model
 * is never exchanged for another: what a voice names is what is asked for, and
 * a model the account cannot use fails in words a person can act on. The neighbouring
 * sections' text is sent for continuity; request ids are never chained, so a
 * change to one section never makes its neighbours' takes stale. The key is
 * read from the server environment only, sent only in the request header,
 * held in a private field, and never logged, stored, returned or present in
 * any model's environment.
 */
import { createHash } from "node:crypto";
import type { UsageIntent } from "@/types/production";
import { cuedText, DIALOGUE_CONTEXT_CHARS, DIALOGUE_MAX_CHARS, timingsWithoutCues, TONE_CUES_VERSION, tonesOf, withoutBrackets } from "./dialogue";
import { neverConnected, readBounded } from "./http";
import { NarrationError, type NarrationCapabilities, type NarrationEngine, type NarrationRequest, type NarrationTake, type SectionDirection, type WordTiming } from "./types";
import { readWav } from "./wav";
import { normalizedText, spokenContext, spokenText, wordTimings } from "./words";
import { ELEVENLABS_DEFAULT_MODEL, usesDialogue } from "./models";

export { ELEVENLABS_DEFAULT_MODEL };
export const ELEVENLABS_KEY_ENV = "ELEVENLABS_API_KEY";
/** The adapter's version (#348), in every narration fingerprint: raised whenever the same request would be sent or read differently. */
export const ELEVENLABS_ADAPTER_VERSION = "1";
/** The version of how Eleven v4 is sent and read (#510): its own, so a change to it never makes another model's takes stale. Before #510 v4 went through text to speech, under version 1. */
export const ELEVENLABS_DIALOGUE_VERSION = "2.dialogue";
const API = "https://api.elevenlabs.io";
/** 24 kHz WAV: every paid plan may request it (44.1 kHz PCM and WAV need the Pro plan). */
export const ELEVENLABS_OUTPUT_FORMAT = "wav_24000";
const REQUEST_TIMEOUT_MS = 120_000;
/** Attempts in all, not retries: one try and at most two more, after one and two seconds. */
const MAX_ATTEMPTS = 3;
const MAX_AUDIO_BYTES = 64 * 1024 * 1024;
/**
 * The most of each kind of provider body that is read, in bytes after any
 * decompression: the narration answer (base64 audio and timings), the plan
 * read, and the body of an error answer, of which only the code is used.
 */
export interface ElevenLabsLimits {
  answerBytes: number;
  planBytes: number;
  errorBytes: number;
}
export const ELEVENLABS_LIMITS: Readonly<ElevenLabsLimits> = { answerBytes: MAX_AUDIO_BYTES * 2, planBytes: 1024 * 1024, errorBytes: 16 * 1024 };
/** Speed as ElevenLabs documents it (2026-12-04): 0.7 to 1.2. A direction's rate can be wider (0.8 to 1.25). */
export const ELEVENLABS_SPEED = { min: 0.7, max: 1.2 } as const;
/** What the adapter applies of a direction (#349): the rate within its speed, the energy as stability; timings are ElevenLabs' own. Those of every model but Eleven v4. */
export const ELEVENLABS_CAPABILITIES: Readonly<NarrationCapabilities> = { speed: ELEVENLABS_SPEED, energy: true, pitchShift: false, pauses: false, emphasis: false, tone: false, wordTimings: "engine", voiceListing: false };
/** What Eleven v4 applies (#510): the tones as cues and the energy as stability; it has no speed setting. */
export const ELEVENLABS_V4_CAPABILITIES: Readonly<NarrationCapabilities> = { ...ELEVENLABS_CAPABILITIES, speed: { min: 1, max: 1 }, tone: true };
/** The key goes in a header: visible ASCII only, no space. */
const KEY_CHARACTERS = /^[\x21-\x7e]+$/;

/**
 * Energy as the voice's stability: a calmer read is steadier, an energetic
 * one varies more. ElevenLabs' own default stability is 0.5.
 */
const STABILITY = { calm: 0.7, neutral: 0.5, energetic: 0.3 } as const;

const SAFE_CODE = /^[a-z][a-z0-9_]{0,47}$/;
const SAFE_PLAN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/**
 * The plans and subscription statuses CreatorBrio recognises (the pricing page
 * and the subscription's documented statuses, 2026-12-04). The tier is a plain
 * string in the API, so a plan not listed here is refused as unreadable
 * rather than guessed to be paid.
 */
const KNOWN_TIERS = new Set(["free", "starter", "creator", "pro", "scale", "business", "enterprise"]);
const FREE_STATUSES = new Set(["free", "free_disabled"]);
/** The statuses under which a paid plan's commercial licence holds. past_due and incomplete may be suspended. */
const PAID_STATUSES = new Set(["active", "trialing"]);
const KNOWN_STATUSES = new Set([...FREE_STATUSES, ...PAID_STATUSES, "past_due", "incomplete"]);

export interface ElevenLabsDeps {
  key: string;
  fetch?: typeof fetch;
  /** Waits `ms`; a stop ends it early, but an engine never relies on that alone. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  timeoutMs?: number;
  /** Lower body limits than ELEVENLABS_LIMITS, for tests; a limit cannot be raised above it. */
  limits?: Partial<ElevenLabsLimits>;
}

/** A stop; `possiblyCharged` when it came while a narration request was out with no answer yet. */
const stopped = (possiblyCharged = false) => new NarrationError("cancelled", "cancelled", "the narration was stopped", 0, { possiblyCharged });

/** A narration that may have reached ElevenLabs with no answer of its own: whether it was charged is unknown (#348). */
const noAnswer = (requestId: string | null) =>
  new NarrationError("transient", "no_answer", "ElevenLabs gave no answer of its own to this narration, so CreatorBrio cannot tell whether it was made and charged; it is not asked for again automatically", 0, { possiblyCharged: true, requestId });

/** The most of a voice list that is read. */
const VOICES_BYTES = 4 * 1024 * 1024;

/** A voice of the person's account, as they choose it: its id, its name and what ElevenLabs says of it. */
export interface ElevenLabsVoice {
  id: string;
  name: string;
  about: string;
}

/** A gateway's answer: the provider behind it may still have made the narration. */
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 504]);

/** Whether a billed request's error answer may have been charged (#348): a 502 or 504, or a 5xx without ElevenLabs' own `{"detail":{...}}` body, which alone is assumed to charge nothing (#274 is to confirm). */
function unknownOutcome(status: number, body: string | null): boolean {
  if (status < 500) return false;
  const detail = body === null ? null : (parseJson(body) as { detail?: unknown } | null)?.detail;
  return GATEWAY_STATUSES.has(status) || typeof detail !== "object" || detail === null || Array.isArray(detail);
}

/**
 * The provider's id for a request, when its answer names a plain one: in its
 * header, or else in an error body's `detail.request_id`, also when the header
 * is there but names no plain id (#366).
 */
function requestIdOf(response: Response, body?: string): string | null {
  const plain = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id);
  const header = response.headers.get("request-id");
  if (plain(header)) return header;
  const inBody = body === undefined ? null : (parseJson(body) as { detail?: { request_id?: unknown } } | null)?.detail?.request_id;
  return plain(inBody) ? inBody : null;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** What a success answer charged: its cost header when that is a whole number, else the text that was sent. */
function characterCost(response: Response, sent: string): number {
  const declared = response.headers.get("character-cost")?.trim() ?? "";
  return /^\d{1,12}$/.test(declared) ? Number(declared) : [...sent].length;
}

/** The provider's error code, only when it is a plain identifier; its message is never used. */
function errorCode(body: string): string | null {
  const code = (parseJson(body) as { detail?: { code?: unknown } } | null)?.detail?.code;
  return typeof code === "string" && SAFE_CODE.test(code) ? code : null;
}

/** A shared promise as one caller waits for it: its stop ends the wait as `cancelled`, and the promise goes on for the others. */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(stopped());
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

/** Waits `ms`, or until `signal` aborts. */
const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

/**
 * The documented error types (2026-12-04) as the architecture's failure
 * classes, in CreatorBrio's words. A code names what is wrong more exactly
 * than its status, so the codes a person can act on are read first, except on
 * a refused key or a server error.
 */
export function classify(status: number, code: string | null): NarrationError {
  if (status !== 401 && status < 500) {
    switch (code) {
      case "text_too_long":
        return new NarrationError("user-correctable", "text_too_long", "This section's text is longer than ElevenLabs accepts in one narration. Shorten the section or split it");
      case "text_too_short":
        return new NarrationError("user-correctable", "text_too_short", "This section's text is too short for ElevenLabs to narrate. Add words to the section");
      case "empty_text":
        return new NarrationError("user-correctable", "empty_text", "This section has no text to narrate. Write the section's text first");
      case "invalid_voice_id":
        return new NarrationError("user-correctable", "invalid_voice_id", "ElevenLabs does not accept this voice id. Choose another voice for the brand or the production");
      case "voice_access_denied":
        return new NarrationError("user-correctable", "voice_access_denied", "Your ElevenLabs account may not use this voice. Choose a voice your account can use, or change your plan");
      case "model_access_denied":
        return new NarrationError("user-correctable", "model_access_denied", "Your ElevenLabs account may not use this model. Choose another model, or change your plan");
      case "subscription_required":
        return new NarrationError("user-correctable", "subscription_required", "ElevenLabs says this narration needs a paid subscription. Subscribe or upgrade your ElevenLabs plan, then resume");
      case "daily_generation_limit_reached":
        return new NarrationError("user-correctable", "daily_limit_reached", "Your ElevenLabs account reached its daily generation limit. Resume after the limit resets, or raise your plan");
    }
  }
  if (status === 401) return new NarrationError("configuration", "key_refused", `ElevenLabs refused the API key. Check ${ELEVENLABS_KEY_ENV} in .env.local and restart CreatorBrio`);
  if (status === 402) return new NarrationError("user-correctable", "insufficient_credits", "Your ElevenLabs account does not have enough credits for this narration. Add credits or raise the plan, then resume");
  if (status === 403) return new NarrationError("configuration", "not_permitted", "ElevenLabs does not allow this request for your account or key. Check the key's permissions");
  if (status === 404 && code === "model_not_found") return new NarrationError("user-correctable", "model_not_found", "ElevenLabs does not know this model. Choose another model for the brand's voice");
  if (status === 404) return new NarrationError("user-correctable", "voice_not_found", "ElevenLabs does not know this voice. Choose another voice for the brand or the production");
  if (status === 429) return new NarrationError("transient", code === "concurrent_limit_exceeded" ? "busy" : "rate_limited", "ElevenLabs asked CreatorBrio to slow down; narration is retried later");
  if (status >= 500) return new NarrationError("transient", "provider_unavailable", "ElevenLabs is unavailable at the moment; narration is retried later");
  if (code === "unsupported_model") return new NarrationError("user-correctable", "unsupported_model", "ElevenLabs does not offer this model for this voice. Choose another model");
  if (code === "invalid_voice_settings") return new NarrationError("user-correctable", "invalid_voice_settings", "ElevenLabs refused the voice's direction. Change its rate or energy");
  // The provider's code is shown only quoted and labelled as its code, as data, never as words of CreatorBrio's message (#348).
  return new NarrationError("permanent", "request_refused", `ElevenLabs refused the narration request${code ? ` (ElevenLabs error code ${JSON.stringify(code)})` : ""}`);
}

/**
 * The voice settings a direction is sent as (#348): the rate as `speed`,
 * clamped to the range ElevenLabs documents, and the energy as `stability`
 * (absent is neutral). Pitch shift, pauses, emphasis and tone are not sent.
 */
export function elevenLabsDelivery(direction: SectionDirection): { speed: number; stability: number } {
  return { speed: Math.min(ELEVENLABS_SPEED.max, Math.max(ELEVENLABS_SPEED.min, direction.rate)), stability: STABILITY[direction.energy ?? "neutral"] };
}

/** What Eleven v4 is sent of a direction (#510): the energy as `stability`, and each tone with the word it starts at and the version of its cue's words. Its speed cannot be set. */
export function dialogueDelivery(direction: SectionDirection): { stability: number; tones?: ReturnType<typeof tonesOf>; cues?: number } {
  const tones = tonesOf(direction);
  return { stability: STABILITY[direction.energy ?? "neutral"], ...(tones.length > 0 ? { tones, cues: TONE_CUES_VERSION } : {}) };
}

/** A per-section seed, so the same text, voice and model ask for the same take. */
export function seedFor(text: string, voiceId: string, model: string): number {
  return createHash("sha256").update(JSON.stringify([text, voiceId, model])).digest().readUInt32BE(0);
}

export class ElevenLabsEngine implements NarrationEngine {
  readonly name = "elevenlabs" as const;
  readonly capabilities = ELEVENLABS_CAPABILITIES;
  /** A private field, so no serialisation, inspection or log of an engine can show the key. */
  readonly #key: string;
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly limits: ElevenLabsLimits;
  /** The plan reads of this engine, one per usage intent, so the plan is read once and every take is made under it. */
  private readonly plans = new Map<UsageIntent, Promise<{ plan: string | null }>>();

  constructor(deps: ElevenLabsDeps) {
    if (deps.key.trim() === "") throw new NarrationError("configuration", "engine_not_configured", `ElevenLabs is not set up: add ${ELEVENLABS_KEY_ENV} to .env.local and restart CreatorBrio`);
    if (!KEY_CHARACTERS.test(deps.key)) throw new NarrationError("configuration", "key_invalid", `${ELEVENLABS_KEY_ENV} holds characters that cannot be sent in a request header. Check its value in .env.local and restart CreatorBrio`);
    this.#key = deps.key;
    this.fetch = deps.fetch ?? fetch;
    this.sleep = deps.sleep ?? defaultSleep;
    this.timeoutMs = deps.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.limits = {
      answerBytes: Math.min(deps.limits?.answerBytes ?? ELEVENLABS_LIMITS.answerBytes, ELEVENLABS_LIMITS.answerBytes),
      planBytes: Math.min(deps.limits?.planBytes ?? ELEVENLABS_LIMITS.planBytes, ELEVENLABS_LIMITS.planBytes),
      errorBytes: Math.min(deps.limits?.errorBytes ?? ELEVENLABS_LIMITS.errorBytes, ELEVENLABS_LIMITS.errorBytes),
    };
  }

  /** A backoff wait that a stop ends at once. */
  private async pause(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw stopped();
    let onAbort = () => {};
    const aborted = new Promise<void>((resolve) => {
      onAbort = resolve;
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await Promise.race([this.sleep(ms, signal), aborted]);
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    if (signal?.aborted) throw stopped();
  }

  /**
   * One request and its whole answer, retried with backoff only while the
   * failure is transient and, for a billed request (a narration), only while
   * it is known that nothing was made (#348):
   *
   * - An error answer made nothing and is retried on 429 and 5xx, except
   *   that for a billed request one `unknownOutcome` names (and a stop while
   *   its body is read) is possibly charged and never sent again.
   * - No answer: a connection never made sent nothing and is retried; any
   *   other (a timeout, a stop while the request was out, a lost connection)
   *   is, for a billed request, possibly charged and never sent again.
   * - A success answer to a billed request was charged: a stop no longer ends
   *   its download (the timeout alone does), and a body that then breaks is
   *   never asked for again. `billed.answered` hears of the answer at once.
   *
   * Whatever is read is bounded in bytes: `maxBytes` for a success answer, a
   * small fixed limit for an error answer, which is classified by its status
   * alone when it exceeds it.
   */
  private async send(
    pathname: string,
    init: RequestInit,
    signal: AbortSignal | undefined,
    options: { maxBytes: number; billed?: { answered: (response: Response) => void } }
  ): Promise<{ response: Response; body: string }> {
    const billed = options.billed !== undefined;
    let failure: NarrationError | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (signal?.aborted) throw stopped();
      let answered: { response: Response; body: string } | null = null;
      let reached: Response | null = null;
      // One controller per attempt: the timeout always ends it, a stop only until a billed request is answered.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      const onStop = () => controller.abort();
      signal?.addEventListener("abort", onStop, { once: true });
      try {
        const response = await this.fetch(`${API}${pathname}`, {
          ...init,
          headers: { ...(init.headers as Record<string, string>), "xi-api-key": this.#key },
          signal: controller.signal,
          redirect: "error",
        });
        reached = response;
        if (response.ok && billed) {
          options.billed!.answered(response);
          signal?.removeEventListener("abort", onStop);
        }
        const body = await readBounded(response, response.ok ? options.maxBytes : this.limits.errorBytes);
        if (body === null && response.ok) throw new NarrationError("permanent", "answer_too_large", "ElevenLabs' answer is larger than CreatorBrio accepts", 0, { requestId: requestIdOf(response) });
        answered = { response, body: body ?? "" };
      } catch (error) {
        if (error instanceof NarrationError) throw error;
        const paid = billed && reached?.ok === true;
        // A 5xx whose body could not be read is not ElevenLabs' own error, so a billed one may have been charged.
        const unanswered = billed && reached !== null && unknownOutcome(reached.status, null);
        if (signal?.aborted && !paid) throw billed && (!reached || unanswered) ? stopped(true) : stopped();
        failure = unanswered
          ? noAnswer(requestIdOf(reached!))
          : reached
            ? new NarrationError("transient", "interrupted", "The connection to ElevenLabs broke or timed out while it was answering; narration is retried later", 0, { requestId: requestIdOf(reached) })
            : billed && !neverConnected(error)
              ? noAnswer(null)
              : new NarrationError("transient", "unreachable", "ElevenLabs could not be reached; narration is retried later");
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onStop);
      }
      if (answered) {
        if (answered.response.ok) return answered;
        const requestId = requestIdOf(answered.response, answered.body);
        failure = billed && unknownOutcome(answered.response.status, answered.body) ? noAnswer(requestId) : classify(answered.response.status, errorCode(answered.body)).withRequestId(requestId);
      }
      const unknown = failure!.possiblyCharged || (billed && reached?.ok === true);
      if (failure!.failure !== "transient" || attempt === MAX_ATTEMPTS || unknown) throw failure;
      await this.pause(1000 * 2 ** (attempt - 1), signal);
    }
    throw failure!;
  }

  /** The plan, read once per usage under no caller's signal and shared, so one caller's stop ends only its own wait (#348); a failed read is forgotten. */
  async preflight(usage: UsageIntent, signal?: AbortSignal): Promise<{ plan: string | null }> {
    if (signal?.aborted) throw stopped();
    let read = this.plans.get(usage);
    if (!read) {
      read = this.readPlan(usage);
      this.plans.set(usage, read);
      read.catch(() => this.plans.delete(usage));
    }
    return untilStopped(read, signal);
  }

  private async readPlan(usage: UsageIntent): Promise<{ plan: string | null }> {
    const { body } = await this.send("/v1/user/subscription", { method: "GET" }, undefined, { maxBytes: this.limits.planBytes });
    const answer = parseJson(body) as { tier?: unknown; status?: unknown } | null;
    const tier = typeof answer?.tier === "string" ? answer.tier : null;
    const status = typeof answer?.status === "string" ? answer.status : null;
    if (tier === null || status === null || !SAFE_PLAN.test(tier) || !SAFE_PLAN.test(status) || !KNOWN_TIERS.has(tier) || !KNOWN_STATUSES.has(status)) {
      const named = tier !== null && status !== null && SAFE_PLAN.test(tier) && SAFE_PLAN.test(status) ? ` (tier ${tier}, status ${status})` : "";
      throw new NarrationError("permanent", "subscription_unreadable", `CreatorBrio could not read or does not recognise your ElevenLabs plan${named}, so it cannot tell whether this production may use it`);
    }
    // The terms (1(c)) allow a free plan only non-commercial use, and a paid plan's licence only holds while it is in good standing.
    if (usage !== "personal") {
      if (tier === "free" || FREE_STATUSES.has(status)) {
        throw new NarrationError("user-correctable", "free_plan", `Your ElevenLabs plan (tier ${tier}, status ${status}) is a free plan, and its terms allow free plans only non-commercial use; this production is ${usage}. Upgrade your ElevenLabs plan, or use the local narration engine with a speech server set up on this computer`);
      }
      if (!PAID_STATUSES.has(status)) {
        throw new NarrationError("user-correctable", "subscription_not_active", `Your ElevenLabs subscription (tier ${tier}) is ${status}, and ElevenLabs may suspend it, so CreatorBrio does not narrate a ${usage} production under it. Settle the payment with ElevenLabs, or use the local narration engine with a speech server set up on this computer`);
      }
    }
    return { plan: tier };
  }

  /** The account's voices, the first hundred by name (#512): reading them is not charged. */
  async voices(signal?: AbortSignal): Promise<ElevenLabsVoice[]> {
    const { body } = await this.send("/v2/voices?page_size=100&sort=name&sort_direction=asc", { method: "GET", headers: { accept: "application/json" } }, signal, { maxBytes: VOICES_BYTES });
    const answer = parseJson(body) as { voices?: unknown } | null;
    if (!Array.isArray(answer?.voices)) throw new NarrationError("permanent", "unexpected_answer", "ElevenLabs answered without a list of voices");
    const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, max) : "");
    return answer.voices.flatMap((v: Record<string, unknown> | null) => {
      if (typeof v?.voice_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v.voice_id)) return [];
      const labels = typeof v.labels === "object" && v.labels !== null ? Object.values(v.labels).map((l) => line(l, 40)).filter(Boolean) : [];
      return [{ id: v.voice_id, name: line(v.name, 80) || v.voice_id, about: line([...labels, line(v.description, 200)].filter(Boolean).join(", "), 200) }];
    });
  }

  async narrate(request: NarrationRequest): Promise<NarrationTake> {
    const model = request.model ?? ELEVENLABS_DEFAULT_MODEL;
    // In NFC, so the timings the provider returns cover exactly what was sent (#348).
    const { text, pronunciations } = normalizedText(request.text, request.direction.pronunciations);
    const spoken = spokenText(text, pronunciations);
    if (spoken.words.length === 0) throw new NarrationError("permanent", "nothing_to_say", "the section has no words to narrate");
    // The plan is checked here, not left to the caller: nothing is synthesised, or recorded as made under a plan, before it is.
    const { plan } = await this.preflight(request.usage, request.signal);
    const rate = request.direction.rate;
    const dialogue = usesDialogue(model);
    const contextChars = dialogue ? DIALOGUE_CONTEXT_CHARS : undefined;
    const previous = spokenContext(request.previousText?.normalize("NFC") ?? null, pronunciations, "previous", contextChars);
    const next = spokenContext(request.nextText?.normalize("NFC") ?? null, pronunciations, "next", contextChars);
    const { speed, stability } = elevenLabsDelivery(request.direction);
    const tones = dialogue ? tonesOf(request.direction) : [];
    const sent = dialogue ? cuedText(spoken, tones) : spoken.text;
    if (dialogue && [...sent].length > DIALOGUE_MAX_CHARS) {
      throw new NarrationError("user-correctable", "text_too_long", `This section's text is longer than the ${DIALOGUE_MAX_CHARS.toLocaleString("en-US")} characters Eleven v4 narrates reliably at once. Shorten the section or split it`);
    }
    const seed = seedFor(sent, request.voiceId, model);
    const pathname = dialogue ? "/v1/text-to-dialogue/with-timestamps" : `/v1/text-to-speech/${encodeURIComponent(request.voiceId)}/with-timestamps`;
    const bodyWith = (context: boolean) =>
      dialogue
        ? {
            inputs: [{ text: sent, voice_id: request.voiceId }],
            model_id: model,
            settings: { stability, similarity: 0.75 },
            ...(context && previous ? { previous_text: withoutBrackets(previous) } : {}),
            ...(context && next ? { future_text: withoutBrackets(next) } : {}),
            seed,
            apply_text_normalization: "auto",
          }
        : {
            text: sent,
            model_id: model,
            voice_settings: { stability, similarity_boost: 0.75, style: 0, use_speaker_boost: true, speed },
            ...(previous ? { previous_text: previous } : {}),
            ...(next ? { next_text: next } : {}),
            seed,
            apply_text_normalization: "auto",
          };
    // Every request that reaches a success answer is produced and charged, whatever becomes of its body or of what it says.
    let charged = 0;
    let requestId: string | null = null;
    const billed = {
      answered: (answered: Response) => {
        charged += characterCost(answered, sent);
        requestId = requestIdOf(answered);
      },
    };
    const ask = (context: boolean) =>
      this.send(
        `${pathname}?output_format=${ELEVENLABS_OUTPUT_FORMAT}`,
        { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(bodyWith(context)) },
        request.signal,
        { maxBytes: this.limits.answerBytes, billed }
      );
    let withContext = previous !== null || next !== null;
    try {
      const { response, body: answer } = await ask(withContext).catch((error: unknown) => {
        // The neighbouring text is documented for Text to Dialogue as "not supported by every model", without saying which (#510).
        // A refusal made nothing and charged nothing, so a refused v4 request is asked once more without it, and the take says so.
        // `unsupported_model` may be how that is said, so it is only believed once the request without it is refused too.
        const refused = error instanceof NarrationError && (error.code === "request_refused" || error.code === "unsupported_model") && error.charactersCharged === 0 && !error.possiblyCharged;
        if (!dialogue || !withContext || !refused) throw error;
        withContext = false;
        return ask(false);
      });
      const json = parseJson(answer) as { audio_base64?: unknown; alignment?: { characters?: unknown; character_start_times_seconds?: unknown; character_end_times_seconds?: unknown } | null } | null;
      if (typeof json?.audio_base64 !== "string" || json.audio_base64.length > (MAX_AUDIO_BYTES * 4) / 3 + 4) throw new NarrationError("permanent", "unexpected_answer", "ElevenLabs answered without usable audio");
      const wav = Buffer.from(json.audio_base64, "base64");
      const facts = readWav(wav);
      const timed = () => {
        const a = json.alignment;
        if (!a || !Array.isArray(a.characters) || !Array.isArray(a.character_start_times_seconds) || !Array.isArray(a.character_end_times_seconds)) {
          throw new NarrationError("permanent", "no_timings", "ElevenLabs answered without timings for the narration");
        }
        const given = { characters: a.characters as string[], startsSeconds: a.character_start_times_seconds as number[], endsSeconds: a.character_end_times_seconds as number[] };
        return wordTimings(spoken, dialogue ? timingsWithoutCues(spoken, tones, given) : given, facts.durationMs);
      };
      let words: WordTiming[] = [];
      try {
        words = timed();
      } catch (error) {
        if (request.timings !== "optional" || !(error instanceof NarrationError)) throw error;
      }
      const notApplied = [
        ...(request.direction.pitchShift ? ["pitch shift"] : []),
        ...(request.direction.pausesMs?.length ? ["pauses"] : []),
        ...(request.direction.emphasis?.length ? ["emphasis"] : []),
        ...(!dialogue && (request.direction.tone || request.direction.tones?.length) ? ["tone"] : []),
        ...(dialogue && rate !== 1 ? [`rate ${rate} (Eleven v4 has no speed setting)`] : []),
        ...(dialogue && !withContext && (previous !== null || next !== null) ? ["the text before and after"] : []),
        ...(!dialogue && speed !== rate ? [`rate ${rate} (ElevenLabs allows ${ELEVENLABS_SPEED.min} to ${ELEVENLABS_SPEED.max}; sent ${speed})`] : []),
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
          plan,
          requestId: requestIdOf(response),
          characters: charged,
          notApplied,
        },
      };
    } catch (error) {
      throw error instanceof NarrationError ? error.charged(charged).withRequestId(requestId) : error;
    }
  }
}
