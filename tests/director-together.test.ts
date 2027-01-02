/**
 * A person and Claude cutting the same part (#622): whatever the person did in
 * the Studio, the part can be laid again and its narration recorded, their
 * change stays on the thing they made it on, and what could not stay is told.
 * No FFmpeg, no model, no network, and no voice but a stand-in's.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { creativeLibraryOf } from "@/lib/video/assistant/looks";
import { clipsOf } from "@/lib/video/director/describe";
import { ToolRefusal } from "@/lib/claude-session/read";
import { sinceLaid, theirClips } from "@/lib/video/director/remember";
import type { ProductionOp } from "@/lib/video/production/changes";
import { planMove, planRemove, planReorder, planSplit, planTrim } from "@/lib/video/studio/edits";
import { planFreeze } from "@/lib/video/studio/hold-edits";
import { planLook } from "@/lib/video/studio/picture-edits";
import type { MediaView } from "@/lib/video/studio/types";
import type { Clip, Production } from "@/types/production";
import { directorWorkspace, ID, PAID_VOICE, type DirectorWorkspace } from "./helpers/director-fixtures";

let ws: DirectorWorkspace;
afterEach(async () => ws?.dispose());

const ONE = "One two three four five six seven eight nine ten eleven twelve.";
const TWO = "Alpha beta gamma delta epsilon zeta eta theta.";
type Cut = Clip & { track: string };

/** A video whose own voice speaks at another pace than the draft's. */
async function begin(rate = 1.15) {
  ws = await directorWorkspace({ voices: true });
  await ws.create({ voice: { ...PAID_VOICE, defaultDirection: { rate } } });
  await ws.begin({ task: "help" });
  return { call: ws.tools().call, film: ws.film.slice(0, 8) };
}
const part = (film: string, id: string, more: object = {}) => ({
  part: { id, title: id, beats: [{ say: ONE, pictures: [{ film, from: 0, sound: "silent" }] }, { say: TWO, pictures: [{ film, from: 8, sound: "silent" }] }], ...more },
});
const clips = async (): Promise<Cut[]> => (await ws.doc()).timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => ({ ...c, track: t.id })));
const clip = async (id: string) => (await clips()).find((c) => c.id === id);
const voices = async () => (await clips()).filter((c) => c.track === "t-narration").sort((a, b) => a.start - b.start);
const end = (c: { start: number; duration: number }) => c.start + c.duration;
async function byHand(...ops: unknown[]) {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return ws.store.apply(ID, { id: `hand-${Math.random().toString(36).slice(2)}`, baseRevision: loaded.state.history.current.revision, at: new Date().toISOString(), by: "user", summary: "By hand", ops: ops as ProductionOp[] });
}
async function hand(...ops: unknown[]) {
  const made = await byHand(...ops);
  if (made.status !== "applied") throw new Error(JSON.stringify(made));
}
/** An edit as the Studio makes it. */
const studio = async (plan: (doc: Production) => { ops: ProductionOp[] } | null) => {
  const made = plan(await ws.doc());
  if (!made) throw new Error("the Studio offers no such edit");
  await hand(...made.ops);
};
const say = (text: string) => ws.files.update(ID, (r) => void r.messages.push({ id: `m${r.messages.length}`, from: "person", text, at: new Date().toISOString() }));
const later = () => new Promise((resolve) => setTimeout(resolve, 5));
const quieter = (id: string, value = -9) => ({ op: "setClipKeyframes", clipId: id, property: "gainDb", keyframes: [{ frame: 0, value }] });
const title = (id: string, start: number, duration: number) => ({ op: "insertClip", trackId: "t-titles", clip: { id, kind: "graphics", start, duration, layer: "front", capability: { id: "title.card", version: "1.0.0", params: { title: "Mine" } } } });
const longer = (film: string) => ({ part: "open", set: [{ beat: 1, to: { say: `${ONE} Thirteen fourteen.`, pictures: [{ film, from: 0, sound: "silent" }] } }] });

describe("what a person cut in the Studio", () => {
  it("lays a caption they split or trimmed whole again, says so, and leaves the next one alone", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const caption = (await clip("open-c1"))!;
    await studio((d) => planSplit(d, "open-c1", caption.start + 40));
    const half = (await clips()).find((c) => c.track === "t-captions" && c.start === caption.start + 40)!.id;
    const told = await call("record_final_voice", {});
    expect(told).not.toContain("Nothing was changed");
    expect(told).toMatch(new RegExp(`${half}.*is gone because what it was cut from is laid anew and whole.*tell them`));
    const captions = () => clips().then((all) => all.filter((c) => c.track === "t-captions").sort((a, b) => a.start - b.start));
    expect((await captions()).map((c) => c.id)).toEqual(["open-c1", "open-c2"]);

    const cut = (await clip("open-c1"))!.start + 15;
    await studio((d) => planTrim(d, "open-c1", "in", cut));
    await call("revise_part", longer(film));
    expect((await captions()).map((c) => c.id)).toContain("open-c2");
    expect(await captions()).toHaveLength(2);
  });

  it("keeps a picture they split, with what they put between, when the voice has another length", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const shot = (await clip("open-p2"))!;
    await hand({ op: "splitClip", clipId: "open-p2", atFrame: shot.start + 30, newClipId: "rest" }, { op: "trimClip", clipId: "rest", edge: "in", toFrame: shot.start + 45 }, { op: "insertClip", trackId: shot.track, clip: { id: "held", kind: "still", mediaId: (shot as unknown as { source: { mediaId: string } }).source.mediaId, frameUs: 8_000_000, start: shot.start + 30, duration: 15, sceneId: "open" } });
    for (const again of [() => call("record_final_voice", {}), () => call("revise_part", longer(film)), () => call("write_part", part(film, "open"))]) {
      expect(await again()).not.toContain("Nothing was changed");
      const [first, held, rest] = [(await clip("open-p2"))!, (await clip("held"))!, (await clip("rest"))!];
      const [, line] = await voices();
      expect(first).toMatchObject({ start: line.start, duration: 30 });
      expect(held).toMatchObject({ start: end(first), duration: 15 });
      expect(rest.start).toBe(end(held));
      // To the end of the part, as the picture was.
      const { storyboard } = await ws.doc();
      expect(storyboard!.scenes).toHaveLength(1);
      expect(end(rest)).toBe(Math.max(...(await clips()).filter((c) => c.sceneId === "open").map(end)));
    }
  });

  it("follows the cut with the end they did not touch", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    await hand({ op: "trimClip", clipId: "open-p1", edge: "in", toFrame: 10 });
    await call("revise_part", longer(film));
    const [first, second] = [(await clip("open-p1"))!, (await clip("open-p2"))!];
    expect(first.start).toBe(10);
    expect(end(first)).toBe(second.start);
  });

  it("takes along what they laid over a line, and fits what they put in a gap", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const [, line] = await voices();
    const shot = (await clip("open-p2"))!;
    await hand(title("theirs", line.start + 6, 40));
    await hand({ op: "trimClip", clipId: "open-p2", edge: "out", toFrame: shot.start + 30 });
    await hand({ op: "insertClip", trackId: shot.track, clip: { id: "fill", kind: "still", mediaId: (shot as unknown as { source: { mediaId: string } }).source.mediaId, frameUs: 0, start: shot.start + 30, duration: 20 } });
    for (const again of [() => call("revise_part", longer(film)), () => call("record_final_voice", {})]) {
      expect(await again()).not.toContain("Nothing was changed");
      const [, now] = await voices();
      expect(await clip("theirs")).toMatchObject({ start: now.start + 6, duration: 40, provenance: { by: "user" } });
      expect(await clip("fill")).toMatchObject({ start: end((await clip("open-p2"))!), duration: 20 });
    }
  });
});

