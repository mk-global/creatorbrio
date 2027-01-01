/**
 * Claude rewriting a video that a person also edits (#622): what they moved,
 * trimmed or took out stays so when a part is written again, what Claude had
 * adjusted itself is carried over or said to be lost, and nothing is laid over
 * a part that changed while it was prepared. No FFmpeg, no model, no network,
 * and no voice but a stand-in's.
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

const said = (text: string) => ws.files.update(ID, (r) => void r.messages.push({ id: `m${r.messages.length}`, from: "person", text, at: new Date().toISOString() }));

describe("a part written again after somebody changed it", () => {
  it("keeps a clip they moved and one they trimmed, once each", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open", { sounds: [{ film, from: 1, at: { beat: 1 }, seconds: 1 }] }));
    const shot = (await clip("open-p2"))!;
    await byHand({ op: "moveClip", clipId: "open-s1", start: 90 }, { op: "trimClip", clipId: "open-p2", edge: "out", toFrame: shot.start + shot.duration - 20 });
    const told = await call("revise_part", { part: "open", set: [{ beat: 1, to: { say: `${ONE} Thirteen.`, pictures: [{ film, from: 0, sound: "silent" }] } }] });
    const now = await clips();
    expect(now.filter((c) => c.track === "t-room" || c.id.startsWith("open-s"))).toHaveLength(1);
    expect(await place("open-s1")).toMatchObject({ start: 90 });
    expect((await clip("open-p2"))!.duration).toBe(shot.duration - 20);
    // It is still seen as its line begins, which is later now.
    const second = now.find((c) => c.track === "t-captions" && JSON.stringify(c).includes("Alpha"))!;
    expect(second.start).toBeGreaterThan(shot.start);
    expect((await clip("open-p2"))!.start).toBe(second.start);
    expect((await clip("open-p2"))!.provenance.by).toBe("user");
    // Nothing was put in the gap they left.
    expect(now.filter((c) => c.kind === "video").map((c) => c.id).sort()).toEqual(["open-p1", "open-p2"]);
    expect(told).toContain("keeps what the person changed of it");
  });

  it("leaves out what they took out, however often it is revised, until the part is asked for anew", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    await byHand({ op: "removeClip", clipId: "open-c1", ripple: false });
    expect(await call("revise_part", { part: "open", title: "First" })).toContain("stays out");
    expect(await clip("open-c1")).toBeUndefined();
    await call("revise_part", { part: "open", title: "Second" });
    // Another beat before it takes its number, and it is still known.
    await call("revise_part", { part: "open", add: [{ after: 0, beat: { black: true, seconds: 1 } }] });
    const captions = (await clips()).filter((c) => c.track === "t-captions");
    expect(captions).toHaveLength(1);
    expect(JSON.stringify(captions[0])).toContain("Alpha");
  });

  it("carries over what Claude adjusted itself, and says what it could not", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open", { sounds: [{ film, from: 1, at: { beat: 1 }, seconds: 3 }] }));
    const level = [{ frame: 0, value: -30 }, { frame: 45, value: -9 }];
    const shot = (await clip("open-p1"))!;
    await call("edit_timeline", { why: "Finer", ops: [{ op: "setClipKeyframes", clipId: "open-s1", property: "gainDb", keyframes: level }, { op: "trimClip", clipId: "open-p1", edge: "out", toFrame: shot.start + shot.duration - 10 }] });
    const told = await call("revise_part", { part: "open", title: "Again" });
    expect(await clip("open-s1")).toMatchObject({ gainDb: level });
    expect(told).toMatch(/open-p1.*is lost: where it begins or ends/);
    // Written whole it is a new part.
    await call("write_part", part(film, "open", { sounds: [{ film, from: 1, at: { beat: 1 }, seconds: 3 }] }));
    expect((await clip("open-s1")) as unknown as { gainDb: unknown }).not.toMatchObject({ gainDb: level });
  });

  it("keeps an adjustment of its own however often the part is laid again", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open", { sounds: [{ film, from: 1, at: { beat: 1 }, seconds: 3 }] }));
    const level = [{ frame: 0, value: -30 }];
    await call("edit_timeline", { why: "Softer", ops: [{ op: "setClipKeyframes", clipId: "open-s1", property: "gainDb", keyframes: level }] });
    for (const title of ["Second", "Third"]) await call("revise_part", { part: "open", title });
    expect(await clip("open-s1")).toMatchObject({ gainDb: level });
    // Asked for at another place, it is laid as it is asked for, and that is said.
    expect(await call("revise_part", { part: "open", sounds: [{ film, from: 1, at: { beat: 2 }, seconds: 3 }] })).toMatch(/open-s1.*is lost/);
  });

  it("lays again what Claude took out itself when the part is written whole, and not what the person did", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    await byHand({ op: "removeClip", clipId: "open-c1", ripple: false });
    await call("edit_timeline", { why: "Without", ops: [{ op: "removeClip", clipId: "open-p2", ripple: false }] });
    expect(await call("revise_part", { part: "open", title: "Again" })).toContain("by you and stays out");
    const told = await call("write_part", part(film, "open"));
    expect(told).toContain("by the person and stays out (open-c1)");
    expect(await clip("open-p2")).toBeDefined();
    expect(await clip("open-c1")).toBeUndefined();
    // They want it back.
    expect(await call("write_part", { ...part(film, "open"), replace: ["open-c1"] })).toContain("only when they asked");
    await said("Bring the first caption back, please.");
    await call("write_part", { ...part(film, "open"), replace: ["open-c1"], they_asked: "Bring the first caption back, please." });
    expect(await clip("open-c1")).toBeDefined();
  });

  it("is what the person went back to, also after they change something more", async () => {
    const { call, film } = await begin({ voices: true });
    await call("write_part", part(film, "open"));
    const other = part(film, "open");
    other.part.beats[1].pictures = [{ film, from: 20, sound: "silent" }];
    await call("write_part", other);
    const source = async () => ((await clip("open-p2")) as unknown as { source: { inUs: number } }).source.inUs;
    expect(await source()).toBe(20_000_000);
    const loaded = await ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    const undone = await ws.store.undo(ID, { changeSetId: "undo-1", at: new Date().toISOString() });
    expect(undone.status).toBe("applied");
    expect(await source()).toBe(8_000_000);
    await byHand({ op: "setClipKeyframes", clipId: "open-v1-1", property: "gainDb", keyframes: [{ frame: 0, value: -3 }] });
    await call("revise_part", { part: "open", title: "Again" });
    expect(await source()).toBe(8_000_000);
  });

  it("replaces of theirs only what they asked for, and only when they asked after they made it", async () => {
    const { call, film } = await begin({ voices: true });
    await call("write_part", part(film, "open"));
    const ask = "Show something else for the second line.";
    await said(ask);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const levels = (id: string) => ({ op: "setClipKeyframes", clipId: id, property: "gainDb", keyframes: [{ frame: 0, value: -7 }] });
    const shot = (await clip("open-p2"))!;
    await byHand(levels("open-v1-1"), { op: "trimClip", clipId: "open-p2", edge: "out", toFrame: shot.start + 30 });
    const change = { part: "open", set: [{ beat: 2, to: { say: TWO, pictures: [{ film, from: 20, sound: "silent" }] } }], they_asked: ask, replace: ["open-p2"] };
    expect(await call("revise_part", change)).toContain("said that before they changed this");
    await said(ask);
    await call("revise_part", change);
    expect(await clip("open-p2")).toMatchObject({ source: { inUs: 20_000_000 }, duration: shot.duration });
    expect((await clip("open-p2"))!.provenance.by).toBe("agent");
    expect(await clip("open-v1-1")).toMatchObject({ gainDb: [{ value: -7 }], provenance: { by: "user" } });
    expect(await call("revise_part", { ...change, replace: ["open-p1"] })).toContain("is no clip the person made");
  });

  it("keeps the title they gave it", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    await byHand({ op: "editScene", sceneId: "open", patch: { title: "The quay" } });
    await call("revise_part", { part: "open", add: [{ after: 2, beat: { black: true, seconds: 1 } }] });
    expect(await call("revise_part", { part: "open", title: "Something else" })).toContain("keeps the title");
    expect((await ws.doc()).storyboard!.scenes[0].title).toBe("The quay");
  });

  it("is not laid over what they did while it was prepared", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const { library } = ws.options;
    let meanwhile: (() => Promise<void>) | null = () => byHand({ op: "removeClip", clipId: "open-c1", ripple: false });
    ws.options.library = async (id) => {
      const now = meanwhile;
      meanwhile = null;
      await now?.();
      return library(id);
    };
    const fresh = ws.tools();
    expect(await fresh.call("revise_part", { part: "open", title: "Again" })).toContain("was changed by somebody else while you wrote it");
    expect(await clip("open-c1")).toBeUndefined();
    expect((await ws.doc()).storyboard!.scenes[0].title).toBe("open");
    expect(await fresh.call("revise_part", { part: "open", title: "Again" })).toContain("stays out");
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

  it("does not move or unmark what is theirs on the way", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const shot = (await clip("open-p2"))!;
    await byHand({ op: "trimClip", clipId: "open-p2", edge: "out", toFrame: shot.start + shot.duration - 3 }, { op: "addMarker", marker: { id: "mine", fromFrame: 10, toFrame: 20, note: "Look here", kind: "note" } });
    expect(await call("edit_timeline", { why: "Closer", ops: [{ op: "removeClip", clipId: "open-p1", ripple: true }] })).toContain("which would move");
    expect(await call("edit_timeline", { why: "Tidier", ops: [{ op: "removeMarker", markerId: "mine" }] })).toContain("the marker");
    expect((await ws.doc()).timeline.markers).toHaveLength(1);
    expect(await place("open-p2")).toMatchObject({ start: shot.start });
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

describe("the video's own voice", () => {
  /** A stand-in whose own voice speaks at another pace than the draft's. */
  async function spoken() {
    const made = await begin({ voices: true }, { voice: PAID_VOICE });
    await made.call("write_part", part(made.film, "open"));
    return made;
  }
  const voices = async () => (await clips()).filter((c) => c.track === "t-narration").sort((a, b) => a.start - b.start) as unknown as Array<{ id: string; start: number; duration: number; gainDb: unknown; source: { mediaId: string }; provenance: { by: string } }>;

  it("is laid where the person had changed a line's level, caption and place, with what they changed", async () => {
    const { call } = await spoken();
    const draft = await voices();
    const caption = (await clip("open-c2")) as unknown as { start: number; duration: number; capability: { params: { cues: Array<{ text: string }> } } };
    const params = structuredClone(caption.capability.params);
    params.cues[0].text = "ALPHA";
    await byHand({ op: "setClipKeyframes", clipId: draft[1].id, property: "gainDb", keyframes: [{ frame: 0, value: -7 }] }, { op: "setGraphicParams", clipId: "open-c2", params });
    const told = await call("record_final_voice", {});
    expect(told).not.toContain("Nothing was changed");
    const own = await voices();
    expect(own).toHaveLength(2);
    for (const [i, v] of own.entries()) expect(v.source.mediaId).not.toBe(draft[i].source.mediaId);
    expect(own[1]).toMatchObject({ gainDb: [{ frame: 0, value: -7 }], provenance: { by: "user" } });
    expect(own[0].start + own[0].duration).toBeLessThanOrEqual(own[1].start);
    // The words they wrote, under the line as it is spoken now.
    expect(JSON.stringify(await clip("open-c2"))).toContain("ALPHA");
    expect((await clip("open-c2"))!.start).toBe(own[1].start);
    expect(await call("check")).not.toContain("Still in the draft voice");
  });

  it("is laid whole where they had cut the draft in two, and says so", async () => {
    const { call } = await spoken();
    const [first] = await voices();
    await byHand({ op: "splitClip", clipId: first.id, atFrame: first.start + 30, newClipId: "their-half" });
    const told = await call("record_final_voice", {});
    expect(told).toMatch(/their-half.*is gone because the take it was cut from is laid anew/);
    const own = await voices();
    expect(own).toHaveLength(2);
    expect(await call("check")).not.toMatch(/Still in the draft voice|nobody is heard/);
  });

  it("does not leave the old words where a line the person had changed is written anew", async () => {
    const { call, film } = await spoken();
    const [, second] = await voices();
    await byHand({ op: "setClipKeyframes", clipId: second.id, property: "gainDb", keyframes: [{ frame: 0, value: -7 }] });
    const told = await call("revise_part", { part: "open", set: [{ beat: 2, to: { say: "Nobody had expected it.", pictures: [{ film, from: 8, sound: "silent" }] } }] });
    expect(told).toContain("is gone with the words it was for");
    expect((await voices()).map((v) => v.id)).not.toContain("their-half");
    expect(await voices()).toHaveLength(2);
    expect(await call("check")).not.toContain("nobody is heard");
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
