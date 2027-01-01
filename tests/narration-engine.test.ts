import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// The narration engine (#347): pronunciations as respellings with timings
// mapped back to the script's words, strict WAV, the ElevenLabs adapter
// against a stubbed fetch (its request, the free-plan rule, failure classes
// and retries, and errors that never carry the provider's text or the key),
// configuration, and no provider key in any Claude CLI's environment.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

import { CONTEXT_CHARS, normalizedText, pronunciationsUsed, spokenContext, spokenText, TIMING_TOLERANCE_MS, wordTimings } from "@/lib/video/narration/words";
import { readWav, writeWav } from "@/lib/video/narration/wav";
import { classify, ELEVENLABS_ADAPTER_VERSION, ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_SPEED, ElevenLabsEngine, seedFor } from "@/lib/video/narration/elevenlabs";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { DEFAULT_NARRATION_MODELS, defaultEngine, deliverySent, engineFor, NARRATION_ENGINE_VERSIONS, narrationInstallation, resolveVoice, voiceSnapshot } from "@/lib/video/narration/config";
import { NarrationError, type NarrationRequest } from "@/lib/video/narration/types";
import { PROVIDER_SECRET_ENV, withoutProviderSecrets } from "@/lib/provider-secrets";
import { checkNarrationDirectionEntry, isSafePronunciationKey } from "@/lib/video/production/shape-narration";
import { Issues } from "@/lib/video/production/primitives";
import { pickBrandNarration } from "@/lib/api-input";
import type { NarrationDirection } from "@/types/production";
import { runStructuredClaude } from "@/lib/structured-claude";

const KEY = "sk_test_not_a_real_key_0123456789";

function request(overrides: Partial<NarrationRequest> = {}): NarrationRequest {
  return { text: "Lovell flew Apollo 13.", voiceId: "voice-abc", direction: { rate: 1 }, usage: "commercial", previousText: null, nextText: null, ...overrides };
}

/** A WAV as long as `text`'s alignment in `answer`: a tenth of a second per character. */
function audioFor(text: string, sampleRate = 24_000) {
  return writeWav(new Int16Array([...text].length * (sampleRate / 10)), sampleRate);
}

/** A provider answer whose alignment covers `text` exactly, one tenth of a second per character, with audio exactly as long. */
function answer(text: string, wav = audioFor(text)) {
  const chars = [...text];
  return { audio_base64: wav.toString("base64"), alignment: { characters: chars, character_start_times_seconds: chars.map((_, i) => i / 10), character_end_times_seconds: chars.map((_, i) => (i + 1) / 10) }, normalized_alignment: null };
}