describe("whose a change is", () => {
  it("still is the person's after Claude changed the same clip for them", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const [, line] = await voices();
    const shot = (await clip("open-p2"))!;
    await hand({ op: "trimClip", clipId: "open-p2", edge: "out", toFrame: shot.start + 30 }, quieter(line.id));
    await later();
    await say("Let it begin a little later, please.");
    const change = { why: "Later", ops: [{ op: "trimClip", clipId: "open-p2", edge: "in", toFrame: shot.start + 5 }] };
    expect(await call("edit_timeline", { ...change, they_asked: "Let it begin a little later, please." })).not.toContain("Nothing was changed");
    expect((await clip("open-p2"))!.provenance.by).toBe("agent");
    // The same words go on holding for what was asked, and no more than that is allowed without any.
    expect(await call("edit_timeline", { why: "Out", ops: [{ op: "removeClip", clipId: "open-p2", ripple: false }] })).toContain("the person made");
    for (const again of [() => call("revise_part", longer(film)), () => call("write_part", part(film, "open"))]) {
      expect(await again()).toMatch(/keeps what the person changed of it.*open-p2/);
      const [, now] = await voices();
      expect(await clip("open-p2")).toMatchObject({ start: now.start + 5, duration: 25 });
    }
  });

  it("is settled by what they said after they did it, also for what they took out and wrote", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    await hand({ op: "removeClip", clipId: "open-c1", ripple: false });
    await later();
    const ask = "Bring the first caption back, please.";
    await say(ask);
    const back = { ...part(film, "open"), replace: ["open-c1"], they_asked: ask };
    expect(await call("write_part", back)).not.toContain("Nothing was changed");
    expect(await clip("open-c1")).toBeDefined();
    await later();
    await hand({ op: "removeClip", clipId: "open-c1", ripple: false });
    expect(await call("write_part", back)).toContain("said that before they changed this");
    expect(await clip("open-c1")).toBeUndefined();

    const [first] = (await ws.doc()).script!.sections[0].lines;
    await later();
    await hand({ op: "editScriptLine", lineId: first.id, text: "Words of their own." });
    expect(await call("edit_timeline", { why: "Mine", ops: [{ op: "editScriptLine", lineId: first.id, text: "Words of mine." }], they_asked: ask })).toContain("said that before they changed this");
  });
});

describe("what Claude changed for them once", () => {
  const TITLE = "Shorten my title, please.";
  const trim = { why: "Shorter", ops: [{ op: "trimClip", clipId: "mine", edge: "out", toFrame: 60 }] };

  it("stays theirs outside any part, through an undo, a move and a cut in two", async () => {
    const { call } = await begin();
    await hand(title("mine", 0, 90));
    await later();
    await say(TITLE);
    expect(await call("edit_timeline", trim)).toContain("the person made");
    expect(await call("edit_timeline", { ...trim, they_asked: TITLE })).toContain("Done");
    expect((await clip("mine"))!.provenance.by).toBe("agent");
    const out = (id: string) => call("edit_timeline", { why: "Out", ops: [{ op: "removeClip", clipId: id, ripple: false }] });
    expect(await out("mine")).toContain("the person made");
    // Each change more that they asked for, a cut in two among them, leaves all of it theirs.
    expect(await call("edit_timeline", { why: "In two", ops: [{ op: "splitClip", clipId: "mine", atFrame: 30, newClipId: "mine-b" }, { op: "moveClip", clipId: "mine-b", start: 200 }], they_asked: TITLE })).toContain("Done");
    for (const id of ["mine", "mine-b"]) expect(await out(id)).toContain("the person made");
    const loaded = await ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    await ws.store.undo(ID, { changeSetId: "undo-1", at: new Date().toISOString() }, { expectedGeneration: loaded.state.generation });
    expect(await clip("mine-b")).toBeUndefined();
    expect(await out("mine")).toContain("the person made");
    // What is Claude's own is not taken for theirs.
    await call("edit_timeline", { why: "A title", ops: [title("its-own", 300, 30)] });
    expect(await out("its-own")).toContain("Done");
  });

  it("stays theirs in a part when it was cut in two", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const shot = (await clip("open-p2"))!;
    await hand({ op: "trimClip", clipId: "open-p2", edge: "out", toFrame: shot.start + 40 });
    await later();
    await say("Cut that picture in two.");
    expect(await call("edit_timeline", { why: "In two", ops: [{ op: "splitClip", clipId: "open-p2", atFrame: shot.start + 20, newClipId: "half" }], they_asked: "Cut that picture in two." })).toContain("Done");
    for (const id of ["open-p2", "half"]) expect(await call("edit_timeline", { why: "Out", ops: [{ op: "removeClip", clipId: id, ripple: false }] })).toContain("the person made");
    expect(await call("revise_part", longer(film))).not.toContain("Nothing was changed");
    expect(await clip("half")).toBeDefined();
  });

  it("stays theirs when it is a line, changed by itself or with its part", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const lines = async () => (await ws.doc()).script!.sections[0].lines;
    await hand({ op: "editScriptLine", lineId: (await lines())[0].id, text: "Words of their own." });
    await later();
    const ask = "Add a word to my line.";
    await say(ask);
    const write = async (text: string, they_asked?: string) => call("edit_timeline", { why: "The line", ops: [{ op: "editScriptLine", lineId: (await lines())[0].id, text }], ...(they_asked ? { they_asked } : {}) });
    expect(await write("Good words of their own.", ask)).toContain("Done");
    expect(await write("Words of mine.")).toContain("the person made");
    const whole = (say: string, they_asked?: string) => call("write_part", { ...part(film, "open", { beats: [{ say, pictures: [{ film, from: 0, sound: "silent" }] }, { say: TWO, pictures: [{ film, from: 8, sound: "silent" }] }] }), ...(they_asked ? { they_asked } : {}) });
    expect(await whole("Some good words of their own.", ask)).not.toContain("Nothing was changed");
    expect((await lines())[0].text).toBe("Some good words of their own.");
    expect(await whole("Words of mine.")).toContain("the person made");
    expect((await lines())[0].text).toBe("Some good words of their own.");
  });
});

