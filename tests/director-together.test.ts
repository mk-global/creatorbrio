/**
 * A person and Claude cutting the same part (#622): whatever the person did in
 * the Studio, the part can be laid again and its narration recorded, their
 * change stays on the thing they made it on, and what could not stay is told.
 * No FFmpeg, no model, no network, and no voice but a stand-in's.
 */
import { afterEach, describe, expect, it } from "vitest";

import { theirClips } from "@/lib/video/director/remember";
import type { ProductionOp } from "@/lib/video/production/changes";
import { planMove, planRemove, planReorder, planSplit, planTrim } from "@/lib/video/studio/edits";
import { planFreeze } from "@/lib/video/studio/hold-edits";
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

describe("any cut of a person's", () => {
  it.each([...Array.from({ length: Number(process.env.CREATORBRIO_TEST_CUTS ?? 12) }, (_, i) => i + 1), 26])("never stops the parts being laid again, and none of it goes untold (%i)", async (seed) => {
    const { call, film } = await begin([1.15, 0.85, 1][seed % 3]);
    const any = numbers(seed);
    let edits = 0;
    for (const id of ["one", "two"]) await call("write_part", part(film, id, { sounds: [{ film, from: 1, at: { beat: 1 }, seconds: 2 }] }));
    for (let round = 0; round < 4; round++) {
      for (let n = 0; n < 4; n++) {
        const all = await clips();
        const c = all[any(all.length)];
        const inside = c.start + 1 + any(Math.max(1, c.duration - 1));
        const doc = await ws.doc();
        const freeze = planFreeze(doc, c.id, inside, []);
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
        ][any(9)];
        // What the Studio does not offer there, or has no room for, is not done.
        if (made && (await byHand(...made.ops)).status === "applied") edits++;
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
      const theirs = async () => theirClips(ws.tools().desk, await ws.doc());
      const before = await theirs();
      const told = await [
        () => call("revise_part", { part: "one", set: [{ beat: 1, to: { say: any(2) ? ONE : `${ONE} Thirteen.`, pictures: [{ film, from: 0, sound: "silent" }] } }] }),
        () => call("write_part", part(film, "two")),
        () => call("record_final_voice", {}),
        () => call("arrange_parts", { parts: any(2) ? ["two", "one"] : ["one", "two"] }),
      ][any(4)]();
      expect(told).not.toMatch(/Nothing was changed|rejected|overlap/);
      const after = await theirs();
      for (const id of before.keys()) if (!after.has(id)) expect(told, id).toContain(id);
    }
    expect(edits).toBeGreaterThan(5);
  });
});
