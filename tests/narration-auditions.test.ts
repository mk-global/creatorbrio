/**
 * Voice auditions (#512) through the real route modules against isolated
 * storage, with a counted stand-in for the engines: what asks a provider for
 * speech (only a person's request that carries the cost they were shown, once
 * per sample) and what never does (loading, pricing, playing, a second press,
 * a restart).
 */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { restartApi } from "./helpers/api-contexts";
import { GET as audio } from "@/app/api/video/narration/auditions/[id]/audio/route";
import { GET as list, POST as post } from "@/app/api/video/narration/auditions/route";
import { GET as voices } from "@/app/api/video/narration/voices/route";
import { readSample } from "@/lib/video/narration/auditions";
import { writeWav } from "@/lib/video/narration/wav";
import { ElevenLabsEngine } from "@/lib/video/narration/elevenlabs";
import { NARRATION_CAPABILITIES } from "@/lib/video/narration/config";
import { NarrationError, type NarrationRequest, type NarrationTake } from "@/lib/video/narration/types";
import { auditionDeps } from "@/lib/video/production/api/audition-handlers";
import { DEFAULT_SAMPLE } from "@/lib/voice-auditions";

const ORIGIN = "http://127.0.0.1:3000";
const person = { host: "127.0.0.1:3000", "sec-fetch-site": "same-origin", "x-creatorbrio-request": "studio" };
const ask = (method: string, url: string, body?: unknown, headers: Record<string, string> = person) =>
  new Request(`${ORIGIN}${url}`, { method, headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json", origin: ORIGIN }) }, body: body === undefined ? undefined : JSON.stringify(body) });

const sample = (over: Record<string, unknown> = {}) => ({ engine: "elevenlabs", voiceId: "voice-a", model: "eleven_v4", text: "[dry] It is mostly labels.", ...over });

let workdir: string;
const cwd = process.cwd();
const original = { ...auditionDeps };
let asked: NarrationRequest[];
let answer: (request: NarrationRequest) => Promise<NarrationTake>;

const take = (request: NarrationRequest): NarrationTake => ({
  wav: Buffer.from(`RIFF-${request.voiceId}`),
  sampleRate: 24_000,
  durationMs: 1_900.4,
  words: [{ word: "It", startMs: 0, endMs: 100 }] as never,
  provenance: { engine: "elevenlabs", model: request.model ?? "", voiceId: request.voiceId, plan: "creator", requestId: "r", characters: 32, notApplied: [] },
});

beforeEach(async () => {
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-auditions-")));
  process.chdir(workdir);
  asked = [];
  answer = async (request) => take(request);
  auditionDeps.engine = (name) => ({ name, capabilities: NARRATION_CAPABILITIES[name], preflight: async () => ({ plan: null }), narrate: async (request: NarrationRequest) => (asked.push(request), answer(request)) }) as never;
});

afterEach(async () => {
  Object.assign(auditionDeps, original);
  vi.unstubAllEnvs();
  await restartApi();
  process.chdir(cwd);
  await rm(workdir, { recursive: true, force: true });
});

async function plan(body: Record<string, unknown>) {
  const res = await post(ask("POST", "/api/video/narration/auditions", body));
  return { status: res.status, body: await res.json() };
}

describe("a sample's words and tones (#512)", () => {
  it("reads the seven tones as marks by the word they start at, and leaves any other bracket as text", () => {
    expect(readSample("[curious] Here it is. [dry]  Mostly labels.")).toEqual({ text: "Here it is. Mostly labels.", tones: [{ atWordIndex: 0, tone: "curious" }, { atWordIndex: 3, tone: "dry" }] });
    expect(readSample("He said [sic] so.")).toEqual({ text: "He said [sic] so.", tones: [] });
    expect(readSample("[warm] [tense] Now. [dry]")).toEqual({ text: "Now.", tones: [{ atWordIndex: 0, tone: "tense" }] });
    // The original sample is about half a minute and changes tone where its story turns.
    const { text, tones } = readSample(DEFAULT_SAMPLE);
    expect(text.split(" ").length).toBeGreaterThanOrEqual(65);
    expect(text).not.toMatch(/[[\]]/);
    expect(tones.map((t) => t.tone)).toEqual(["curious", "dry", "curious", "reflective"]);
  });
});

describe("preparing and playing a sample (#512)", () => {
  it("prices without asking an engine, prepares once for the cost shown, and plays, lists and prices again for nothing, after a restart too", async () => {
    const first = await plan(sample());
    expect(first.status).toBe(200);
    expect(first.body.plan.prepared).toBeNull();
    // What is billed is what is sent, the tone's cue included.
    expect(first.body.plan.characters).toBeGreaterThan("It is mostly labels.".length);
    expect(asked).toHaveLength(0);

    const made = await plan(sample({ agreedCharacters: first.body.plan.characters }));
    expect(made.status).toBe(201);
    expect(made.body.audition).toMatchObject({ id: first.body.plan.id, voiceId: "voice-a", model: "eleven_v4", durationMs: 1900, characters: 32, timed: true });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ text: "It is mostly labels.", usage: "commercial", timings: "optional", direction: { tones: [{ atWordIndex: 0, tone: "dry" }] } });

    await restartApi();
    delete (globalThis as { __creatorbrioAuditions?: unknown }).__creatorbrioAuditions;
    const again = await plan(sample());
    expect(again.body.plan.prepared).toMatchObject({ id: made.body.audition.id });
    expect((await plan(sample({ agreedCharacters: first.body.plan.characters }))).status).toBe(201);
    expect((await (await list(ask("GET", "/api/video/narration/auditions"))).json()).auditions).toHaveLength(1);
    const params = { params: Promise.resolve({ id: made.body.audition.id as string }) };
    // An audio element sends no Studio header; its fetch metadata says what it is.
    const element = { host: "127.0.0.1:3000", "sec-fetch-site": "same-origin", "sec-fetch-dest": "audio" };
    const heard = await audio(ask("GET", `/api/video/narration/auditions/${made.body.audition.id}/audio`, undefined, element), params);
    expect([heard.status, heard.headers.get("content-type"), await heard.text()]).toEqual([200, "audio/wav", "RIFF-voice-a"]);
    const part = await audio(ask("GET", "/x", undefined, { ...element, range: "bytes=0-3" }), params);
    expect([part.status, await part.text()]).toEqual([206, "RIFF"]);
    expect(asked).toHaveLength(1);
  });

  it("asks once for a sample pressed twice, and for each different voice, model or delivery", async () => {
    const cost = (await plan(sample())).body.plan.characters;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    answer = async (request) => (await held, take(request));
    const both = [plan(sample({ agreedCharacters: cost })), plan(sample({ agreedCharacters: cost }))];
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    release();
    expect((await Promise.all(both)).map((r) => r.status)).toEqual([201, 201]);
    expect(asked).toHaveLength(1);
    const ids = new Set([(await plan(sample())).body.plan.id]);
    for (const over of [{ voiceId: "voice-b" }, { model: "eleven_multilingual_v2" }, { direction: { energy: "energetic" } }, { text: "[warm] It is mostly labels." }, { text: "It is mostly [dry] labels." }]) ids.add((await plan(sample(over))).body.plan.id);
    expect(ids.size).toBe(6);
    // Eleven v4 has no speaking rate, so a rate it is never sent is not another sample to buy.
    expect(ids.has((await plan(sample({ direction: { rate: 1.1 } }))).body.plan.id)).toBe(true);
  });

  it("asks for nothing when the cost is not the one shown", async () => {
    const res = await plan(sample({ agreedCharacters: 1 }));
    expect([res.status, res.body.error.code]).toEqual([409, "estimate_changed"]);
    expect(res.body.error.characters).toBe((await plan(sample())).body.plan.characters);
    expect(asked).toHaveLength(0);
  });

  it("says why a sample failed and what may have been charged, keeps nothing, and does not try again by itself", async () => {
    const cost = (await plan(sample())).body.plan.characters;
    answer = async () => {
      throw new NarrationError("user-correctable", "voice_not_found", "ElevenLabs does not know this voice");
    };
    const refused = await plan(sample({ agreedCharacters: cost }));
    expect([refused.status, refused.body.error]).toMatchObject([422, { code: "voice_not_found", message: "ElevenLabs does not know this voice", charactersCharged: 0, possiblyCharged: false }]);
    expect(asked).toHaveLength(1);
    expect((await plan(sample())).body.plan.prepared).toBeNull();
  });

  const unsettled = async (over: Record<string, unknown> = {}) => (await plan(sample(over))).body.plan.unsettled;
  const restart = async () => {
    await restartApi();
    delete (globalThis as { __creatorbrioAuditions?: unknown }).__creatorbrioAuditions;
  };

  it("never pays anew for a request that may have been charged until the person says so, after a restart too (#515)", async () => {
    const cost = (await plan(sample())).body.plan.characters;
    answer = async () => {
      throw new NarrationError("transient", "interrupted", "The connection broke; narration is retried later", 0, { possiblyCharged: true });
    };
    const lost = await plan(sample({ agreedCharacters: cost }));
    expect([lost.status, lost.body.error.possiblyCharged]).toEqual([502, true]);
    // A sample is never tried again by itself, so it does not say so.
    expect(lost.body.error.message).toBe("The connection broke. You can try again in a moment");
    await restart();
    expect(await unsettled()).toEqual({ at: expect.any(String), charged: null });
    const blind = await plan(sample({ agreedCharacters: cost }));
    expect([blind.status, blind.body.error.code]).toEqual([409, "audition_unsettled"]);
    expect(asked).toHaveLength(1);
    answer = async (request) => take(request);
    expect((await plan(sample({ agreedCharacters: cost, again: true }))).status).toBe(201);
    expect(asked).toHaveLength(2);
    expect(await unsettled()).toBeNull();
  });

  it("writes a paid request down before it is sent, so a server that stopped or a take that could not be kept is said (#515)", async () => {
    const cost = (await plan(sample())).body.plan.characters;
    let written: unknown = null;
    answer = async (request) => {
      written = JSON.parse(await readFile(path.join(workdir, "data", "narration-auditions.json"), "utf8")).unsettled;
      // The folder the audio goes in cannot be made: a file has its name.
      await writeFile(path.join(workdir, "data", "narration-auditions"), "");
      return take(request);
    };
    expect((await plan(sample({ agreedCharacters: cost }))).status).toBe(500);
    expect(written).toEqual([{ id: expect.any(String), at: expect.any(String), charged: null }]);
    expect(await unsettled()).toEqual({ at: expect.any(String), charged: 32 });
  });

  it("strikes out a refusal that charged nothing, and says what a failed one charged (#515)", async () => {
    const cost = (await plan(sample())).body.plan.characters;
    answer = async () => {
      throw new NarrationError("user-correctable", "voice_not_found", "no such voice");
    };
    await plan(sample({ agreedCharacters: cost }));
    expect(await unsettled()).toBeNull();
    answer = async () => {
      throw new NarrationError("permanent", "unexpected_answer", "no audio").charged(20);
    };
    await plan(sample({ agreedCharacters: cost }));
    expect(await unsettled()).toEqual({ at: expect.any(String), charged: 20 });
    expect(asked).toHaveLength(2);
  });

  it("is the same sample whatever pronunciations of words it does not say are added (#515)", async () => {
    const id = async (pronunciations: Record<string, string>) => (await plan(sample({ direction: { pronunciations } }))).body.plan.id;
    const plain = (await plan(sample())).body.plan.id;
    expect(await id({ Theo: "THEE-oh" })).toBe(plain);
    expect(await id({ labels: "LAY-bulls", Theo: "THEE-oh" })).not.toBe(plain);
  });

  it("costs nothing with the local engine", async () => {
    expect((await plan(sample({ engine: "local", voiceId: "af_heart", model: undefined }))).body.plan.characters).toBe(0);
  });

  it("refuses an agent, another site, a malformed sample and an unknown audio id, asking no engine", async () => {
    const agent = await post(ask("POST", "/api/video/narration/auditions", sample({ agreedCharacters: 10 }), { host: "127.0.0.1:3000", authorization: "Bearer nope" }));
    expect(agent.status).toBe(401);
    const bare = await post(ask("POST", "/api/video/narration/auditions", sample({ agreedCharacters: 10 }), { host: "127.0.0.1:3000" }));
    expect(bare.status).toBe(401);
    for (const bad of [{ engine: "cloud" }, { voiceId: "../x" }, { model: "a b" }, { text: " " }, { text: "[dry]" }, { text: "a".repeat(701) }, { direction: { rate: 9 } }, { direction: { pausesMs: [] } }, { agreedCharacters: -1 }, { agreedCharacters: 5, again: "yes" }, { extra: 1 }]) expect((await plan(sample(bad))).status, JSON.stringify(bad)).toBe(400);
    for (const id of ["../../brands", "0".repeat(32)]) expect((await audio(ask("GET", "/x"), { params: Promise.resolve({ id }) })).status).toBe(404);
    expect(asked).toHaveLength(0);
  });
});