describe("what Claude changed for them once, when the video is laid again", () => {
  const ASK = "Change mine a little, please.";
  const change = (...ops: unknown[]) => ({ why: "As asked", ops, they_asked: ASK });
  const out = (id: string) => ws.tools().call("edit_timeline", { why: "Out", ops: [{ op: "removeClip", clipId: id, ripple: false }] });
  const asks = async () => {
    await later();
    await say(ASK);
  };

  it("gives way where there is less room, and never stops the video's own voice", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const shot = (await clip("open-p2"))!;
    await hand({ op: "trimClip", clipId: "open-p2", edge: "out", toFrame: shot.start + 30 });
    await hand({ op: "insertClip", trackId: shot.track, clip: { id: "fill", kind: "still", mediaId: (shot as unknown as { source: { mediaId: string } }).source.mediaId, frameUs: 0, start: shot.start + 30, duration: shot.duration - 30 } }, title("mine", 0, end(shot)));
    await asks();
    expect(await call("edit_timeline", change({ op: "trimClip", clipId: "fill", edge: "in", toFrame: shot.start + 32 }, { op: "trimClip", clipId: "mine", edge: "out", toFrame: end(shot) - 2 }))).toContain("Done");
    for (const again of [() => call("record_final_voice", {}), () => call("revise_part", longer(film)), () => call("write_part", part(film, "two")), () => call("arrange_parts", { parts: ["two", "open"] })]) {
      expect(await again()).not.toContain("Nothing was changed");
      for (const id of ["fill", "mine"]) expect(await out(id), id).toContain("the person made");
    }
  });

  it("stays theirs in another part, after a stop in between, and when it is put there anew", async () => {
    const { call, film } = await begin();
    for (const id of ["open", "two"]) await call("write_part", part(film, id));
    await hand(title("mine", 10, 60));
    await asks();
    // The change is kept, and the server stops before anything else is.
    await ws.tools().desk.edit("As asked", () => [{ op: "setClipScene", clipId: "mine", sceneId: "two" }] as ProductionOp[], { asked: ASK });
    ws.restart();
    expect(await out("mine")).toContain("the person made");
    await ws.tools().call("write_part", part(film, "two"));
    expect(await clip("mine")).toBeDefined();
    const { track, provenance: _own, ...mine } = (await clip("mine"))!;
    void _own;
    expect(await ws.tools().call("edit_timeline", change({ op: "removeClip", clipId: "mine", ripple: false }, { op: "insertClip", trackId: track, clip: mine }))).toContain("Done");
    expect(await out("mine")).toContain("the person made");
    expect(await ws.tools().call("read_video", { part: "two" })).toMatch(/mine: title\.card.*made by the person/);
  });

  it("keeps a line of theirs theirs when it is worded anew beside a new one", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    const lines = async () => (await ws.doc()).script!.sections[0].lines.map((l) => l.text);
    await hand({ op: "editScriptLine", lineId: (await ws.doc()).script!.sections[0].lines[0].id, text: "The signal was theirs." });
    await asks();
    const write = (texts: string[], asked = {}) => call("write_part", { part: { id: "open", title: "open", beats: texts.map((text, i) => ({ say: text, pictures: [{ film, from: i * 4, sound: "silent" }] })) }, ...asked });
    await write(["Nobody knew.", "The good signal was theirs.", TWO], { they_asked: ASK });
    expect(await lines()).toEqual(["Nobody knew.", "The good signal was theirs.", TWO]);
    expect(await write(["Nobody knew.", "It was mine.", TWO])).toContain('the line "The good signal was theirs."');
    // The new line beside it is Claude's own.
    expect(await write(["Everybody knew.", "The good signal was theirs.", TWO])).not.toContain("Nothing was changed");
  });
});

describe("who did it last", () => {
  it("is the person where they took out again what Claude had once taken out and laid again", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    await call("edit_timeline", { why: "Out", ops: [{ op: "removeClip", clipId: "open-c1", ripple: false }] });
    await call("write_part", part(film, "open"));
    expect(await clip("open-c1")).toBeDefined();
    await hand({ op: "removeClip", clipId: "open-c1", ripple: false });
    expect(await call("write_part", part(film, "open"))).toContain("taken out on the timeline by the person and stays out");
    expect(await clip("open-c1")).toBeUndefined();
  });

  it("is the person for the name of a part, also once Claude has used it", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    await hand({ op: "editScene", sceneId: "open", patch: { title: "Theirs" } });
    const named = async (title: string) => {
      await call("write_part", part(film, "open", { title }));
      return (await ws.doc()).storyboard!.scenes[0].title;
    };
    expect(await named("Theirs")).toBe("Theirs");
    expect(await named("Mine")).toBe("Theirs");
  });
});

describe("the video's name", () => {
  const name = (to: string, they_asked?: string) => ws.tools().call("edit_timeline", { why: "Its name", ops: [{ op: "renameProduction", name: to }], ...(they_asked ? { they_asked } : {}) });

  it("is the person's when they gave it one, and Claude's to better when it was only made from what they asked", async () => {
    await begin();
    expect(await name("Mine")).toContain("the video's name");
    await say("Call it something shorter.");
    expect(await name("Mine", "Call it something shorter.")).toContain("Done");
    expect(await name("Mine again")).toContain("Done");
    await later();
    await hand({ op: "renameProduction", name: "Theirs" });
    expect(await name("Mine")).toContain("the video's name");
    expect(await name("Mine", "Call it something shorter.")).toContain("said that before they changed this");
    await ws.dispose();
    ws = await directorWorkspace();
    await ws.create({ name: "Make a short video about the signal…" });
    await ws.begin();
    expect(await name("The signal at dawn")).toContain("Done");
  });
});

