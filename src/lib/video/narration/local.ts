/**
 * The local narration engine (#349): a speech server the person runs on this
 * computer, as a separate process (Kokoro-FastAPI, for example), reached over
 * loopback with the OpenAI-compatible speech contract:
 *
 *   POST <address>/v1/audio/speech  {model, input, voice, response_format: "wav", speed}
 *
 * which answers with the audio and no word timings. The words are timed by
 * running whisper.cpp on the take and aligning what it heard to the text
 * sent (`alignedWordTimings`), so the timings name exactly the section's
 * words, or the take is refused.
 *
 * Only loopback is ever reached: the address is checked when the
 * installation is read and again before every request, where `localhost` must
 * resolve only to loopback addresses and the request goes to the address
 * checked, never to a name resolved again, and never through a proxy: it is
 * sent with node:http on a connection of its own, which no proxy setting in
 * the environment reaches. A redirect is refused, not followed. The engine is
 * sent no key and its answer is bounded and read as data. It charges nothing,
 * so it never retries by itself: a run's Resume is the retry.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { Agent, request as httpRequest, type ClientRequest, type IncomingMessage, type RequestOptions } from "node:http";
import { isIP, isIPv4, isIPv6 } from "node:net";

import { ToolError } from "@/lib/video/media/tools";
import type { UsageIntent } from "@/types/production";
import { alignedWordTimings, type HeardWord } from "./alignment";
import { notAppliedBy, speedSent } from "./capabilities";
import { neverConnected } from "./http";
import { LOCAL_DEFAULT_MODEL } from "./models";
import { NarrationError, type NarrationCapabilities, type NarrationEngine, type NarrationRequest, type NarrationTake } from "./types";
import { canonicalWav, readWav } from "./wav";
import type { WordTranscriber } from "./whisper";
import { normalizedText, spokenText } from "./words";

/** The local engine's address: an http URL on this computer. */
export const LOCAL_ENGINE_ENV = "CREATORBRIO_LOCAL_NARRATION_URL";
/** The adapter's version, in every narration fingerprint: raised whenever the same request would be sent or read differently. */
export const LOCAL_ADAPTER_VERSION = "1";
/** The model asked for when a voice names none (in `models.ts`, which the Brands screen reads). */
export { LOCAL_DEFAULT_MODEL };
/** Speed as the OpenAI speech contract defines it, which Kokoro-FastAPI follows: 0.25 to 4. */
export const LOCAL_SPEED = { min: 0.25, max: 4 } as const;
/** The contract has a rate and nothing else of a direction; the timings come from aligning the text to the audio. */
export const LOCAL_CAPABILITIES: Readonly<NarrationCapabilities> = { speed: LOCAL_SPEED, energy: false, pitchShift: false, pauses: false, emphasis: false, wordTimings: "alignment", voiceListing: false };
/** The most characters of text one request sends: the OpenAI speech contract's input limit. */
export const LOCAL_MAX_INPUT_CHARS = 4096;
/** The most bytes of audio read from the server: far more than LOCAL_MAX_INPUT_CHARS of speech. */
export interface LocalLimits {
  answerBytes: number;
}
export const LOCAL_LIMITS: Readonly<LocalLimits> = { answerBytes: 64 * 1024 * 1024 };
/** A local server may run on the CPU: five minutes for one section. */
const REQUEST_TIMEOUT_MS = 5 * 60_000;

const ADDRESS_RULE = `${LOCAL_ENGINE_ENV} must be an http address on this computer (127.0.0.1, [::1] or localhost, and a port) without a user name, password, query or fragment, so it is not used; change it and restart CreatorBrio`;