describe("the provider's side of an audition (#512)", () => {
  const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { headers });

  it("lists the account's voices with one free request, dropping what is not a voice", async () => {
    const calls: string[] = [];
    const engine = new ElevenLabsEngine({ key: "test-key", fetch: (async (url: string) => (calls.push(url), json({ voices: [{ voice_id: "v1", name: "June\n Hale", labels: { accent: "british", age: "young" }, description: "Warm" }, { voice_id: "../bad", name: "x" }, null] }))) as typeof fetch });
    expect(await engine.voices()).toEqual([{ id: "v1", name: "June Hale", about: "british, young, Warm" }]);
    expect(calls).toEqual(["https://api.elevenlabs.io/v2/voices?page_size=100&sort=name&sort_direction=asc"]);
  });

  it("lists nothing it is not set up for, and says why when the provider refuses", async () => {
    vi.stubEnv("ELEVENLABS_API_KEY", "");
    vi.stubEnv("CREATORBRIO_LOCAL_NARRATION_URL", "");
    const read = async () => (await voices(ask("GET", "/api/video/narration/voices"))).json();
    expect(await read()).toEqual({ local: null, elevenlabs: null, elevenlabsProblem: null });
    vi.stubEnv("ELEVENLABS_API_KEY", "test-key");
    auditionDeps.voices = async () => {
      throw new NarrationError("configuration", "key_refused", "ElevenLabs refused the key");
    };
    const answered = JSON.stringify(await read());
    expect(answered).toContain("ElevenLabs refused the key");
    expect(answered).not.toContain("test-key");
  });

  it("keeps a sample whose timings cannot be read, since it was paid for, while a video's narration still refuses it", async () => {
    const wav = writeWav(new Int16Array(24_000), 24_000);
    const engine = () =>
      new ElevenLabsEngine({
        key: "test-key",
        fetch: (async (url: string) => (url.includes("subscription") ? json({ tier: "creator", status: "active" }) : json({ audio_base64: wav.toString("base64"), alignment: null }, { "character-cost": "20" }))) as typeof fetch,
      });
    const request: NarrationRequest = { text: "It is labels.", voiceId: "v", model: "eleven_v4", direction: { rate: 1 }, usage: "commercial", previousText: null, nextText: null };
    await expect(engine().narrate(request)).rejects.toMatchObject({ code: "no_timings", charactersCharged: 20 });
    expect(await engine().narrate({ ...request, timings: "optional" })).toMatchObject({ words: [], provenance: { characters: 20 } });
  });
});