describe("the same thing twice in a part", () => {
  it("keeps their change on the one they made it on", async () => {
    const { call, film } = await begin();
    const shown = { film, from: 8, sound: "silent" };
    await call("write_part", part(film, "open"));
    const shot = (await clip("open-p2"))!;
    await hand({ op: "trimClip", clipId: "open-p2", edge: "out", toFrame: shot.start + 30 });
    // The same picture comes earlier too now.
    await call("revise_part", { part: "open", add: [{ after: 0, beat: { say: "Nobody knew yet.", pictures: [shown] } }] });
    const [first, , third] = await voices();
    const seen = (await clips()).filter((c) => c.kind === "video" && c.source.inUs === 8_000_000).sort((a, b) => a.start - b.start);
    expect(seen.map((c) => [c.start, c.duration === 30, c.provenance.by])).toEqual([[first.start, false, "agent"], [third.start, true, "user"]]);
  });

  it("keeps a level on a line that is still said when one with the same words goes", async () => {
    const { call, film } = await begin();
    const [a, b] = [{ film, from: 0, sound: "silent" }, { film, from: 8, sound: "silent" }];
    await call("write_part", { part: { id: "open", title: "open", beats: [{ say: TWO, pictures: [a] }, { say: ONE, pictures: [a] }, { say: TWO, pictures: [b] }] } });
    await hand(quieter((await voices())[2].id));
    await call("write_part", { part: { id: "open", title: "open", beats: [{ say: ONE, pictures: [a] }, { say: TWO, pictures: [b] }] } });
    const now = await voices();
    expect(now).toHaveLength(2);
    expect(now[1]).toMatchObject({ gainDb: [{ value: -9 }], provenance: { by: "user" } });
  });
});

describe("sound that reaches over a cut", () => {
  it("does not open a hole before a new part, nor cut words", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "one", { sounds: [{ film, from: 1, at: { beat: 2 }, seconds: 1 }] }));
    await call("write_part", part(film, "two"));
    const from = (await clip("two-p1"))!.start;
    await hand({ op: "trimClip", clipId: "one-s1", edge: "out", toFrame: from + 60 });
    await call("write_part", { ...part(film, "mid"), after: "one" });
    expect((await clip("mid-p1"))!.start).toBe(from);
    expect((await clip("two-p1"))!.start).toBe(Math.max(...(await clips()).filter((c) => c.sceneId === "mid" && c.kind === "video").map(end)));
  });

  it("stays under the part before when parts are put in order, and is cut where there is none", async () => {
    const { call, film } = await begin();
    for (const id of ["one", "two", "three"]) await call("write_part", part(film, id, id === "two" ? { sounds: [{ film, from: 1, at: { beat: 1 }, seconds: 2 }] } : {}));
    const from = (await clip("two-p1"))!.start;
    await hand({ op: "moveClip", clipId: "two-s1", start: from - 30 });
    await call("arrange_parts", { parts: ["one", "two"] });
    expect(await clip("two-p1")).toMatchObject({ start: from });
    expect(await clip("two-s1")).toMatchObject({ start: from - 30, duration: 60 });
    expect(await call("arrange_parts", { parts: ["two", "one"] })).not.toContain("Nothing was changed");
    expect(await clip("two-s1")).toMatchObject({ start: 0, duration: 30, provenance: { by: "user" } });
    expect(await clip("two-p1")).toMatchObject({ start: 0 });
  });
});

/** The same numbers every time for one seed. */
function numbers(seed: number) {
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

/** The fixture's film with sound, as the Studio and the registry know it: what is heard moves everything after it when it is held. */
async function heardFilm() {
  const file = path.join(ws.dir, "data", "video-media", "objects", ws.film, "record.json");
  const record = JSON.parse(await readFile(file, "utf-8"));
  record.facts = { ...record.facts, audio: { codec: "aac", channels: 2, sampleRate: 48_000 }, video: { codec: "h264", width: 1920, height: 1080, fps: 30 } };
  await writeFile(file, JSON.stringify(record));
  return [{ mediaId: ws.film, kind: "video", facts: record.facts }] as unknown as MediaView[];
}
async function back(step: "undo" | "redo") {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return ws.store[step](ID, { changeSetId: `${step}-${Math.random().toString(36).slice(2)}`, at: new Date().toISOString() }, { expectedGeneration: loaded.state.generation });
}
const theirs = async () => theirClips(ws.tools().desk, await ws.doc());
const gained = async (id: string) => ((await clip(id)) as unknown as { gainDb: Array<{ value: number }> }).gainDb[0].value;
const THREE = "Red orange yellow green blue indigo violet.";
const LINES = [ONE, TWO, THREE];
const beatsOf = (film: string, lines: readonly string[]) => lines.map((line) => ({ say: line, pictures: [{ film, from: Math.max(0, LINES.indexOf(line)) * 7, sound: "silent" }] }));

describe("what the person took out of a part whose lines move", () => {
  it("is never taken for another clip of theirs: a picture", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open", { beats: beatsOf(film, LINES) }));
    const second = (await clip("open-p2"))! as unknown as { start: number; source: { inUs: number } };
    await hand({ op: "removeClip", clipId: "open-p1", ripple: false });
    await hand({ op: "trimClip", clipId: "open-p2", edge: "out", toFrame: second.start + 50 });
    for (const again of [
      () => call("revise_part", { part: "open", add: [{ after: 0, beat: { say: "Nobody knew yet.", pictures: [{ film, from: 3, sound: "silent" }] } }] }),
      () => call("revise_part", { part: "open", set: [{ beat: 4, to: { say: "Red orange yellow.", pictures: [{ film, from: 14, sound: "silent" }] } }] }),
      () => call("record_final_voice", {}),
      () => call("write_part", part(film, "open", { beats: beatsOf(film, [THREE, TWO, ONE]) })),
    ]) {
      const told = await again();
      expect(told).not.toContain("Nothing was changed");
      expect(told).toMatch(/"fromUs":0} was taken out on the timeline by the person/);
      expect(await clip("open-p2")).toMatchObject({ duration: 50, source: { inUs: second.source.inUs } });
      // The picture they took out is nowhere.
      expect((await clips()).filter((c) => c.kind === "video" && c.source.inUs === 0)).toEqual([]);
    }
  });

  it("is never taken for another clip of theirs: a line's voice", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open", { beats: beatsOf(film, LINES) }));
    await hand({ op: "removeClip", clipId: "open-v1-1", ripple: false });
    await hand(quieter("open-v2-1", -6));
    for (const lines of [["Nobody knew yet.", ...LINES], [THREE, TWO, ONE], LINES]) {
      expect(await call("write_part", part(film, "open", { beats: beatsOf(film, lines) }))).toMatch(/One two .* was taken out on the timeline by the person/);
      expect(await gained("open-v2-1")).toBe(-6);
      expect(await voices()).toHaveLength(lines.length - 1);
    }
  });
});

