/**
 * Public videos as references (#530): what an address names, what YouTube's
 * answer means, and how Gemini is asked, refused and waited for. No request
 * leaves this computer.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { geminiWatcher, TRIES, watchConfigured, type Answer, type Watch } from "@/lib/video/motion/gemini";
import { copiedFrom, LOOK_PROMPT, lookThroughWeb, readTechnique, STUDY_PROMPT, studyWebTechnique } from "@/lib/video/motion/technique";
import { publicVideo, standIn, youtubeVideo, type WebVideo } from "@/lib/video/motion/youtube";
import { addressOf } from "@/lib/video/motion/youtube-address";
import { refused, streamed, WEB_TECHNIQUE } from "./helpers/watch-stand-in";

const ID = "abcDEF_12-3";
const KEY = "stand-in-key-000000";
const env = { GEMINI_API_KEY: KEY };
const watch = (more: Partial<Watch> = {}): Watch => ({ system: "s", schema: {}, input: "look", videoId: ID, stretch: { startUs: 62e6, endUs: 67_500_000 }, perSecond: 24, detail: "high", signal: new AbortController().signal, ...more });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("an address", () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}`, null],
    [`youtube.com/watch?v=${ID}&t=62s`, 62e6],
    [`https://youtu.be/${ID}?t=1m2s`, 62e6],
    [` https://m.youtube.com/watch?app=desktop&v=${ID}&t=62 `, 62e6],
    [`https://www.youtube.com/shorts/${ID}`, null],
    [`https://www.youtube.com/embed/${ID}?start=5`, 5e6],
    [`https://www.youtube.com/live/${ID}?t=1h0m1s`, 3601e6],
  ])("%s names a video", (address, atUs) => expect(youtubeVideo(address)).toEqual({ videoId: ID, atUs }));

  it.each(["", "hello", "https://example.com/watch?v=" + ID, `https://youtube.com.example.com/watch?v=${ID}`, `https://user@www.youtube.com/watch?v=${ID}`, `https://www.youtube.com:8443/watch?v=${ID}`, "https://www.youtube.com/watch?v=short", "https://www.youtube.com/@channel", "https://www.youtube.com/playlist?list=PL123", `file:///etc/${ID}`, `https://www.youtube.com/watch?v=${ID}/../x`])("%s names none", (address) => expect(youtubeVideo(address)).toBeNull());

  it("is written one way, with its moment", () => {
    expect(addressOf(ID)).toBe(`https://www.youtube.com/watch?v=${ID}`);
    expect(addressOf(ID, 62_900_000)).toBe(`https://www.youtube.com/watch?v=${ID}&t=62s`);
  });
});

describe("what YouTube says of it", () => {
  const answering = (status: number, body: unknown = {}) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("gives its title, channel and shape, from one fixed address and without following any other", async () => {
    const ask = answering(200, { title: "How\u200b maps\nmove", author_name: "A Channel", width: 200, height: 113, html: "<iframe>" });
    expect(await publicVideo(ID, undefined, ask)).toEqual({ videoId: ID, title: "How maps move", channel: "A Channel", width: 200, height: 113, durationUs: null });
    const [address, init] = vi.mocked(ask).mock.calls[0];
    expect(address).toBe(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(addressOf(ID))}`);
    expect(init).toMatchObject({ redirect: "error" });
  });

  it.each([
    [401, "video_not_public"],
    [403, "video_not_public"],
    [404, "video_not_found"],
    [400, "video_not_found"],
    [429, "youtube_unreachable"],
    [500, "youtube_unreachable"],
  ])("a %s is %s, asked once and tried no other way", async (status, code) => {
    const ask = answering(status);
    await expect(publicVideo(ID, undefined, ask)).rejects.toMatchObject({ code });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("without a title or an answer it is not known", async () => {
    await expect(publicVideo(ID, undefined, answering(200, {}))).rejects.toMatchObject({ code: "youtube_unreachable" });
    await expect(publicVideo(ID, undefined, (async () => Promise.reject(new Error("offline"))) as typeof fetch)).rejects.toMatchObject({ code: "youtube_unreachable" });
  });
});

describe("asking Gemini to watch", () => {
  /** Answers one after the other, the last one again and again. */
  const asking = (answers: (Answer | Error)[]) => {
    const sent: { path: string; key: string; body: Record<string, never> }[] = [];
    const waits: number[] = [];
    const watcher = geminiWatcher({
      env,
      pause: async (ms) => void waits.push(ms),
      send: async (path, key, body) => {
        sent.push({ path, key, body: JSON.parse(body) });
        const answer = answers[Math.min(sent.length, answers.length) - 1];
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    return { watcher, sent, waits };
  };

  it("sends the public address, the seconds, our words, and nothing else; the key only in its header", async () => {
    const { watcher, sent } = asking([streamed({ ok: true })]);
    expect(await watcher(watch())).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].key).toBe(KEY);
    expect(sent[0].path).not.toContain(KEY);
    expect(sent[0].body).toEqual({
      systemInstruction: { parts: [{ text: "s" }] },
      contents: [{ role: "user", parts: [{ fileData: { mimeType: "video/*", fileUri: addressOf(ID) }, mediaProcessing: "STATIC", videoMetadata: { startOffset: "62.000s", endOffset: "67.500s", fps: 24, contentLayers: ["FRAMES"] } }, { text: "look" }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: {}, mediaResolution: "MEDIA_RESOLUTION_HIGH", thinkingConfig: { thinkingLevel: "MEDIUM" } },
    });
  });

  it("waits longer each time it is overloaded, says so, counts every request, and takes the answer that comes", async () => {
    const { watcher, waits } = asking([refused(503), new Error("socket hang up"), { status: 200, body: "data: {\"candidates\":[" }, streamed({ ok: 1 })]);
    const count = vi.fn();
    const waiting = vi.fn();
    expect(await watcher(watch({ sent: count, waiting }))).toEqual({ ok: 1 });
    expect(count).toHaveBeenCalledTimes(4);
    expect(waits).toEqual([30_000, 120_000, 300_000]);
    expect(waiting.mock.calls.flat()).toEqual([true, false, true, false, true, false]);
  });

  it("gives up after its tries and never asks without end", async () => {
    const { watcher, sent } = asking([refused(503)]);
    await expect(watcher(watch())).rejects.toMatchObject({ code: "watch_busy" });
    expect(sent).toHaveLength(TRIES);
  });

  it("waits as long as it is told to, when that is longer", async () => {
    const { watcher, waits } = asking([refused(429, { details: [{ retryDelay: "57s" }] }), streamed({})]);
    await watcher(watch());
    expect(waits).toEqual([57_000]);
  });

  it.each<[string, Answer, string]>([
    ["a video it may not open", refused(403, { message: "The caller does not have permission" }), "video_refused"],
    ["a key it does not know", refused(400, { message: "API key not valid.", details: [{ reason: "API_KEY_INVALID" }] }), "watch_key_refused"],
    ["a key that may not be used", refused(403, { details: [{ reason: "SERVICE_DISABLED" }] }), "watch_key_refused"],
    ["the day's allowance", refused(429, { details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }] }), "watch_allowance"],
    ["a video that is too long", refused(400, { message: "The input token count exceeds the maximum number of tokens allowed" }), "video_too_long"],
    ["another refusal", refused(400), "watch_failed"],
    ["a blocked video", { status: 200, body: 'data: {"promptFeedback":{"blockReason":"SAFETY"}}\n' }, "video_refused"],
    ["an answer that is no answer", streamed("not json"), "watch_failed"],
    ["an answer that ran out", streamed({ a: 1 }, "MAX_TOKENS"), "watch_failed"],
  ])("%s is told at once and not asked again", async (_, answer, code) => {
    const { watcher, sent } = asking([answer]);
    await expect(watcher(watch())).rejects.toMatchObject({ code });
    expect(sent).toHaveLength(1);
  });

  it("without a key asks nothing, and one that is no key is none", async () => {
    const send = vi.fn();
    for (const GEMINI_API_KEY of [undefined, "", "   ", "with\nnewline-in-it"]) {
      expect(watchConfigured({ GEMINI_API_KEY })).toBe(false);
      await expect(geminiWatcher({ env: { GEMINI_API_KEY }, send })(watch())).rejects.toMatchObject({ code: "watch_not_set_up" });
    }
    expect(send).not.toHaveBeenCalled();
    expect(watchConfigured(env)).toBe(true);
  });

  it("stops while it waits, and asks no more", async () => {
    const stop = new AbortController();
    const send = vi.fn(async () => refused(503));
    const watching = geminiWatcher({ env, send })(watch({ signal: stop.signal, waiting: () => setTimeout(() => stop.abort(), 5) }));
    await expect(watching).rejects.toMatchObject({ code: "cancelled" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("never logs the key, the address or what was asked", async () => {
    const logged = [vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")].map((s) => s.mockImplementation(() => undefined));
    await asking([refused(503, { message: `key ${KEY} for ${ID}` }), streamed({})]).watcher(watch());
    await asking([refused(403)]).watcher(watch()).catch(() => undefined);
    const text = JSON.stringify(logged.flatMap((s) => s.mock.calls));
    for (const secret of [KEY, ID, "look"]) expect(text).not.toContain(secret);
  });

  it("reads a streamed answer over a real connection to a stand-in on this computer", async () => {
    let seen: http.IncomingHttpHeaders = {};
    const server = http.createServer((req, res) => {
      seen = req.headers;
      req.resume().on("end", () => {
        const { body } = streamed({ said: "\u00e9\u4e2d" });
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(body.slice(0, 40));
        setTimeout(() => res.end(body.slice(40)), 20);
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      vi.stubEnv("CREATORBRIO_WATCH_STANDIN", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      expect(await geminiWatcher({ env })(watch())).toEqual({ said: "\u00e9\u4e2d" });
      expect(seen["x-goog-api-key"]).toBe(KEY);
    } finally {
      server.close();
    }
  });

  it("takes only an address on this computer for a stand-in", () => {
    for (const at of ["https://example.com", "http://127.0.0.1.example.com:80", "http://127.0.0.1:80/x", "http://localhost:80", ""]) expect(standIn({ CREATORBRIO_WATCH_STANDIN: at })).toBeNull();
    expect(standIn({ CREATORBRIO_WATCH_STANDIN: "http://127.0.0.1:4000" })).toBe("http://127.0.0.1:4000");
  });
});

describe("what is read from a video on the web", () => {
  const video: WebVideo = { videoId: ID, title: "t", channel: "c", width: 16, height: 9, durationUs: null };
  const watching = { signal: new AbortController().signal };
  const range = { startUs: 62e6, endUs: 67e6 };

  it("is asked for as a video, with what descriptions were found to miss, and without sheets", async () => {
    const asked: Watch[] = [];
    const study = await studyWebTechnique(video, range, { ask: "the ring", seen: "rings" }, async (w) => (asked.push(w), { verdict: "graphic", why: "w", technique: WEB_TECHNIQUE }), watching);
    expect(study).toMatchObject({ ok: true, technique: { name: "Ring of labels" } });
    expect(asked[0]).toMatchObject({ videoId: ID, stretch: range, perSecond: 24, detail: "high" });
    expect(asked[0].system).not.toMatch(/sheet|printed|\$\{/i);
    for (const missed of ["how many", "slowly", "draws back", "covered"]) expect(asked[0].system).toContain(missed);
    expect(JSON.stringify(asked[0].schema)).not.toContain("sheets");
    expect(asked[0].input).toContain("the ring");
  });

  it("keeps the instructions for a video on this computer as they were", () => {
    expect(STUDY_PROMPT).toContain("Each sheet has a code");
    expect(STUDY_PROMPT).not.toContain("Look a second time");
    expect(LOOK_PROMPT).toContain("one picture every few seconds");
  });

  it("is brought to the stretch's own clock when the times are the whole video's", async () => {
    const moved = { ...WEB_TECHNIQUE, first: 62.5, last: 65.5, steps: WEB_TECHNIQUE.steps.map((s) => ({ ...s, at: s.at + 62 })) };
    const read = async (technique: unknown) => studyWebTechnique(video, range, { ask: "" }, async () => ({ verdict: "graphic", why: "w", technique }), watching);
    expect(await read(moved)).toEqual(await read(WEB_TECHNIQUE));
  });

  it("is brought to it early in a video too, and a slip past the end is left where it is", async () => {
    const stepsAt = async (from: number, first: number, last: number, ats: number[]) => {
      const study = await studyWebTechnique(video, { startUs: from * 1e6, endUs: (from + 8) * 1e6 }, { ask: "" }, async () => ({ verdict: "graphic", why: "w", technique: { ...WEB_TECHNIQUE, first, last, steps: ats.map((at) => ({ at, what: "It moves." })) } }), watching);
      return study.ok ? [study.technique.fromUs, study.technique.toUs, ...study.technique.steps.map((s) => parseFloat(s))] : null;
    };
    expect(await stepsAt(5, 6, 12, [6, 7, 8, 11])).toEqual([1e6, 7e6, 0, 1, 2, 5]);
    expect(await stepsAt(1, 0.5, 8.3, [0.5, 2, 8.3])).toEqual([0.5e6, 8e6, 0, 1.5, 7.5]);
  });

  it("an unfinished description is a failure, not a guess", async () => {
    // Whose video it is stays out of the description, also when the answer names the channel without listing it.
    const named = await studyWebTechnique({ ...video, channel: "Quillo" }, range, { ask: "" }, async () => ({ verdict: "graphic", why: "w", technique: { ...WEB_TECHNIQUE, summary: "Labels rise round a ring, as Quillo likes them." } }), watching);
    expect(named).toMatchObject({ ok: true, technique: { summary: "Labels rise round a ring, as \u2026 likes them." }, leftOut: { marks: ["Maya Lindqvist", "Quillo"] } });
    await expect(studyWebTechnique(video, range, { ask: "" }, async () => ({ verdict: "graphic", why: "w", technique: {} }), watching)).rejects.toMatchObject({ code: "watch_failed" });
  });

  it("looks through the whole video, and takes its length from what was seen when that says more", async () => {
    const found = [{ first: 10, last: 14, kind: "map", why: "draws a route", worth: 5 }, { first: 200, last: 204, kind: "chart", why: "bars", worth: 3 }];
    const look = await lookThroughWeb(video, { count: 5, ask: "" }, async (w) => (expect(w).toMatchObject({ perSecond: 1, detail: "medium" }), expect(w.stretch).toBeUndefined(), { found, length: 100 }), watching);
    expect(look.seen).toHaveLength(2);
    expect(look.durationUs).toBe(204e6);
    await expect(lookThroughWeb(video, { count: 5, ask: "" }, async () => ({}), watching)).rejects.toMatchObject({ code: "watch_failed" });
  });
});

describe("keeping what belongs to a video out of a description", () => {
  const read = (summary: string, leftOut: { words: string[]; marks: string[] }) => readTechnique({ ...WEB_TECHNIQUE, summary, leftOut }, 5)!.technique.summary;

  it("takes out a phrase of three words though only one of them says something", () => {
    expect(read("The words So it begins rise slowly.", { words: ["So it begins"], marks: [] })).not.toMatch(/so it begins/i);
  });

  it("keeps plain directions, though the video shows them as a phrase", () => {
    const words = ["from the left", "in the middle", "at the end"];
    expect(read("It slides in from the left and stops in the middle, at the end.", { words, marks: [] })).toBe("It slides in from the left and stops in the middle, at the end.");
  });

  it("lets an ordinary word be used that is also a channel's name, but not as a name, nor before a viewer", () => {
    const held = (mark: string, library: string[], shown: string[] = []) => copiedFrom({ words: [], marks: [mark] }, [...library, ...shown], "", shown);
    expect(held("LANTERN", ["Shows one lantern beside a picture.", "Lantern"])).toEqual([]);
    expect(held("ORCHARD", ["Explain a walk in an orchard."])).toEqual([]);
    expect(held("Quillo", ["Labels as Quillo does."])).toEqual(["quillo"]);
    expect(held("Quillo", ["QUILLO labels"])).toEqual(["quillo"]);
    expect(held("Quillo", [], ["quillo"])).toEqual(["quillo"]);
  });

  it("reads no more of an answer that never ends than it can use", () => {
    const beyond = Array.from({ length: 1_000 }, () => ({
      at: 1,
      get what(): string {
        throw new Error("read past the limit");
      },
    }));
    const steps = [{ at: 0, what: " " }, ...Array.from({ length: 31 }, (_, i) => ({ at: 0, what: `Part ${i + 1} rises.` })), ...beyond];
    const technique = readTechnique({ ...WEB_TECHNIQUE, steps, leftOut: { words: [], marks: [] } }, 5)!.technique;
    expect(technique.steps).toHaveLength(16);
    expect(technique.steps[0]).toBe("0.0 s: Part 1 rises.");
  });

  it("keeps a measure that shares its figure with a name", () => {
    const said = read("The list Top 10 rises 10 pixels in 0.10 seconds and grows by 10%.", { words: [], marks: ["Top 10"] });
    expect(said).toContain("10 pixels");
    expect(said).toContain("0.10 seconds");
    expect(said).toContain("10%");
    expect(said).not.toContain("Top 10");
  });
});
