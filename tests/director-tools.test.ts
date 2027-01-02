/**
 * Claude's tools on a real file (#622): it reads and looks at film, writes and
 * rewrites the video as it likes, renders it, watches the file, is told what is
 * wrong and puts that right. The film is flat colours and a tone, the voice a
 * tone too, and every decision is a test's: nothing here is a creative work.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createFilmHearing } from "@/lib/video/media/film-listener";
import { createRenderPipeline } from "@/lib/video/render/pipeline";
import type { Clip } from "@/types/production";
import { directorWorkspace, PAID_VOICE, type DirectorWorkspace } from "./helpers/director-fixtures";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { chromiumPath } from "./helpers/native-pdf";

/** What is drawn over the film is drawn by Chromium, so a test that renders needs it too. */
const NO_RENDER = FFMPEG_MISSING ?? (chromiumPath() ? null : "Chromium is not installed for Puppeteer");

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
  it.skipIf(NO_RENDER)("makes a video its own way, watches the file and mends what it finds", { timeout: 240_000 }, async () => {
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
    // What was changed since it was watched has to be seen as it is now.
    expect(await call("finish", { summary: "A short one." })).toMatch(/not watched this as it is now: "cold".*"open"/);
    await call("watch", {});
    expect(await call("finish", { summary: "A short one." })).toMatch(/^Finished/);
    const record = (await ws.files.read("dir-video"))!;
    expect(record.finished?.revision).toBe((await ws.doc()).revision);
    const kept = await ws.store.load("dir-video");
    expect(kept.status === "ok" && Object.entries(kept.state.history.labels).map(([name, l]) => [name.startsWith("auto-finished-"), l.revision])).toEqual([[true, record.finished?.revision]]);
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

  it("keeps its finer work when the voice is recorded, and knows which line nobody says", { timeout: 120_000 }, async () => {
    await ws.create({ voice: PAID_VOICE });
    await ws.begin();
    const { call } = ws.tools();
    const film = ws.film.slice(0, 8);
    await call("write_part", {
      part: { id: "open", title: "Open", beats: [{ say: "The signal came back at dawn.", pictures: [{ film, from: 0, sound: "silent" }] }, { say: "Somebody had answered.", pictures: [{ film, from: 9, sound: "silent" }] }], sounds: [{ film, from: 1, at: { beat: 1 }, seconds: 2 }] },
    });
    const level = [{ frame: 0, value: -25 }, { frame: 20, value: -12 }];
    await call("edit_timeline", { why: "Softer", ops: [{ op: "setClipKeyframes", clipId: "open-s1", property: "gainDb", keyframes: level }] });
    expect(await call("record_final_voice", {})).not.toContain("is lost");
    // The other voice is a little quicker, and a level stays at the words it was set to.
    const { gainDb } = (await clips()).find((c) => c.id === "open-s1") as unknown as { gainDb: typeof level };
    expect(gainDb.map((k) => k.value)).toEqual([-25, -12]);
    expect(Math.abs(gainDb[1].frame - 20)).toBeLessThan(5);
    expect(await call("check")).not.toMatch(/Nobody speaks the narration|Still in the draft voice/);

    const spoken = (await clips()).filter((c) => c.track === "t-narration");
    const loaded = await ws.store.load("dir-video");
    if (loaded.status !== "ok") throw new Error(loaded.status);
    await ws.store.apply("dir-video", { id: "hand-1", baseRevision: loaded.state.history.current.revision, at: new Date().toISOString(), by: "user", summary: "By hand", ops: [{ op: "removeClip", clipId: spoken.at(-1)!.id, ripple: false }] });
    const found = await call("check");
    expect(found).toContain('nobody is heard saying "Somebody had answered."');
    expect(found).not.toContain('nobody is heard saying "The signal');
  });

  it.skipIf(NO_RENDER)("listens to the footage, watches only what changed, and has the whole file looked at by somebody else", { timeout: 240_000 }, async () => {
    await ws.create();
    await ws.begin();
    const { call } = ws.tools();
    const film = ws.film.slice(0, 8);
    ws.options.hearing = createFilmHearing(ws.media);
    expect(await call("listen_to_film", { film, from: 0, to: 10 })).toMatch(/LUFS[\s\S]*each tenth of a second/);
    const card = (id: string, title: string) => ({ part: { id, title, beats: [{ film, from: 12.4, to: 13.9 }, { card: title, seconds: 1.5 }] } });
    await call("write_part", card("one", "First"));
    await call("write_part", card("two", "Second"));
    await call("render", {});
    await call("watch", {});
    await call("write_part", card("two", "Another"));
    expect(await call("finish", { summary: "Short." })).toMatch(/not watched this as it is now: "two"/);
    expect(await call("render", { from: 3, to: 6 })).toContain("Rendered");
    await call("watch", {});
    expect(await call("finish", { summary: "Short." })).not.toContain("not watched");

    asked.length = 0;
    await call("render", { from: 3, to: 6 });
    await call("ask_critic", { about: "film" });
    // The whole of it, whatever stretch was rendered last.
    expect(asked[0]).toContain("WHAT A LISTENER HEARS IN IT");
    expect((await ws.files.read("dir-video"))!.render).not.toHaveProperty("fromFrame");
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