describe("the narration", () => {
  it("is never cut for another line, also where the person moved one into another part", async () => {
    const { call, film } = await begin();
    for (const id of ["one", "two"]) await call("write_part", part(film, id));
    await studio((d) => planReorder(d, "one-v2-1", "later"));
    for (const again of [() => call("record_final_voice", {}), () => call("write_part", part(film, "one")), () => call("write_part", part(film, "two")), () => call("arrange_parts", { parts: ["two", "one"] })]) {
      expect(await again()).not.toContain("Nothing was changed");
      const all = await voices();
      expect(all).toHaveLength(4);
      for (const [i, v] of all.entries()) {
        const whole = (v as unknown as { source: { inUs: number; outUs: number } }).source;
        expect(Math.round(((whole.outUs - whole.inUs) * 30) / 1_000_000)).toBe(v.duration);
        expect(v.duration).toBeGreaterThan(60);
        if (i > 0) expect(v.start).toBeGreaterThanOrEqual(end(all[i - 1]));
      }
    }
  });

  it("is rehearsed before it is paid for, and keeps how the person wrote down what the film says", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open", { beats: [{ say: ONE, pictures: [{ film, from: 0, sound: "silent" }] }, { film, from: 12.4, to: 13.9, quote: "Open the door, Theo." }] }));
    const quoted = (await ws.doc()).script!.sections[0].lines.find((l) => l.speaker !== "narrator")!;
    await hand({ op: "editScriptLine", lineId: quoted.id, text: "Open the door, Theo!" });
    const paid = () => ws.engine.requests.filter((r) => r.voiceId === PAID_VOICE.voiceId).length;
    // A video that cannot be changed as the recording would need it: nothing is paid for.
    const { desk } = ws.tools();
    const rehearse = vi.spyOn(Object.getPrototypeOf(desk) as typeof desk, "rehearse").mockRejectedValueOnce(new ToolRefusal("Nothing was changed: it has no place."));
    expect(await call("record_final_voice", {})).toContain("it has no place");
    expect(paid()).toBe(0);
    rehearse.mockRestore();
    expect(await call("record_final_voice", {})).not.toContain("Nothing was changed");
    expect(paid()).toBe(1);
    expect((await ws.doc()).script!.sections[0].lines.map((l) => l.text)).toEqual([ONE, "Open the door, Theo!"]);
  });
});

