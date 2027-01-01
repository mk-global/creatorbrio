/**
 * Gemini watches a public YouTube video (#530), which it can do at up to
 * twenty-four pictures a second under Google's own terms. It is the only thing
 * Gemini is used for: it is sent the video's public address, the seconds to
 * look at, our instructions and what the person asked to look for. Never a
 * local video, a brand, a script, the library or anything made here.
 *
 * It is meant for a key of a project without billing. That service is often
 * overloaded and can take minutes to begin an answer, so a request is patient
 * and is sent at most `TRIES` times, further apart each time; after that the
 * work stops where it is and goes on when the person says so. A video Gemini
 * may not open is told as that, and is not got another way.
 *
 * The key is read when it is used, goes only into a header, and is in no
 * message, log or address.
 */
import http from "node:http";
import https from "node:https";
import { standIn } from "./youtube";
import { addressOf } from "./youtube-address";

export const GEMINI_KEY_ENV = "GEMINI_API_KEY";
const MODEL = "gemini-helium";
/** Answers have been seen to begin after five minutes. */
const PATIENCE_MS = 600_000;
const WAITS_MS = [30_000, 120_000, 300_000];
/** The most requests one look makes. */
export const TRIES = WAITS_MS.length + 1;
const MAX_ANSWER = 4 * 1024 * 1024;

export interface Watch {
  system: string;
  schema: unknown;
  input: string;
  videoId: string;
  /** The seconds to look at; the whole video without them. */
  stretch?: { startUs: number; endUs: number };
  perSecond: number;
  detail: "high" | "medium";
  /** It also hears the video; without it only the pictures are looked at. */
  hears?: boolean;
  signal: AbortSignal;
  /** Told of every request that is sent. */
  sent?(): void;
  /** Told when it waits before trying again, and when it tries. */
  waiting?(waits: boolean): void;
}
export type Watcher = (watch: Watch) => Promise<unknown>;

export type WatchCode = "watch_not_set_up" | "watch_key_refused" | "watch_busy" | "watch_allowance" | "video_refused" | "video_too_long" | "watch_failed" | "cancelled";
/** Why a video could not be watched, in words for the person. */
export class WatchFailure extends Error {
  constructor(readonly code: WatchCode, message = SAID[code]) {
    super(message);
  }
}
const SAID: Record<WatchCode, string> = {
  watch_not_set_up: "Videos on the web are watched by Gemini, which is not set up. Settings says how. A video on this computer needs none of it.",
  watch_key_refused: "Google refused the Gemini key. Check it, as Settings describes.",
  watch_busy: "Gemini is overloaded and did not answer, though it was asked several times. What is done is kept: go on later.",
  watch_allowance: "Today's free use of Gemini is used up. What is done is kept: go on tomorrow.",
  video_refused: "Gemini may not open this video. It may be unlisted or restricted. Nothing else is tried. If you have the video as a file, choose that instead.",
  video_too_long: "This video is too long to be looked through at once. Go to a moment of it and study that instead.",
  watch_failed: "Gemini did not give an answer that could be used. Try again.",
  cancelled: "Stopped.",
};
/** Failures that would meet the next video too. */
export const WATCH_STOPS: readonly WatchCode[] = ["watch_not_set_up", "watch_key_refused", "watch_busy", "watch_allowance", "cancelled"];

const keyOf = (env: Readonly<Record<string, string | undefined>>): string | null => {
  const key = env[GEMINI_KEY_ENV]?.trim() ?? "";
  return /^[\x21-\x7e]{10,300}$/.test(key) ? key : null;
};
/** Whether videos on the web can be watched; never anything of the key. */
export const watchConfigured = (env: Readonly<Record<string, string | undefined>> = process.env): boolean => keyOf(env) !== null;

export interface Answer {
  status: number;
  body: string;
}
/** Sends one request and reads its whole answer. Node's own `fetch` gives up on an answer that takes five minutes to begin. */
export type Send = (path: string, key: string, body: string, signal: AbortSignal) => Promise<Answer>;