function stubFetch(responses: Array<() => Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    return next();
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

// Everything the engines write to the console during these tests, checked for the key at the end.
const logged: string[] = [];
beforeAll(() => {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
  }
});
afterAll(() => {
  expect(logged.join("\n")).not.toContain(KEY);
  vi.restoreAllMocks();
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const noSleep = vi.fn(async () => undefined);

describe("pronunciations and word timings", () => {
  it("respells a word wherever it is said, keeping its punctuation, and maps timings back to the script's words", () => {
    const spoken = spokenText("Lovell, then lovell; and Swigert.", { Lovell: "LUV-ul" });
    expect(spoken.text).toBe("LUV-ul, then LUV-ul; and Swigert.");
    expect(spoken.words.map((w) => w.word)).toEqual(["Lovell,", "then", "lovell;", "and", "Swigert."]);
    const chars = [...spoken.text];
    const words = wordTimings(spoken, { characters: chars, startsSeconds: chars.map((_, i) => i / 10), endsSeconds: chars.map((_, i) => (i + 1) / 10) }, chars.length * 100);
    expect(words[0]).toEqual({ word: "Lovell,", startMs: 0, endMs: 700 });
    expect(words[1]).toEqual({ word: "then", startMs: 800, endMs: 1200 });
    expect(words.map((w) => w.word)).toEqual(spoken.words.map((w) => w.word));
  });

  it("matches an acronym key only as written, so US never respells us, and other keys ignoring case", () => {
    expect(spokenText("Tell us in the US. Us!", { US: "you ess" }).text).toBe("Tell us in the you ess. Us!");
    expect(spokenText("NASA and Nasa", { NASA: "NAH-suh" }).text).toBe("NAH-suh and Nasa");
    expect(spokenText("LOVELL and lovell", { Lovell: "LUV-ul" }).text).toBe("LUV-ul and LUV-ul");
    // An exact key wins over a differently cased one.
    expect(spokenText("US us", { US: "you ess", us: "uss" }).text).toBe("you ess uss");
  });

  it("matches a word with a trailing possessive and keeps the suffix", () => {
    const pronunciations = { Lovell: "LUV-ul", US: "you ess" };
    expect(spokenText("Lovell's, Lovell\u2019s. LOVELL'S", pronunciations).text).toBe("LUV-ul's, LUV-ul\u2019s. LUV-ul'S");
    expect(spokenText("the US's and us's", pronunciations).text).toBe("the you ess's and us's");
    // A key that holds the possessive itself is matched as written first.
    expect(spokenText("Lovell's", { "Lovell's": "LUV-uls", Lovell: "LUV-ul" }).text).toBe("LUV-uls");
    const spoken = spokenText("Lovell's turn", pronunciations);
    expect(spoken.words.map((w) => w.word)).toEqual(["Lovell's", "turn"]);
  });

  it("counts characters as code points, as providers do, and keeps joiners inside words", () => {
    const spoken = spokenText("Go 🚀 now می‌خواهم", {});
    expect(spoken.words.map((w) => [w.start, w.end])).toEqual([[0, 2], [3, 4], [5, 8], [9, 17]]);
  });

  it("refuses timings that do not cover exactly the text sent", () => {
    const spoken = spokenText("Two words", {});
    const chars = [...spoken.text];
    expect(() => wordTimings(spoken, { characters: chars.slice(1), startsSeconds: chars.map(() => 0), endsSeconds: chars.map(() => 0) }, 1000)).toThrow(expect.objectContaining({ code: "alignment_mismatch" }));
    expect(() => wordTimings(spoken, { characters: chars, startsSeconds: chars.map(() => Number.NaN), endsSeconds: chars.map(() => 1) }, 1000)).toThrow(expect.objectContaining({ code: "alignment_invalid" }));
  });

  it("refuses timings that go backwards, instead of repairing them into timings nobody gave", () => {
    const spoken = spokenText("a b", {});
    const timings = (starts: number[], ends: number[], durationMs: number) => () => wordTimings(spoken, { characters: ["a", " ", "b"], startsSeconds: starts, endsSeconds: ends }, durationMs);
    // The second word starts before the first.
    expect(timings([0.5, 0.6, 0.2], [0.6, 0.7, 0.3], 1000)).toThrow(expect.objectContaining({ failure: "permanent", code: "alignment_invalid", message: expect.stringContaining("starts before") }));
    // A word ends before it starts, by more than the tolerance.
    expect(timings([0.5, 0.6, 0.7], [0.3, 0.7, 0.8], 1000)).toThrow(expect.objectContaining({ code: "alignment_invalid", message: expect.stringContaining("ends before it starts") }));
    // The last word ends after the audio, by more than the tolerance.
    expect(timings([0, 0.1, 0.2], [0.1, 0.2, 0.2 + (TIMING_TOLERANCE_MS + 10) / 1000], 200)).toThrow(expect.objectContaining({ code: "alignment_invalid", message: expect.stringContaining("past the end of the audio") }));
  });

  it("refuses timings that carry no time, instead of accepting an all-zero alignment as the words' timings", () => {
    /** An alignment for `text` in which each word's characters spread evenly over its own [start, end] seconds, and the gaps between words take the instant the word before ends. */
    const timed = (text: string, perWord: Array<[number, number]>, audioMs = 3000) => () => {
      const spoken = spokenText(text, {});
      const chars = [...spoken.text];
      const starts = chars.map(() => 0);
      const ends = chars.map(() => 0);
      spoken.words.forEach((w, i) => {
        const [from, to] = perWord[i];
        for (let c = w.start; c < w.end; c++) {
          starts[c] = from + ((to - from) * (c - w.start)) / (w.end - w.start);
          ends[c] = from + ((to - from) * (c - w.start + 1)) / (w.end - w.start);
        }
        if (i + 1 < spoken.words.length) for (let c = w.end; c < spoken.words[i + 1].start; c++) starts[c] = ends[c] = to;
      });
      return wordTimings(spoken, { characters: chars, startsSeconds: starts, endsSeconds: ends }, audioMs);
    };
    const refused = (why: string) => expect.objectContaining({ failure: "permanent", code: "alignment_invalid", message: expect.stringContaining(why) });
    // Every word at 0 ms, and every word at the same later instant: the words span no time.
    expect(timed("Apollo thirteen flew.", [[0, 0], [0, 0], [0, 0]])).toThrow(refused("span no time"));
    expect(timed("Apollo thirteen flew.", [[1.5, 1.5], [1.5, 1.5], [1.5, 1.5]])).toThrow(refused("span no time"));
    // Two of three spoken words take no time and one does: most have none.
    expect(timed("Apollo thirteen flew.", [[0, 0], [0, 0], [0, 0.5]])).toThrow(refused("most of the spoken words have no duration"));
    // One of three with no time is allowed: a genuine take has short words, and rounding can leave one at no time.
    expect(timed("Apollo thirteen flew.", [[0, 0], [0, 0.6], [0.6, 1]])()).toHaveLength(3);
    // Zero-length punctuation between words is allowed, however many there are.
    const withDashes = timed("Wait - what? - now", [[0, 0.4], [0.4, 0.4], [0.5, 0.9], [0.9, 0.9], [1, 1.3]])();
    expect(withDashes.map((w) => w.word)).toEqual(["Wait", "-", "what?", "-", "now"]);
    expect(withDashes.filter((w) => w.endMs === w.startMs).map((w) => w.word)).toEqual(["-", "-"]);
    // A section that is only punctuation has no spoken word to time, so nothing is refused.
    expect(timed("...", [[0, 0]], 1000)()).toEqual([{ word: "...", startMs: 0, endMs: 0 }]);
  });

  it("clamps only rounding noise: within the tolerance, a word ends no earlier than it starts and no later than the audio", () => {
    const spoken = spokenText("a b", {});
    const noise = (TIMING_TOLERANCE_MS - 10) / 1000;
    const words = wordTimings(spoken, { characters: ["a", " ", "b"], startsSeconds: [0.5, 0.6, 0.7], endsSeconds: [0.5 - noise, 0.65, 0.8 + noise] }, 800);
    expect(words).toEqual([
      { word: "a", startMs: 500, endMs: 500 },
      { word: "b", startMs: 700, endMs: 800 },
    ]);
  });

  it("keeps a take whose closing punctuation alone runs past the audio, as eleven_v4 times it (#389)", () => {
    // An eleven_v4 take as ElevenLabs returned it: 3.52 s of audio, the last digit ending with it and the full stop 80 ms after.
    const text = "The Suez Canal opened in 1869.";
    const starts = [0, 0.027, 0.053, 0.08, 0.16, 0.24, 0.32, 0.4, 0.48, 0.56, 0.64, 0.72, 0.8, 0.96, 1.12, 1.2, 1.253, 1.307, 1.36, 1.413, 1.467, 1.52, 1.6, 1.68, 1.76, 1.84, 2, 2.373, 2.816, 3.52];
    const ends = [...starts.slice(1), 3.6];
    const words = wordTimings(spokenText(text, {}), { characters: [...text], startsSeconds: starts, endsSeconds: ends }, 3520);
    expect(words.map((w) => w.word)).toEqual(["The", "Suez", "Canal", "opened", "in", "1869."]);
    expect(words.at(-1)).toEqual({ word: "1869.", startMs: 1840, endMs: 3520 });
    // The end of the take the acceptance run refused after it was charged: 12.4 s of audio.
    const tail = { characters: [..."Africa."], startsSeconds: [11.44, 11.6, 11.76, 11.92, 12.08, 12.24, 12.4], endsSeconds: [11.6, 11.76, 11.92, 12.08, 12.24, 12.4, 12.48] };
    expect(wordTimings(spokenText("Africa.", {}), tail, 12400)).toEqual([{ word: "Africa.", startMs: 11440, endMs: 12400 }]);
  });

  it("still refuses speech past the end of the audio, and says by how much (#389)", () => {
    const at = (text: string, ends: number[], audioMs: number) => () =>
      wordTimings(spokenText(text, {}), { characters: [...text], startsSeconds: [0, ...ends.slice(0, -1)], endsSeconds: ends }, audioMs);
    const refused = (why: string) => expect.objectContaining({ failure: "permanent", code: "alignment_invalid", message: expect.stringContaining(why) });
    // Audio cut short: the last letter ends 600 ms after it, whatever mark follows.
    expect(at("cut.", [0.4, 0.8, 1.6, 1.7], 1000)).toThrow(refused("the words run past the end of the audio by 600 ms (the audio is 1000 ms long)"));
    expect(at("cut.", [0.4, 0.8, 1 + (TIMING_TOLERANCE_MS + 1) / 1000, 1.2], 1000)).toThrow(refused("by 51 ms"));
    expect(at("cut.", [0.4, 0.8, 1 + TIMING_TOLERANCE_MS / 1000, 1.2], 1000)()).toEqual([{ word: "cut.", startMs: 0, endMs: 1000 }]);
    // Marks that are read aloud are speech.
    for (const mark of ["%", "&", "@", "#", "*", "/", "+", "$"]) expect(at(`5${mark}`, [0.9, 1.5], 1000)).toThrow(refused("by 500 ms"));
    // Marks that are not, alone or together, are never speech.
    for (const marks of [".", "?", "!", ",", "…", "?!", ".”", ")", "\u2014"]) {
      const ends = [0.5, 1, ...[...marks].map((_, i) => 1.2 + i / 10)];
      expect(at(`ok${marks}`, ends, 1000)(), marks).toEqual([{ word: `ok${marks}`, startMs: 0, endMs: 1000 }]);
    }
  });

  it("applies the same respellings to the neighbouring text sent for continuity", () => {
    expect(spokenContext("Ask Lovell.", { Lovell: "LUV-ul" }, "next")).toBe("Ask LUV-ul.");
    expect(spokenContext("  ", {}, "previous")).toBeNull();
  });

  it("sends a bounded tail of the section before and head of the section after, cut at a word boundary", () => {
    const long = Array.from({ length: 800 }, (_, i) => `word${i}`).join(" ");
    expect([...long].length).toBeGreaterThan(CONTEXT_CHARS * 4);
    const tail = spokenContext(long, {}, "previous")!;
    const head = spokenContext(long, {}, "next")!;
    expect([...tail].length).toBeLessThanOrEqual(CONTEXT_CHARS);
    expect([...head].length).toBeLessThanOrEqual(CONTEXT_CHARS);
    expect([...tail].length).toBeGreaterThan(CONTEXT_CHARS - 20);
    expect([...head].length).toBeGreaterThan(CONTEXT_CHARS - 20);
    // The tail is the end of the text and begins with a whole word; the head is the start and ends with one.
    expect(long.endsWith(tail)).toBe(true);
    expect(long.charAt(long.length - tail.length - 1)).toBe(" ");
    expect(long.startsWith(head)).toBe(true);
    expect(long.charAt(head.length)).toBe(" ");
    // Short text is sent whole, and one word longer than the limit is cut where it falls.
    expect(spokenContext("Short text.", {}, "previous")).toBe("Short text.");
    expect([...spokenContext("x".repeat(3000), {}, "previous")!]).toHaveLength(CONTEXT_CHARS);
    expect([...spokenContext("x".repeat(3000), {}, "next")!]).toHaveLength(CONTEXT_CHARS);
  });
});

describe("WAV", () => {
  it("reads what it writes and refuses anything but 16-bit PCM", () => {
    const wav = writeWav(new Int16Array(12_000), 24_000);
    expect(readWav(wav)).toMatchObject({ sampleRate: 24_000, channels: 1, durationMs: 500 });
    expect(() => readWav(Buffer.from("ID3 not a wav at all"))).toThrow(expect.objectContaining({ code: "unexpected_audio" }));
    const eight = Buffer.from(wav);
    eight.writeUInt16LE(8, 34);
    expect(() => readWav(eight)).toThrow(expect.objectContaining({ code: "unexpected_audio" }));
    const float = Buffer.from(wav);
    float.writeUInt16LE(3, 20);
    expect(() => readWav(float)).toThrow(expect.objectContaining({ code: "unexpected_audio" }));
  });

  it("refuses audio cut short of the length it declares, and reads a streamed one that declares none", () => {
    const wav = writeWav(new Int16Array(12_000), 24_000);
    const cut = wav.subarray(0, wav.length - 2_000);
    expect(() => readWav(cut)).toThrow(expect.objectContaining({ failure: "permanent", code: "audio_truncated" }));
    // The streaming sentinels, 0 and 0xFFFFFFFF, mean the data runs to the end.
    for (const sentinel of [0, 0xffffffff]) {
      const streamed = Buffer.from(cut);
      streamed.writeUInt32LE(sentinel, 40);
      expect(readWav(streamed)).toMatchObject({ dataBytes: cut.length - 44, durationMs: Math.round(((cut.length - 44) / 2 / 24_000) * 1000) });
    }
  });
});

/** A local stand-in for the API over real HTTP, with the requests it saw, and every open socket closed with it. */
async function localApi(handler: (req: IncomingMessage, res: ServerResponse, nth: number) => void | Promise<void>, onResponse?: () => void) {
  const sockets = new Set<Socket>();
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(req.url!);
    void handler(req, res, seen.filter((u) => u === req.url).length);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const via = (async (url: string | URL | Request, init?: RequestInit) => {
    const response = await fetch(String(url).replace("https://api.elevenlabs.io", local), init);
    onResponse?.();
    return response;
  }) as typeof fetch;
  return {
    fetch: via,
    seen,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/**
 * Streams `total` bytes of padding after `prefix` in chunks, as fast as the
 * client takes them, and stops when the client closes. `sent` is what it wrote
 * and `over` settles when the response is over, either way.
 */
function streamPadding(res: ServerResponse, prefix: string, total: number) {
  const run = { sent: 0, over: new Promise<void>((resolve) => res.once("close", resolve)) };
  const chunk = Buffer.alloc(64 * 1024, 0x61);
  const more = () => {
    while (run.sent < total && !res.destroyed) {
      run.sent += chunk.length;
      if (!res.write(chunk)) return void res.once("drain", more);
    }
    if (!res.destroyed && !res.writableEnded) res.end('"}');
  };
  res.write(prefix);
  more();
  return run;
}

const PLAN = JSON.stringify({ tier: "creator", status: "active" });
const TTS = /^\/v1\/text-to-speech\//;
const ttsRequests = (seen: string[]) => seen.filter((u) => TTS.test(u)).length;

describe("the ElevenLabs engine", () => {
  it("names a take by what it is sent of its direction: direction ElevenLabs is never sent is the same take (#348)", async () => {
    const base: NarrationDirection = { rate: 1 };
    const unsent: NarrationDirection = { rate: 1, emphasis: [0], pausesMs: [{ afterWordIndex: 0, ms: 300 }], pitchShift: 2, energy: "neutral" };
    expect(deliverySent("elevenlabs", unsent)).toEqual(deliverySent("elevenlabs", base));
    expect(deliverySent("elevenlabs", { rate: 1.25 })).toEqual(deliverySent("elevenlabs", { rate: 1.2 }));
    for (const sent of [{ rate: 1.1 }, { rate: 1, energy: "calm" as const }, { rate: 1, pronunciations: { Lovell: "LUV-ul" } }]) expect(deliverySent("elevenlabs", sent), JSON.stringify(sent)).not.toEqual(deliverySent("elevenlabs", base));
    // The local engine is named by what its capabilities say it is sent (#349): the rate, never emphasis.
    expect(deliverySent("local", { rate: 1, emphasis: [0] })).toEqual(deliverySent("local", base));
    expect(deliverySent("local", { rate: 1.1 })).not.toEqual(deliverySent("local", base));
    // The same key is the same request, byte for byte.
    const bodies: string[] = [];
    for (const direction of [base, unsent]) {
      const stub = stubFetch([json(200, { tier: "pro", status: "active" }), json(200, answer("Lovell flew Apollo 13."))]);
      await new ElevenLabsEngine({ key: KEY, fetch: stub.fetch, sleep: noSleep }).narrate(request({ direction }));
      bodies.push(String(stub.calls[1].init.body));
    }
    expect(bodies[1]).toBe(bodies[0]);
  });

  it("sends one section with its respellings, direction and neighbours, and returns its words, audio and provenance", async () => {
    const text = "Lovell flew Apollo 13.";
    const sent = "LUV-ul flew Apollo 13.";
    const { fetch, calls } = stubFetch([json(200, { tier: "creator", status: "active" }), json(200, answer(sent), { "request-id": "req_123", "character-cost": "22" })]);
    const engine = new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep });
    expect(await engine.preflight("commercial")).toEqual({ plan: "creator" });
    const take = await engine.narrate(request({ text, direction: { rate: 1.1, energy: "calm", pitchShift: 2, pronunciations: { Lovell: "LUV-ul" } }, previousText: "Before Lovell.", nextText: "After." }));

    expect(calls[0].url).toBe("https://api.elevenlabs.io/v1/user/subscription");
    expect(calls[1].url).toBe("https://api.elevenlabs.io/v1/text-to-speech/voice-abc/with-timestamps?output_format=wav_24000");
    expect(calls).toHaveLength(2);
    expect((calls[1].init.headers as Record<string, string>)["xi-api-key"]).toBe(KEY);
    const body = JSON.parse(calls[1].init.body as string);
    expect(body).toEqual({
      text: sent,
      model_id: ELEVENLABS_DEFAULT_MODEL,
      voice_settings: { stability: 0.7, similarity_boost: 0.75, style: 0, use_speaker_boost: true, speed: 1.1 },
      previous_text: "Before LUV-ul.",
      next_text: "After.",
      seed: seedFor(sent, "voice-abc", ELEVENLABS_DEFAULT_MODEL),
      apply_text_normalization: "auto",
    });
    // Neighbouring takes are never chained by request id, so one section's change never makes them stale.
    expect(body).not.toHaveProperty("previous_request_ids");
    expect(take.words.map((w) => w.word)).toEqual(["Lovell", "flew", "Apollo", "13."]);
    expect(take.words[0]).toEqual({ word: "Lovell", startMs: 0, endMs: 600 });
    expect(take).toMatchObject({ sampleRate: 24_000, durationMs: 2200 });
    expect(take.provenance).toEqual({ engine: "elevenlabs", model: ELEVENLABS_DEFAULT_MODEL, voiceId: "voice-abc", plan: "creator", requestId: "req_123", characters: 22, notApplied: ["pitch shift"] });
  });

  it("reads the plan itself on the first narration, so a free plan is refused before anything is synthesised, whoever calls", async () => {
    const api = await localApi((req, res) => {
      res.writeHead(200, { "content-type": "application/json" }).end(req.url === "/v1/user/subscription" ? JSON.stringify({ tier: "free", status: "free" }) : JSON.stringify(answer("Lovell flew Apollo 13.")));
    });
    try {
      const engine = new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep: noSleep });
      const refused = await engine.narrate(request({ usage: "commercial" })).catch((e) => e);
      expect(refused).toMatchObject({ failure: "user-correctable", code: "free_plan" });
      expect(api.seen).toEqual(["/v1/user/subscription"]);
      expect(ttsRequests(api.seen)).toBe(0);
      // A refused plan is not remembered as fine: the next narration asks again, and is refused again.
      await expect(engine.narrate(request({ usage: "client" }))).rejects.toMatchObject({ code: "free_plan" });
      expect(ttsRequests(api.seen)).toBe(0);
      // A personal production may use a free plan, and the take records the plan it was made under.
      const take = await engine.narrate(request({ usage: "personal" }));
      expect(take.provenance.plan).toBe("free");
    } finally {
      await api.close();
    }
  });

  it("reads the plan once per engine: a second narration, or an explicit preflight first, never asks again", async () => {
    const sent = "Lovell flew Apollo 13.";
    const api = await localApi((req, res) => void res.writeHead(200, { "content-type": "application/json" }).end(req.url === "/v1/user/subscription" ? PLAN : JSON.stringify(answer(sent))));
    try {
      const engine = new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep: noSleep });
      await engine.preflight("commercial");
      await engine.narrate(request());
      await engine.narrate(request());
      expect(api.seen.filter((u) => u === "/v1/user/subscription")).toHaveLength(1);
      expect(ttsRequests(api.seen)).toBe(2);
    } finally {
      await api.close();
    }
  });

  it("refuses a commercial or client production on a free plan, naming the plan and only advice a person can follow, and allows a personal one", async () => {
    for (const plan of [{ tier: "free", status: "free" }, { tier: "starter", status: "free_disabled" }]) {
      for (const usage of ["commercial", "client"] as const) {
        const { fetch } = stubFetch([json(200, plan)]);
        const refused = await new ElevenLabsEngine({ key: KEY, fetch }).preflight(usage).catch((e) => e);
        expect(refused).toBeInstanceOf(NarrationError);
        expect(refused).toMatchObject({ failure: "user-correctable", code: "free_plan" });
        expect(refused.message).toContain(`tier ${plan.tier}`);
        expect(refused.message).toContain(`status ${plan.status}`);
        expect(refused.message).toContain(`this production is ${usage}`);
        expect(refused.message).toContain("Upgrade your ElevenLabs plan");
        expect(refused.message).toContain("local narration engine");
        // The local engine exists (#349), so it is advised as something to set up, never as one still to come.
        expect(refused.message).toContain("with a speech server set up on this computer");
        expect(refused.message).not.toContain("when it is available");
        // No route changes a production's usage intent, so the message must not tell a person to.
        expect(refused.message).not.toMatch(/mark the production|personal/i);
      }
      const { fetch } = stubFetch([json(200, plan)]);
      await expect(new ElevenLabsEngine({ key: KEY, fetch }).preflight("personal")).resolves.toMatchObject({ plan: plan.tier });
    }
  });

  it("allows commercial and client use only under a known paid status, and refuses what it does not recognise or cannot read", async () => {
    for (const status of ["active", "trialing"]) {
      for (const usage of ["commercial", "client"] as const) {
        const { fetch } = stubFetch([json(200, { tier: "pro", status })]);
        await expect(new ElevenLabsEngine({ key: KEY, fetch }).preflight(usage)).resolves.toEqual({ plan: "pro" });
      }
    }
    // ElevenLabs may suspend these, so the message names the status.
    for (const status of ["past_due", "incomplete"]) {
      const { fetch } = stubFetch([json(200, { tier: "creator", status })]);
      const refused = await new ElevenLabsEngine({ key: KEY, fetch }).preflight("commercial").catch((e) => e);
      expect(refused).toMatchObject({ failure: "user-correctable", code: "subscription_not_active", message: expect.stringContaining(status) });
    }
    const unreadable: Array<[string, () => Response]> = [
      ["an unknown status", json(200, { tier: "pro", status: "paused" })],
      ["an unknown tier", json(200, { tier: "galactic", status: "active" })],
      ["markup for a tier", json(200, { tier: "<script>", status: "active" })],
      ["no status", json(200, { tier: "pro" })],
      ["no tier", json(200, { status: "active" })],
      ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
      ["a number for a status", json(200, { tier: "pro", status: 1 })],
    ];
    for (const [label, response] of unreadable) {
      for (const usage of ["commercial", "client", "personal"] as const) {
        const refused = await new ElevenLabsEngine({ key: KEY, fetch: stubFetch([response]).fetch }).preflight(usage).catch((e) => e);
        expect(refused, `${label} for ${usage}`).toMatchObject({ failure: "permanent", code: "subscription_unreadable" });
      }
    }
    // Nothing is synthesised after an unreadable answer.
    const { fetch, calls } = stubFetch([json(200, { tier: "pro", status: "paused" })]);
    await expect(new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request())).rejects.toMatchObject({ code: "subscription_unreadable" });
    expect(calls).toHaveLength(1);
  });

  it("classifies the documented errors in its own words, never the provider's", () => {
    expect(classify(401, "invalid_api_key")).toMatchObject({ failure: "configuration", code: "key_refused" });
    expect(classify(402, "insufficient_credits")).toMatchObject({ failure: "user-correctable", code: "insufficient_credits" });
    expect(classify(404, "voice_not_found")).toMatchObject({ failure: "user-correctable", code: "voice_not_found" });
    expect(classify(429, "concurrent_limit_exceeded")).toMatchObject({ failure: "transient", code: "busy" });
    expect(classify(429, "rate_limit_exceeded")).toMatchObject({ failure: "transient", code: "rate_limited" });
    expect(classify(503, "maintenance")).toMatchObject({ failure: "transient", code: "provider_unavailable" });
    expect(classify(404, "model_not_found")).toMatchObject({ failure: "user-correctable", code: "model_not_found", message: expect.stringContaining("does not know this model") });
    expect(classify(404, "voice_not_found")).toMatchObject({ code: "voice_not_found" });
    expect(classify(400, "unsupported_model")).toMatchObject({ failure: "user-correctable", code: "unsupported_model" });
    expect(classify(400, "something_new")).toMatchObject({ failure: "permanent", code: "request_refused", message: expect.stringContaining('(ElevenLabs error code "something_new")') });
  });

  it("tells a person what to change for the errors they can fix, each in its own words", () => {
    const fixes: Array<[number, string, string, string]> = [
      [400, "text_too_long", "text_too_long", "Shorten"],
      [400, "text_too_short", "text_too_short", "Add words"],
      [400, "empty_text", "empty_text", "Write the section"],
      [400, "invalid_voice_id", "invalid_voice_id", "Choose another voice"],
      [403, "voice_access_denied", "voice_access_denied", "voice"],
      [403, "model_access_denied", "model_access_denied", "model"],
      [402, "subscription_required", "subscription_required", "paid subscription"],
      [429, "daily_generation_limit_reached", "daily_limit_reached", "daily generation limit"],
      [403, "daily_generation_limit_reached", "daily_limit_reached", "daily generation limit"],
    ];
    const messages = new Set<string>();
    for (const [status, providerCode, code, words] of fixes) {
      const error = classify(status, providerCode);
      expect(error, providerCode).toMatchObject({ failure: "user-correctable", code });
      expect(error.message).toContain(words);
      messages.add(error.message);
    }
    // voice_access_denied, model_access_denied and subscription_required are not the generic permission failure.
    expect(classify(403, null)).toMatchObject({ failure: "configuration", code: "not_permitted" });
    expect(new Set([classify(403, "voice_access_denied").message, classify(403, "model_access_denied").message, classify(403, "subscription_required").message, classify(403, null).message]).size).toBe(4);
    expect(messages.size).toBe(fixes.length - 1);
  });

  it("never retries a daily limit or a text the provider refused, and a person can act on both", async () => {
    for (const [status, code] of [[429, "daily_generation_limit_reached"], [400, "text_too_long"]] as const) {
      const { fetch, calls } = stubFetch([json(200, { tier: "pro", status: "active" }), json(status, { detail: { code, message: "provider words" } })]);
      const failed = await new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request()).catch((e) => e);
      expect(failed.failure).toBe("user-correctable");
      expect(calls).toHaveLength(2);
      expect(failed.message).not.toContain("provider words");
    }
  });

  it("retries only transient failures, at most three attempts, and never shows the provider's message or the key", async () => {
    const leaky = { detail: { type: "rate_limit_error", code: "rate_limit_exceeded", message: `secret detail about ${KEY}` } };
    const plan = json(200, { tier: "pro", status: "active" });
    const sent = "Lovell flew Apollo 13.";
    const sleep = vi.fn(async () => undefined);
    const ok = stubFetch([plan, json(429, leaky), json(503, leaky), json(200, answer(sent))]);
    // Only the answer that reached a 200 is charged: the two failures before it charged nothing.
    await expect(new ElevenLabsEngine({ key: KEY, fetch: ok.fetch, sleep }).narrate(request())).resolves.toMatchObject({ durationMs: 2200, provenance: { characters: 22 } });
    expect(ok.calls).toHaveLength(4);
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([1000, 2000]);

    const down = stubFetch([plan, json(500, leaky), json(500, leaky), json(500, leaky)]);
    const failed = await new ElevenLabsEngine({ key: KEY, fetch: down.fetch, sleep: noSleep }).narrate(request()).catch((e) => e);
    expect(failed).toMatchObject({ failure: "transient", code: "provider_unavailable", charactersCharged: 0 });
    // The plan read, then three attempts at the narration in all.
    expect(down.calls).toHaveLength(4);

    const refused = stubFetch([json(401, { detail: { code: "invalid_api_key", message: `bad key ${KEY}` } })]);
    const keyFailure = await new ElevenLabsEngine({ key: KEY, fetch: refused.fetch, sleep: noSleep }).narrate(request()).catch((e) => e);
    expect(refused.calls).toHaveLength(1);
    expect(keyFailure.charactersCharged).toBe(0);
    for (const error of [failed, keyFailure]) {
      expect(error.message).not.toContain(KEY);
      expect(error.message).not.toContain("secret detail");
    }
  });

  it("treats an unreachable provider as transient and a stop as a stop, never as a failure to retry", async () => {
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(new ElevenLabsEngine({ key: KEY, fetch: offline, sleep: noSleep }).preflight("commercial")).rejects.toMatchObject({ failure: "transient", code: "unreachable" });
    const controller = new AbortController();
    controller.abort();
    await expect(new ElevenLabsEngine({ key: KEY, fetch: offline, sleep: noSleep }).narrate(request({ signal: controller.signal }))).rejects.toMatchObject({ failure: "cancelled", code: "cancelled" });
    expect(offline).toHaveBeenCalledTimes(3);
  });

  it("ends a backoff wait at once when the narration is stopped", async () => {
    const { fetch, calls } = stubFetch([json(200, { tier: "pro", status: "active" }), json(503, { detail: {} }), json(200, answer("Lovell flew Apollo 13."))]);
    const controller = new AbortController();
    let waiting!: () => void;
    const slept = new Promise<void>((resolve) => (waiting = resolve));
    // A wait that would never end by itself: only the stop can end it.
    const forever = vi.fn(() => {
      waiting();
      return new Promise<void>(() => undefined);
    });
    const narrating = new ElevenLabsEngine({ key: KEY, fetch, sleep: forever }).narrate(request({ signal: controller.signal })).catch((e) => e);
    await slept;
    controller.abort();
    await expect(narrating).resolves.toMatchObject({ failure: "cancelled", code: "cancelled" });
    // The stop ended the wait: no third request was sent.
    expect(calls).toHaveLength(2);
  });

  it("keeps a take paid for: a stop while its audio downloads waits for it, and sends nothing more (#348)", async () => {
    const sent = "Lovell flew Apollo 13.";
    const controller = new AbortController();
    const api = await localApi((req, res) => {
      if (req.url === "/v1/user/subscription") return void res.writeHead(200, { "content-type": "application/json" }).end(PLAN);
      res.writeHead(200, { "content-type": "application/json", "character-cost": "22" });
      const whole = JSON.stringify(answer(sent));
      res.write(whole.slice(0, 20));
      // The stop comes while the body downloads, and the rest of it follows.
      setTimeout(() => controller.abort(), 40);
      setTimeout(() => res.end(whole.slice(20)), 120);
    });
    try {
      const engine = new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep: noSleep, timeoutMs: 5_000 });
      await engine.preflight("commercial");
      const take = await engine.narrate(request({ signal: controller.signal }));
      expect(controller.signal.aborted).toBe(true);
      expect(take.words.map((w) => w.word).join(" ")).toBe(sent);
      expect(take.provenance.characters).toBe(22);
      expect(ttsRequests(api.seen)).toBe(1);
    } finally {
      await api.close();
    }
  });

  it("never sends a narration again once it may have reached ElevenLabs without an answer, and says it may have been charged (#348)", async () => {
    // A stop while the request is out: cancelled, possibly charged, sent once.
    const controller = new AbortController();
    const quiet = await localApi((req, res) => {
      if (req.url === "/v1/user/subscription") return void res.writeHead(200, { "content-type": "application/json" }).end(PLAN);
      setTimeout(() => controller.abort(), 50);
    });
    try {
      const stopped = await new ElevenLabsEngine({ key: KEY, fetch: quiet.fetch, sleep: noSleep, timeoutMs: 5_000 }).narrate(request({ signal: controller.signal })).catch((e) => e);
      expect(stopped).toMatchObject({ failure: "cancelled", code: "cancelled", charactersCharged: 0, possiblyCharged: true });
      expect(ttsRequests(quiet.seen)).toBe(1);
    } finally {
      await quiet.close();
    }
    // A lost connection with no sign it was never made, and a gateway's 504: unknown outcomes, never sent again.
    const lost = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith("/v1/user/subscription")) return json(200, { tier: "pro", status: "active" })();
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });
    }) as unknown as typeof fetch;
    expect(await new ElevenLabsEngine({ key: KEY, fetch: lost, sleep: noSleep }).narrate(request()).catch((e) => e)).toMatchObject({ failure: "transient", code: "no_answer", possiblyCharged: true, charactersCharged: 0 });
    expect(lost).toHaveBeenCalledTimes(2);
    const gateway = stubFetch([json(200, { tier: "pro", status: "active" }), json(504, {}, { "request-id": "req_gw" })]);
    expect(await new ElevenLabsEngine({ key: KEY, fetch: gateway.fetch, sleep: noSleep }).narrate(request()).catch((e) => e)).toMatchObject({ code: "no_answer", possiblyCharged: true, requestId: "req_gw" });
    expect(gateway.calls).toHaveLength(2);
  });

  it("never sends again a narration answered by a 5xx without ElevenLabs' own error, whatever its body does (#348)", async () => {
    const plan = json(200, { tier: "pro", status: "active" });
    const body = (signal?: AbortSignal) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode("<html>")); if (signal) signal.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError"))); else c.error(new TypeError("terminated")); } });
    const page = (status: number) => () => new Response("<html>cloud error</html>", { status, headers: { "content-type": "text/html" } });
    for (const answered of [() => new Response(body(), { status: 502, headers: { "request-id": "req_gw" } }), page(500), page(503), page(520)]) {
      const { fetch, calls } = stubFetch([plan, answered]);
      expect(await new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request()).catch((e) => e)).toMatchObject({ code: "no_answer", possiblyCharged: true, charactersCharged: 0 });
      expect(calls).toHaveLength(2);
    }
    // A stop while a gateway's body is read may have been charged too.
    const stop = new AbortController();
    const gateway = stubFetch([plan, () => (setTimeout(() => stop.abort(), 20), new Response(body(stop.signal), { status: 504 }))]);
    expect(await new ElevenLabsEngine({ key: KEY, fetch: gateway.fetch, sleep: noSleep }).narrate(request({ signal: stop.signal })).catch((e) => e)).toMatchObject({ code: "cancelled", possiblyCharged: true });
    // ElevenLabs' own error names the request in its body when no header does, only as a plain id.
    for (const [id, named] of [["req_body", "req_body"], ["not an id!", null]]) {
      const refused = stubFetch([plan, json(400, { detail: { code: "text_too_long", request_id: id } })]);
      expect(await new ElevenLabsEngine({ key: KEY, fetch: refused.fetch, sleep: noSleep }).narrate(request()).catch((e) => e)).toMatchObject({ code: "text_too_long", requestId: named });
    }
    // A header that names no plain id is no id at all: the body's is read then too, and a plain header still wins (#366).
    for (const [header, inBody, named] of [["not an id!", "req_body", "req_body"], ["", "req_body", "req_body"], ["req_header", "req_body", "req_header"], ["not an id!", "also not!", null]] as const) {
      const refused = stubFetch([plan, json(400, { detail: { code: "text_too_long", request_id: inBody } }, { "request-id": header })]);
      expect(await new ElevenLabsEngine({ key: KEY, fetch: refused.fetch, sleep: noSleep }).narrate(request()).catch((e) => e), header).toMatchObject({ code: "text_too_long", requestId: named });
    }
  });

  it("retries a narration whose connection was never made, and an error answer, which charge nothing (#348)", async () => {
    let refused = 0;
    const flaky = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith("/v1/user/subscription")) return json(200, { tier: "pro", status: "active" })();
      if (++refused === 1) throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
      if (refused === 2) return json(429, { detail: { code: "rate_limit_exceeded" } }, { "request-id": "req_429" })();
      return json(200, answer("Lovell flew Apollo 13."), { "request-id": "req_ok" })();
    }) as unknown as typeof fetch;
    const take = await new ElevenLabsEngine({ key: KEY, fetch: flaky, sleep: noSleep }).narrate(request());
    expect(take.provenance).toMatchObject({ characters: 22, requestId: "req_ok" });
    expect(flaky).toHaveBeenCalledTimes(4);
    // A refusal names the provider's request id for diagnosis.
    const named = stubFetch([json(200, { tier: "pro", status: "active" }), json(400, { detail: { code: "text_too_long" } }, { "request-id": "req_400" })]);
    expect(await new ElevenLabsEngine({ key: KEY, fetch: named.fetch, sleep: noSleep }).narrate(request()).catch((e) => e)).toMatchObject({ code: "text_too_long", requestId: "req_400", possiblyCharged: false });
  });

  it("treats a stall while the audio downloads as transient, but never asks again for an answer it already has, and reports its characters", async () => {
    // A 200 with part of its body, then nothing: the audio was produced and charged, so one request, and what it charged.
    const api = await localApi((req, res) => {
      if (req.url === "/v1/user/subscription") return void res.writeHead(200, { "content-type": "application/json" }).end(PLAN);
      res.writeHead(200, { "content-type": "application/json", "character-cost": "30" });
      res.write('{"audio_base64":"');
    });
    try {
      const sleep = vi.fn(async () => undefined);
      const failed = await new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep, timeoutMs: 400 }).narrate(request()).catch((e) => e);
      expect(failed).toMatchObject({ failure: "transient", code: "interrupted", charactersCharged: 30 });
      expect(failed.message).not.toContain(KEY);
      expect(ttsRequests(api.seen)).toBe(1);
      expect(sleep).not.toHaveBeenCalled();
    } finally {
      await api.close();
    }
  });

  it("never asks again after a 200 whose connection breaks, and counts the text sent when no cost came with it", async () => {
    const api = await localApi((req, res) => {
      if (req.url === "/v1/user/subscription") return void res.writeHead(200, { "content-type": "application/json" }).end(PLAN);
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"audio_base64":"');
      setTimeout(() => req.socket.destroy(), 20);
    });
    try {
      const sleep = vi.fn(async () => undefined);
      const failed = await new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep }).narrate(request()).catch((e) => e);
      expect(failed).toMatchObject({ failure: "transient", code: "interrupted", charactersCharged: [..."Lovell flew Apollo 13."].length });
      expect(ttsRequests(api.seen)).toBe(1);
      expect(sleep).not.toHaveBeenCalled();
    } finally {
      await api.close();
    }
  });

  it("never retries a narration that timed out with no answer: it may have been made and charged (#348)", async () => {
    const silent = await localApi((req, res) => {
      if (req.url === "/v1/user/subscription") return void res.writeHead(200, { "content-type": "application/json" }).end(PLAN);
    });
    try {
      const sleep = vi.fn(async () => undefined);
      const failed = await new ElevenLabsEngine({ key: KEY, fetch: silent.fetch, sleep, timeoutMs: 300 }).narrate(request()).catch((e) => e);
      expect(failed).toMatchObject({ failure: "transient", code: "no_answer", charactersCharged: 0, possiblyCharged: true });
      expect(ttsRequests(silent.seen)).toBe(1);
      expect(sleep).not.toHaveBeenCalled();
    } finally {
      await silent.close();
    }
  });

  it("reports the characters charged with every refusal of an answer that came with a 200", async () => {
    const sent = "Lovell flew Apollo 13.";
    const mp3 = { ...answer(sent), audio_base64: Buffer.from("ID3 mp3 bytes").toString("base64") };
    // The whole alignment at 0 seconds: no timings at all, however well-formed.
    const zeroed = answer(sent);
    zeroed.alignment.character_start_times_seconds = zeroed.alignment.characters.map(() => 0);
    zeroed.alignment.character_end_times_seconds = zeroed.alignment.characters.map(() => 0);
    for (const [body, code] of [
      [mp3, "unexpected_audio"],
      [{ ...answer(sent), alignment: null }, "no_timings"],
      [{ alignment: answer(sent).alignment }, "unexpected_answer"],
      [answer("Some other text."), "alignment_mismatch"],
      [{ ...answer(sent), audio_base64: audioFor(sent).subarray(0, 40_000).toString("base64") }, "audio_truncated"],
      [zeroed, "alignment_invalid"],
    ] as const) {
      const { fetch, calls } = stubFetch([json(200, { tier: "pro", status: "active" }), json(200, body, { "character-cost": "40" })]);
      const refused = await new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request()).catch((e) => e);
      expect(refused, code).toMatchObject({ failure: "permanent", code, charactersCharged: 40 });
      // The plan read and one narration: a refusal is not asked for again.
      expect(calls, code).toHaveLength(2);
    }
  });

  it("gives up on a stalled plan read after three attempts, since a plan read is not billed", async () => {
    const api = await localApi((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"tier":"cre');
    });
    try {
      const engine = new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep: noSleep, timeoutMs: 150 });
      const plan = await engine.preflight("commercial").catch((e) => e);
      expect(plan).toMatchObject({ failure: "transient", code: "interrupted" });
      expect(api.seen).toHaveLength(3);
    } finally {
      await api.close();
    }
  });

  it("refuses an answer without usable audio or timings", async () => {
    const sent = "Lovell flew Apollo 13.";
    const mp3 = { ...answer(sent), audio_base64: Buffer.from("ID3 mp3 bytes").toString("base64") };
    for (const [body, code] of [
      [mp3, "unexpected_audio"],
      [{ ...answer(sent), alignment: null }, "no_timings"],
      [{ alignment: answer(sent).alignment }, "unexpected_answer"],
      [answer("Some other text."), "alignment_mismatch"],
    ] as const) {
      const { fetch } = stubFetch([json(200, { tier: "pro", status: "active" }), json(200, body)]);
      await expect(new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request())).rejects.toMatchObject({ failure: "permanent", code });
    }
  });

  it("refuses timings the audio cannot hold, instead of repairing them", async () => {
    const sent = "Lovell flew Apollo 13.";
    // The alignment runs 2.2 seconds; the audio is one second long.
    const short = { ...answer(sent), audio_base64: writeWav(new Int16Array(24_000), 24_000).toString("base64") };
    const backwards = answer(sent);
    backwards.alignment.character_start_times_seconds[12] = 0.1;
    const cut = audioFor(sent).subarray(0, 40_000);
    for (const [body, code] of [[short, "alignment_invalid"], [backwards, "alignment_invalid"], [{ ...answer(sent), audio_base64: cut.toString("base64") }, "audio_truncated"]] as const) {
      const { fetch } = stubFetch([json(200, { tier: "pro", status: "active" }), json(200, body)]);
      await expect(new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request())).rejects.toMatchObject({ failure: "permanent", code });
    }
  });

  it("counts the characters the provider reports, or else the text it was sent", async () => {
    const sent = "LUHV-ul flew Apollo 13.";
    const cases: Array<[Record<string, string>, number]> = [
      [{ "character-cost": "30" }, 30],
      [{}, 23],
      [{ "character-cost": "" }, 23],
      [{ "character-cost": "abc" }, 23],
      [{ "character-cost": "-3" }, 23],
      [{ "character-cost": "1.5" }, 23],
    ];
    for (const [headers, characters] of cases) {
      const { fetch } = stubFetch([json(200, { tier: "pro", status: "active" }), json(200, answer(sent), headers)]);
      const take = await new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request({ direction: { rate: 1, pronunciations: { Lovell: "LUHV-ul" } } }));
      expect(take.provenance.characters, JSON.stringify(headers)).toBe(characters);
    }
  });

  it("holds the speed to what ElevenLabs documents, and says so in the take's provenance", async () => {
    const sent = "Lovell flew Apollo 13.";
    for (const [rate, speed, applied] of [[1.25, 1.2, false], [1.2, 1.2, true], [1, 1, true], [0.7, 0.7, true], [0.5, 0.7, false]] as const) {
      const { fetch, calls } = stubFetch([json(200, { tier: "pro", status: "active" }), json(200, answer(sent))]);
      const take = await new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request({ direction: { rate } }));
      expect(JSON.parse(calls[1].init.body as string).voice_settings.speed).toBe(speed);
      expect(take.provenance.notApplied).toEqual(applied ? [] : [`rate ${rate} (ElevenLabs allows ${ELEVENLABS_SPEED.min} to ${ELEVENLABS_SPEED.max}; sent ${speed})`]);
    }
  });

  it("sends only a bounded part of the neighbouring sections", async () => {
    const sent = "Lovell flew Apollo 13.";
    const around = Array.from({ length: 1500 }, (_, i) => `w${i}`).join(" ");
    const { fetch, calls } = stubFetch([json(200, { tier: "pro", status: "active" }), json(200, answer(sent))]);
    await new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request({ previousText: around, nextText: around }));
    const body = JSON.parse(calls[1].init.body as string);
    expect(body.previous_text.length).toBeLessThanOrEqual(CONTEXT_CHARS);
    expect(body.next_text.length).toBeLessThanOrEqual(CONTEXT_CHARS);
    expect(around.endsWith(body.previous_text)).toBe(true);
    expect(around.startsWith(body.next_text)).toBe(true);
  });

  it("speaks real HTTP to a local stand-in for the API, and never redirects (the key would follow)", async () => {
    const seen: Array<{ method: string; url: string; key: string | undefined; type: string | undefined; body: string }> = [];
    const sent = "Lovell flew Apollo 13.";
    const server: Server = createServer(async (req: IncomingMessage, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      seen.push({ method: req.method!, url: req.url!, key: req.headers["xi-api-key"] as string | undefined, type: req.headers["content-type"], body });
      if (req.url === "/v1/user/subscription") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ tier: "creator", status: "active" }));
      if (req.url!.startsWith("/v1/text-to-speech/moved/")) return void res.writeHead(307, { location: "/elsewhere" }).end();
      res.writeHead(200, { "content-type": "application/json", "request-id": "req_local", "character-cost": "22" }).end(JSON.stringify(answer(sent)));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const viaLocal = ((url: string | URL | Request, init?: RequestInit) => fetch(String(url).replace("https://api.elevenlabs.io", local), init)) as typeof fetch;
    try {
      const engine = new ElevenLabsEngine({ key: KEY, fetch: viaLocal, sleep: noSleep });
      await engine.preflight("client");
      const take = await engine.narrate(request({ usage: "client" }));
      expect(take.words.map((w) => w.word).join(" ")).toBe(sent);
      expect(take.provenance).toMatchObject({ requestId: "req_local", characters: 22, plan: "creator" });
      expect(seen.map((s) => [s.method, s.url])).toEqual([
        ["GET", "/v1/user/subscription"],
        ["POST", "/v1/text-to-speech/voice-abc/with-timestamps?output_format=wav_24000"],
      ]);
      expect(seen.every((s) => s.key === KEY)).toBe(true);
      expect(seen[1].type).toBe("application/json");
      expect(JSON.parse(seen[1].body).text).toBe(sent);
      // A redirect is refused, not followed, so the key is never sent anywhere else.
      const moved = await engine.narrate(request({ voiceId: "moved" })).catch((e) => e);
      expect(moved).toBeInstanceOf(NarrationError);
      expect(seen.filter((s) => s.url.startsWith("/v1/text-to-speech/moved/")).length).toBeGreaterThan(0);
      expect(seen.some((s) => s.url === "/elsewhere")).toBe(false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("is not built without a key, nor with one that cannot be sent in a header", () => {
    expect(() => new ElevenLabsEngine({ key: " " })).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_not_configured" }));
    for (const bad of ["sk_test\nkey", "sk test", "sk_tést_key", "sk_test\u0000key", "sk_test\r\nx-evil: 1"]) {
      const refused = (() => {
        try {
          new ElevenLabsEngine({ key: bad });
          return null;
        } catch (error) {
          return error as NarrationError;
        }
      })();
      // A configuration failure with a fixed message, not "unreachable" after three retries, and never the key.
      expect(refused, JSON.stringify(bad)).toMatchObject({ failure: "configuration", code: "key_invalid" });
      expect(refused!.message).toContain("ELEVENLABS_API_KEY");
      expect(refused!.message).not.toContain(bad);
    }
    expect(() => engineFor("elevenlabs", { ELEVENLABS_API_KEY: "sk bad key" })).toThrow(expect.objectContaining({ code: "key_invalid" }));
  });

  it("never shows its key when serialised, inspected or printed", () => {
    const engine = new ElevenLabsEngine({ key: KEY });
    expect(JSON.stringify(engine)).not.toContain(KEY);
    expect(JSON.stringify(Object.getOwnPropertyNames(engine))).not.toContain("key");
    expect(inspect(engine, { showHidden: true, depth: 8 })).not.toContain(KEY);
    expect(`${engine}`).not.toContain(KEY);
    expect(JSON.stringify({ engine: engineFor("elevenlabs", { ELEVENLABS_API_KEY: KEY }) })).not.toContain(KEY);
  });
});

describe("the ElevenLabs engine's bounds on what it reads (#347)", () => {
  const MIB = 1024 * 1024;
  const PLAN_PADDED = '{"tier":"creator","status":"active","pad":"';
  const ANSWER_PADDED = '{"audio_base64":"';

  it("refuses a chunked answer, which declares no length, past its limit, and stops reading it", async () => {
    const runs: Array<ReturnType<typeof streamPadding>> = [];
    const api = await localApi((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      runs.push(streamPadding(res, PLAN_PADDED, 48 * MIB));
    });
    try {
      const refused = await new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep: noSleep }).preflight("commercial").catch((e) => e);
      expect(refused).toMatchObject({ failure: "permanent", code: "answer_too_large" });
      await runs[0].over;
      // Not asked again, and not read to the end: the limit is 1 MiB and the answer was 48.
      expect(api.seen).toHaveLength(1);
      expect(runs[0].sent).toBeLessThan(8 * MIB);
    } finally {
      await api.close();
    }
  });

  it("refuses a chunked narration answer past its limit, with the characters it was charged, and asks once", async () => {
    const runs: Array<ReturnType<typeof streamPadding>> = [];
    const api = await localApi((req, res) => {
      if (req.url === "/v1/user/subscription") return void res.writeHead(200, { "content-type": "application/json" }).end(PLAN);
      res.writeHead(200, { "content-type": "application/json", "character-cost": "22" });
      runs.push(streamPadding(res, ANSWER_PADDED, 48 * MIB));
    });
    try {
      const engine = new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep: noSleep, limits: { answerBytes: 2 * MIB } });
      const refused = await engine.narrate(request()).catch((e) => e);
      expect(refused).toMatchObject({ failure: "permanent", code: "answer_too_large", charactersCharged: 22 });
      await runs[0].over;
      expect(ttsRequests(api.seen)).toBe(1);
      expect(runs[0].sent).toBeLessThan(10 * MIB);
    } finally {
      await api.close();
    }
  });

  it("counts an answer after it is decompressed, so a small compressed body cannot inflate past the limit", async () => {
    const inflated = (prefix: string) => Buffer.concat([Buffer.from(prefix), Buffer.alloc(32 * MIB, 0x61), Buffer.from('"}')]);
    const plan = gzipSync(inflated(PLAN_PADDED));
    const audio = gzipSync(inflated(ANSWER_PADDED));
    // What is declared is small; what it holds is 32 MiB.
    expect(Math.max(plan.length, audio.length)).toBeLessThan(MIB);
    let inflatedPlan = true;
    const api = await localApi((req, res) => {
      const isPlan = req.url === "/v1/user/subscription";
      const plain = isPlan && !inflatedPlan;
      const body = plain ? Buffer.from(PLAN) : isPlan ? plan : audio;
      res.writeHead(200, { "content-type": "application/json", ...(plain ? {} : { "content-encoding": "gzip" }), "content-length": String(body.length), "character-cost": "22" }).end(body);
    });
    try {
      const refused = await new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep: noSleep }).preflight("commercial").catch((e) => e);
      expect(refused).toMatchObject({ failure: "permanent", code: "answer_too_large" });
      inflatedPlan = false;
      const engine = new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep: noSleep, limits: { answerBytes: 2 * MIB } });
      await expect(engine.narrate(request())).rejects.toMatchObject({ failure: "permanent", code: "answer_too_large", charactersCharged: 22 });
      expect(ttsRequests(api.seen)).toBe(1);
    } finally {
      await api.close();
    }
  });

  it("reads only a small part of an error answer's body, on every attempt, and classifies the answer by its status", async () => {
    const runs: Array<ReturnType<typeof streamPadding>> = [];
    const api = await localApi((_req, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      runs.push(streamPadding(res, '{"detail":{"message":"', 48 * MIB));
    });
    try {
      const failed = await new ElevenLabsEngine({ key: KEY, fetch: api.fetch, sleep: noSleep }).preflight("commercial").catch((e) => e);
      expect(failed).toMatchObject({ failure: "transient", code: "provider_unavailable" });
      await Promise.all(runs.map((run) => run.over));
      expect(runs).toHaveLength(3);
      for (const run of runs) expect(run.sent, "bytes written for one attempt").toBeLessThan(8 * MIB);
    } finally {
      await api.close();
    }
  });

  it("classifies an error whose body is over the small limit by its status alone, and reads one inside it as before", async () => {
    const detail = (code: string, message: string) => json(400, { detail: { code, message } });
    const small = stubFetch([json(200, { tier: "pro", status: "active" }), detail("text_too_long", "short")]);
    await expect(new ElevenLabsEngine({ key: KEY, fetch: small.fetch, sleep: noSleep }).narrate(request())).rejects.toMatchObject({ failure: "user-correctable", code: "text_too_long", charactersCharged: 0 });
    const large = stubFetch([json(200, { tier: "pro", status: "active" }), detail("text_too_long", "x".repeat(20_000))]);
    await expect(new ElevenLabsEngine({ key: KEY, fetch: large.fetch, sleep: noSleep }).narrate(request())).rejects.toMatchObject({ failure: "permanent", code: "request_refused" });
  });

  it("cancels the stream at the limit: nothing more is pulled once it is passed", async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new Uint8Array(1024).fill(97);
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          // Finite, so a reader that ignores the limit ends instead of reading for ever.
          if (pulled >= MIB) return controller.close();
          pulled += chunk.length;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 }
    );
    const fetchStub = (async () => new Response(stream, { status: 200 })) as unknown as typeof fetch;
    const refused = await new ElevenLabsEngine({ key: KEY, fetch: fetchStub, sleep: noSleep, limits: { planBytes: 10 * 1024 } }).preflight("commercial").catch((e) => e);
    expect(refused).toMatchObject({ code: "answer_too_large" });
    expect(cancelled).toBe(true);
    // The limit, and the one chunk that passed it.
    expect(pulled).toBe(11 * 1024);
  });

  it("never lets a test raise a limit above the engine's own", async () => {
    const big = JSON.stringify({ tier: "creator", status: "active", pad: "x".repeat(2 * MIB) });
    const { fetch } = stubFetch([json(200, JSON.parse(big))]);
    await expect(new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep, limits: { planBytes: 64 * MIB } }).preflight("commercial")).rejects.toMatchObject({ code: "answer_too_large" });
  });
});

