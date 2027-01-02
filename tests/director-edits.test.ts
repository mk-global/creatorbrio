/**
 * Claude rewriting its own parts (#622): what is laid, what moves with it, and
 * what is never paid for twice. What a person changed is in
 * `director-together.test.ts`. No model, no network, and no voice but a
 * stand-in's.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { ProductionOp } from "@/lib/video/production/changes";
import { NarrationError } from "@/lib/video/narration/types";
import type { Clip } from "@/types/production";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { directorWorkspace, ID, PAID_VOICE, type DirectorWorkspace, type WorkspaceOptions } from "./helpers/director-fixtures";

let ws: DirectorWorkspace;
afterEach(async () => ws?.dispose());

const ONE = "One two three four five six seven eight nine ten eleven twelve.";
const TWO = "Alpha beta gamma delta epsilon zeta eta theta.";
type Call = (name: string, args?: unknown) => Promise<string>;

async function begin(options: WorkspaceOptions = {}, made: Parameters<DirectorWorkspace["create"]>[0] = {}): Promise<{ call: Call; film: string }> {
  ws = await directorWorkspace(options);
  await ws.create(made);
  await ws.begin({ task: "help" });
  return { call: ws.tools().call, film: ws.film.slice(0, 8) };
}
const part = (film: string, id: string, more: object = {}) => ({
  part: { id, title: id, beats: [{ say: ONE, pictures: [{ film, from: 0, sound: "silent" }] }, { say: TWO, pictures: [{ film, from: 8, sound: "silent" }] }], ...more },
});
const clips = async () => (await ws.doc()).timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => ({ ...c, track: t.id })));
const clip = async (id: string) => (await clips()).find((c) => c.id === id);
const place = async (id: string) => {
  const c = await clip(id);
  return c && { start: c.start, duration: c.duration };
};
const scenes = async () => (await ws.doc()).storyboard?.scenes.map((s) => s.id) ?? [];
async function byHand(...ops: unknown[]) {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  const made = await ws.store.apply(ID, { id: `hand-${Math.random().toString(36).slice(2)}`, baseRevision: loaded.state.history.current.revision, at: new Date().toISOString(), by: "user", summary: "By hand", ops: ops as ProductionOp[] });
  if (made.status !== "applied") throw new Error(JSON.stringify(made));
}

describe("a part Claude writes again", () => {
  it("is laid as it is written, and says that what was changed in its clips is undone", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open", { sounds: [{ film, from: 1, at: { beat: 1 }, seconds: 3 }] }));
    const level = [{ frame: 0, value: -30 }, { frame: 45, value: -9 }];
    await call("edit_timeline", { why: "Finer", ops: [{ op: "setClipKeyframes", clipId: "open-s1", property: "gainDb", keyframes: level }] });
    expect(await clip("open-s1")).toMatchObject({ gainDb: level });
    expect(await call("read_video", { part: "open" })).toContain("WRITTEN AS (you changed clips of it since");
    expect(await call("revise_part", { part: "open", title: "Again" })).toContain("what you had changed in its clips with edit_timeline is undone");
    expect((await clip("open-s1")) as unknown as { gainDb: unknown }).not.toMatchObject({ gainDb: level });
    expect(await call("revise_part", { part: "open", title: "And again" })).not.toContain("is undone");
  });

  it("keeps the words of a line that is still said, and takes the numbers of its clips as they come", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const ids = async () => (await ws.doc()).script!.sections[0].lines.map((l) => `${l.id}: ${l.text}`);
    const was = await ids();
    await call("revise_part", { part: "open", add: [{ after: 0, beat: { say: "Nobody knew yet.", pictures: [{ film, from: 3, sound: "silent" }] } }] });
    expect((await ids()).slice(1)).toEqual(was);
  });
});

describe("what moves when a part changes", () => {
  it("takes a later part's early sound along with that part", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "a"));
    await call("write_part", part(film, "b", { sounds: [{ film, from: 1, at: { beat: 1 }, seconds: 3 }] }));
    const sound = (await clip("b-s1"))!;
    // Heard a second before its picture comes, under the part before it.
    await byHand({ op: "moveClip", clipId: "b-s1", start: sound.start - 30 });
    const ahead = (await clip("b-p1"))!.start - (await clip("b-s1"))!.start;
    await call("revise_part", { part: "a", add: [{ after: 2, beat: { black: true, seconds: 2 } }] });
    expect((await clip("b-p1"))!.start - (await clip("b-s1"))!.start).toBe(ahead);
  });

  it.skipIf(FFMPEG_MISSING)("leaves a sound under several parts where it is when they change places, and says so", async () => {
    const { call, film } = await begin({ real: true });
    await call("write_part", part(film, "a"));
    await call("write_part", part(film, "b"));
    expect(await call("lay_sound", { id: "bed", film, from: 0, start: 2, end: 9 })).toContain("plays");
    const was = await place("sound-bed");
    const told = await call("arrange_parts", { parts: ["b", "a"] });
    expect(told).toContain("were left where they were: sound-bed");
    expect(await place("sound-bed")).toEqual(was);
    expect(await scenes()).toEqual(["b", "a"]);
  });
});

describe("film that is heard with other pictures in front of it", () => {
  it("needs a film with sound", async () => {
    const { call, film } = await begin();
    expect(await call("write_part", { part: { id: "talk", title: "talk", beats: [{ film, from: 12.4, to: 21.8, pictures: [{ film, from: 2, seconds: 1 }] }] } })).toContain("has no sound, so nothing of beat 1 goes on");
  });

  it.skipIf(FFMPEG_MISSING)("goes on speaking under them, each on its words", async () => {
    const { call, film } = await begin({ real: true });
    const beat = { film, from: 12.4, to: 21.8, pictures: [{ film, from: 2, on_words: "Then we", seconds: 1 }] };
    const told = await call("write_part", { part: { id: "talk", title: "talk", beats: [beat] } });
    expect(told).not.toContain("Nothing was changed");
    const over = (await clips()).find((c) => c.id.startsWith("talk-o"))!;
    const talk = (await clips()).find((c) => c.track === "t-footage")!;
    expect(over.track).toBe("t-images");
    expect(over.duration).toBe(30);
    expect(over.start).toBeGreaterThan(talk.start);
    expect(talk.duration).toBeGreaterThan(over.start + over.duration - talk.start);
    expect(await call("write_part", { part: { id: "talk", title: "talk", beats: [{ ...beat, sound: "silent" }] } })).toContain("Nothing was changed");
  });
});

describe("narration that may have been paid for", () => {
  it("is never asked for twice when it came back unusable", async () => {
    const asked: string[] = [];
    const engine = {
      narrate: async (r: { voiceId: string; text: string }) => {
        asked.push(r.voiceId);
        throw new NarrationError("permanent", "no_timings", "no timings", r.voiceId === PAID_VOICE.voiceId ? r.text.length : 0);
      },
    };
    const { call, film } = await begin({ voices: true }, { voice: PAID_VOICE });
    ws.options.narration.engine = () => engine as never;
    await call("write_part", { part: { id: "open", title: "open", beats: [{ say: "The signal came back at dawn.", pictures: [{ film, from: 0 }] }] } });
    for (let i = 0; i < 3; i++) await call("record_final_voice", {});
    expect(asked.filter((v) => v === PAID_VOICE.voiceId)).toHaveLength(1);
    const { narration } = (await ws.files.read(ID))!;
    expect(narration.used + narration.uncertain).toBe("The signal came back at dawn.".length);
  });
});

describe("the timeline's own operations", () => {
  it("take a film by its short name and bring it into the video", async () => {
    const { call, film } = await begin();
    await call("write_part", { part: { id: "open", title: "open", beats: [{ black: true, seconds: 3 }] } });
    const op = (mediaId: string) => ({ why: "A look", ops: [{ op: "insertClip", trackId: "t-images", clip: { id: "look", kind: "video", sceneId: "open", start: 0, duration: 30, source: { mediaId, inUs: 0, outUs: 1_000_000 } } }] });
    expect(await call("edit_timeline", op("ffffffff"))).toContain("is no film, picture or sound");
    expect(await call("edit_timeline", op(film))).toContain("Done");
    expect((await ws.doc()).media.map((m) => m.mediaId)).toContain(ws.film);
    // And one clip is read exactly as it is kept.
    expect(await call("read_video", { clip: "look" })).toContain(`"mediaId":"${ws.film}"`);
  });
});