/** Whether the address as written names its port: the URL parser drops a port of 80, so the text is read. */
const namesPort = (raw: string) => /^http:\/\/(?:\[[^\]]*\]|[^/?#@:]*):\d+(?:\/|$)/iu.test(raw);

/** A host as the URL holds it, without an IPv6 literal's brackets. */
const bare = (hostname: string) => (hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname);

/** Whether an IP address is loopback: 127.0.0.0/8 or ::1, written in any form. Never an IPv4-mapped address or an unspecified one (0.0.0.0, ::). */
export function isLoopbackAddress(address: string): boolean {
  if (isIPv4(address)) return address.split(".")[0] === "127";
  if (!isIPv6(address)) return false;
  try {
    return new URL(`http://[${address}]/`).hostname === "[::1]";
  } catch {
    return false;
  }
}

export type LocalAddress = { ok: true; url: URL } | { ok: false; reason: string };

/**
 * The configured address, when it is one the engine may use: http, a
 * loopback IP address or `localhost`, a port, and no credentials, query or
 * fragment. The reason names the setting, never its value.
 */
export function localAddress(value: string | undefined): LocalAddress {
  const raw = value?.trim() ?? "";
  if (raw === "") return { ok: false, reason: `${LOCAL_ENGINE_ENV} is not set: set it to the address of a speech server on this computer and restart CreatorBrio` };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: ADDRESS_RULE };
  }
  if (url.protocol !== "http:" || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || !namesPort(raw)) return { ok: false, reason: ADDRESS_RULE };
  const host = bare(url.hostname);
  return host === "localhost" || isLoopbackAddress(host) ? { ok: true, url } : { ok: false, reason: ADDRESS_RULE };
}

/** The speech route under an address: `<address>/v1/audio/speech`, or `<address>/audio/speech` when the address already ends in `/v1`, as OpenAI clients write it. */
export function speechUrl(address: URL): URL {
  const url = new URL(address.href);
  const base = url.pathname.replace(/\/+$/u, "");
  url.pathname = `${base}${base.endsWith("/v1") ? "" : "/v1"}/audio/speech`;
  return url;
}

/** Every address a host name resolves to. */
export type Lookup = (hostname: string) => Promise<string[]>;
const systemLookup: Lookup = async (hostname) => (await dnsLookup(hostname, { all: true, verbatim: true })).map((a) => a.address);

const notLoopback = () =>
  new NarrationError("configuration", "address_not_loopback", `${LOCAL_ENGINE_ENV} names localhost, which this computer resolves to an address that is not loopback, so CreatorBrio sends no narration there. Use 127.0.0.1 or [::1] instead and restart CreatorBrio`);

/** The loopback addresses a request may go to, checked now: the address itself, or every address `localhost` resolves to, when all are loopback. */
async function loopbackTargets(url: URL, lookup: Lookup): Promise<string[]> {
  const host = bare(url.hostname);
  if (isIP(host) !== 0) {
    if (!isLoopbackAddress(host)) throw new NarrationError("configuration", "address_refused", ADDRESS_RULE);
    return [host];
  }
  if (host !== "localhost") throw new NarrationError("configuration", "address_refused", ADDRESS_RULE);
  const all = await lookup(host).catch(() => [] as string[]);
  if (all.length === 0 || !all.every(isLoopbackAddress)) throw notLoopback();
  return [...new Set(all)];
}

const stopped = () => new NarrationError("cancelled", "cancelled", "the narration was stopped");

/** `work`, or a rejection as soon as `signal` aborts, for work that cannot itself be stopped (looking up a name). */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Sends one HTTP request: node:http's `request`, replaced in tests. */
export type SendRequest = (options: RequestOptions, onAnswer: (answer: IncomingMessage) => void) => ClientRequest;

