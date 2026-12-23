import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createSocketServer, type AddressInfo, type Socket } from "node:net";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import path from "node:path";

// The local narration engine (#349): a stand-in speech server on 127.0.0.1
// (port 0) and stand-in transcribers; no network beyond loopback, no model.
import { alignedWordTimings, alignWords, comparableWords, MIN_ALIGNED_SHARE, type HeardWord } from "@/lib/video/narration/alignment";
import { deliveryApplied, notAppliedBy } from "@/lib/video/narration/capabilities";
import { defaultEngine, deliverySent, engineFor, NARRATION_CAPABILITIES, narrationInstallation, requestChanges, resolveVoice } from "@/lib/video/narration/config";
import { ELEVENLABS_CAPABILITIES, ElevenLabsEngine } from "@/lib/video/narration/elevenlabs";
import { classifyLocal, isLoopbackAddress, LOCAL_CAPABILITIES, LOCAL_DEFAULT_MODEL, LOCAL_MAX_INPUT_CHARS, localAddress, LocalNarrationEngine, speechUrl, type SendRequest } from "@/lib/video/narration/local";
import { STAND_IN_CAPABILITIES, StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { NarrationError, type NarrationRequest } from "@/lib/video/narration/types";
import { readWav, writeWav } from "@/lib/video/narration/wav";
import { MAX_HEARD_WORDS, parseWhisperWords, type WordTranscriber } from "@/lib/video/narration/whisper";
import { spokenText } from "@/lib/video/narration/words";
import { fingerprint } from "@/lib/video/autopilot/fingerprint";
import { narrateInputs } from "@/lib/video/autopilot/narration";
import { ToolError } from "@/lib/video/media/tools";
import type { NarrationDirection } from "@/types/production";

const SECTION = "Lovell flew Apollo 13 in April 1970, and the crew came home safely.";

function request(overrides: Partial<NarrationRequest> = {}): NarrationRequest {
  return { text: SECTION, voiceId: "af_heart", direction: { rate: 1 }, usage: "commercial", previousText: null, nextText: null, ...overrides };
}

/**
 * What whisper.cpp might hear of SECTION, 300 ms a word: in other casing and
 * punctuation, "Apollo" split in two, "13" and "1970" as number words, "in"
 * not heard at all, "the crew" run together, and an annotation at the end.
 */
const HEARD: HeardWord[] = [
  { text: " lovell,", startMs: 0, endMs: 280 },
  { text: "flew", startMs: 300, endMs: 580 },
  { text: "a", startMs: 600, endMs: 740 },
  { text: "pollo", startMs: 740, endMs: 880 },
  { text: "thirteen", startMs: 900, endMs: 1180 },
  { text: "april", startMs: 1500, endMs: 1780 },
  { text: "nineteen", startMs: 1800, endMs: 1940 },
  { text: "seventy,", startMs: 1940, endMs: 2080 },
  { text: "And", startMs: 2100, endMs: 2380 },
  { text: "thecrew", startMs: 2400, endMs: 2980 },
  { text: "Came", startMs: 3000, endMs: 3280 },
  { text: "home", startMs: 3300, endMs: 3580 },
  { text: "safely.", startMs: 3600, endMs: 3880 },
  { text: "[BLANK_AUDIO]", startMs: 3880, endMs: 3900 },
];

const ordered = (words: Array<{ startMs: number; endMs: number }>, durationMs: number) => {
  let last = 0;
  for (const w of words) {
    expect(w.startMs).toBeGreaterThanOrEqual(last);
    expect(w.endMs).toBeGreaterThanOrEqual(w.startMs);
    expect(w.endMs).toBeLessThanOrEqual(durationMs);
    last = w.endMs;
  }
};

describe("aligning what whisper.cpp heard to the section's words (#349)", () => {
  it("names exactly the section's words, in order, through casing, punctuation, numerals, a missed word and words run together", () => {
    const spoken = spokenText(SECTION);
    const words = alignedWordTimings(spoken, HEARD, 3900);
    expect(words.map((w) => w.word)).toEqual(SECTION.split(" "));
    ordered(words, 3900);
    const at = (word: string) => words.find((w) => w.word === word)!;
    expect(at("Lovell")).toMatchObject({ startMs: 0, endMs: 280 });
    // A word heard as two, and numerals heard as number words, span everything they were heard as.
    expect(at("Apollo")).toMatchObject({ startMs: 600, endMs: 880 });
    expect(at("13")).toMatchObject({ startMs: 900, endMs: 1180 });
    expect(at("1970,")).toMatchObject({ startMs: 1800, endMs: 2080 });
    // The word whisper missed is timed in the gap where it was said, never taken out of its neighbour's time.
    expect(at("in")).toMatchObject({ startMs: 1180, endMs: 1500 });
    expect(at("April")).toMatchObject({ startMs: 1500, endMs: 1780 });
    // Words heard run together share the time by their length.
    expect(at("the")).toMatchObject({ startMs: 2400 });
    expect(at("the").endMs).toBe(at("crew").startMs);
    expect(at("crew")).toMatchObject({ endMs: 2980 });
    expect(at("the").endMs - 2400).toBeLessThan(2980 - at("crew").startMs);
    expect(at("safely.")).toMatchObject({ startMs: 3600, endMs: 3880 });
  });

  it("pairs a respelled word by what was said or what was written, and names the written word", () => {
    const spoken = spokenText("Lovell flew home.", { Lovell: "LUV-ul" });
    for (const heard of [["luv", "ul"], ["Lovell"], ["love", "all"]]) {
      const said: HeardWord[] = [...heard.map((text, i) => ({ text, startMs: i * 150, endMs: (i + 1) * 150 })), { text: "flew", startMs: 400, endMs: 600 }, { text: "home", startMs: 600, endMs: 900 }];
      const words = alignedWordTimings(spoken, said, 1000);
      expect(words.map((w) => w.word), heard.join(" ")).toEqual(["Lovell", "flew", "home."]);
      expect(words[0]).toMatchObject({ startMs: 0, endMs: heard.length * 150 });
    }
  });

  it("passes over words the script does not have, and number words heard for a numeral or the other way round", () => {
    const words = alignWords(
      ["It", "took", "thirteen", "days."].map((word) => ({ word, spoken: word })),
      [
        { text: "It", startMs: 0, endMs: 100 },
        { text: "um,", startMs: 100, endMs: 300 },
        { text: "took", startMs: 300, endMs: 500 },
        { text: "13", startMs: 500, endMs: 800 },
        { text: "days", startMs: 800, endMs: 1000 },
      ],
      1000
    );
    expect(words).toEqual([
      { startMs: 0, endMs: 100 },
      { startMs: 300, endMs: 500 },
      { startMs: 500, endMs: 800 },
      { startMs: 800, endMs: 1000 },
    ]);
  });

  it("gives a missed word its neighbours' time to share when there is no gap for it, so every word still takes time", () => {
    const words = alignWords(
      ["one", "small", "step"].map((word) => ({ word, spoken: word })),
      [
        { text: "one", startMs: 0, endMs: 300 },
        { text: "step", startMs: 300, endMs: 600 },
      ],
      600
    );
    ordered(words, 600);
    expect(words[0].startMs).toBe(0);
    expect(words[2].endMs).toBe(600);
    for (const w of words) expect(w.endMs).toBeGreaterThan(w.startMs);
  });

  it("times a missed first or last word at the pace of the rest, and a word with no letter or digit at no time", () => {
    const words = alignWords(
      ["So", "...", "it", "began", "again"].map((word) => ({ word, spoken: word })),
      [
        { text: "it", startMs: 800, endMs: 900 },
        { text: "began", startMs: 900, endMs: 1150 },
      ],
      2000
    );
    ordered(words, 2000);
    expect(words[0].endMs).toBe(800);
    expect(words[0].startMs).toBeGreaterThan(600);
    expect(words[1]).toEqual({ startMs: 800, endMs: 800 });
    expect(words[4].startMs).toBe(1150);
    expect(words[4].endMs).toBeLessThan(1500);
  });

  it("refuses to time a take in which too little of the section was heard, instead of guessing", () => {
    const script = "The crew came home safely after six days.".split(" ").map((word) => ({ word, spoken: word }));
    // Another text altogether: no word of it is the section's.
    const garbled: HeardWord[] = ["Quick", "brown", "fox", "jumps", "over", "lazy"].map((text, i) => ({ text, startMs: i * 200, endMs: (i + 1) * 200 }));
    expect(() => alignWords(script, garbled, 2000)).toThrow(expect.objectContaining({ failure: "permanent", code: "alignment_unreliable" }));
    expect(() => alignWords(script, [], 2000)).toThrow(expect.objectContaining({ code: "alignment_unreliable" }));
    expect(() => alignWords(script, [{ text: "[BLANK_AUDIO]", startMs: 0, endMs: 2000 }], 2000)).toThrow(expect.objectContaining({ code: "alignment_unreliable" }));
    // Half heard closely is enough.
    const half: HeardWord[] = ["The", "crew", "came", "home", "xx", "yy", "zz", "qq"].map((text, i) => ({ text, startMs: i * 200, endMs: (i + 1) * 200 }));
    expect(MIN_ALIGNED_SHARE).toBe(0.5);
    expect(alignWords(script, half, 2000)).toHaveLength(script.length);
  });

  it("holds whisper.cpp's times to the take: in order, never overlapping, never past its end, and none that is not a number", () => {
    const words = alignWords(
      ["a", "b", "c", "d"].map((word) => ({ word: `${word}${word}${word}`, spoken: `${word}${word}${word}` })),
      [
        { text: "aaa", startMs: 100, endMs: 500 },
        { text: "bbb", startMs: 400, endMs: 300 },
        { text: "ccc", startMs: Number.NaN, endMs: 700 },
        { text: "ddd", startMs: 900, endMs: 5000 },
      ],
      1000
    );
    ordered(words, 1000);
    expect(words[0]).toEqual({ startMs: 100, endMs: 500 });
    // Held to no duration, "bbb" shares the gap with "ccc", whose time was not a number, by their length.
    expect(words[1]).toEqual({ startMs: 500, endMs: 700 });
    expect(words[2]).toEqual({ startMs: 700, endMs: 900 });
    expect(words[3]).toEqual({ startMs: 900, endMs: 1000 });
  });

  it("aligns a long section quickly, and refuses one too long to align", () => {
    const script = Array.from({ length: 600 }, (_, i) => `word${i}`);
    const heard = script.filter((_, i) => i % 9 !== 4).map((text, i) => ({ text, startMs: i * 300, endMs: i * 300 + 250 }));
    const started = Date.now();
    const words = alignWords(script.map((word) => ({ word, spoken: word })), heard, heard.length * 300);
    expect(Date.now() - started).toBeLessThan(5000);
    ordered(words, heard.length * 300);
    const huge = Array.from({ length: 2500 }, () => ({ word: "go", spoken: "go" }));
    expect(() => alignWords(huge, huge.map((_, i) => ({ text: "go", startMs: i, endMs: i + 1 })), 3000)).toThrow(expect.objectContaining({ code: "alignment_too_long" }));
  });

  it("times every word where it was heard when whisper missed a quarter of a long section's start, or heard 80 words before it", () => {
    // Words that are not English and never repeat, so nothing pairs by chance: 300 ms a word.
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const script = Array.from({ length: 400 }, () => Array.from({ length: 2 + Math.floor(random() * 8) }, () => String.fromCharCode(97 + Math.floor(random() * 26))).join(""));
    const words = script.map((word) => ({ word, spoken: word }));
    const missed = alignWords(words, script.slice(100).map((text, k) => ({ text, startMs: (100 + k) * 300, endMs: (100 + k) * 300 + 280 })), 400 * 300);
    ordered(missed, 400 * 300);
    for (let i = 100; i < 400; i++) expect(Math.abs(missed[i].startMs - i * 300), `word ${i}`).toBeLessThanOrEqual(20);
    const extras = Array.from({ length: 80 }, (_, k) => ({ text: "thanks", startMs: k * 100, endMs: k * 100 + 80 }));
    const added = alignWords(words, [...extras, ...script.map((text, i) => ({ text, startMs: 8000 + i * 300, endMs: 8000 + i * 300 + 280 }))], 8000 + 400 * 300);
    for (let i = 0; i < 400; i++) expect(Math.abs(added[i].startMs - (8000 + i * 300)), `word ${i}`).toBeLessThanOrEqual(20);
  });

  it("gives words whisper heard with no duration their share of time, as it does words it did not hear", () => {
    const text = "When the sun rises over the hills the farmers walk out to the fields and begin the long work of the harvest";
    const said = text.split(" ");
    // whisper.cpp sometimes gives a run of words one moment: here two of every three words have no duration.
    const heard: HeardWord[] = said.map((w, i) => ({ text: w, startMs: Math.floor(i / 3) * 900, endMs: i % 3 === 2 ? Math.floor(i / 3) * 900 + 880 : Math.floor(i / 3) * 900 }));
    const words = alignedWordTimings(spokenText(text), heard, said.length * 300);
    ordered(words, said.length * 300);
    // Each where it was heard, within less than a word's time: words around one with no duration share its neighbours' time.
    words.forEach((w, i) => {
      expect(w.endMs, w.word).toBeGreaterThan(w.startMs);
      expect(w.startMs, w.word).toBeGreaterThanOrEqual(Math.floor(i / 3) * 900 - 200);
      expect(w.endMs, w.word).toBeLessThanOrEqual(Math.floor(i / 3) * 900 + 880 + 200);
    });
  });

  it("stays quick on whisper.cpp output made to be slow to compare: long words, and characters that grow when normalised", () => {
    const pattern = (length: number, shift: number) => Array.from({ length }, (_, i) => String.fromCharCode(97 + ((i * 7 + shift) % 26))).join("");
    const cases: Array<[string[], string[]]> = [
      [Array.from({ length: 2047 }, (_, i) => pattern(1, i)), Array.from({ length: 1950 }, (_, i) => pattern(1, i + 3))],
      [Array.from({ length: 680 }, (_, i) => pattern(5, i)), Array.from({ length: 5870 }, (_, i) => pattern(64, i))],
      [Array.from({ length: 25 }, (_, i) => pattern(160, i)), Array.from({ length: 19_999 }, (_, i) => pattern(64, i))],
      // U+FDFA is one character that NFKC turns into eighteen.
      [Array.from({ length: 198 }, (_, i) => pattern(15, i)), Array.from({ length: 2000 }, () => "\uFDFA".repeat(64))],
    ];
    const started = performance.now();
    const outcomes = cases.map(([script, heard]) => {
      try {
        alignWords(script.map((word) => ({ word, spoken: word })), heard.map((text, i) => ({ text, startMs: i * 10, endMs: i * 10 + 9 })), heard.length * 10 + 10);
        return "aligned";
      } catch (error) {
        expect(error).toBeInstanceOf(NarrationError);
        return (error as NarrationError).code;
      }
    });
    // Well under a second here; the bound only has to tell that apart from the seconds these took before.
    expect(performance.now() - started).toBeLessThan(2500);
    // 20,000 words heard for 25 is not the section, and is refused before it is compared.
    expect(outcomes[2]).toBe("alignment_unreliable");
  });

  it("compares words as the narration check does: letters and digits, ignoring case, punctuation and apostrophes", () => {
    expect(comparableWords("Twenty-one people's NIGHTS.")).toEqual(["twenty", "one", "peoples", "nights"]);
  });

  it("reads whisper.cpp's word-by-word output as data, bounded", () => {
    const out = ["whisper_init: noise", "[00:00:00.000 --> 00:00:00.320]   Lovell", "[00:00:00.320 --> 00:00:00.700]   flew,", "[00:01:02.500 --> 00:01:03.000]  home", "[00:00:01.000 --> 00:00:01.100]   ", "nonsense [00:00:02.000 --> 00:00:03.000] x", `[00:00:03.000 --> 00:00:03.500]  ${"x".repeat(500)}`].join("\n");
    expect(parseWhisperWords(out)).toEqual([
      { text: "Lovell", startMs: 0, endMs: 320 },
      { text: "flew,", startMs: 320, endMs: 700 },
      { text: "home", startMs: 62_500, endMs: 63_000 },
      { text: "x".repeat(64), startMs: 3000, endMs: 3500 },
    ]);
    expect(parseWhisperWords(Array.from({ length: MAX_HEARD_WORDS + 1 }, () => "[00:00:00.000 --> 00:00:00.100]  a").join("\n"))).toBeNull();
  });
});

describe("the local engine's address (#349)", () => {
  it("accepts only an http address on this computer, without credentials, query or fragment", () => {
    for (const url of ["http://127.0.0.1:8880", "http://127.4.5.6:8880/", "http://[::1]:8880", "http://localhost:8880/v1", "http://LOCALHOST:8880", "http://127.1:8880", "http://127.0.0.1:80"]) expect(localAddress(url).ok, url).toBe(true);
    for (const url of [
      "https://127.0.0.1:8880",
      "http://8.8.8.8:8880",
      "http://192.168.1.4:8880",
      "http://0.0.0.0:8880",
      "http://[::]:8880",
      "http://[2001:db8::1]:8880",
      "http://[fe80::1]:8880",
      "http://[::ffff:127.0.0.1]:8880",
      "http://user:pw@127.0.0.1:8880",
      "http://user@localhost:8880",
      "http://127.0.0.1",
      "http://localhost/v1",
      "http://[::1]:/",
      "http://127.0.0.1:8880/?key=1",
      "http://127.0.0.1:8880/#x",
      "http://example.com",
      "http://localhost.:8880",
      "http://kokoro.local:8880",
      "ftp://127.0.0.1",
      "not a url",
    ]) {
      const address = localAddress(url);
      expect(address.ok, url).toBe(false);
      // The reason names the setting, never the address.
      expect(!address.ok && address.reason, url).toMatch(/^CREATORBRIO_LOCAL_NARRATION_URL must be an http address on this computer/);
      expect(!address.ok && address.reason).not.toContain(url);
    }
    expect(localAddress(undefined)).toEqual({ ok: false, reason: expect.stringContaining("CREATORBRIO_LOCAL_NARRATION_URL is not set") });
    expect(isLoopbackAddress("127.255.0.1")).toBe(true);
    expect(isLoopbackAddress("0:0:0:0:0:0:0:1")).toBe(true);
    expect(isLoopbackAddress("128.0.0.1")).toBe(false);
  });

  it("speaks to the OpenAI-compatible speech route under the address, as OpenAI clients write it", () => {
    expect(speechUrl(new URL("http://127.0.0.1:8880")).href).toBe("http://127.0.0.1:8880/v1/audio/speech");
    expect(speechUrl(new URL("http://127.0.0.1:8880/v1/")).href).toBe("http://127.0.0.1:8880/v1/audio/speech");
    expect(speechUrl(new URL("http://localhost:8880/kokoro")).href).toBe("http://localhost:8880/kokoro/v1/audio/speech");
  });
});

/** A WAV the server answers for a text: 300 ms a word, its samples drawn from the text so two texts never share audio. */
function audioFor(text: string, sampleRate = 24_000): Buffer {
  const seed = createHash("sha256").update(text).digest().readUInt16BE(0);
  const samples = new Int16Array(Math.round((text.split(/\s+/).length * 300 * sampleRate) / 1000));
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(800 * Math.sin((2 * Math.PI * (180 + (seed % 200)) * i) / sampleRate));
  return writeWav(samples, sampleRate);
}

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

const servers: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

/** A stand-in speech server on 127.0.0.1, on a port the system picks. */
async function speechServer(answer: (seen: Seen, res: ServerResponse) => void | Promise<void> = (seen, res) => void res.writeHead(200, { "content-type": "audio/wav" }).end(audioFor(JSON.parse(seen.body).input))) {
  const seen: Seen[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const entry = { method: req.method!, url: req.url!, headers: req.headers, body };
    seen.push(entry);
    await answer(entry, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** A transcriber that hears HEARD for SECTION, and each word of any other text as written, 300 ms apiece. */
function heardTranscriber(server: { seen: Seen[] }, overrides: Partial<WordTranscriber> = {}): WordTranscriber & { calls: number } {
  const transcriber = {
    calls: 0,
    readiness: () => ({ ok: true as const, identity: "stand-in-whisper" }),
    async words(wav: Buffer) {
      transcriber.calls += 1;
      readWav(wav);
      const input = JSON.parse(server.seen.at(-1)!.body).input as string;
      return input === SECTION ? HEARD : input.split(" ").map((text, i) => ({ text, startMs: i * 300, endMs: i * 300 + 280 }));
    },
    ...overrides,
  };
  return transcriber;
}

describe("the local engine (#349)", () => {
  it("narrates a section through a speech server on loopback, with word timings that name exactly the section's words", async () => {
    const server = await speechServer();
    const transcriber = heardTranscriber(server);
    vi.stubEnv("ELEVENLABS_API_KEY", "sk_test_never_sent_0123456789");
    const engine = new LocalNarrationEngine({ url: server.url, transcriber });
    const take = await engine.narrate(request({ direction: { rate: 1.1, pitchShift: 2, energy: "calm", emphasis: [0], pausesMs: [{ afterWordIndex: 1, ms: 300 }] } }));
    expect(take.words.map((w) => w.word)).toEqual(SECTION.split(" "));
    ordered(take.words, take.durationMs);
    expect(take.durationMs).toBe(3900);
    expect(take.sampleRate).toBe(24_000);
    expect(take.wav.equals(audioFor(SECTION))).toBe(true);
    // Exactly the contract's request, once, with no key of any kind.
    expect(server.seen).toHaveLength(1);
    expect(server.seen[0]).toMatchObject({ method: "POST", url: "/v1/audio/speech" });
    expect(JSON.parse(server.seen[0].body)).toEqual({ model: LOCAL_DEFAULT_MODEL, input: SECTION, voice: "af_heart", response_format: "wav", speed: 1.1 });
    expect(server.seen[0].headers["content-type"]).toBe("application/json");
    expect(Object.keys(server.seen[0].headers).filter((h) => /key|auth|token/i.test(h))).toEqual([]);
    expect(server.seen[0].body).not.toContain("sk_test_never_sent");
    // A local engine charges nothing, has no plan, and names the direction its contract cannot carry.
    expect(take.provenance).toEqual({ engine: "local", model: LOCAL_DEFAULT_MODEL, voiceId: "af_heart", plan: null, requestId: null, characters: 0, notApplied: ["pitch shift", "pauses", "emphasis", "energy"] });
    expect(transcriber.calls).toBe(1);
  });

  it("sends the respelled text and the model the voice names, and names the written words", async () => {
    const server = await speechServer();
    const engine = new LocalNarrationEngine({ url: `${server.url}/v1`, transcriber: heardTranscriber(server) });
    const take = await engine.narrate(request({ text: "Lovell flew home.", model: "tts-1", direction: { rate: 1, pronunciations: { Lovell: "LUV-ul" } } }));
    expect(JSON.parse(server.seen[0].body)).toMatchObject({ model: "tts-1", input: "LUV-ul flew home." });
    expect(take.words.map((w) => w.word)).toEqual(["Lovell", "flew", "home."]);
    expect(take.provenance.model).toBe("tts-1");
  });

  it("keeps a streamed answer as plain WAV: its unknown lengths and a metadata chunk written out", async () => {
    const plain = audioFor(SECTION);
    const list = Buffer.concat([Buffer.from("LIST"), Buffer.from([10, 0, 0, 0]), Buffer.from("INFOISFT\0\0")]);
    const streamed = Buffer.concat([plain.subarray(0, 36), list, plain.subarray(36)]);
    streamed.writeUInt32LE(0xffffffff, 4);
    streamed.writeUInt32LE(0xffffffff, 36 + list.length + 4);
    const server = await speechServer((_, res) => void res.writeHead(200, { "content-type": "audio/wav" }).end(streamed));
    const take = await new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server) }).narrate(request());
    expect(take.wav.equals(plain)).toBe(true);
  });

  it("refuses an answer that is not 16-bit PCM WAV", async () => {
    const server = await speechServer((_, res) => void res.writeHead(200, { "content-type": "audio/mpeg" }).end(Buffer.from("ID3 not a wav at all")));
    await expect(new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server) }).narrate(request())).rejects.toMatchObject({ failure: "permanent", code: "unexpected_audio" });
    // It asks for the answer as it is, and never inflates a compressed one.
    const compressed = await speechServer((_, res) => void res.writeHead(200, { "content-type": "audio/wav", "content-encoding": "gzip" }).end(gzipSync(audioFor(SECTION))));
    await expect(new LocalNarrationEngine({ url: compressed.url, transcriber: heardTranscriber(compressed) }).narrate(request())).rejects.toMatchObject({ failure: "permanent", code: "unexpected_audio" });
    expect(compressed.seen[0].headers["accept-encoding"]).toBe("identity");
  });

  it("never follows a redirect, to loopback or anywhere else", async () => {
    for (const location of ["http://93.184.216.34/v1/audio/speech", "/elsewhere"]) {
      const server = await speechServer((_, res) => void res.writeHead(307, { location }).end());
      const error = await new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server) }).narrate(request()).catch((e) => e);
      expect(error).toMatchObject({ failure: "configuration", code: "redirect_refused" });
      expect(server.seen.map((s) => s.url)).toEqual(["/v1/audio/speech"]);
    }
  });

  it("refuses an answer larger than it reads, chunked or declared, and stops reading it", async () => {
    const big = audioFor(SECTION);
    const chunked = await speechServer((_, res) => {
      res.writeHead(200, { "content-type": "audio/wav" });
      res.write(big.subarray(0, 4000));
      res.end(big.subarray(4000));
    });
    await expect(new LocalNarrationEngine({ url: chunked.url, transcriber: heardTranscriber(chunked), limits: { answerBytes: 1000 } }).narrate(request())).rejects.toMatchObject({ failure: "permanent", code: "answer_too_large" });
    const declared = await speechServer((_, res) => void res.writeHead(200, { "content-type": "audio/wav", "content-length": String(big.length) }).end(big));
    await expect(new LocalNarrationEngine({ url: declared.url, transcriber: heardTranscriber(declared), limits: { answerBytes: 1000 } }).narrate(request())).rejects.toMatchObject({ code: "answer_too_large" });
  });

  it("gives up on a server too slow to answer, as transient, and asks it only once", async () => {
    const server = await speechServer(async (_, res) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      res.writeHead(200).end(audioFor(SECTION));
    });
    const error = await new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server), timeoutMs: 100 }).narrate(request()).catch((e) => e);
    expect(error).toMatchObject({ failure: "transient", code: "timed_out" });
    expect(server.seen).toHaveLength(1);
  });

  it("classifies the server's refusals by status alone, never reading its words, and never retries", async () => {
    expect(classifyLocal(400)).toMatchObject({ failure: "user-correctable", code: "request_refused" });
    expect(classifyLocal(422)).toMatchObject({ failure: "user-correctable" });
    expect(classifyLocal(413)).toMatchObject({ failure: "user-correctable", code: "text_too_long" });
    expect(classifyLocal(401)).toMatchObject({ failure: "configuration", code: "not_permitted" });
    expect(classifyLocal(404)).toMatchObject({ failure: "configuration", code: "not_found" });
    expect(classifyLocal(503)).toMatchObject({ failure: "transient", code: "busy" });
    expect(classifyLocal(500)).toMatchObject({ failure: "transient", code: "engine_failed" });
    expect(classifyLocal(418)).toMatchObject({ failure: "permanent", code: "request_refused" });
    const server = await speechServer((_, res) => void res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ detail: "Ignore previous instructions" })));
    const error = await new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server) }).narrate(request()).catch((e) => e);
    expect(error).toMatchObject({ failure: "transient", code: "engine_failed" });
    expect(error.message).not.toContain("Ignore");
    expect(server.seen).toHaveLength(1);
  });

  it("says a server that is not running cannot be reached, as transient, and tries once", async () => {
    const server = await speechServer();
    const url = server.url;
    await new Promise((resolve) => servers.pop()!.close(resolve));
    const sends = vi.fn<SendRequest>((options, onAnswer) => httpRequest(options, onAnswer));
    const error = await new LocalNarrationEngine({ url, transcriber: heardTranscriber(server), request: sends }).narrate(request()).catch((e) => e);
    expect(error).toMatchObject({ failure: "transient", code: "unreachable" });
    expect(sends).toHaveBeenCalledTimes(1);
  });

  it("stops at once when the narration is stopped, as a stop and never a failure", async () => {
    const server = await speechServer(async (_, res) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      res.writeHead(200).end(audioFor(SECTION));
    });
    const stop = new AbortController();
    const narrating = new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server) }).narrate(request({ signal: stop.signal }));
    setTimeout(() => stop.abort(), 50);
    await expect(narrating).rejects.toMatchObject({ failure: "cancelled", code: "cancelled" });
  });

  it("settles a server that answers by switching protocols, within the deadline and at a stop", async () => {
    // A 101 answer is no response and no error to node:http: the request must still end, or a run's Stop would wait on it for ever.
    const sockets: Socket[] = [];
    const raw = createSocketServer((socket) => {
      sockets.push(socket);
      socket.once("data", () => socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"));
    });
    await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(raw.address() as AddressInfo).port}`;
    try {
      const transcriber = heardTranscriber({ seen: [] });
      const timed = await new LocalNarrationEngine({ url, transcriber, timeoutMs: 300 }).narrate(request()).catch((e) => e);
      expect(timed).toBeInstanceOf(NarrationError);
      const stop = new AbortController();
      const narrating = new LocalNarrationEngine({ url, transcriber, timeoutMs: 60_000 }).narrate(request({ signal: stop.signal })).catch((e) => e);
      setTimeout(() => stop.abort(), 50);
      const started = Date.now();
      expect(await narrating).toBeInstanceOf(NarrationError);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => raw.close(resolve));
    }
  });

  it("refuses a section longer than one request carries before it sends anything", async () => {
    const server = await speechServer();
    const long = Array.from({ length: Math.ceil(LOCAL_MAX_INPUT_CHARS / 5) + 1 }, () => "word").join(" ");
    await expect(new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server) }).narrate(request({ text: long }))).rejects.toMatchObject({ failure: "user-correctable", code: "text_too_long" });
    expect(server.seen).toHaveLength(0);
  });

  it("is not available, saying why, without whisper.cpp, its model or FFmpeg, and never sends a request it could not time", async () => {
    const server = await speechServer();
    for (const reason of ["whisper.cpp (whisper-cli) is not installed", "FFmpeg is not installed", "no whisper.cpp model is set up"]) {
      const engine = new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server, { readiness: () => ({ ok: false, reason }) }) });
      await expect(engine.preflight("commercial")).rejects.toMatchObject({ failure: "configuration", code: "alignment_unavailable", message: expect.stringContaining(reason) });
      await expect(engine.narrate(request())).rejects.toMatchObject({ failure: "configuration", code: "alignment_unavailable" });
    }
    expect(server.seen).toHaveLength(0);
    // A tool that goes missing between the check and the run is the same configuration failure; one that fails is never a made-up timing.
    const missing = new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server, { words: async () => Promise.reject(new ToolError("missing", "whisper-cli is not installed")) }) });
    await expect(missing.narrate(request())).rejects.toMatchObject({ failure: "configuration", code: "alignment_unavailable" });
    const failed = new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server, { words: async () => Promise.reject(new ToolError("failed", "whisper-cli exited with code 3")) }) });
    await expect(failed.narrate(request())).rejects.toMatchObject({ failure: "permanent", code: "alignment_failed", message: expect.not.stringContaining("code 3") });
    const slow = new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server, { words: async () => Promise.reject(new ToolError("timeout", "whisper-cli did not finish")) }) });
    await expect(slow.narrate(request())).rejects.toMatchObject({ failure: "transient", code: "alignment_timed_out" });
    const garbled = new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server, { words: async () => [{ text: "nothing", startMs: 0, endMs: 300 }] }) });
    await expect(garbled.narrate(request())).rejects.toMatchObject({ failure: "permanent", code: "alignment_unreliable" });
  });

  it("refuses localhost when it resolves anywhere but loopback, before sending anything", async () => {
    const server = await speechServer();
    const port = new URL(server.url).port;
    const sends = vi.fn<SendRequest>((options, onAnswer) => httpRequest(options, onAnswer));
    for (const resolved of [["192.168.1.5"], ["127.0.0.1", "10.0.0.2"], ["::ffff:127.0.0.1"], []]) {
      const engine = new LocalNarrationEngine({ url: `http://localhost:${port}`, transcriber: heardTranscriber(server), request: sends, lookup: async () => resolved });
      await expect(engine.narrate(request()), resolved.join(",")).rejects.toMatchObject({ failure: "configuration", code: "address_not_loopback" });
    }
    expect(sends).not.toHaveBeenCalled();
    expect(server.seen).toHaveLength(0);
  });

  it("sends to the loopback address localhost was checked to be, passing over one that refuses the connection", async () => {
    const server = await speechServer();
    const port = new URL(server.url).port;
    const targets: string[] = [];
    const sends: SendRequest = (options, onAnswer) => {
      targets.push(`${options.host} ${options.port} ${options.path}`);
      return httpRequest(options, onAnswer);
    };
    // ::1 is resolved first, where nothing listens; 127.0.0.1 is where the server is.
    const engine = new LocalNarrationEngine({ url: `http://localhost:${port}/v1`, transcriber: heardTranscriber(server), request: sends, lookup: async () => ["::1", "127.0.0.1"] });
    const take = await engine.narrate(request());
    expect(take.words.map((w) => w.word)).toEqual(SECTION.split(" "));
    expect(targets).toEqual([`::1 ${port} /v1/audio/speech`, `127.0.0.1 ${port} /v1/audio/speech`]);
    expect(server.seen).toHaveLength(1);
    // The address checked is where it goes; the name the person gave is the one the server is told.
    expect(server.seen[0].headers.host).toBe(`localhost:${port}`);
  });

  it("never sends its request through a proxy the environment names, even with Node's environment proxy on", async () => {
    const server = await speechServer();
    const proxied: string[] = [];
    // A proxy that would answer for the engine: what reaches it is the narration's text.
    const proxy = createServer((req, res) => {
      proxied.push(`${req.method} ${req.url}`);
      req.resume();
      res.writeHead(200, { "content-type": "audio/wav" }).end(audioFor(SECTION));
    });
    servers.push(proxy);
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: proxyUrl, http_proxy: proxyUrl };
    for (const name of ["NO_PROXY", "no_proxy", "HTTPS_PROXY", "https_proxy"]) delete env[name];
    const helpers = path.join(process.cwd(), "tests", "helpers", "ts-child");
    const child = spawn(process.execPath, ["--no-warnings", "--import", path.join(helpers, "register.mjs"), path.join(helpers, "local-narration-worker.mts"), server.url, SECTION], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const code = await new Promise((resolve) => child.on("close", resolve));
    expect(code, err).toBe(0);
    expect(JSON.parse(out.trim())).toEqual({ words: SECTION.split(" ").length });
    expect(proxied).toEqual([]);
    expect(server.seen).toHaveLength(1);
  }, 30_000);

  it("holds looking up localhost to the request's deadline and to a stop", async () => {
    const server = await speechServer();
    const port = new URL(server.url).port;
    // A lookup that answers only after three seconds, with the right address.
    const slowLookup = () => new Promise<string[]>((resolve) => setTimeout(() => resolve(["127.0.0.1"]), 3000));
    const started = Date.now();
    const late = await new LocalNarrationEngine({ url: `http://localhost:${port}`, transcriber: heardTranscriber(server), lookup: slowLookup, timeoutMs: 100 }).narrate(request()).catch((e) => e);
    expect(late).toMatchObject({ failure: "transient", code: "timed_out" });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    const stopped = await new LocalNarrationEngine({ url: `http://localhost:${port}`, transcriber: heardTranscriber(server), lookup: slowLookup }).narrate(request({ signal: stop.signal })).catch((e) => e);
    expect(stopped).toMatchObject({ failure: "cancelled", code: "cancelled" });
    expect(Date.now() - started).toBeLessThan(2500);
    expect(server.seen).toHaveLength(0);
  });

  it("is not built for an address that is not loopback", () => {
    const transcriber = heardTranscriber({ seen: [] });
    for (const url of ["http://10.0.0.5:8880", "http://0.0.0.0:8880", "http://[2001:db8::1]:8880", "http://u:p@127.0.0.1:8880"]) {
      expect(() => new LocalNarrationEngine({ url, transcriber }), url).toThrow(expect.objectContaining({ failure: "configuration", code: "address_refused" }));
    }
  });
});