describe("what the person did to one thing", () => {
  it("does not make theirs what only moved along with its part", async () => {
    const { call, film } = await begin();
    const media = await heardFilm();
    ws.restart();
    const talk = (id: string, from = 0) => ({ part: { id, title: id, beats: [{ film, from: 2, to: 6, sound: 0 }, { say: ONE, pictures: [{ film, from, sound: "silent" }] }] } });
    for (const id of ["one", "two", "three"]) await ws.tools().call("write_part", talk(id));
    const first = (await clip("one-p1"))!;
    await studio((d) => {
      const made = planFreeze(d, first.id, first.start + 40, media);
      return made.ok ? made.edit : null;
    });
    // Everything after it moved, by their hand.
    expect((await clip("three-p2"))!.provenance.by).toBe("user");
    expect([...(await theirs()).keys()].filter((id) => !id.startsWith("one-"))).toEqual([]);
    expect(await ws.tools().call("write_part", talk("three", 12))).not.toMatch(/not seen|the person changed/);
    expect(await clip("three-p2")).toMatchObject({ source: { inUs: 12_000_000 } });
    expect(await call("edit_timeline", { why: "Shorter", ops: [{ op: "trimClip", clipId: "two-p2", edge: "out", toFrame: end((await clip("two-p2"))!) - 5 }] })).toContain("Done");
  });

  it("is theirs when they moved most of a part and something of it stayed, also where nothing else says so any more", async () => {
    const { call, film } = await begin();
    const beats = [0, 6, 12].map((from) => ({ film, from, to: from + 2, sound: "silent" }));
    await call("write_part", { part: { id: "open", title: "open", beats } });
    const first = (await clip("open-p1"))!;
    for (const id of ["open-p3", "open-p2"]) await hand({ op: "moveClip", clipId: id, start: (await clip(id))!.start + 45 });
    const placed = (await clip("open-p2"))!.start;
    const out = { why: "x", ops: [{ op: "removeClip", clipId: "open-p2", ripple: false }] };
    expect([...(await theirs()).keys()].sort()).toEqual(["open-p2", "open-p3"]);
    expect(await call("edit_timeline", out)).toContain("Nothing was changed");
    // Laid again, what stayed is where it was and so is what they moved.
    expect(await call("revise_part", { part: "open", title: "Other" })).not.toContain("what you had adjusted");
    expect([(await clip("open-p1"))!.start, (await clip("open-p2"))!.start]).toEqual([first.start, placed]);
    // Theirs altogether: nothing tells then that the two only moved along.
    await hand({ op: "setClipFades", clipId: "open-p1", fadeInFrames: 3 }).catch(() => hand({ op: "trimClip", clipId: "open-p1", edge: "out", toFrame: end(first) - 5 }));
    expect([...(await theirs()).keys()].sort()).toEqual(["open-p1", "open-p2", "open-p3"]);
    expect(await call("edit_timeline", out)).toContain("Nothing was changed");
  });

  it("keeps the part where it begins when they hold a frame in its first shot, and what comes after the hold where it is", async () => {
    const { film } = await begin();
    const media = await heardFilm();
    ws.restart();
    const beats = [[0, 4], [6, 8], [12, 14]].map(([from, to]) => ({ film, from, to, sound: 0 }));
    await ws.tools().call("write_part", { part: { id: "open", title: "open", beats } });
    await studio((d) => {
      const made = planFreeze(d, "open-p1", 60, media);
      return made.ok ? made.edit : null;
    });
    const held = (await clips()).filter((c) => c.kind !== "graphics").map((c) => [c.id, c.start, c.duration]);
    expect(await ws.tools().call("revise_part", { part: "open", title: "Opening" })).toContain('"open" is at 0.00-');
    expect((await clips()).filter((c) => c.kind !== "graphics").map((c) => [c.id, c.start, c.duration])).toEqual(held);
  });

  it("stays Claude's where its whole part moved along, also after Claude moved one thing of it", async () => {
    const { call, film } = await begin();
    const beats = [0, 6, 12].map((from) => ({ film, from, to: from + 2, sound: "silent" }));
    for (const id of ["one", "two"]) await call("write_part", { part: { id, title: id, beats } });
    const two = (await clips()).filter((c) => c.id.startsWith("two-")).sort((a, b) => b.start - a.start);
    await hand(...two.map((c) => ({ op: "moveClip", clipId: c.id, start: c.start + 90 })));
    expect((await theirs()).size).toBe(0);
    const move = async (id: string, by: number) => call("edit_timeline", { why: "x", ops: [{ op: "moveClip", clipId: id, start: (await clip(id))!.start + by }] });
    expect(await move("two-p3", 30)).toContain("Done");
    expect((await theirs()).size).toBe(0);
    expect(await move("two-p2", 20)).toContain("Done");
    // One they move now is theirs, and only that.
    await hand({ op: "moveClip", clipId: "two-p3", start: (await clip("two-p3"))!.start + 15 });
    expect([...(await theirs()).keys()]).toEqual(["two-p3"]);
  });

  it("has less room for as long as its part is shorter, which is told, and its own length again after", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    await hand(title("mine", 10, 150));
    const short = { part: { id: "open", title: "open", beats: [{ say: "Short now.", pictures: [{ film, from: 0, sound: "silent" }] }] } };
    expect(await call("write_part", short)).toMatch(/mine, which the person made or changed, is shorter .*tell them/);
    expect((await clip("mine"))!.duration).toBeLessThan(60);
    await call("record_final_voice", {});
    await call("write_part", part(film, "open"));
    expect(await clip("mine")).toMatchObject({ start: 10, duration: 150 });
    // What they make of it while it is short is how it stays.
    await call("write_part", short);
    await hand({ op: "trimClip", clipId: "mine", edge: "out", toFrame: (await clip("mine"))!.start + 9 });
    await call("write_part", part(film, "open"));
    expect((await clip("mine"))!.duration).toBe(9);
  });

  it("stays what they put in its place under the same name", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open", { beats: [{ say: ONE, pictures: [{ film, at: 3 }] }, { say: TWO, pictures: [{ film, from: 8, sound: "silent" }] }] }));
    const held = (await clip("open-p1"))! as unknown as Cut & { mediaId: string };
    await hand({ op: "removeClip", clipId: held.id, ripple: false }, { op: "insertClip", trackId: held.track, clip: { id: held.id, kind: "still", mediaId: held.mediaId, frameUs: 5_000_000, start: held.start, duration: held.duration, sceneId: "open" } });
    for (const again of [() => call("record_final_voice", {}), () => call("revise_part", { part: "open", title: "Opening" })]) {
      expect(await again()).not.toContain("Nothing was changed");
      expect(await clip("open-p1")).toMatchObject({ kind: "still", frameUs: 5_000_000, provenance: { by: "user" } });
    }
  });

  it("is a later decision of theirs when it is an undo of what Claude did", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open"));
    await hand(title("mine", 0, 90));
    const line = (await ws.doc()).script!.sections[0].lines[0].id;
    await hand({ op: "editScriptLine", lineId: line, text: "Words of their own." });
    const ASK = "Shorten my title and my first line, please.";
    await later();
    await say(ASK);
    const shorter = { why: "Shorter", they_asked: ASK, ops: [{ op: "trimClip", clipId: "mine", edge: "out", toFrame: 60 }] };
    const reworded = { why: "Shorter", they_asked: ASK, ops: [{ op: "editScriptLine", lineId: line, text: "Their words." }] };
    for (const change of [shorter, reworded]) {
      await later();
      expect(await call("edit_timeline", change)).toContain("Done");
      await later();
      expect((await back("undo")).status).toBe("applied");
      await later();
      expect(await call("edit_timeline", change)).toContain("said that before they changed this themselves");
      // Said again, it is about what is there now.
      await say(ASK);
      await later();
      expect(await call("edit_timeline", change)).toContain("Done");
    }
  });

  it("is told when Claude's change leaves a transition of theirs on nothing, or would take out a part they named", async () => {
    const { call, film } = await begin();
    for (const id of ["open", "two"]) await call("write_part", part(film, id));
    const look = [...creativeLibraryOf([]).looks.values()].find((l) => l.recipe.kind === "transition")!;
    await studio((d) => {
      const made = planLook(d, clipsOf(d).find(({ clip: c }) => c.id === "open-p2")!.clip, look, "their-look");
      return made.ok ? made.edit : null;
    });
    expect(await call("write_part", part(film, "open", { beats: beatsOf(film, [ONE, THREE]) }))).toMatch(/the person's transition .*their-look.* is not seen any more.*tell them/);
    await hand({ op: "editScene", sceneId: "two", patch: { title: "Theirs" } });
    expect(await call("arrange_parts", { parts: ["open"] })).toContain('the name of the part "Theirs"');
    expect((await ws.doc()).storyboard!.scenes).toHaveLength(2);
  });
});

describe("what had no room in a part", () => {
  it("was taken out by nobody, also once the person changed something else, and comes back with its part", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "one", { sounds: [{ film, from: 1, at: { beat: 1 }, seconds: 2 }] }));
    await hand(quieter("one-s1"), { op: "trimClip", clipId: "one-s1", edge: "in", toFrame: 5 });
    // The second caption lies where the first was, and the first after it.
    const first = (await clip("one-c1"))!;
    await hand({ op: "moveClip", clipId: "one-c1", start: end((await clip("one-c2"))!) + 5 }, { op: "moveClip", clipId: "one-c2", start: first.start });
    const laid = await call("revise_part", { part: "one", set: [{ beat: 1, to: { say: `${ONE} Thirteen.`, pictures: [{ film, from: 0, sound: "silent" }] } }] });
    expect(laid).not.toContain("captions: One two three four five six seven eight nine ten eleven twelve. was taken out");
    await call("write_part", part(film, "one"));
    await hand({ op: "moveClip", clipId: "one-v1-1", start: 7 });
    expect(await call("record_final_voice", {})).not.toContain("was taken out on the timeline by the person");
  });
});

