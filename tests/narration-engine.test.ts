import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// The narration engine (#347): pronunciations as respellings with timings
// mapped back to the script's words, strict WAV, the ElevenLabs adapter
// against a stubbed fetch (its request, the free-plan rule, failure classes
// and retries, and errors that never carry the provider's text or the key),
// configuration, and no provider key in any Claude CLI's environment.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

import { spokenContext, spokenText, wordTimings } from "@/lib/video/narration/words";
import { readWav, writeWav } from "@/lib/video/narration/wav";
import { classify, ELEVENLABS_DEFAULT_MODEL, ElevenLabsEngine, seedFor } from "@/lib/video/narration/elevenlabs";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { defaultEngine, engineFor, narrationInstallation, resolveVoice, voiceSnapshot } from "@/lib/video/narration/config";
import { NarrationError, type NarrationRequest } from "@/lib/video/narration/types";
import { PROVIDER_SECRET_ENV, withoutProviderSecrets } from "@/lib/provider-secrets";
import { runStructuredClaude } from "@/lib/structured-claude";

const KEY = "sk_test_not_a_real_key_0123456789";

function request(overrides: Partial<NarrationRequest> = {}): NarrationRequest {
  return { text: "Lovell flew Apollo 13.", voiceId: "voice-abc", direction: { rate: 1 }, previousText: null, nextText: null, ...overrides };
}

/** A provider answer whose alignment covers `text` exactly, one tenth of a second per character. */
function answer(text: string, wav = writeWav(new Int16Array(24_000), 24_000)) {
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
    const words = wordTimings(spoken, { characters: chars, startsSeconds: chars.map((_, i) => i / 10), endsSeconds: chars.map((_, i) => (i + 1) / 10) });
    expect(words[0]).toEqual({ word: "Lovell,", startMs: 0, endMs: 700 });
    expect(words[1]).toEqual({ word: "then", startMs: 800, endMs: 1200 });
    expect(words.map((w) => w.word)).toEqual(spoken.words.map((w) => w.word));
  });

  it("counts characters as code points, as providers do, and keeps joiners inside words", () => {
    const spoken = spokenText("Go 🚀 now می‌خواهم", {});
    expect(spoken.words.map((w) => [w.start, w.end])).toEqual([[0, 2], [3, 4], [5, 8], [9, 17]]);
  });

  it("refuses timings that do not cover exactly the text sent", () => {
    const spoken = spokenText("Two words", {});
    const chars = [...spoken.text];
    expect(() => wordTimings(spoken, { characters: chars.slice(1), startsSeconds: chars.map(() => 0), endsSeconds: chars.map(() => 0) })).toThrow(expect.objectContaining({ code: "alignment_mismatch" }));
    expect(() => wordTimings(spoken, { characters: chars, startsSeconds: chars.map(() => Number.NaN), endsSeconds: chars.map(() => 1) })).toThrow(expect.objectContaining({ code: "alignment_invalid" }));
  });

  it("never lets a word start before the one before it", () => {
    const spoken = spokenText("a b", {});
    const words = wordTimings(spoken, { characters: ["a", " ", "b"], startsSeconds: [0.5, 0.6, 0.2], endsSeconds: [0.6, 0.7, 0.1] });
    expect(words).toEqual([
      { word: "a", startMs: 500, endMs: 600 },
      { word: "b", startMs: 500, endMs: 500 },
    ]);
  });

  it("applies the same respellings to the neighbouring text sent for continuity", () => {
    expect(spokenContext("Ask Lovell.", { Lovell: "LUV-ul" })).toBe("Ask LUV-ul.");
    expect(spokenContext("  ", {})).toBeNull();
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
});