/** The answer's body as it arrives, at most `limit` bytes, or null past it, when reading stops; a stop ends the read at once. */
async function readAnswer(answer: IncomingMessage, limit: number, signal: AbortSignal): Promise<Buffer | null> {
  if (Number(answer.headers["content-length"]) > limit) {
    answer.destroy();
    return null;
  }
  const onAbort = () => answer.destroy(new Error("stopped"));
  if (signal.aborted) onAbort();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    // Leaving the loop early ends the stream, so nothing more is read.
    for await (const chunk of answer as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > limit) return null;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** A refusal by the local speech server, by its status alone: its body is never read. */
export function classifyLocal(status: number): NarrationError {
  if (status === 400 || status === 422) {
    return new NarrationError("user-correctable", "request_refused", `The local speech server refused the narration request (HTTP ${status}). Check that it offers the voice and the model the brand or production names`);
  }
  if (status === 413) return new NarrationError("user-correctable", "text_too_long", "This section's text is longer than the local speech server accepts in one narration. Shorten the section or split it");
  if (status === 401 || status === 403) {
    return new NarrationError("configuration", "not_permitted", `The local speech server refused CreatorBrio's request (HTTP ${status}). CreatorBrio sends it no key: run it without authentication on this computer`);
  }
  if (status === 404 || status === 405) {
    return new NarrationError("configuration", "not_found", `The local speech server answered HTTP ${status}: there is no OpenAI-compatible /v1/audio/speech at the address ${LOCAL_ENGINE_ENV} names. Check the address and restart CreatorBrio`);
  }
  if (status === 429 || status === 503) return new NarrationError("transient", "busy", "The local speech server is busy; Resume tries again");
  if (status >= 500) return new NarrationError("transient", "engine_failed", `The local speech server failed while narrating (HTTP ${status}); Resume tries again`);
  return new NarrationError("permanent", "request_refused", `The local speech server refused the narration request (HTTP ${status})`);
}

/** A failure to time a take's words, in CreatorBrio's words: never whisper.cpp's output. */
function alignmentFailure(error: unknown, signal: AbortSignal | undefined): NarrationError {
  if (error instanceof NarrationError) return error;
  if (signal?.aborted) return stopped();
  if (error instanceof ToolError && error.reason === "missing") {
    return new NarrationError("configuration", "alignment_unavailable", "The local narration engine cannot time its words: whisper.cpp or FFmpeg is not installed");
  }
  if (error instanceof ToolError && error.reason === "timeout") return new NarrationError("transient", "alignment_timed_out", "whisper.cpp took too long to time the narration's words; Resume tries again");
  return new NarrationError("permanent", "alignment_failed", "whisper.cpp could not time the narration's words");
}

export interface LocalDeps {
  /** The address, as CREATORBRIO_LOCAL_NARRATION_URL holds it. */
  url: string;
  transcriber: WordTranscriber;
  request?: SendRequest;
  lookup?: Lookup;
  timeoutMs?: number;
  /** A lower body limit than LOCAL_LIMITS, for tests; it cannot be raised above it. */
  limits?: Partial<LocalLimits>;
}

export class LocalNarrationEngine implements NarrationEngine {
  readonly name = "local" as const;
  readonly capabilities = LOCAL_CAPABILITIES;
  private readonly speech: URL;
  private readonly transcriber: WordTranscriber;
  private readonly send: SendRequest;
  private readonly lookup: Lookup;
  private readonly timeoutMs: number;
  private readonly limits: LocalLimits;

  constructor(deps: LocalDeps) {
    const address = localAddress(deps.url);
    if (!address.ok) throw new NarrationError("configuration", "address_refused", address.reason);
    this.speech = speechUrl(address.url);
    this.transcriber = deps.transcriber;
    this.send = deps.request ?? httpRequest;
    this.lookup = deps.lookup ?? systemLookup;
    this.timeoutMs = deps.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.limits = { answerBytes: Math.min(deps.limits?.answerBytes ?? LOCAL_LIMITS.answerBytes, LOCAL_LIMITS.answerBytes) };
  }

  /** No plan to read: whether whisper.cpp, its model and FFmpeg are here to time the words, checked before every narration. */
  async preflight(_usage: UsageIntent, signal?: AbortSignal): Promise<{ plan: string | null }> {
    if (signal?.aborted) throw stopped();
    const ready = this.transcriber.readiness();
    if (!ready.ok) throw new NarrationError("configuration", "alignment_unavailable", `The local narration engine cannot time its words: ${ready.reason}`);
    return { plan: null };
  }

  /**
   * One POST of the body to one loopback address. node:http never follows a redirect, and the
   * request has an agent of its own: Node's global agent and fetch send through HTTP_PROXY when
   * NODE_USE_ENV_PROXY or --use-env-proxy is set, which would take the text off this computer.
   */
  private post(address: string, body: string, signal: AbortSignal): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const headers = { host: this.speech.host, "content-type": "application/json", "content-length": Buffer.byteLength(body), accept: "audio/wav", "accept-encoding": "identity" };
      const request = this.send({ host: address, port: Number(this.speech.port || 80), path: this.speech.pathname, method: "POST", headers, agent: new Agent(), signal }, resolve);
      request.on("error", reject);
      // A server switching protocols gives no response and no error: end the request, or a deadline and a stop would wait on it for ever.
      request.on("upgrade", (_answer, socket) => {
        socket.destroy();
        reject(new NarrationError("permanent", "unexpected_audio", "The local speech server switched protocols instead of answering with audio"));
      });
      // Whatever else closes the request before an answer arrived ends it too (a later reject is ignored).
      request.on("close", () => reject(new Error("the local speech server closed the request without answering")));
      request.end(body);
    });
  }

  /** One request for the section's audio to the loopback address checked now, bounded in time and size; never retried. */
  private async speak(body: string, signal: AbortSignal | undefined): Promise<Buffer> {
    if (signal?.aborted) throw stopped();
    // The deadline and a stop hold from the start, looking up localhost included.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onStop = () => controller.abort();
    signal?.addEventListener("abort", onStop, { once: true });
    try {
      const targets = await untilAborted(loopbackTargets(this.speech, this.lookup), controller.signal);
      let answer: IncomingMessage | null = null;
      for (const [n, address] of targets.entries()) {
        try {
          answer = await this.post(address, body, controller.signal);
          break;
        } catch (error) {
          // An address that refused the connection was sent nothing, so the next one localhost names is tried.
          if (n < targets.length - 1 && neverConnected(error) && !controller.signal.aborted) continue;
          throw error;
        }
      }
      const status = answer!.statusCode ?? 0;
      if (status < 200 || status > 299) {
        answer!.destroy();
        if (status >= 300 && status < 400) {
          throw new NarrationError("configuration", "redirect_refused", `The local speech server answered with a redirect, which CreatorBrio never follows. Set ${LOCAL_ENGINE_ENV} to the server's own address and restart CreatorBrio`);
        }
        throw classifyLocal(status);
      }
      const encoding = answer!.headers["content-encoding"];
      if (encoding !== undefined && encoding.trim().toLowerCase() !== "identity") {
        answer!.destroy();
        throw new NarrationError("permanent", "unexpected_audio", "The local speech server compressed its answer, which CreatorBrio does not read: it must answer with plain WAV");
      }
      const audio = await readAnswer(answer!, this.limits.answerBytes, controller.signal);
      if (audio === null) throw new NarrationError("permanent", "answer_too_large", "The local speech server's answer is larger than CreatorBrio accepts");
      return audio;
    } catch (error) {
      if (error instanceof NarrationError) throw error;
      if (signal?.aborted) throw stopped();
      if (controller.signal.aborted) throw new NarrationError("transient", "timed_out", `The local speech server did not finish within ${Math.round(this.timeoutMs / 1000)} seconds; Resume tries again`);
      if (neverConnected(error)) throw new NarrationError("transient", "unreachable", `The local speech server could not be reached at the address ${LOCAL_ENGINE_ENV} names. Start it, then press Resume`);
      throw new NarrationError("transient", "interrupted", "The connection to the local speech server broke while it was answering; Resume tries again");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onStop);
    }
  }

  async narrate(request: NarrationRequest): Promise<NarrationTake> {
    const model = request.model ?? LOCAL_DEFAULT_MODEL;
    // In NFC, so the timings name exactly the words of the text sent, as with every engine (#348).
    const { text, pronunciations } = normalizedText(request.text, request.direction.pronunciations);
    const spoken = spokenText(text, pronunciations);
    if (spoken.words.length === 0) throw new NarrationError("permanent", "nothing_to_say", "the section has no words to narrate");
    if ([...spoken.text].length > LOCAL_MAX_INPUT_CHARS) {
      throw new NarrationError("user-correctable", "text_too_long", `This section's text is longer than the ${LOCAL_MAX_INPUT_CHARS} characters the local engine is sent in one narration. Shorten the section or split it`);
    }
    await this.preflight(request.usage, request.signal);
    // The contract has no neighbouring text, pitch, pauses or emphasis: only the rate is sent of the direction.
    const body = JSON.stringify({ model, input: spoken.text, voice: request.voiceId, response_format: "wav", speed: speedSent(LOCAL_CAPABILITIES, request.direction.rate) });
    const audio = await this.speak(body, request.signal);
    const facts = readWav(audio);
    // Kept as plain WAV: a streamed answer's unknown lengths and any metadata chunk are written out of it.
    const wav = canonicalWav(audio, facts);
    let heard: HeardWord[];
    try {
      heard = await this.transcriber.words(wav, request.signal);
    } catch (error) {
      throw alignmentFailure(error, request.signal);
    }
    return {
      wav,
      sampleRate: facts.sampleRate,
      durationMs: facts.durationMs,
      words: alignedWordTimings(spoken, heard, facts.durationMs),
      // A local engine charges nothing.
      provenance: { engine: "local", model, voiceId: request.voiceId, plan: null, requestId: null, characters: 0, notApplied: notAppliedBy(LOCAL_CAPABILITIES, request.direction, "the local engine") },
    };
  }
}