describe("where a part is and how often its words are heard", () => {
  const PARTS = ["zero", "one", "two"];
  const places = async () => new Map([...(await sinceLaid(ws.tools().desk, await ws.doc()))].map(([id, p]) => [id, p.slot!]));
  /** Every line of the narration once and whole, and over nothing else that is heard. */
  async function heardOnce(lines: number) {
    const takes = (await voices()) as unknown as Array<Cut & { source: { inUs: number; outUs: number } }>;
    expect(takes.map((t) => t.id)).toHaveLength(lines);
    for (const t of takes) {
      expect(t.source.inUs, t.id).toBeLessThan(40_000);
      expect(Math.abs(((t.source.outUs - t.source.inUs) * 30) / 1e6 - t.duration), t.id).toBeLessThanOrEqual(1);
    }
    const heard = [...takes, ...(await clips()).filter((c) => c.track === "t-footage")].sort((x, y) => x.start - y.start);
    for (const [i, c] of heard.entries()) if (i > 0) expect(c.start, `${heard[i - 1].id} and ${c.id}`).toBeGreaterThanOrEqual(end(heard[i - 1]));
  }

  it.each(["record_final_voice", "revise_part", "arrange_parts"])("is kept when they change the order of two lines, in the first part too (%s)", async (name) => {
    const { call, film } = await begin();
    for (const id of PARTS) await call("write_part", part(film, id));
    for (const id of ["zero", "one"]) for (const of of ["v1-1", "c1"]) await studio((d) => planReorder(d, `${id}-${of}`, "later"));
    const was = await places();
    expect([was.get("zero")!.start, was.get("one")!.start]).toEqual([0, was.get("zero")!.end]);
    const told = await call(name, name === "arrange_parts" ? { parts: PARTS } : name === "revise_part" ? { part: "zero", title: "New" } : {});
    expect(told).not.toMatch(/Nothing was changed|rejected/);
    expect((await places()).get("zero")!.start).toBe(0);
    for (const id of ["zero", "one"]) expect((await clip(`${id}-v2-1`))!.start).toBeLessThan((await clip(`${id}-v1-1`))!.start);
    await heardOnce(6);
  });

  it.each(["record_final_voice", "revise_part", "arrange_parts"])("leaves the room of a frame they hold inside the heard film that begins a part (%s)", async (name) => {
    const { film } = await begin();
    const media = await heardFilm();
    ws.restart();
    const call: ReturnType<typeof ws.tools>["call"] = (tool, args) => ws.tools().call(tool, args);
    const quote = { film, from: 2, to: 5, sound: 0 };
    for (const id of PARTS) await call("write_part", part(film, id, id === "one" ? { beats: [quote, ...beatsOf(film, [ONE, TWO])] } : {}));
    const held = (await clips()).find((c) => c.track === "t-footage")!;
    await studio((d) => {
      const made = planFreeze(d, held.id, held.start + 45, media);
      return made.ok ? made.edit : null;
    });
    const told = await call(name, name === "arrange_parts" ? { parts: PARTS } : name === "revise_part" ? { part: "one", title: "New" } : {});
    expect(told).not.toMatch(/Nothing was changed|rejected/);
    const film2 = (await clips()).filter((c) => c.track === "t-footage").sort((x, y) => x.start - y.start);
    expect(film2.map((c) => [c.kind, c.duration])).toEqual([["video", 45], ["still", 90], ["video", 45]]);
    expect(film2[0].start).toBe((await places()).get("one")!.start);
    await heardOnce(6);
    // No picture of the part is cut by the next one.
    const pictures = (await clips()).filter((c) => c.sceneId === "one" && c.track !== "t-footage" && c.kind === "video");
    expect(Math.max(...pictures.map(end))).toBe(Math.min(...(await clips()).filter((c) => c.sceneId === "two").map((c) => c.start)));
  });

  it("leaves no black behind a part when only its words on the picture were moved past its end", async () => {
    const { call, film } = await begin();
    for (const id of ["one", "two"]) await call("write_part", part(film, id));
    await hand({ op: "moveClip", clipId: "two-c2", start: (await clip("two-c2"))!.start + 40 });
    await call("arrange_parts", { parts: ["two", "one"] });
    expect((await clip("one-p1"))!.start).toBe(end((await clip("two-p2"))!));
  });

  it.each(["record_final_voice", "revise_part"])("says the last words of a take once when they had moved them past its end (%s)", async (name) => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open", { beats: beatsOf(film, [TWO, ONE]) }));
    const take = (await voices()).at(-1)!;
    await studio((d) => planSplit(d, take.id, take.start + 95));
    const piece = (await voices()).at(-1)!;
    await hand({ op: "moveClip", clipId: piece.id, start: end(take) + 10 });
    expect(await call(name, name === "revise_part" ? { part: "open", title: "New" } : {})).toMatch(new RegExp(`${piece.id}.*tell them`));
    await heardOnce(2);
  });

  it("is theirs when they move the narrator and its words of a part of one line", async () => {
    const { call, film } = await begin();
    await call("write_part", part(film, "open", { beats: beatsOf(film, [ONE]) }));
    await hand({ op: "moveClip", clipId: "open-v1-1", start: 30 }, { op: "moveClip", clipId: "open-c1", start: 30 });
    expect([...(await theirs()).keys()].sort()).toEqual(["open-c1", "open-v1-1"]);
    expect(await call("edit_timeline", { why: "x", ops: [{ op: "moveClip", clipId: "open-v1-1", start: 0 }] })).toContain("Nothing was changed");
    await call("revise_part", { part: "open", title: "New" });
    expect((await clip("open-v1-1"))!.start).toBe(30);
  });

  it.each(Array.from({ length: Number(process.env.CREATORBRIO_TEST_CUTS ?? 12) }, (_, i) => i + 1))("holds after any cuts of the narration (%i)", async (seed) => {
    const { call, film } = await begin([1.15, 0.85, 1][seed % 3]);
    const any = numbers(seed);
    const quote = { film, from: 2, to: 5, sound: 0 };
    await call("write_part", part(film, "one", { beats: [beatsOf(film, [ONE])[0], quote, beatsOf(film, [TWO])[0]] }));
    await call("write_part", part(film, "two", { beats: beatsOf(film, [THREE, ONE]) }));
    for (let n = 0; n < 3 + any(3); n++) {
      const takes = await voices();
      const c = takes[any(takes.length)];
      const inside = c.start + 1 + any(Math.max(1, c.duration - 1));
      const doc = await ws.doc();
      const made = [
        planSplit(doc, c.id, inside),
        planTrim(doc, c.id, any(2) ? "in" : "out", inside),
        planMove(doc, c.id, c.start + any(121) - 60),
        planMove(doc, c.id, c.start + any(61) - 30),
        { ops: [quieter(c.id, -any(9))] as ProductionOp[] },
      ][any(5)];
      const was = await places();
      // What the document has no room for is refused, and nothing is then different.
      if (made) await byHand(...made.ops);
      expect([...(await places())].map(([id, slot]) => [id, slot.start])).toEqual([...was].map(([id, slot]) => [id, slot.start]));
    }
    expect(await call("record_final_voice", {})).not.toMatch(/Nothing was changed|rejected|overlap/);
    await heardOnce(4);
  });
});

