/**
 * Claude's tools on a real file (#622): it reads and looks at film, writes and
 * rewrites the video as it likes, renders it, watches the file, is told what is
 * wrong and puts that right. The film is flat colours and a tone, the voice a
 * tone too, and every decision is a test's: nothing here is a creative work.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createRenderPipeline } from "@/lib/video/render/pipeline";
import type { Clip } from "@/types/production";
import { directorWorkspace, PAID_VOICE, type DirectorWorkspace } from "./helpers/director-fixtures";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";

let ws: DirectorWorkspace;
let asked: string[];
beforeEach(async () => {
  if (FFMPEG_MISSING) return;
  asked = [];
  ws = await directorWorkspace({
    real: true,
    pipeline: (media, storeRoot) => createRenderPipeline({ media, storeRoot }),
    caller: async (call) => {
      asked.push(call.input);
      return { findings: [], works: "The opening." };
    },
  });
});
afterEach(async () => ws?.dispose());

const clips = async () => (await ws.doc()).timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => ({ ...c, track: t.id })));
const idOf = (text: string, about: string) => new RegExp(`\\[(\\w+)\\] MUST ${about}`).exec(text)?.[1];

describe.skipIf(FFMPEG_MISSING)("Claude's tools on a real film", () => {
  it("makes a video its own way, watches the file and mends what it finds", { timeout: 240_000 }, async () => {
    await ws.create();
    await ws.begin();
    const { call, answer } = ws.tools();
    const film = ws.film.slice(0, 8);

    expect(await call("list_films")).toContain(film);
    expect(await call("read_film", { film })).toContain("Open the door, Theo.");
    const sheet = await answer("look_at_film", { film, from: 0, to: 24, pictures: 6 });
    expect(Array.isArray(sheet.content) && sheet.content.some((b) => b.type === "image")).toBe(true);

    const first = await call("write_part", {
      part: {
        id: "open",
        title: "The silence",
        beats: [
          { say: "For twenty-one days nobody answered.", pictures: [{ film, from: 0, sound: "silent" }, { film, from: 9, on_words: "nobody answered", sound: "silent" }], pause_after: 0.4 },
          { black: true, seconds: 1 },
          { film, from: 12.4, to: 13.9, quote: "Open the door, Theo." },
        ],
      },
    });
    expect(first).toContain("beat 3");
    // The second picture comes in on its words.
    expect((await clips()).find((c) => c.id === "open-p2")!.start).toBeGreaterThan(10);

    expect(await call("render", {})).toContain("Rendered");
    const watched = await answer("watch", {});
    expect(Array.isArray(watched.content) && watched.content.some((b) => b.type === "image")).toBe(true);
    const found = await call("check");
    expect(found).toContain("Nothing to see");
    expect(await call("finish", { summary: "A short one." })).toContain("NOT FINISHED");

    // It decides what to do about it: takes the black out, turns the order round and lets somebody read the facts.
    await call("revise_part", { part: "open", set: [{ beat: 2, to: null }] });
    await call("write_part", { part: { id: "cold", title: "First words", beats: [{ film, from: 20.3, to: 21.8, quote: "Then we don’t close it." }] }, after: "start" });
    expect((await ws.doc()).storyboard?.scenes.map((s) => s.id)).toEqual(["cold", "open"]);
    await call("ask_critic", { about: "facts" });
    expect(asked).toHaveLength(1);
    await call("render", {});
    const again = await call("check");
    expect(again).not.toContain("Nothing to see");
    expect(again).not.toContain("MUST");
    expect(await call("finish", { summary: "A short one." })).toMatch(/^Finished/);
    const record = (await ws.files.read("dir-video"))!;
    expect(record.finished?.revision).toBe((await ws.doc()).revision);
    // The same video is not rendered again.
    const jobs = (await ws.options.renders.list("dir-video")).length;
    await call("finish", { summary: "A short one." });
    expect((await ws.options.renders.list("dir-video")).length).toBe(jobs);
  });

  it("drafts for nothing, buys the voice once and only within what the person allows", { timeout: 120_000 }, async () => {
    await ws.create({ voice: PAID_VOICE });
    await ws.begin({}, { narrationCharacters: 60 });
    const { call } = ws.tools();
    const part = (say: string) => ({ part: { id: "open", title: "Open", beats: [{ say, pictures: [{ film: ws.film.slice(0, 8), from: 0, sound: "silent" }] }] } });
    await call("write_part", part("The signal came back at dawn."));
    expect(ws.engine.requests.map((r) => r.voiceId)).toEqual(["draft-voice"]);
    expect(await call("check")).toContain("Still in the draft voice");

    await call("record_final_voice", {});
    expect(ws.engine.requests.map((r) => r.voiceId)).toEqual(["draft-voice", "voice-paid"]);
    expect(await call("check")).not.toContain("Still in the draft voice");
    const paid = (await ws.files.read("dir-video"))!.narration;
    expect(paid.used).toBe("The signal came back at dawn.".length);

    // Other words and back again: what was bought is used again.
    await call("write_part", part("Somebody had answered."));
    await call("write_part", part("The signal came back at dawn."));
    await call("record_final_voice", {});
    expect(ws.engine.requests.filter((r) => r.voiceId === "voice-paid")).toHaveLength(1);

    await call("write_part", part("This is a much longer line than what is left of the person's allowance for paid words."));
    expect(await call("record_final_voice", {})).toContain("allows 31 more");
    expect(ws.engine.requests.filter((r) => r.voiceId === "voice-paid")).toHaveLength(1);
  });

  it("answers a requirement it cannot meet with a reason, and not with silence", { timeout: 120_000 }, async () => {
    await ws.create();
    await ws.begin({ rules: [{ id: "r1", text: "Mostly my narrator", strength: "must", measure: { what: "narration", min: 85 } }] });
    const { call } = ws.tools();
    const film = ws.film.slice(0, 8);
    await call("write_part", { part: { id: "open", title: "Open", beats: [{ film, from: 0, to: 6 }, { say: "Nobody knew.", pictures: [{ film, from: 8, sound: "silent" }] }] } });
    const found = await call("check");
    const rule = idOf(found, "The creator's rule");
    expect(rule).toBeDefined();
    expect(await call("accept_finding", { id: rule, reason: "The opening scene is worth more than the share." })).not.toContain("Nothing");
    expect(await call("check")).toContain("The opening scene is worth more");
  });
});
