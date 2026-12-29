/**
 * Eleven v4 through Text to Dialogue (#510): what is sent, how cues are kept
 * out of the script's words, what is read back, and that no other model's
 * request changed. No network: every answer is a stub shaped as the API
 * documents it.
 */
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_NARRATION_MODELS, deliverySent, narrationAdapterVersion, narrationCapabilities, NARRATION_ENGINE_VERSIONS, requestChanges, voiceSnapshot } from "@/lib/video/narration/config";
import { cuedText, DIALOGUE_CONTEXT_CHARS, DIALOGUE_MAX_CHARS, timingsWithoutCues, TONE_CUES, tonesOf } from "@/lib/video/narration/dialogue";
import { ElevenLabsEngine, seedFor } from "@/lib/video/narration/elevenlabs";
import type { NarrationRequest } from "@/lib/video/narration/types";
import { writeWav } from "@/lib/video/narration/wav";
import { spokenText } from "@/lib/video/narration/words";
import { earlierNarrateInputs, expectedCharacters, narrateInputs } from "@/lib/video/autopilot/narration";
import { NARRATION_TONES } from "@/types/production";

const TEXT = "Nobody lies for nothing. Except, maybe, a friend.";
const TONES = [{ atWordIndex: 0, tone: "curious" as const }, { atWordIndex: 4, tone: "dry" as const }];
const CUED = "[curious, light, a little quicker] Nobody lies for nothing. [dry, deadpan, unhurried] Except, maybe, a friend.";

function request(overrides: Partial<NarrationRequest> = {}): NarrationRequest {
  return { text: TEXT, voiceId: "voice-abc", model: "eleven_v4", direction: { rate: 1, tones: TONES }, usage: "commercial", previousText: null, nextText: null, ...overrides };
}

/** An answer as Text to Dialogue documents it, timing each character of `timed` for a tenth of a second. */
function answer(timed: string) {
  const chars = [...timed];
  return {
    audio_base64: writeWav(new Int16Array(chars.length * 2_400), 24_000).toString("base64"),
    alignment: { characters: chars, character_start_times_seconds: chars.map((_, i) => i / 10), character_end_times_seconds: chars.map((_, i) => (i + 1) / 10) },
    normalized_alignment: null,
    voice_segments: [{ voice_id: "voice-abc", start_time_seconds: 0, end_time_seconds: chars.length / 10, character_start_index: 0, character_end_index: chars.length, dialogue_input_index: 0 }],
  };
}

function engineWith(responses: Array<() => Response>) {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    return next();
  });
  return { engine: new ElevenLabsEngine({ key: "sk_test_not_a_real_key", fetch: fetch as unknown as typeof globalThis.fetch, sleep: async () => undefined }), calls };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const PLAN = json(200, { tier: "creator", status: "active" });

