/**
 * The ElevenLabs narration engine (#347), against the API as documented on
 * 2026-12-04 (docs/architecture/video-narration.md lists the pages read).
 *
 * One section is one request to text to speech with timestamps, which returns
 * the audio with a timing per character of the text sent. The neighbouring
 * sections' text is sent for continuity; request ids are never chained, so a
 * change to one section never makes its neighbours' takes stale. The key is
 * read from the server environment only, sent only in the request header,
 * held in a private field, and never logged, stored, returned or present in
 * any model's environment.
 */
import { createHash } from "node:crypto";
import type { NarrationDirection, UsageIntent } from "@/types/production";
import { NarrationError, type NarrationEngine, type NarrationRequest, type NarrationTake } from "./types";
import { readWav } from "./wav";
import { normalizedText, spokenContext, spokenText, wordTimings } from "./words";

export const ELEVENLABS_KEY_ENV = "ELEVENLABS_API_KEY";
/**
 * The adapter's version (#348), part of every narration fingerprint: raised
 * whenever the same request would be sent differently (the body, its fixed
 * settings, the seed, the output format) or its answer read differently, so
 * takes made by an earlier adapter are narrated again.
 */
export const ELEVENLABS_ADAPTER_VERSION = "1";
const API = "https://api.elevenlabs.io";
/** The API's default, documented as the most stable on long-form generation. */
export const ELEVENLABS_DEFAULT_MODEL = "eleven_multilingual_v2";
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

/** A narration request that may have reached ElevenLabs and has no answer of its own (a timeout, a lost connection, a gateway's or an edge's error): whether it was made and charged is unknown (#348). */
const noAnswer = (requestId: string | null) =>
  new NarrationError("transient", "no_answer", "ElevenLabs gave no answer of its own to this narration, so CreatorBrio cannot tell whether it was made and charged; it is not asked for again automatically", 0, { possiblyCharged: true, requestId });

/** A gateway's answer: the provider behind it may still have made the narration. */
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 504]);

/**
 * Whether a billed request's error answer may stand for a narration made and
 * charged (#348): a gateway's 502 or 504, or any 5xx whose body is not
 * ElevenLabs' own `{"detail":{...}}` error (an edge's page, or a body that
 * could not be read). Only ElevenLabs' own 5xx is taken to have charged
 * nothing, an assumption #274's real run is to confirm.
 */
function unknownOutcome(status: number, body: string | null): boolean {
  if (status < 500) return false;
  const detail = body === null ? null : (parseJson(body) as { detail?: unknown } | null)?.detail;
  return GATEWAY_STATUSES.has(status) || typeof detail !== "object" || detail === null || Array.isArray(detail);
}

/** The errors of a connection that was never made, so nothing was sent: refused, no such host or route, a connect timeout. */
const NEVER_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "EADDRNOTAVAIL", "UND_ERR_CONNECT_TIMEOUT"]);

function neverConnected(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown; errors?: unknown } } | null)?.cause;
  if (!cause) return false;
  if (typeof cause.code === "string") return NEVER_CONNECTED.has(cause.code);
  // Several addresses tried in turn (happy eyeballs): never connected only when none was.
  return Array.isArray(cause.errors) && cause.errors.length > 0 && cause.errors.every((e) => NEVER_CONNECTED.has((e as { code?: string })?.code ?? ""));
}