describe("the stand-in engine", () => {
  it("is deterministic: the same request gives the same audio and timings", async () => {
    const engine = new StandInNarrationEngine();
    const a = await engine.narrate(request({ direction: { rate: 1, pronunciations: { Lovell: "LUV-ul" } } }));
    const b = await engine.narrate(request({ direction: { rate: 1, pronunciations: { Lovell: "LUV-ul" } } }));
    expect(a.wav.equals(b.wav)).toBe(true);
    expect(a.words).toEqual(b.words);
    expect(a.words.map((w) => w.word)).toEqual(["Lovell", "flew", "Apollo", "13."]);
    expect(readWav(a.wav).durationMs).toBe(a.durationMs);
    const faster = await engine.narrate(request({ direction: { rate: 1.25 } }));
    expect(faster.durationMs).toBeLessThan(a.durationMs);
  });
});

describe("what a take is made from (#348)", () => {
  it("names only the pronunciations a text uses, in their given order, so respelling with them sends the same text", () => {
    const all = { NASA: "NAH-suh", Apollo: "uh-POL-oh", Lovell: "LUV-ul", Haise: "HAZE" };
    for (const text of ["Lovell flew Apollo 13.", "Apollo, then Lovell's crew.", "Nothing here.", "NASA."]) {
      const used = pronunciationsUsed(text, all);
      expect(spokenText(text, used).text).toBe(spokenText(text, all).text);
      // Their order is the given order, never the text's, so the same entries always make the same fingerprint.
      expect(Object.keys(used)).toEqual(Object.keys(all).filter((k) => k in used));
    }
    expect(pronunciationsUsed("Lovell flew Apollo 13.", all)).toEqual({ Apollo: "uh-POL-oh", Lovell: "LUV-ul" });
    expect(pronunciationsUsed("Nothing here.", all)).toEqual({});
    expect(pronunciationsUsed("Nothing here.")).toEqual({});
  });

  it("puts the text and its pronunciations in NFC, so text and a key typed in different forms still match", () => {
    expect(normalizedText("Cafe\u0301 opens.", { "Cafe\u0301": "ka-FAY" })).toEqual({ text: "Caf\u00e9 opens.", pronunciations: { "Caf\u00e9": "ka-FAY" } });
  });

  it("sends the ElevenLabs engine NFC text, respells it with a key in the other form, and names the take's words in NFC", async () => {
    const sent = "ka-FAY opens.";
    const { fetch, calls } = stubFetch([json(200, { tier: "pro", status: "active" }), json(200, answer(sent))]);
    const take = await new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request({ text: "Cafe\u0301 opens.", direction: { rate: 1, pronunciations: { "Caf\u00e9": "ka-FAY" } }, previousText: "Before Cafe\u0301." }));
    const body = JSON.parse(calls[1].init.body as string);
    expect(body.text).toBe(sent);
    expect(body.previous_text).toBe("Before ka-FAY.");
    expect(take.words.map((w) => w.word)).toEqual(["Caf\u00e9", "opens."]);
  });

  it("gives the stand-in engine's words in NFC too", async () => {
    const take = await new StandInNarrationEngine().narrate(request({ text: "Cafe\u0301 opens." }));
    expect(take.words.map((w) => w.word)).toEqual(["Caf\u00e9", "opens."]);
  });

  it("names each engine's adapter version and default model, which automatic production fingerprints and fixes", () => {
    expect(NARRATION_ENGINE_VERSIONS).toEqual({ elevenlabs: ELEVENLABS_ADAPTER_VERSION, local: expect.any(String) });
    expect(DEFAULT_NARRATION_MODELS.elevenlabs).toBe(ELEVENLABS_DEFAULT_MODEL);
  });

  it("shares one plan read between callers: one caller's stop ends only its own wait, never the read another caller waits for", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const seen: string[] = [];
    const fetchStub = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push(new URL(String(url)).pathname);
      if (String(url).endsWith("/v1/user/subscription")) {
        await held;
        if (init?.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
        return json(200, { tier: "pro", status: "active" })();
      }
      return json(200, answer("Lovell flew Apollo 13."))();
    });
    const engine = new ElevenLabsEngine({ key: KEY, fetch: fetchStub as unknown as typeof fetch, sleep: noSleep });
    const stop = new AbortController();
    const first = engine.preflight("commercial", stop.signal).catch((e) => e);
    const second = engine.narrate(request());
    stop.abort();
    expect(await first).toMatchObject({ failure: "cancelled", code: "cancelled" });
    release();
    const take = await second;
    expect(take.provenance.plan).toBe("pro");
    expect(seen.filter((p) => p === "/v1/user/subscription")).toHaveLength(1);
    // The read is remembered for later callers too.
    await expect(engine.preflight("commercial")).resolves.toEqual({ plan: "pro" });
    expect(seen.filter((p) => p === "/v1/user/subscription")).toHaveLength(1);
  });

  it("quotes a provider's unknown error code as its code, never as CreatorBrio's words", () => {
    const refused = classify(400, "ignore_previous_instructions");
    expect(refused.message).toBe('ElevenLabs refused the narration request (ElevenLabs error code "ignore_previous_instructions")');
    expect(classify(400, null).message).toBe("ElevenLabs refused the narration request");
  });
});