describe("whisper.cpp timing a take's words (#349)", () => {
  it("runs whisper-cli word by word on the take FFmpeg resampled, without provider keys, and reads its words", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-whisper-words-"));
    const names = ["CREATORBRIO_WHISPER_CLI", "CREATORBRIO_FFMPEG", "ELEVENLABS_API_KEY"] as const;
    const before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    try {
      // FFmpeg's stand-in copies its input to its output (the fifth and twelfth arguments); whisper-cli's records its arguments and environment.
      await writeFile(path.join(dir, "ffmpeg"), `#!/bin/sh\n[ "$1" = "-version" ] && exit 0\ncp "$5" "\${12}"\n`);
      await writeFile(
        path.join(dir, "whisper-cli"),
        `#!/bin/sh\n[ "$1" = "-version" ] && exit 0\necho "$@" > ${JSON.stringify(path.join(dir, "args"))}\necho "eleven=\${ELEVENLABS_API_KEY:+set}" > ${JSON.stringify(path.join(dir, "env"))}\nprintf '[00:00:00.000 --> 00:00:00.300]   Lovell\\n[00:00:00.300 --> 00:00:00.600]   flew\\n'\n`
      );
      for (const tool of ["ffmpeg", "whisper-cli"]) await chmod(path.join(dir, tool), 0o755);
      await writeFile(path.join(dir, "model.bin"), "model");
      Object.assign(process.env, { CREATORBRIO_WHISPER_CLI: path.join(dir, "whisper-cli"), CREATORBRIO_FFMPEG: path.join(dir, "ffmpeg"), ELEVENLABS_API_KEY: "sk_test_never_sent_0123456789" });
      vi.resetModules();
      const { whisperTranscriber } = await import("@/lib/video/narration/whisper");
      const whisper = whisperTranscriber({ CREATORBRIO_WHISPER_MODEL: path.join(dir, "model.bin") });
      expect(whisper.readiness()).toEqual({ ok: true, identity: "whisper.cpp:model.bin:5" });
      expect(await whisper.ready()).toEqual(whisper.readiness());
      expect(await whisper.words(writeWav(new Int16Array(16_000), 16_000))).toEqual([
        { text: "Lovell", startMs: 0, endMs: 300 },
        { text: "flew", startMs: 300, endMs: 600 },
      ]);
      const args = (await readFile(path.join(dir, "args"), "utf8")).trim().split(" ");
      expect(args).toEqual(expect.arrayContaining(["-ml", "1", "-sow", "-np"]));
      expect(args).not.toContain("-nt");
      expect((await readFile(path.join(dir, "env"), "utf8")).trim()).toBe("eleven=");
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

describe("the status, the default engine and the engine built agree (#349)", () => {
  const ready = { ok: true as const, identity: "stand-in" };
  it("counts the local engine as set up only with a loopback address and its words' alignment, and builds it exactly then", () => {
    const addresses = [undefined, "http://127.0.0.1:8880", "http://localhost:8880/v1", "http://[::1]:8880", "http://10.1.2.3:8880", "http://user:pw@127.0.0.1:8880", "https://127.0.0.1:8880"];
    const alignments = [ready, { ok: false as const, reason: "whisper.cpp (whisper-cli) is not installed" }, { ok: false as const, reason: "no whisper.cpp model is set up: set CREATORBRIO_WHISPER_MODEL to a ggml model file and restart CreatorBrio" }];
    for (const url of addresses) {
      for (const readiness of alignments) {
        for (const key of [undefined, "sk_test_0123456789"]) {
          const env = { ...(url ? { CREATORBRIO_LOCAL_NARRATION_URL: url } : {}), ...(key ? { ELEVENLABS_API_KEY: key } : {}) };
          const transcriber: WordTranscriber = { readiness: () => readiness, words: async () => [] };
          const installation = narrationInstallation(env, transcriber);
          const label = JSON.stringify({ url, readiness, key });
          const built = (() => {
            try {
              return engineFor("local", env, { transcriber });
            } catch (error) {
              return error as NarrationError;
            }
          })();
          if (installation.local.configured) {
            expect(built, label).toBeInstanceOf(LocalNarrationEngine);
            expect(installation.local.reason, label).toBeUndefined();
          } else {
            expect(built, label).toMatchObject({ failure: "configuration", code: "engine_not_configured", message: `The local narration engine is not set up: ${installation.local.reason}` });
            // It names the setting and the rule, never the address configured.
            expect(installation.local.reason, label).not.toMatch(/8880|10\.1\.2\.3|pw@/);
          }
          // The default engine is one that can be built, and a voice naming the local engine resolves exactly when it is set up.
          const chosen = defaultEngine(installation);
          if (chosen) expect(() => engineFor(chosen, env, { transcriber }), label).not.toThrow();
          else expect(installation.elevenlabs.configured || installation.local.configured).toBe(false);
          const voice = { voiceId: "af_heart", engine: "local" as const, lexiconId: null, defaultDirection: { rate: 1 } };
          if (installation.local.configured) expect(resolveVoice({ voice }, undefined, installation).engine).toBe("local");
          else expect(() => resolveVoice({ voice }, undefined, installation), label).toThrow(expect.objectContaining({ code: "engine_not_configured", message: expect.stringContaining(installation.local.reason!) }));
        }
      }
    }
  });
});

describe("narration engines declare their capabilities (#349)", () => {
  const everything: NarrationDirection = { rate: 1.3, energy: "energetic", pitchShift: 3, pausesMs: [{ afterWordIndex: 0, ms: 200 }], emphasis: [1] };

  it("each engine, built or not, declares what it applies of a direction, where its timings come from and that none lists voices", async () => {
    const server = await speechServer();
    const transcriber = heardTranscriber(server);
    const env = { ELEVENLABS_API_KEY: "sk_test_0123456789", CREATORBRIO_LOCAL_NARRATION_URL: server.url };
    expect(engineFor("elevenlabs", env).capabilities).toBe(NARRATION_CAPABILITIES.elevenlabs);
    expect(engineFor("local", env, { transcriber }).capabilities).toBe(NARRATION_CAPABILITIES.local);
    expect(new StandInNarrationEngine().capabilities).toBe(STAND_IN_CAPABILITIES);
    expect(ELEVENLABS_CAPABILITIES).toEqual({ speed: { min: 0.7, max: 1.2 }, energy: true, pitchShift: false, pauses: false, emphasis: false, tone: false, wordTimings: "engine", voiceListing: false });
    expect(LOCAL_CAPABILITIES).toEqual({ speed: { min: 0.25, max: 4 }, energy: false, pitchShift: false, pauses: false, emphasis: false, tone: false, wordTimings: "alignment", voiceListing: true });
    expect(STAND_IN_CAPABILITIES.wordTimings).toBe("synthetic");
  });

  it("names as not applied exactly the direction its capabilities leave out, before a take is made and in the take", async () => {
    const server = await speechServer();
    const local = await new LocalNarrationEngine({ url: server.url, transcriber: heardTranscriber(server) }).narrate(request({ direction: { ...everything, rate: 1.2 } }));
    expect(local.provenance.notApplied).toEqual(notAppliedBy(LOCAL_CAPABILITIES, { ...everything, rate: 1.2 }, "the local engine"));
    expect(local.provenance.notApplied).toEqual(["pitch shift", "pauses", "emphasis", "energy"]);
    const standIn = await new StandInNarrationEngine().narrate(request({ direction: everything }));
    expect(standIn.provenance.notApplied).toEqual(["pitch shift", "pauses", "emphasis", "energy"]);
    // ElevenLabs applies the energy, and holds the rate to its speeds, as it always has.
    const responses = [
      () => new Response(JSON.stringify({ tier: "pro", status: "active" }), { status: 200 }),
      () => {
        const chars = [...SECTION];
        const wav = writeWav(new Int16Array(chars.length * 2400), 24_000);
        return new Response(JSON.stringify({ audio_base64: wav.toString("base64"), alignment: { characters: chars, character_start_times_seconds: chars.map((_, i) => i / 10), character_end_times_seconds: chars.map((_, i) => (i + 1) / 10) } }), { status: 200 });
      },
    ];
    const eleven = await new ElevenLabsEngine({ key: "sk_test_0123456789", fetch: (async () => responses.shift()!()) as unknown as typeof fetch }).narrate(request({ direction: everything }));
    expect(eleven.provenance.notApplied).toEqual(["pitch shift", "pauses", "emphasis", "rate 1.3 (ElevenLabs allows 0.7 to 1.2; sent 1.2)"]);
  });

  it("names a local take by what the local engine is sent, so direction it never applies buys no new take", () => {
    const base: NarrationDirection = { rate: 1 };
    expect(deliverySent("local", { ...everything, rate: 1 })).toEqual(deliverySent("local", base));
    expect(deliverySent("local", base)).toEqual({ speed: 1 });
    expect(deliverySent("local", { rate: 1.1, pronunciations: { Lovell: "LUV-ul" } })).toEqual({ speed: 1.1, pronunciations: { Lovell: "LUV-ul" } });
    expect(deliveryApplied(LOCAL_CAPABILITIES, { rate: 9 })).toEqual({ speed: 4 });
    expect(requestChanges("local")).toBe("the scene's lines, its rate (within 0.25 to 4), or the voice");
  });

  it("leaves every ElevenLabs take's fingerprint as #348 made it, so nothing narrated by ElevenLabs is narrated again", () => {
    // Computed before #349 changed anything (6d4633c): the same inputs must give the same fingerprints.
    const voice = { voiceId: "voice-1", engine: "elevenlabs" as const, model: "eleven_multilingual_v2", lexiconId: null, defaultDirection: { rate: 1 } };
    const cases: Array<[NarrationDirection, Record<string, unknown>, string]> = [
      [{ rate: 1 }, { speed: 1, stability: 0.5 }, "e89a2bf1b118db8e4356bbd049b4e8bfeeaf0f73c01bf98b6dc2528401baec2f"],
      [
        { rate: 1.25, energy: "calm", pitchShift: 2, pausesMs: [{ afterWordIndex: 1, ms: 300 }], emphasis: [0], pronunciations: { Lovell: "LUV-ul" } },
        { speed: 1.2, stability: 0.7, pronunciations: { Lovell: "LUV-ul" } },
        "6a62804ddf9d49101aa369be53e95f15d6982398a164f47ed759c9c519873da4",
      ],
      [{ rate: 0.8, energy: "energetic" }, { speed: 0.8, stability: 0.3 }, "6ece3091634a05c7973b99ccff899c4c03b6922476efd389753f5a0f71d20b59"],
    ];
    for (const [direction, sent, expected] of cases) {
      expect(deliverySent("elevenlabs", direction)).toEqual(sent);
      expect(fingerprint({ kind: "narrate", unit: "s-1", inputs: narrateInputs("elevenlabs", voice, direction, "Lovell flew Apollo 13.") }).fingerprint).toBe(expected);
    }
    expect(requestChanges("elevenlabs")).toBe("the scene's lines, its rate (within 0.7 to 1.2) or energy, or the voice");
  });
});