/** The provider's id for a request, when its answer names a plain one: in its header, or else in an error body's `detail.request_id`. */
function requestIdOf(response: Response, body?: string): string | null {
  const id = response.headers.get("request-id") ?? (body === undefined ? null : (parseJson(body) as { detail?: { request_id?: unknown } } | null)?.detail?.request_id);
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : null;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/**
 * A response body read as it arrives, counted in bytes after any decompression
 * (a compressed answer cannot exceed the limit by inflating, whatever length it
 * declares, and one with no declared length cannot by being long). Past the
 * limit the stream is cancelled, so nothing more is read, and the result is null.
 */
async function readBounded(response: Response, limit: number): Promise<string | null> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > limit) {
    void response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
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
 * (absent is neutral). Pitch shift, pauses and emphasis are not sent.
 */
export function elevenLabsDelivery(direction: NarrationDirection): { speed: number; stability: number } {
  return { speed: Math.min(ELEVENLABS_SPEED.max, Math.max(ELEVENLABS_SPEED.min, direction.rate)), stability: STABILITY[direction.energy ?? "neutral"] };
}

/** A per-section seed, so the same text, voice and model ask for the same take. */
export function seedFor(text: string, voiceId: string, model: string): number {
  return createHash("sha256").update(JSON.stringify([text, voiceId, model])).digest().readUInt32BE(0);
}

export class ElevenLabsEngine implements NarrationEngine {
  readonly name = "elevenlabs" as const;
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
   * - An error answer (a status other than 2xx) says the provider made
   *   nothing, so it charged nothing; 429 and 5xx are retried. For a billed
   *   request a 502 or 504 (a gateway's), or a 5xx without ElevenLabs' own
   *   error body, whatever becomes of that body, is an unknown outcome
   *   (`unknownOutcome`), and so is a stop while its body is read.
   * - No answer at all: a connection that could not be made (refused, no
   *   such host, no route, a connect timeout) sent nothing and is retried.
   *   Anything else (a timeout or a stop while the request was out, a
   *   connection lost) may have reached the provider: a billed request is
   *   then never sent again, and its failure is `possiblyCharged`, so the
   *   caller keeps what it reserved. A plan read is not billed and is retried.
   * - A success answer to a billed request was made and charged: a stop no
   *   longer ends its download, which the timeout alone bounds, so the take
   *   paid for is kept; a body that then breaks, stalls, is too large or
   *   cannot be used is never asked for again. `billed.answered` hears of the
   *   answer at once, before its body is read, so what was charged is known.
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

  /**
   * The plan is read once per usage and remembered; a failed read is not, so
   * a later call tries again. The read is shared by every caller waiting for
   * it, so it runs under no caller's signal (bounded by the request timeout
   * and the attempts): one caller's stop ends only that caller's wait, never
   * the read another caller is waiting for (#348).
   */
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
        throw new NarrationError("user-correctable", "free_plan", `Your ElevenLabs plan (tier ${tier}, status ${status}) is a free plan, and its terms allow free plans only non-commercial use; this production is ${usage}. Upgrade your ElevenLabs plan, or use the local narration engine when it is available`);
      }
      if (!PAID_STATUSES.has(status)) {
        throw new NarrationError("user-correctable", "subscription_not_active", `Your ElevenLabs subscription (tier ${tier}) is ${status}, and ElevenLabs may suspend it, so CreatorBrio does not narrate a ${usage} production under it. Settle the payment with ElevenLabs, or use the local narration engine when it is available`);
      }
    }
    return { plan: tier };
  }

  async narrate(request: NarrationRequest): Promise<NarrationTake> {
    const model = request.model ?? ELEVENLABS_DEFAULT_MODEL;
    // In NFC, so the timings the provider returns cover exactly what was sent (#348).
    const { text, pronunciations } = normalizedText(request.text, request.direction.pronunciations);
    const spoken = spokenText(text, pronunciations);
    if (spoken.words.length === 0) throw new NarrationError("permanent", "nothing_to_say", "the section has no words to narrate");
    // The plan is checked here, not left to the caller: nothing is synthesised, or recorded as made under a plan, before it is.
    const { plan } = await this.preflight(request.usage, request.signal);
    const previous = spokenContext(request.previousText?.normalize("NFC") ?? null, pronunciations, "previous");
    const next = spokenContext(request.nextText?.normalize("NFC") ?? null, pronunciations, "next");
    const rate = request.direction.rate;
    const { speed, stability } = elevenLabsDelivery(request.direction);
    const body = {
      text: spoken.text,
      model_id: model,
      voice_settings: { stability, similarity_boost: 0.75, style: 0, use_speaker_boost: true, speed },
      ...(previous ? { previous_text: previous } : {}),
      ...(next ? { next_text: next } : {}),
      seed: seedFor(spoken.text, request.voiceId, model),
      apply_text_normalization: "auto",
    };
    // Every request that reaches a success answer is produced and charged, whatever becomes of its body or of what it says.
    let charged = 0;
    let requestId: string | null = null;
    const billed = {
      answered: (answered: Response) => {
        charged += characterCost(answered, spoken.text);
        requestId = requestIdOf(answered);
      },
    };
    try {
      const { response, body: answer } = await this.send(
        `/v1/text-to-speech/${encodeURIComponent(request.voiceId)}/with-timestamps?output_format=${ELEVENLABS_OUTPUT_FORMAT}`,
        { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) },
        request.signal,
        { maxBytes: this.limits.answerBytes, billed }
      );
      const json = parseJson(answer) as { audio_base64?: unknown; alignment?: { characters?: unknown; character_start_times_seconds?: unknown; character_end_times_seconds?: unknown } | null } | null;
      if (typeof json?.audio_base64 !== "string" || json.audio_base64.length > (MAX_AUDIO_BYTES * 4) / 3 + 4) throw new NarrationError("permanent", "unexpected_answer", "ElevenLabs answered without usable audio");
      const a = json.alignment;
      if (!a || !Array.isArray(a.characters) || !Array.isArray(a.character_start_times_seconds) || !Array.isArray(a.character_end_times_seconds)) {
        throw new NarrationError("permanent", "no_timings", "ElevenLabs answered without timings for the narration");
      }
      const wav = Buffer.from(json.audio_base64, "base64");
      const facts = readWav(wav);
      const words = wordTimings(spoken, { characters: a.characters as string[], startsSeconds: a.character_start_times_seconds as number[], endsSeconds: a.character_end_times_seconds as number[] }, facts.durationMs);
      const notApplied = [
        ...(request.direction.pitchShift ? ["pitch shift"] : []),
        ...(request.direction.pausesMs?.length ? ["pauses"] : []),
        ...(request.direction.emphasis?.length ? ["emphasis"] : []),
        ...(speed !== rate ? [`rate ${rate} (ElevenLabs allows ${ELEVENLABS_SPEED.min} to ${ELEVENLABS_SPEED.max}; sent ${speed})`] : []),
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