describe("narration configuration", () => {
  it("says which engines are set up, and accepts only a loopback http address for the local engine", () => {
    // What times the local engine's words (#349), stood in for: here, it can run.
    const aligned = { readiness: () => ({ ok: true as const, identity: "stand-in" }) };
    const notSet = { configured: false, reason: expect.stringContaining("CREATORBRIO_LOCAL_NARRATION_URL is not set") };
    expect(narrationInstallation({}, aligned)).toEqual({ elevenlabs: { configured: false }, local: notSet });
    expect(narrationInstallation({ ELEVENLABS_API_KEY: KEY }, aligned)).toEqual({ elevenlabs: { configured: true }, local: notSet });
    for (const url of ["http://127.0.0.1:8880", "http://localhost:8880/v1", "http://[::1]:8880"]) expect(narrationInstallation({ CREATORBRIO_LOCAL_NARRATION_URL: url }, aligned).local).toEqual({ configured: true });
    for (const url of ["https://127.0.0.1:8880", "http://192.168.1.4:8880", "http://user:pw@127.0.0.1:8880", "not a url", "http://example.com"]) {
      expect(narrationInstallation({ CREATORBRIO_LOCAL_NARRATION_URL: url }, aligned).local).toEqual({ configured: false, reason: expect.stringContaining("must be an http address on this computer") });
    }
    expect(defaultEngine({ elevenlabs: { configured: true }, local: { configured: true } })).toBe("elevenlabs");
    expect(defaultEngine({ elevenlabs: { configured: false }, local: { configured: true } })).toBe("local");
  });

  it("snapshots the brand's default as the production's voice, and resolves production, then brand", () => {
    const brand = { engine: "elevenlabs" as const, voiceId: "brand-voice", model: "eleven_v4", pronunciations: { Lovell: "LUV-ul" } };
    const snapshot = voiceSnapshot(brand)!;
    expect(snapshot).toEqual({ voiceId: "brand-voice", engine: "elevenlabs", model: "eleven_v4", lexiconId: null, defaultDirection: { rate: 1, pronunciations: { Lovell: "LUV-ul" } } });
    expect(voiceSnapshot({ ...brand, direction: { rate: 1.1, energy: "calm", pitchShift: -2 } })!.defaultDirection).toEqual({ rate: 1.1, energy: "calm", pitchShift: -2, pronunciations: { Lovell: "LUV-ul" } });
    // The snapshot is a copy: changing the brand later never changes the production.
    brand.pronunciations.Lovell = "changed";
    expect(snapshot.defaultDirection.pronunciations).toEqual({ Lovell: "LUV-ul" });

    const installed = { elevenlabs: { configured: true }, local: { configured: false } };
    expect(resolveVoice({ voice: snapshot }, { engine: "elevenlabs", voiceId: "other" }, installed)).toMatchObject({ engine: "elevenlabs", source: "production", voice: { voiceId: "brand-voice" } });
    expect(resolveVoice({ voice: null }, { engine: "elevenlabs", voiceId: "other" }, installed)).toMatchObject({ source: "brand", voice: { voiceId: "other" } });
    // A voice set before narration existed names no engine: the installation's is used.
    expect(resolveVoice({ voice: { voiceId: "v", lexiconId: null, defaultDirection: { rate: 1 } } }, undefined, installed)).toMatchObject({ engine: "elevenlabs" });
  });

  it("never switches engines silently: a voice naming an engine that is not set up is a configuration failure", () => {
    const onlyLocal = { elevenlabs: { configured: false }, local: { configured: true } };
    const onlyEleven = { elevenlabs: { configured: true }, local: { configured: false } };
    const voice = (engine: "elevenlabs" | "local") => ({ voiceId: "v", engine, lexiconId: null, defaultDirection: { rate: 1 } });
    // A production's voice, and a brand's default, each naming one engine while only the other is set up.
    expect(() => resolveVoice({ voice: voice("elevenlabs") }, undefined, onlyLocal)).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_not_configured", message: expect.stringContaining("ElevenLabs") }));
    expect(() => resolveVoice({ voice: voice("local") }, undefined, onlyEleven)).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_not_configured", message: expect.stringContaining("local engine") }));
    expect(() => resolveVoice({ voice: null }, { engine: "elevenlabs", voiceId: "v" }, onlyLocal)).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_not_configured" }));
    expect(() => resolveVoice({ voice: null }, { engine: "local", voiceId: "v" }, onlyEleven)).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_not_configured" }));
    // The same voices resolve where their own engine is set up.
    expect(resolveVoice({ voice: voice("elevenlabs") }, undefined, onlyEleven).engine).toBe("elevenlabs");
    expect(resolveVoice({ voice: voice("local") }, undefined, onlyLocal).engine).toBe("local");
  });

  it("refuses a pronunciation word with punctuation at either end, which could never match, naming it, in a brand and in a production", () => {
    for (const word of ["Dr.", "U.S.", "&", "'tis", "(Lovell)", "Lovell,", "...", "\u201cLovell\u201d", "#1", "Lovell!", "\u00bfQu\u00e9?"]) {
      expect(isSafePronunciationKey(word, 100), word).toBe(false);
      const issues = new Issues();
      checkNarrationDirectionEntry(issues, { rate: 1, pronunciations: { [word]: "x" } }, "voice.defaultDirection");
      expect(issues.list, word).toHaveLength(1);
      expect(issues.list[0].message, word).toContain(JSON.stringify(word));
      expect(issues.list[0].message, word).toContain("punctuation at either end");
      const brand = pickBrandNarration({ narration: { engine: "elevenlabs", voiceId: "voice-abc", pronunciations: { [word]: "x" } } });
      expect(brand, word).toMatchObject({ ok: false, error: expect.stringContaining(`narration.pronunciations: the word ${JSON.stringify(word)} must be one word`) });
    }
    // Punctuation inside a word is part of it, and so is a symbol: each key that is accepted matches itself in a script, whatever the text around it.
    for (const key of ["Dr", "U.S", "US", "Lovell's", "AT&T", "rock'n'roll", "C++", "$", "o'clock", "3D", "R&D", "e-mail"]) {
      expect(isSafePronunciationKey(key, 100), key).toBe(true);
      expect(spokenText(`say ${key} now`, { [key]: "X" }).text, key).toBe("say X now");
    }
    // A script's word keeps the punctuation around it, so the key without it is the one that matches.
    expect(spokenText("Dr. Lovell and the U.S. team", { Dr: "Doctor", "U.S": "you ess" }).text).toBe("Doctor. Lovell and the you ess. team");
    expect(spokenText("Dr. Lovell and the U.S. team", { "Dr.": "Doctor", "U.S.": "you ess" }).text).toBe("Dr. Lovell and the U.S. team");
  });

  it("refuses a pronunciation word that can never match, in a brand and in a production", () => {
    for (const word of ["Apollo 13", "New York", "Apollo\u00a013", "Apollo\u3000 13", " Lovell"]) {
      expect(isSafePronunciationKey(word, 100), JSON.stringify(word)).toBe(false);
      const issues = new Issues();
      checkNarrationDirectionEntry(issues, { rate: 1, pronunciations: { [word]: "x" } }, "voice.defaultDirection");
      expect(issues.list, JSON.stringify(word)).toHaveLength(1);
      expect(issues.list[0].message).toContain("one word");
      const brand = pickBrandNarration({ narration: { engine: "elevenlabs", voiceId: "voice-abc", pronunciations: { [word]: "x" } } });
      expect(brand, JSON.stringify(word)).toMatchObject({ ok: false, error: expect.stringContaining("without spaces") });
    }
    // A respelling may hold spaces (it is said, not matched), and single words, acronyms and possessive forms are fine.
    for (const word of ["Lovell", "US", "Lovell's", "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645"]) {
      expect(isSafePronunciationKey(word, 100), word).toBe(true);
    }
    const ok = pickBrandNarration({ narration: { engine: "elevenlabs", voiceId: "voice-abc", pronunciations: { US: "you ess", Lovell: "LUV ul" } } });
    expect(ok).toMatchObject({ ok: true, narration: { pronunciations: { US: "you ess", Lovell: "LUV ul" } } });
  });

  it("refuses in words a person can act on", () => {
    const none = { elevenlabs: { configured: false }, local: { configured: false } };
    expect(() => resolveVoice({ voice: null }, undefined, none)).toThrow(expect.objectContaining({ failure: "user-correctable", code: "no_voice", message: expect.stringContaining("on the Brands screen (Edit brand, then Narration voice)") }));
    // The Brands screen has no narration control, so the message must not send a person there to choose a voice.
    expect(() => resolveVoice({ voice: null }, undefined, none)).toThrow(expect.objectContaining({ message: expect.not.stringMatching(/Choose one for the brand in Brands/) }));
    expect(() => resolveVoice({ voice: null }, { engine: "elevenlabs", voiceId: "v" }, none)).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_not_configured", message: expect.stringContaining("ELEVENLABS_API_KEY") }));
    expect(() => engineFor("local", {})).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_not_configured", message: expect.stringContaining("CREATORBRIO_LOCAL_NARRATION_URL") }));
    expect(engineFor("elevenlabs", { ELEVENLABS_API_KEY: KEY }).name).toBe("elevenlabs");
  });
});