const send: Send = (path, key, body, signal) =>
  new Promise((resolve, reject) => {
    const local = standIn();
    const request = (local ? http : https).request(`${local ?? "https://generativelanguage.googleapis.com"}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key }, signal }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        text += chunk;
        if (text.length > MAX_ANSWER) request.destroy(new Error("too long"));
      });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
      response.on("error", reject);
      response.on("aborted", () => reject(new Error("cut off")));
    });
    request.on("error", reject);
    request.end(body);
  });

interface GoogleError {
  message?: string;
  details?: { reason?: string; retryDelay?: string; violations?: { quotaId?: string }[] }[];
}
const errorIn = (body: string): GoogleError => {
  try {
    const said = JSON.parse(body) as unknown;
    return ((Array.isArray(said) ? said[0] : said) as { error?: GoogleError })?.error ?? {};
  } catch {
    return {};
  }
};

/** What a refusal means; null when asking again later may help. */
function refusal(status: number, { message = "", details = [] }: GoogleError): WatchCode | null {
  const list = Array.isArray(details) ? details : [];
  const about = list.some((d) => /^(API_KEY|SERVICE_|CONSUMER_|BILLING_)/.test(d.reason ?? ""));
  if (status === 401 || about || /api key/i.test(message)) return "watch_key_refused";
  if (status === 403) return "video_refused";
  if (status === 429) return list.some((d) => d.violations?.some((v) => /PerDay/i.test(v.quotaId ?? ""))) ? "watch_allowance" : null;
  if (status === 400 && /token/i.test(message) && /exceed|maximum|limit/i.test(message)) return "video_too_long";
  return status >= 500 || status === 408 ? null : "watch_failed";
}

/** The text of a streamed answer; a refusal inside it is a failure. */
function answerIn(body: string): { value: unknown } | { failure: WatchCode | null } {
  let text = "";
  let finished: string | undefined;
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    let part: { error?: GoogleError & { code?: number }; promptFeedback?: { blockReason?: string }; candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    try {
      part = JSON.parse(line.slice(5));
    } catch {
      return { failure: null };
    }
    if (part.error) return { failure: refusal(part.error.code ?? 500, part.error) };
    if (part.promptFeedback?.blockReason) return { failure: "video_refused" };
    const [candidate] = part.candidates ?? [];
    for (const p of candidate?.content?.parts ?? []) if (!p.thought && typeof p.text === "string") text += p.text;
    finished = candidate?.finishReason ?? finished;
  }
  // An answer that was cut off before its end is no answer.
  if (finished === undefined) return { failure: null };
  if (finished !== "STOP") return { failure: finished === "MAX_TOKENS" ? "watch_failed" : "video_refused" };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { failure: "watch_failed" };
  }
}

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

const seconds = (us: number) => `${(us / 1e6).toFixed(3)}s`;

export function geminiWatcher(options: { env?: Readonly<Record<string, string | undefined>>; send?: Send; pause?: typeof pause } = {}): Watcher {
  return async ({ system, schema, input, videoId, stretch, perSecond, detail, hears, signal, sent, waiting }) => {
    const key = keyOf(options.env ?? process.env);
    if (!key) throw new WatchFailure("watch_not_set_up");
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [
        {
          role: "user",
          parts: [
            {
              fileData: { mimeType: "video/*", fileUri: addressOf(videoId) },
              mediaProcessing: "STATIC",
              videoMetadata: { ...(stretch ? { startOffset: seconds(stretch.startUs), endOffset: seconds(stretch.endUs) } : {}), fps: perSecond, contentLayers: hears ? ["FRAMES", "AUDIO"] : ["FRAMES"] },
            },
            { text: input },
          ],
        },
      ],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, mediaResolution: `MEDIA_RESOLUTION_${detail.toUpperCase()}`, thinkingConfig: { thinkingLevel: "MEDIUM" } },
    });
    for (let tried = 0; ; tried++) {
      if (signal.aborted) throw new WatchFailure("cancelled");
      const started = Date.now();
      let status = 0;
      let failure: WatchCode | null = null;
      let delayMs = 0;
      sent?.();
      try {
        const answer = await (options.send ?? send)(`/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`, key, body, AbortSignal.any([signal, AbortSignal.timeout(PATIENCE_MS)]));
        status = answer.status;
        if (status === 200) {
          const read = answerIn(answer.body);
          if ("value" in read) {
            console.info("[video motion] watched", { ms: Date.now() - started, tried: tried + 1 });
            return read.value;
          }
          failure = read.failure;
        } else {
          const error = errorIn(answer.body);
          failure = refusal(status, error);
          delayMs = 1000 * Number(/^(\d{1,4})/.exec((Array.isArray(error.details) ? error.details : []).find((d) => d.retryDelay)?.retryDelay ?? "")?.[1] ?? 0);
        }
      } catch {
        // No answer in time, or a connection that broke: asked again like an overload.
      }
      if (signal.aborted) throw new WatchFailure("cancelled");
      console.warn("[video motion] not_watched", { status, code: failure ?? "watch_busy", ms: Date.now() - started, tried: tried + 1 });
      if (failure) throw new WatchFailure(failure);
      if (tried === WAITS_MS.length) throw new WatchFailure("watch_busy");
      waiting?.(true);
      await (options.pause ?? pause)(Math.max(WAITS_MS[tried], Math.min(delayMs, 600_000)), signal);
      waiting?.(false);
    }
  };
}