describe("Eleven v4", () => {
  it("asks Text to Dialogue for one narrator, with v4's own settings, its cues and a short context", async () => {
    const { engine, calls } = engineWith([PLAN, json(200, answer(CUED), { "request-id": "req_4", "character-cost": "61" })]);
    const long = "word ".repeat(60).trim();
    const take = await engine.narrate(request({ direction: { rate: 1.1, energy: "energetic", tones: TONES }, previousText: long, nextText: "After [this]." }));

    expect(calls[1].url).toBe("https://api.elevenlabs.io/v1/text-to-dialogue/with-timestamps?output_format=wav_24000");
    const body = calls[1].body!;
    expect(body).toEqual({
      inputs: [{ text: CUED, voice_id: "voice-abc" }],
      model_id: "eleven_v4",
      settings: { stability: 0.3, similarity: 0.75 },
      previous_text: expect.any(String),
      future_text: "After (this).",
      seed: seedFor(CUED, "voice-abc", "eleven_v4"),
      apply_text_normalization: "auto",
    });
    expect((body.previous_text as string).length).toBeLessThanOrEqual(DIALOGUE_CONTEXT_CHARS);
    expect(take.provenance).toEqual({ engine: "elevenlabs", model: "eleven_v4", voiceId: "voice-abc", plan: "creator", requestId: "req_4", characters: 61, notApplied: ["rate 1.1 (Eleven v4 has no speed setting)"] });
    // The words are the script's own: no cue among them, each timed where it is said after the cue.
    expect(take.words.map((w) => w.word)).toEqual(TEXT.split(" "));
    const nobody = [...CUED].join("").indexOf("Nobody") * 100;
    expect(take.words[0]).toEqual({ word: "Nobody", startMs: nobody, endMs: nobody + 600 });
    expect(take.words[4].startMs).toBe([...CUED].join("").indexOf("Except") * 100);
  });

  it("reads timings that leave the cues out, with or without their spaces", async () => {
    for (const timed of [TEXT, ` ${TEXT.replace(" Except", "  Except")}`]) {
      const { engine } = engineWith([PLAN, json(200, answer(timed))]);
      const take = await engine.narrate(request());
      expect(take.words.map((w) => w.word), timed).toEqual(TEXT.split(" "));
      expect(take.words[4].startMs, timed).toBe(timed.indexOf("Except") * 100);
      // With no cost header, the characters sent are counted, cues included.
      expect(take.provenance.characters).toBe([...CUED].length);
    }
  });

  it("refuses timings that cover other words, and never asks again for a take already charged", async () => {
    const { engine, calls } = engineWith([PLAN, json(200, answer("Something else entirely was said here, my friend."), { "character-cost": "61" })]);
    await expect(engine.narrate(request())).rejects.toMatchObject({ code: "alignment_mismatch", charactersCharged: 61 });
    expect(calls).toHaveLength(2);
  });

  it("times respelled words under their written form and turns a script's own brackets into round ones", async () => {
    const said = "Greg LAW-ree is (quietly) great.";
    const { engine, calls } = engineWith([PLAN, json(200, answer(said))]);
    const take = await engine.narrate(request({ text: "Greg Laurie is [quietly] great.", direction: { rate: 1, pronunciations: { Laurie: "LAW-ree" } } }));
    expect((calls[1].body!.inputs as Array<{ text: string }>)[0].text).toBe(said);
    expect(take.words.map((w) => w.word)).toEqual(["Greg", "Laurie", "is", "[quietly]", "great."]);
  });

  it("refuses a section longer than v4 narrates reliably before anything is asked or charged", async () => {
    const { engine, calls } = engineWith([PLAN]);
    await expect(engine.narrate(request({ text: "word ".repeat(DIALOGUE_MAX_CHARS / 5 + 1).trim() }))).rejects.toMatchObject({ failure: "user-correctable", code: "text_too_long", charactersCharged: 0 });
    expect(calls.filter((c) => c.url.includes("dialogue"))).toHaveLength(0);
  });

  it("asks once more without the neighbouring text when v4 refuses it uncharged, and says so; never otherwise", async () => {
    const refusal = json(422, { detail: [{ loc: ["body", "previous_text"], msg: "not supported", type: "value_error" }] });
    const first = engineWith([PLAN, refusal, json(200, answer(CUED))]);
    const take = await first.engine.narrate(request({ previousText: "Before." }));
    expect(first.calls[1].body).toHaveProperty("previous_text");
    expect(first.calls[2].body).not.toHaveProperty("previous_text");
    expect(first.calls[2].body!.model_id).toBe("eleven_v4");
    expect(take.provenance.notApplied).toEqual(["the text before and after"]);
    // The model being called unsupported may only mean the neighbouring text is; without it too, the model is what is said.
    const unsupported = json(400, { detail: { code: "unsupported_model" } });
    const helped = engineWith([PLAN, unsupported, json(200, answer(CUED))]);
    expect((await helped.engine.narrate(request({ nextText: "After." }))).provenance.notApplied).toEqual(["the text before and after"]);
    const truly = engineWith([PLAN, unsupported, unsupported]);
    await expect(truly.engine.narrate(request({ nextText: "After." }))).rejects.toMatchObject({ failure: "user-correctable", code: "unsupported_model" });
    expect(truly.calls).toHaveLength(3);
    // With no neighbouring text to leave out, a refusal is a refusal.
    const second = engineWith([PLAN, refusal]);
    await expect(second.engine.narrate(request())).rejects.toMatchObject({ code: "request_refused" });
    // A model or voice the account may not use is said, never exchanged for another.
    const third = engineWith([PLAN, json(403, { detail: { code: "model_access_denied" } })]);
    await expect(third.engine.narrate(request({ previousText: "Before." }))).rejects.toMatchObject({ failure: "user-correctable", code: "model_access_denied" });
    expect(third.calls).toHaveLength(2);
    // An answer that may have been charged is never asked for again.
    const fourth = engineWith([PLAN, () => new Response("gateway", { status: 504 })]);
    await expect(fourth.engine.narrate(request({ previousText: "Before." }))).rejects.toMatchObject({ code: "no_answer", possiblyCharged: true });
    expect(fourth.calls).toHaveLength(2);
  });
});

