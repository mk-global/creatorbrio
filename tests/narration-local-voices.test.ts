import { afterEach, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// The local speech server's voice list (#502): a stand-in server on 127.0.0.1 (port 0); no network beyond loopback.
import { forgetLocalVoices, localVoiceList } from "@/lib/video/narration/config";
import { LOCAL_VOICES_ANSWER_BYTES, LOCAL_VOICES_MAX, listLocalVoices, voicesUrl } from "@/lib/video/narration/local";

let server: Server | null = null;
const seen: Array<{ method: string; url: string }> = [];

async function serve(answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  server = createServer((req, res) => {
    seen.push({ method: req.method ?? "", url: req.url ?? "" });
    answer(req, res);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

afterEach(async () => {
  seen.length = 0;
  forgetLocalVoices();
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
});

describe("the local speech server's voices (#502)", () => {
  it("reads them with a GET of /v1/audio/voices, in the server's order, keeping only voice names, once each", async () => {
    const url = await serve(json({ voices: ["af_heart", "bm_george", "af_heart", "../etc", "", 7, "a".repeat(65), "bm_fable"] }));
    expect(await listLocalVoices({ url })).toEqual(["af_heart", "bm_george", "bm_fable"]);
    expect(seen).toEqual([{ method: "GET", url: "/v1/audio/voices" }]);
    // An address that already ends in /v1, as OpenAI clients write it, is not given a second.
    expect(voicesUrl(new URL(`${url}/v1`)).pathname).toBe("/v1/audio/voices");
  });

  it("reads a bare list, and keeps at most the bounded number", async () => {
    const url = await serve(json(Array.from({ length: LOCAL_VOICES_MAX + 20 }, (_, i) => `v${i}`)));
    const voices = await listLocalVoices({ url });
    expect(voices).toHaveLength(LOCAL_VOICES_MAX);
    expect(voices![0]).toBe("v0");
  });

  it("is null, never an error, when the server offers no usable list", async () => {
    for (const answer of [json({ voices: [] }), json({ other: 1 }), json("not json"), json({ voices: ["af_heart"] }, 404), json({ voices: ["af_heart"] }, 302, { location: "http://example.com/" }), json({ voices: ["af_heart"] }, 200, { "content-encoding": "gzip" })]) {
      const url = await serve(answer);
      expect(await listLocalVoices({ url })).toBeNull();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it("is null for an answer larger than it reads, a server that does not answer in time, and one that is not running", async () => {
    let url = await serve(json({ voices: ["v".repeat(10)], pad: "x".repeat(LOCAL_VOICES_ANSWER_BYTES) }));
    expect(await listLocalVoices({ url })).toBeNull();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
    const hung: ServerResponse[] = [];
    url = await serve((_req, res) => void hung.push(res));
    const started = Date.now();
    expect(await listLocalVoices({ url, timeoutMs: 200 })).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
    for (const res of hung) res.destroy();
    server!.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
    expect(await listLocalVoices({ url })).toBeNull();
  });

  it("never reaches an address off this computer, or one written with credentials", async () => {
    let asked = false;
    const request = (() => {
      asked = true;
      throw new Error("must not be called");
    }) as never;
    for (const url of ["http://10.0.0.1:8880", "http://example.com:8880", "http://user:pw@127.0.0.1:8880", "https://127.0.0.1:8880", ""]) {
      expect(await listLocalVoices({ url, request })).toBeNull();
    }
    expect(asked).toBe(false);
    // localhost must resolve only to loopback addresses.
    expect(await listLocalVoices({ url: "http://localhost:8880", request, lookup: async () => ["127.0.0.1", "10.0.0.2"] })).toBeNull();
    expect(asked).toBe(false);
  });

  it("is listed for the status only when the local engine is set up, and read again only after a minute, or ten seconds after none", async () => {
    let calls = 0;
    const list = async () => (calls++, calls === 1 ? null : ["af_heart"]);
    const env = { CREATORBRIO_LOCAL_NARRATION_URL: "http://127.0.0.1:8880" };
    const set = { elevenlabs: { configured: false }, local: { configured: true } };
    let now = 1_000_000;
    const at = { now: () => now, list };
    expect(await localVoiceList(env, { ...set, local: { configured: false } }, at)).toBeNull();
    expect(calls).toBe(0);
    expect(await localVoiceList(env, set, at)).toBeNull();
    now += 9_000;
    expect(await localVoiceList(env, set, at)).toBeNull();
    expect(calls).toBe(1);
    now += 2_000;
    expect(await localVoiceList(env, set, at)).toEqual(["af_heart"]);
    now += 59_000;
    expect(await localVoiceList(env, set, at)).toEqual(["af_heart"]);
    expect(calls).toBe(2);
    // Another address is read at once.
    expect(await localVoiceList({ CREATORBRIO_LOCAL_NARRATION_URL: "http://127.0.0.1:9999" }, set, at)).toEqual(["af_heart"]);
    expect(calls).toBe(3);
  });
});