describe("any cut of a person's", () => {
  it.each([...Array.from({ length: Number(process.env.CREATORBRIO_TEST_CUTS ?? 12) }, (_, i) => i + 1), 26])("never stops the parts being laid again, and none of it goes untold (%i)", async (seed) => {
    const { film } = await begin([1.15, 0.85, 1][seed % 3]);
    const media = await heardFilm();
    ws.restart();
    const call: ReturnType<typeof ws.tools>["call"] = (name, args) => ws.tools().call(name, args);
    const any = numbers(seed);
    let edits = 0;
    const sounds = [{ film, from: 1, at: { beat: 1 }, seconds: 2 }];
    const orders = [[ONE, TWO], [TWO, ONE], [THREE, ONE, TWO], [ONE, THREE, TWO]];
    const talk = { film, from: 2, to: 6, sound: 0 };
    const write = (id: string) => call("write_part", part(film, id, { sounds, beats: [...(any(3) === 0 ? [talk] : []), ...beatsOf(film, orders[any(orders.length)])] }));
    for (const id of ["one", "two"]) await write(id);
    /** What each thing says or shows that a step of the person's took out of a part. */
    const removed = new Set<string>();
    const there = async () => new Map([...(await sinceLaid(ws.tools().desk, await ws.doc()))].flatMap(([id, p]) => p.things.map((t) => [`${id} ${t.key.replace(/ [#/]\d+$/, "")} ${t.id}`, t.now !== null] as const)));
    /** Where each part begins, and what of it nobody has moved. */
    const starts = async () => new Map([...(await sinceLaid(ws.tools().desk, await ws.doc()))].flatMap(([id, p]) => (p.slot ? [[id, { start: p.slot.start, still: p.things.filter((t) => t.now?.moved === 0).map((t) => t.id) }] as const] : [])));
    const byPerson = async (step: () => Promise<{ status: string }>) => {
      const before = await there();
      const [stood, where] = [await starts(), new Map((await clips()).map((c) => [c.id, c.start]))];
      if ((await step()).status === "applied") edits++;
      const after = await there();
      // Where a part begins is not moved by what they moved in it.
      const now = new Map((await clips()).map((c) => [c.id, c.start]));
      for (const [id, { start, still }] of await starts()) if (stood.has(id) && still.some((c) => where.get(c) === now.get(c) && stood.get(id)!.still.includes(c))) expect(start, id).toBe(stood.get(id)!.start);
      for (const [key, was] of before) if (was && !after.get(key)) removed.add(key.slice(0, key.lastIndexOf(" ")));
    };
    for (let round = 0; round < 5; round++) {
      for (let n = 0; n < 4; n++) {
        const all = await clips();
        if (all.length === 0) break;
        const c = all[any(all.length)];
        const inside = c.start + 1 + any(Math.max(1, c.duration - 1));
        const doc = await ws.doc();
        const freeze = planFreeze(doc, c.id, inside, media);
        const scene = doc.storyboard?.scenes[any(2)]?.id;
        const made = [
          planSplit(doc, c.id, inside),
          planTrim(doc, c.id, "in", inside),
          planTrim(doc, c.id, "out", inside + any(30)),
          planMove(doc, c.id, c.start + any(121) - 60),
          planRemove(doc, c.id),
          planReorder(doc, c.id, any(2) ? "earlier" : "later"),
          freeze.ok ? freeze.edit : null,
          { ops: [title(`theirs-${round}-${n}`, inside, 5 + any(60))] as ProductionOp[] },
          c.kind === "audio" ? { ops: [quieter(c.id, -1 - any(12))] as ProductionOp[] } : null,
          scene === undefined ? null : { ops: [{ op: "editScene", sceneId: scene, patch: { title: `Named ${round}${n}` } }] as ProductionOp[] },
          "undo" as const,
          "redo" as const,
        ][any(12)];
        // What the Studio does not offer there, or has no room for, is not done.
        if (made === "undo" || made === "redo") await byPerson(() => back(made));
        else if (made) await byPerson(() => byHand(...made.ops));
        if (any(8) === 0) ws.restart();
      }
      // Some of it Claude then changes as they ask, which makes none of it Claude's.
      const own = (await clips()).filter((c) => c.provenance.by === "user" && c.duration > 2);
      if (own.length > 0 && any(2)) {
        const c = own[any(own.length)];
        await later();
        await say("Make that one a little shorter.");
        const trim = planTrim(await ws.doc(), c.id, any(2) ? "in" : "out", c.start + 1 + any(c.duration - 1));
        if (trim) expect(await call("edit_timeline", { why: "Shorter", ops: trim.ops, they_asked: "Make that one a little shorter." })).toContain("Done");
      }
      const before = await theirs();
      const had = new Map((await clips()).map((c) => [c.id, c]));
      const scenes = (await ws.doc()).storyboard?.scenes ?? [];
      const names = new Map(scenes.map((s) => [s.id, s.title]));
      const ids = scenes.map((s) => s.id);
      const both = ids.length === 2;
      const revise = () => call("revise_part", { part: "one", ...(any(2) ? { add: [{ after: any(2), beat: { say: "Nobody knew yet.", pictures: [{ film, from: 3, sound: "silent" }] } }] } : { title: "one again" }) });
      const answer = await [both ? revise : () => write("one"), () => write("one"), () => write("two"), () => call("record_final_voice", {}), () => call("arrange_parts", { parts: any(2) ? [...ids].reverse() : ids })][any(5)]();
      const told = answer.split("\n---\n")[0];
      // A part whose words they took back by an undo is written whole, and nothing else is refused.
      if (told.includes("so its beats are not known any more")) continue;
      expect(told).not.toMatch(/Nothing was changed|rejected|overlap|inside CreatorBrio/);
      const after = await theirs();
      const now = new Map((await clips()).map((c) => [c.id, c]));
      for (const id of before.keys()) {
        if (!after.has(id)) expect(told, id).toContain(id);
        else {
          const [was, is] = [had.get(id)!, now.get(id)!];
          expect([is.kind, is.kind === "video" ? is.source.mediaId : null], id).toEqual([was.kind, was.kind === "video" ? was.source.mediaId : null]);
          // A clip they made themselves keeps its length, or it is told.
          if (id.startsWith("theirs-") && is.duration < was.duration) expect(told, id).toContain(id);
        }
      }
      for (const [, key] of told.matchAll(/^Note: (.*) was taken out on the timeline by the person and stays out/gm)) expect([...removed].some((r) => r.includes(key)), key).toBe(true);
      for (const s of (await ws.doc()).storyboard?.scenes ?? []) if (names.get(s.id)?.startsWith("Named")) expect(s.title).toBe(names.get(s.id));
    }
    expect(edits).toBeGreaterThan(5);
  });
});