describe("tones and cues", () => {
  it("has one cue for every tone, all about the voice, and drops a tone that repeats the one before it", () => {
    for (const tone of NARRATION_TONES) expect(TONE_CUES[tone]).toMatch(/^\[[a-z]+(, [a-z ]+)+\]$/);
    expect(tonesOf({ rate: 1, tone: "warm" })).toEqual([{ atWordIndex: 0, tone: "warm" }]);
    expect(tonesOf({ rate: 1, tones: [{ atWordIndex: 0, tone: "dry" }, { atWordIndex: 3, tone: "dry" }, { atWordIndex: 5, tone: "warm" }] })).toEqual([{ atWordIndex: 0, tone: "dry" }, { atWordIndex: 5, tone: "warm" }]);
    expect(tonesOf({ rate: 1 })).toEqual([]);
  });

  it("puts each cue before its word and takes it out of the timings again", () => {
    const spoken = spokenText(TEXT);
    expect(cuedText(spoken, TONES)).toBe(CUED);
    const chars = [...CUED];
    const plain = timingsWithoutCues(spoken, TONES, { characters: chars, startsSeconds: chars.map((_, i) => i), endsSeconds: chars.map((_, i) => i + 1) });
    expect(plain.characters.join("")).toBe(TEXT);
    expect(plain.startsSeconds[0]).toBe(CUED.indexOf("Nobody"));
  });
});

describe("what a voice's model decides", () => {
  const voice = { voiceId: "voice-abc", engine: "elevenlabs" as const, model: "eleven_v4", lexiconId: null, defaultDirection: { rate: 1 } };

  it("keeps a voice without a model on Multilingual v2, and names v4's takes by v4's own adapter", () => {
    expect(voiceSnapshot({ engine: "elevenlabs", voiceId: "voice-abc" })).not.toHaveProperty("model");
    expect(DEFAULT_NARRATION_MODELS.elevenlabs).toBe("eleven_multilingual_v2");
    for (const model of ["eleven_multilingual_v2", "eleven_v3", null, undefined]) expect(narrationAdapterVersion("elevenlabs", model)).toBe(NARRATION_ENGINE_VERSIONS.elevenlabs);
    expect(narrationAdapterVersion("elevenlabs", "eleven_v4")).not.toBe(NARRATION_ENGINE_VERSIONS.elevenlabs);
    expect(narrationCapabilities("elevenlabs", "eleven_v4").tone).toBe(true);
    expect(narrationCapabilities("elevenlabs", null).tone).toBe(false);
  });

  it("buys again for a tone, energy, voice or model that changes what v4 is sent, and never for a rate it has no setting for", () => {
    const inputs = (over: Partial<typeof voice>, direction: Parameters<typeof narrateInputs>[2]) => JSON.stringify(narrateInputs("elevenlabs", { ...voice, ...over }, direction, TEXT));
    const base = inputs({}, { rate: 1 });
    expect(inputs({}, { rate: 1.2 })).toBe(base);
    expect(inputs({}, { rate: 1, energy: "neutral" })).toBe(base);
    for (const changed of [inputs({}, { rate: 1, tones: TONES }), inputs({}, { rate: 1, energy: "calm" }), inputs({ voiceId: "voice-xyz" }, { rate: 1 }), inputs({ model: "eleven_multilingual_v2" }, { rate: 1 })]) expect(changed).not.toBe(base);
    // Another model is never sent a tone, so one buys nothing there.
    expect(deliverySent("elevenlabs", { rate: 1, tones: TONES }, "eleven_multilingual_v2")).toEqual(deliverySent("elevenlabs", { rate: 1 }, "eleven_multilingual_v2"));
    expect(requestChanges("elevenlabs", "eleven_v4")).toBe("the scene's lines, its tone or energy, or the voice");
  });

  it("recognises the take a v4 voice was bought before #510, exactly as it was named then, and one with a tone under the words its cue had before #601", () => {
    expect(earlierNarrateInputs("elevenlabs", voice, { rate: 1.1, energy: "calm", pronunciations: { a: "b" } }, TEXT)).toMatchObject({ engineVersion: "1", model: "eleven_v4", voiceId: "voice-abc", direction: { speed: 1.1, stability: 0.7, pronunciations: { a: "b" } }, text: TEXT });
    const now = narrateInputs("elevenlabs", voice, { rate: 1, tones: TONES }, TEXT);
    expect(now).toMatchObject({ direction: { stability: 0.5, tones: TONES, cues: 2 } });
    expect(earlierNarrateInputs("elevenlabs", voice, { rate: 1, tones: TONES }, TEXT)).toEqual({ ...now, direction: { stability: 0.5, tones: TONES } });
    // A take without a tone is asked for as it was, so it is named as it was.
    expect(narrateInputs("elevenlabs", voice, { rate: 1 }, TEXT).direction).toEqual({ stability: 0.5 });
    expect(earlierNarrateInputs("elevenlabs", { ...voice, model: "eleven_multilingual_v2" }, { rate: 1 }, TEXT)).toBeNull();
    expect(earlierNarrateInputs("local", voice, { rate: 1 }, TEXT)).toBeNull();
  });

  it("reserves the cues' characters too, since they may be charged", () => {
    expect(expectedCharacters(TEXT, { rate: 1, tones: TONES }, "elevenlabs", "eleven_v4")).toBe([...CUED].length);
    expect(expectedCharacters(TEXT, { rate: 1, tones: TONES }, "elevenlabs", "eleven_multilingual_v2")).toBe([...TEXT].length);
  });
});