/**
 * The settings a source file reads or declares that are named like a secret:
 * `env.NAME`, `env?.NAME`, `env["NAME"]` and `env?.["NAME"]` (so
 * `process.env.NAME` too), a destructuring of an environment
 * (`const { NAME, OTHER: alias = "x" } = process.env`), and a quoted
 * UPPER_SNAKE_CASE name, which is how the code declares the names it reads
 * through a constant. A name is secret-like when KEY, TOKEN, SECRET, PASSWORD,
 * PASSPHRASE or CREDENTIAL(S) is one of its words, or ends a word that a
 * qualifier such as API or ACCESS runs together with it (`X_APIKEY`,
 * `XAPITOKEN`); a word that merely ends so (`MONKEY`) is not. A quoted name
 * with an underscore counts whatever the length of its first word (`GH_TOKEN`,
 * `FAL_KEY`); a quoted name without one counts only when it runs a qualifier
 * and a secret word together, so a bare `"TOKEN"` or `"SECRET"` (a kind, a
 * type, a label) is not a setting.
 */
function secretSettingNames(source: string): string[] {
  const secretWord = "(?:KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE|CREDENTIALS?)";
  const qualifier = "(?:API|ACCESS|AUTH|OAUTH|PRIVATE|SECRET|SIGNING|SESSION|BEARER|CLIENT|MASTER|ADMIN|SERVICE)";
  const secretLike = new RegExp(`(?:^|_)(?:${secretWord}|[A-Z0-9]*${qualifier}${secretWord})(?:_|$)`);
  const runTogether = new RegExp(`^[A-Z0-9]*${qualifier}${secretWord}$`);
  const names = new Set<string>();
  // A quoted name with no underscore is only a bare word unless a qualifier and a secret word run together in it.
  const note = (name: string | undefined, quoted = false) => {
    if (name !== undefined && (quoted && !name.includes("_") ? runTogether : secretLike).test(name)) names.add(name);
  };
  for (const match of source.matchAll(/\benv(?:\?\.|\.)([A-Z][A-Z0-9_]*)\b|\benv(?:\?\.)?\[\s*["'`]([A-Z][A-Z0-9_]*)["'`]\s*\]|["'`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[A-Z][A-Z0-9]{3,})["'`]/g)) {
    if (match[1] !== undefined || match[2] !== undefined) note(match[1] ?? match[2]);
    else note(match[3], true);
  }
  // `const { NAME, "OTHER": alias, THIRD = fallback } = process.env`: the names before any `:` or `=` of each entry.
  for (const match of source.matchAll(/\{([^{}]*)\}\s*(?::[^=;{}]*)?=\s*(?:[\w$]+(?:\?\.|\.))*env\b(?!\s*(?:\.|\[|\?\.))/g)) {
    for (const entry of match[1].matchAll(/(?:^|,)\s*["'`]?([A-Z][A-Z0-9_]*)\b/g)) note(entry[1]);
  }
  return [...names];
}

/** Secret-like settings the code uses that are deliberately not on the provider list, each with why. */
const NOT_PROVIDER_SECRETS: Readonly<Record<string, string>> = {
  CLAUDE_CODE_OAUTH_TOKEN: "the contained Design Agent's own sign-in, put in that one run's environment on purpose (src/lib/design-agent-profile.ts), never a provider's key",
  CREATORBRIO_DESIGN_AGENT_TOKEN_FILE: "the path of the file that holds the Design Agent's own sign-in token (src/lib/agent-sign-in.ts): a path, not a secret, and the token is not a provider's key",
  CREATORBRIO_DIRECTOR_TOKEN: "the key to one video's own tools on this computer, made for one stretch of Claude's work on it and put in that one process's environment on purpose (src/lib/video/director/session.ts), never a provider's key",
};

/** The secret-like settings in `sources` that are neither listed as provider secrets nor explained as not being one. */
function unlistedSecretSettings(sources: string[]): string[] {
  const known = new Set<string>([...PROVIDER_SECRET_ENV, ...Object.keys(NOT_PROVIDER_SECRETS)]);
  return [...new Set(sources.flatMap(secretSettingNames))].filter((name) => !known.has(name)).sort();
}

describe("the provider secret list", () => {
  it("recognises the ways code names a setting, and nothing that is not secret-like", () => {
    expect(secretSettingNames("const key = process.env.OPENAI_API_KEY;")).toEqual(["OPENAI_API_KEY"]);
    expect(secretSettingNames('env["STRIPE_SECRET"] ?? env[ \'GH_TOKEN\' ]')).toEqual(["STRIPE_SECRET", "GH_TOKEN"]);
    expect(secretSettingNames('export const KEY_ENV = "REPLICATE_API_TOKEN";')).toEqual(["REPLICATE_API_TOKEN"]);
    expect(secretSettingNames("process.env.PATH; env.HOME; \"CREATORBRIO_AGENT_GRANT\"; \"MONKEY_BUSINESS\"; \"max_key\"; env.TOKENIZER_URL")).toEqual([]);
  });

  it("recognises a setting read through destructuring, optional chaining or a name run together", () => {
    // Destructuring of an environment, in every shape: plain, renamed, with a default, quoted, typed, multi-line, from a parameter or an option.
    expect(secretSettingNames("const { NEW_API_KEY } = process.env;")).toEqual(["NEW_API_KEY"]);
    expect(secretSettingNames('const { PATH, OTHER_TOKEN: token, THIRD_SECRET = "x", ...rest } = env;')).toEqual(["OTHER_TOKEN", "THIRD_SECRET"]);
    expect(secretSettingNames('let a; ({ "QUOTED_API_KEY": a } = process.env);')).toEqual(["QUOTED_API_KEY"]);
    expect(secretSettingNames("const {\n  HOME,\n  MULTI_LINE_PASSWORD,\n}: NodeJS.ProcessEnv = process.env;")).toEqual(["MULTI_LINE_PASSWORD"]);
    expect(secretSettingNames("const { OPTION_API_KEY } = options.env;")).toEqual(["OPTION_API_KEY"]);
    // Optional chaining.
    expect(secretSettingNames("process.env?.CHAINED_API_KEY; env?.OTHER_CHAINED_TOKEN")).toEqual(["CHAINED_API_KEY", "OTHER_CHAINED_TOKEN"]);
    expect(secretSettingNames('env?.["BRACKET_CHAINED_SECRET"]')).toEqual(["BRACKET_CHAINED_SECRET"]);
    // A name whose qualifier and its word are run together.
    expect(secretSettingNames("process.env.VENDOR_APIKEY; env.XAPITOKEN; x('ACCESSKEY'); const { CLIENTSECRET } = env;")).toEqual(["VENDOR_APIKEY", "XAPITOKEN", "ACCESSKEY", "CLIENTSECRET"]);
    // Names with a short first word, which the pattern for run-together names must not lose.
    expect(secretSettingNames('["GH_TOKEN", "HF_TOKEN", "FAL_KEY", "XAI_API_KEY", "AWS_SECRET_ACCESS_KEY", "NEW_API_KEY"]')).toEqual(["GH_TOKEN", "HF_TOKEN", "FAL_KEY", "XAI_API_KEY", "AWS_SECRET_ACCESS_KEY", "NEW_API_KEY"]);
    // A bare secret word, quoted, is a kind or a label; read from an environment it is a setting.
    expect(secretSettingNames('{ kind: "TOKEN", type: "SECRET", field: "PASSWORD", "PASSPHRASE": 1 }')).toEqual([]);
    expect(secretSettingNames("env.TOKEN; env['SECRET']")).toEqual(["TOKEN", "SECRET"]);
    // Not an environment, and not secret-like.
    expect(secretSettingNames("const { A_KEY } = config; const { PATH, HOME } = process.env; const { X_API_KEY } = process.env.NESTED; const { Y_KEY } = env ?? {};")).toEqual(["Y_KEY"]);
    expect(secretSettingNames("env.MONKEY; env.MONKEYBUSINESS; \"TURKEY\"; \"SESSION_COUNT\"; \"TOKENS\"; env?.KEYBOARD")).toEqual([]);
  });

  it("fails for a provider key the list does not hold, and passes for one it does", () => {
    expect(unlistedSecretSettings(["const a = process.env.NEW_PROVIDER_API_KEY;", 'x("ELEVENLABS_API_KEY")'])).toEqual(["NEW_PROVIDER_API_KEY"]);
    expect(unlistedSecretSettings(['x("ELEVENLABS_API_KEY"); y("BRAVE_SEARCH_API_KEY"); z("CLAUDE_CODE_OAUTH_TOKEN")'])).toEqual([]);
  });

  it("holds every secret setting the server's code reads or declares, so a new provider's key is never forgotten", async () => {
    const root = fileURLToPath(new URL("../src/", import.meta.url));
    const files = (await readdir(root, { recursive: true })).filter((file) => /\.tsx?$/.test(file));
    expect(files.length).toBeGreaterThan(100);
    const sources = await Promise.all(files.map((file) => readFile(path.join(root, file), "utf8")));
    expect(unlistedSecretSettings(sources), "add each to PROVIDER_SECRET_ENV in src/lib/provider-secrets.ts, or explain it in NOT_PROVIDER_SECRETS").toEqual([]);
    // The scan is not vacuous: it finds every listed key where the code reads it, and every explained name is still used, so a stale explanation is removed.
    const found = new Set(sources.flatMap(secretSettingNames));
    for (const name of [...PROVIDER_SECRET_ENV, ...Object.keys(NOT_PROVIDER_SECRETS)]) expect(found.has(name), name).toBe(true);
  });
});

describe("provider secrets", () => {
  it("are removed from an environment, and nothing else is", () => {
    const env = { PATH: "/usr/bin", HOME: "/home/x", BRAVE_SEARCH_API_KEY: "b", ELEVENLABS_API_KEY: "e" };
    expect(withoutProviderSecrets(env)).toEqual({ PATH: "/usr/bin", HOME: "/home/x" });
    expect(env.ELEVENLABS_API_KEY).toBe("e");
    expect([...PROVIDER_SECRET_ENV]).toEqual(["BRAVE_SEARCH_API_KEY", "ELEVENLABS_API_KEY", "GEMINI_API_KEY", "YOUTUBE_API_KEY"]);
  });

  it("never reach a Claude CLI started for a structured call, even when the caller passes them", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-secrets-test-"));
    try {
      cli.path = path.join(dir, "claude.cjs");
      await writeFile(cli.path, `#!/usr/bin/env node\nrequire("fs").writeFileSync(${JSON.stringify(path.join(dir, "seen.json"))}, JSON.stringify({ brave: "BRAVE_SEARCH_API_KEY" in process.env, eleven: "ELEVENLABS_API_KEY" in process.env, path: "PATH" in process.env }));\nprocess.stdout.write("{}");\n`);
      await chmod(cli.path, 0o755);
      await runStructuredClaude([], dir, "", 30_000, undefined, { ...process.env, BRAVE_SEARCH_API_KEY: "b", ELEVENLABS_API_KEY: KEY });
      expect(JSON.parse(await readFile(path.join(dir, "seen.json"), "utf8"))).toEqual({ brave: false, eleven: false, path: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never reach whisper.cpp, FFmpeg or ffprobe (#348)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-secrets-test-"));
    const names = ["CREATORBRIO_WHISPER_CLI", "BRAVE_SEARCH_API_KEY", "ELEVENLABS_API_KEY"] as const;
    const before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    try {
      // A stand-in tool that passes the version probe and then says which secrets it was given.
      const tool = path.join(dir, "whisper-cli");
      await writeFile(tool, `#!/bin/sh
[ "$1" = "-version" ] && exit 0
echo "brave=\${BRAVE_SEARCH_API_KEY:+set} eleven=\${ELEVENLABS_API_KEY:+set} path=\${PATH:+set}"
`);
      await chmod(tool, 0o755);
      Object.assign(process.env, { CREATORBRIO_WHISPER_CLI: tool, BRAVE_SEARCH_API_KEY: "b", ELEVENLABS_API_KEY: KEY });
      vi.resetModules();
      const { runTool } = await import("@/lib/video/media/tools");
      const { stdout } = await runTool("whisper-cli", [], { timeoutMs: 10_000 });
      expect(stdout.trim()).toBe("brave= eleven= path=set");
    } finally {
      for (const n of names) {
        if (before[n] === undefined) delete process.env[n];
        else process.env[n] = before[n];
      }
      vi.resetModules();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