describe("the ElevenLabs engine", () => {
  it("sends one section with its respellings, direction and neighbours, and returns its words, audio and provenance", async () => {
    const text = "Lovell flew Apollo 13.";
    const sent = "LUV-ul flew Apollo 13.";
    const { fetch, calls } = stubFetch([json(200, { tier: "creator", status: "active" }), json(200, answer(sent), { "request-id": "req_123", "character-cost": "22" })]);
    const engine = new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep });
    expect(await engine.preflight("commercial")).toEqual({ plan: "creator" });
    const take = await engine.narrate(request({ text, direction: { rate: 1.1, energy: "calm", pitchShift: 2, pronunciations: { Lovell: "LUV-ul" } }, previousText: "Before Lovell.", nextText: "After." }));

    expect(calls[0].url).toBe("https://api.elevenlabs.io/v1/user/subscription");
    expect(calls[1].url).toBe("https://api.elevenlabs.io/v1/text-to-speech/voice-abc/with-timestamps?output_format=wav_24000");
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
    expect(take).toMatchObject({ sampleRate: 24_000, durationMs: 1000 });
    expect(take.provenance).toEqual({ engine: "elevenlabs", model: ELEVENLABS_DEFAULT_MODEL, voiceId: "voice-abc", plan: "creator", requestId: "req_123", characters: 22, notApplied: ["pitch shift"] });
  });

  it("refuses a commercial or client production on a free plan, and allows a personal one", async () => {
    for (const plan of [{ tier: "free", status: "free" }, { tier: "starter", status: "free_disabled" }]) {
      for (const usage of ["commercial", "client"] as const) {
        const { fetch } = stubFetch([json(200, plan)]);
        const refused = await new ElevenLabsEngine({ key: KEY, fetch }).preflight(usage).catch((e) => e);
        expect(refused).toBeInstanceOf(NarrationError);
        expect(refused).toMatchObject({ failure: "user-correctable", code: "free_plan" });
        expect(refused.message).toContain(`marked ${usage}`);
      }
      const { fetch } = stubFetch([json(200, plan)]);
      await expect(new ElevenLabsEngine({ key: KEY, fetch }).preflight("personal")).resolves.toMatchObject({ plan: plan.tier });
    }
    const { fetch } = stubFetch([json(200, { tier: "<script>", status: "active" })]);
    await expect(new ElevenLabsEngine({ key: KEY, fetch }).preflight("personal")).rejects.toMatchObject({ code: "subscription_unreadable" });
  });

  it("classifies the documented errors in its own words, never the provider's", () => {
    expect(classify(401, "invalid_api_key")).toMatchObject({ failure: "configuration", code: "key_refused" });
    expect(classify(402, "insufficient_credits")).toMatchObject({ failure: "user-correctable", code: "insufficient_credits" });
    expect(classify(404, "voice_not_found")).toMatchObject({ failure: "user-correctable", code: "voice_not_found" });
    expect(classify(429, "concurrent_limit_exceeded")).toMatchObject({ failure: "transient", code: "busy" });
    expect(classify(429, "rate_limit_exceeded")).toMatchObject({ failure: "transient", code: "rate_limited" });
    expect(classify(503, "maintenance")).toMatchObject({ failure: "transient", code: "provider_unavailable" });
    expect(classify(400, "unsupported_model")).toMatchObject({ failure: "user-correctable", code: "unsupported_model" });
    expect(classify(400, "text_too_long")).toMatchObject({ failure: "permanent", code: "request_refused", message: expect.stringContaining("(text_too_long)") });
  });

  it("retries only transient failures, at most three times, and never shows the provider's message or the key", async () => {
    const leaky = { detail: { type: "rate_limit_error", code: "rate_limit_exceeded", message: `secret detail about ${KEY}` } };
    const sent = "Lovell flew Apollo 13.";
    const sleep = vi.fn(async () => undefined);
    const ok = stubFetch([json(429, leaky), json(503, leaky), json(200, answer(sent))]);
    await expect(new ElevenLabsEngine({ key: KEY, fetch: ok.fetch, sleep }).narrate(request())).resolves.toMatchObject({ durationMs: 1000 });
    expect(ok.calls).toHaveLength(3);
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([1000, 2000]);

    const down = stubFetch([json(500, leaky), json(500, leaky), json(500, leaky)]);
    const failed = await new ElevenLabsEngine({ key: KEY, fetch: down.fetch, sleep: noSleep }).narrate(request()).catch((e) => e);
    expect(failed).toMatchObject({ failure: "transient", code: "provider_unavailable" });
    expect(down.calls).toHaveLength(3);

    const refused = stubFetch([json(401, { detail: { code: "invalid_api_key", message: `bad key ${KEY}` } })]);
    const keyFailure = await new ElevenLabsEngine({ key: KEY, fetch: refused.fetch, sleep: noSleep }).narrate(request()).catch((e) => e);
    expect(refused.calls).toHaveLength(1);
    for (const error of [failed, keyFailure]) {
      expect(error.message).not.toContain(KEY);
      expect(error.message).not.toContain("secret detail");
    }
  });

  it("treats an unreachable provider as transient and a stop as a stop", async () => {
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(new ElevenLabsEngine({ key: KEY, fetch: offline, sleep: noSleep }).narrate(request())).rejects.toMatchObject({ failure: "transient", code: "unreachable" });
    const controller = new AbortController();
    controller.abort();
    await expect(new ElevenLabsEngine({ key: KEY, fetch: offline, sleep: noSleep }).narrate(request({ signal: controller.signal }))).rejects.toMatchObject({ code: "cancelled" });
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
      const { fetch } = stubFetch([json(200, body)]);
      await expect(new ElevenLabsEngine({ key: KEY, fetch, sleep: noSleep }).narrate(request())).rejects.toMatchObject({ failure: "permanent", code });
    }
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
      const take = await engine.narrate(request());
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

  it("is not built without a key", () => {
    expect(() => new ElevenLabsEngine({ key: " " })).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_not_configured" }));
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

describe("narration configuration", () => {
  it("says which engines are set up, and accepts only a loopback http address for the local engine", () => {
    expect(narrationInstallation({})).toEqual({ elevenlabs: { configured: false }, local: { configured: false } });
    expect(narrationInstallation({ ELEVENLABS_API_KEY: KEY })).toEqual({ elevenlabs: { configured: true }, local: { configured: false } });
    for (const url of ["http://127.0.0.1:8880", "http://localhost:8880/v1", "http://[::1]:8880"]) expect(narrationInstallation({ CREATORBRIO_LOCAL_NARRATION_URL: url }).local.configured).toBe(true);
    for (const url of ["https://127.0.0.1:8880", "http://192.168.1.4:8880", "http://user:pw@127.0.0.1:8880", "not a url", "http://example.com"]) {
      expect(narrationInstallation({ CREATORBRIO_LOCAL_NARRATION_URL: url }).local.configured).toBe(false);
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

  it("refuses in words a person can act on", () => {
    const none = { elevenlabs: { configured: false }, local: { configured: false } };
    expect(() => resolveVoice({ voice: null }, undefined, none)).toThrow(expect.objectContaining({ failure: "user-correctable", code: "no_voice" }));
    expect(() => resolveVoice({ voice: null }, { engine: "elevenlabs", voiceId: "v" }, none)).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_not_configured", message: expect.stringContaining("ELEVENLABS_API_KEY") }));
    expect(() => engineFor("local", {})).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_unavailable" }));
    expect(engineFor("elevenlabs", { ELEVENLABS_API_KEY: KEY }).name).toBe("elevenlabs");
  });
});

describe("provider secrets", () => {
  it("are removed from an environment, and nothing else is", () => {
    const env = { PATH: "/usr/bin", HOME: "/home/x", BRAVE_SEARCH_API_KEY: "b", ELEVENLABS_API_KEY: "e" };
    expect(withoutProviderSecrets(env)).toEqual({ PATH: "/usr/bin", HOME: "/home/x" });
    expect(env.ELEVENLABS_API_KEY).toBe("e");
    expect([...PROVIDER_SECRET_ENV]).toEqual(["BRAVE_SEARCH_API_KEY", "ELEVENLABS_API_KEY"]);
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
});
