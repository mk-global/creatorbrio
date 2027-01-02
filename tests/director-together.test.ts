/**
 * A person and Claude cutting the same video (#622). A part nobody else
 * changed is Claude's to lay again. Once a person changed something in it, it
 * is what its clips are: it is not laid again unless they ask, Claude edits
 * its clips around theirs, and the video's own voice is laid in place, with
 * everything at the words it was at. No FFmpeg, no model, no network, and no
 * voice but a stand-in's.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToolRefusal } from "@/lib/claude-session/read";
import { creativeLibraryOf } from "@/lib/video/picture/creative-library";
import { clipsOf } from "@/lib/video/director/describe";
import { partState } from "@/lib/video/director/remember";
import { captionTexts } from "@/lib/video/production/caption-source";
import type { ProductionOp } from "@/lib/video/production/changes";
import { planMove, planRemove, planReorder, planSplit, planTrim } from "@/lib/video/studio/edits";
import { planFreeze } from "@/lib/video/studio/hold-edits";
import { planLook } from "@/lib/video/studio/picture-edits";
import { beatsOf, end, Hands, LINES, numbers, ONE, part, quieter, silent, THREE, title, TWO, uneven, type Cut, type Saying } from "./helpers/director-hands";
import { ID, PAID_VOICE } from "./helpers/director-fixtures";

let k: Hands;
afterEach(async () => k?.ws.dispose());

const begin = async (options?: Parameters<typeof Hands.begin>[0]) => (k = await Hands.begin(options));
const own = async () => {
  for (const { source } of await k.voices()) expect((await k.ws.files.readVoice(ID, source.mediaId)) as object).toMatchObject({ voiceId: PAID_VOICE.voiceId });
};
/** A draft whose words leave no time between them, as heard ones often do. */
const touching: Saying = (voice, word, text) => (voice === PAID_VOICE.voiceId ? uneven(voice, word, text) : { length: 1, quiet: 0 });
/** Pictures in order, with where the film they show begins. */
const pictures = async () => ((await k.clips()).filter((c) => c.kind === "video") as Array<Cut & { kind: "video" }>).sort((a, b) => a.start - b.start).map((c) => ({ id: c.id, start: c.start, end: end(c), from: c.source.inUs }));
const freeze = (id: string, at: number, media: Awaited<ReturnType<Hands["heardFilm"]>>) =>
  k.studio((d) => {
    const made = planFreeze(d, id, at, media);
    return made.ok ? made.edit : null;
  });

describe("a part a person changed", () => {
  const changes: Array<[string, () => Promise<unknown>]> = [
    ["took something out of", () => k.hand({ op: "removeClip", clipId: "open-c1", ripple: false })],
    ["moved a line in", async () => k.hand({ op: "moveClip", clipId: "open-v2-1", start: (await k.clip("open-v2-1"))!.start + 3 })],
    ["set a level in", () => k.hand(quieter("open-v1-1"))],
    ["worded a line of", async () => k.hand({ op: "editScriptLine", lineId: (await k.lines())[0].id, text: "Words of their own." })],
    ["laid a title over", () => k.hand(title("mine", 20, 40))],
    ["put a transition on a shot of", () =>
      k.studio((d) => {
        const look = [...creativeLibraryOf([]).looks.values()].find((l) => l.recipe.kind === "transition")!;
        const made = planLook(d, clipsOf(d).find(({ clip }) => clip.id === "open-p2")!.clip, look, "their-look");
        return made.ok ? made.edit : null;
      })],
  ];
  it.each(changes)("is not laid again once they %s it, until they ask for that", async (_, change) => {
    await begin();
    await k.call("write_part", part(k.film, "open"));
    await k.call("write_part", part(k.film, "two"));
    await change();
    const before = await k.doc();
    const fresh = part(k.film, "open", { beats: beatsOf(k.film, [THREE]) });
    expect(await k.call("write_part", fresh)).toContain("the person made or changed");
    expect(await k.call("revise_part", { part: "open", title: "Again" })).toContain("is not laid again");
    expect(await k.doc()).toEqual(before);
    expect(await k.call("read_video", { part: "open" })).toContain("it is what its clips are");
    // The other part is Claude's as before.
    expect(await k.call("revise_part", { part: "two", title: "Again" })).toContain('"two" is at');

    const ask = "Please write the opening anew.";
    await k.say(ask);
    expect(await k.call("write_part", { ...fresh, they_asked: ask })).toContain('"open" is at 0.00');
    expect((await k.voices()).filter((v) => v.sceneId === "open")).toHaveLength(1);
    // The same words do not reach over what they do after.
    await k.hand(quieter((await k.voices())[0].id, -4));
    expect(await k.call("write_part", { ...fresh, they_asked: ask })).toContain("said that before they changed this");
  });

  it("is Claude's while all of it only moved along", async () => {
    await begin();
    const media = await k.heardFilm();
    const talk = (id: string, from = 0) => ({ part: { id, title: id, beats: [{ film: k.film, from: 2, to: 6, sound: 0 }, { say: ONE, pictures: [silent(k.film, from)] }] } });
    for (const id of ["one", "two", "three"]) await k.call("write_part", talk(id));
    const starts = await k.slots();
    await freeze("one-p1", 40, media);
    expect((await k.clip("three-p2"))!.provenance.by).toBe("user");
    expect((await k.slots()).get("three")!.start).toBe(starts.get("three")!.start + 90);
    expect((await k.theirs()).filter((id) => !id.startsWith("one-"))).toEqual([]);
    expect(await k.call("write_part", talk("three", 12))).toContain('"three" is at');
    expect(await k.clip("three-p2")).toMatchObject({ source: { inUs: 12_000_000 } });
    expect(await k.edit([{ op: "trimClip", clipId: "two-p2", edge: "out", toFrame: end((await k.clip("two-p2"))!) - 5 }])).toContain("Done");
    // An adjustment of Claude's own in a part they move later makes none of it theirs.
    await freeze("one-p1", 20, media);
    expect((await k.theirs()).filter((id) => !id.startsWith("one-"))).toEqual([]);
    expect(await k.call("revise_part", { part: "two", title: "New" })).toContain("what you had changed in its clips with edit_timeline is undone");
  });

  it("is Claude's again when they take their change back", async () => {
    await begin();
    await k.call("write_part", part(k.film, "open"));
    await k.hand({ op: "removeClip", clipId: "open-c1", ripple: false });
    expect(await k.call("revise_part", { part: "open", title: "Again" })).toContain("is not laid again");
    await k.back("undo");
    k.restart();
    expect(await k.call("revise_part", { part: "open", title: "Again" })).toContain('"open" is at');
  });

  it("is what they went back to", async () => {
    await begin();
    await k.call("write_part", part(k.film, "open"));
    await k.call("revise_part", { part: "open", set: [{ beat: 2, to: { say: TWO, pictures: [silent(k.film, 20)] } }] });
    await k.back("undo");
    expect(await k.call("read_video", { part: "open" })).toContain('"from":8');
    await k.call("revise_part", { part: "open", title: "Again" });
    expect(await k.clip("open-p2")).toMatchObject({ source: { inUs: 8_000_000 } });
  });

  it("keeps the name they gave it, and is not taken out of the video with it", async () => {
    await begin();
    for (const id of ["open", "two"]) await k.call("write_part", part(k.film, id));
    await k.hand({ op: "editScene", sceneId: "two", patch: { title: "Theirs" } });
    expect(await k.call("revise_part", { part: "two", title: "Mine" })).toContain('keeps the title the person gave it, "Theirs"');
    expect(await k.call("revise_part", { part: "two", title: "Mine too" })).toContain("keeps the title");
    expect((await k.doc()).storyboard!.scenes[1].title).toBe("Theirs");
    expect(await k.call("arrange_parts", { parts: ["open"] })).toContain('the name of the part "Theirs"');
    expect((await k.doc()).storyboard!.scenes).toHaveLength(2);
  });

  it("is not laid over what they did while it was prepared", async () => {
    await begin({ voices: false });
    await k.call("write_part", part(k.film, "open"));
    const { library } = k.ws.options;
    let meanwhile: (() => Promise<void>) | null = () => k.hand({ op: "removeClip", clipId: "open-c1", ripple: false });
    k.ws.options.library = async (id) => {
      const now = meanwhile;
      meanwhile = null;
      await now?.();
      return library(id);
    };
    k.restart();
    expect(await k.call("revise_part", { part: "open", title: "Again" })).toContain("was changed by somebody else while you wrote it");
    expect(await k.clip("open-c1")).toBeUndefined();
  });
});

describe("whose a clip is", () => {
  const ASK = "Shorten mine, please.";
  const out = (id: string) => k.edit([{ op: "removeClip", clipId: id, ripple: false }]);

  it("stays the person's after Claude changed it for them, through an undo, a cut in two and a stop", async () => {
    await begin();
    await k.hand(title("mine", 0, 90));
    await k.say(ASK);
    const trim = [{ op: "trimClip", clipId: "mine", edge: "out", toFrame: 60 }];
    expect(await k.edit(trim)).toContain("the person made");
    expect(await k.edit(trim, ASK)).toContain("Done");
    expect((await k.clip("mine"))!.provenance.by).toBe("agent");
    expect(await out("mine")).toContain("the person made");
    expect(await k.edit([{ op: "splitClip", clipId: "mine", atFrame: 30, newClipId: "mine-b" }, { op: "moveClip", clipId: "mine-b", start: 200 }], ASK)).toContain("Done");
    k.restart();
    for (const id of ["mine", "mine-b"]) expect(await out(id)).toContain("the person made");
    await k.back("undo");
    expect(await k.clip("mine-b")).toBeUndefined();
    expect(await out("mine")).toContain("the person made");
    expect(await k.edit([title("its-own", 300, 30)])).toContain("Done");
    expect(await out("its-own")).toContain("Done");
  });

  it("stays theirs in a part, laid there anew, moved along, or with a new voice under it", async () => {
    await begin();
    for (const id of ["open", "two"]) await k.call("write_part", part(k.film, id));
    await k.hand({ op: "trimClip", clipId: "open-p2", edge: "out", toFrame: (await k.clip("open-p2"))!.start + 40 }, quieter("open-v2-1"));
    await k.say(ASK);
    const { track, provenance: _own, ...mine } = (await k.clip("open-p2"))!;
    void _own;
    expect(await k.edit([{ op: "removeClip", clipId: "open-p2", ripple: false }, { op: "insertClip", trackId: track, clip: mine }], ASK)).toContain("Done");
    await k.call("record_final_voice");
    await k.call("arrange_parts", { parts: ["two", "open"] });
    expect(await k.theirs()).toEqual(["open-p2", "open-v2-1"]);
    for (const id of ["open-p2", "open-v2-1"]) expect(await out(id)).toContain("the person made");
    expect(await k.call("read_video", { part: "open" })).toMatch(/open-p2: video.*made by the person/);
  });

  it("is settled by what they said after they did it, and an undo of Claude's change is a later decision", async () => {
    await begin();
    await k.call("write_part", part(k.film, "open"));
    await k.hand(title("mine", 0, 90));
    await k.say(ASK);
    const shorter = [{ op: "trimClip", clipId: "mine", edge: "out", toFrame: 60 }];
    expect(await k.edit(shorter, ASK)).toContain("Done");
    await k.back("undo");
    expect(await k.edit(shorter, ASK)).toContain("said that before they changed this themselves");
    await k.say(ASK);
    expect(await k.edit(shorter, ASK)).toContain("Done");
  });

  it("covers what would move with a removal, their markers, and the clips of a part left out", async () => {
    await begin();
    for (const id of ["open", "two"]) await k.call("write_part", part(k.film, id));
    await k.hand({ op: "trimClip", clipId: "open-p2", edge: "out", toFrame: end((await k.clip("open-p2"))!) - 3 }, { op: "addMarker", marker: { id: "mine", fromFrame: 10, toFrame: 20, note: "Look here", kind: "note" } });
    expect(await k.edit([{ op: "removeClip", clipId: "open-p1", ripple: true }])).toContain("which would move");
    expect(await k.edit([{ op: "removeMarker", markerId: "mine" }])).toContain("the marker");
    expect(await k.call("arrange_parts", { parts: ["two"] })).toContain('the clip "open-p2"');
  });
});

describe("a line", () => {
  it("is said in other words where it is, with everything after it, in a part they changed", async () => {
    await begin();
    for (const id of ["open", "two"]) await k.call("write_part", part(k.film, id));
    const [first] = await k.lines();
    expect(await k.edit([{ op: "sayLine", lineId: first.id, say: THREE }])).toContain("revise_part");
    await k.hand({ op: "trimClip", clipId: "open-p2", edge: "in", toFrame: (await k.clip("open-p2"))!.start + 10 });
    const before = await k.places();
    expect(await k.edit([{ op: "editScriptLine", lineId: first.id, text: THREE }])).toContain("use sayLine");
    expect(await k.edit([{ op: "sayLine", lineId: first.id, say: THREE }])).toContain("Done");
    expect((await k.lines())[0].text).toBe(THREE);
    expect((await k.heard()).join(" ")).toBe([THREE, TWO, ONE, TWO].join(" "));
    const after = await k.places();
    const by = after.get("open-v2-1")![0] - before.get("open-v2-1")![0];
    expect(by).toBeLessThan(0);
    // Captions are the new words; the second line and the next part moved as one.
    expect(JSON.stringify(await k.clip("open-c1"))).toContain("indigo");
    for (const id of ["open-p2", "open-c2", "two-p1", "two-v2-1"]) expect(after.get(id), id).toEqual([before.get(id)![0] + by, before.get(id)![1]]);
    expect(await k.call("revise_part", { part: "two", title: "Still mine" })).toContain('"two" is at');
  });

  it("is the person's when they worded it, cut its voice or wrote its caption", async () => {
    await begin();
    await k.call("write_part", part(k.film, "open"));
    const [first, second] = await k.lines();
    const params = structuredClone(((await k.clip("open-c2")) as unknown as { capability: { params: { cues: Array<{ text: string }> } } }).capability.params);
    params.cues[0].text = "ALPHA";
    await k.hand({ op: "editScriptLine", lineId: first.id, text: "Words of their own." }, { op: "setGraphicParams", clipId: "open-c2", params });
    expect(await k.edit([{ op: "sayLine", lineId: first.id, say: "Words of mine." }])).toContain('the line "Words of their own."');
    expect(await k.edit([{ op: "sayLine", lineId: second.id, say: "Words of mine." }])).toContain('the clip "open-c2"');
    const ask = "Word both of them better.";
    await k.say(ask);
    expect(await k.edit([{ op: "sayLine", lineId: first.id, say: "Good words of their own." }], ask)).toContain("Done");
    expect(await k.edit([{ op: "sayLine", lineId: first.id, say: "Words of mine." }])).toContain('the line "Good words of their own."');
  });

  it("is new where it is put, with room made for it, and can go again", async () => {
    await begin();
    for (const id of ["open", "two"]) await k.call("write_part", part(k.film, id));
    await k.hand({ op: "removeClip", clipId: "open-c1", ripple: false });
    const at = (await k.clip("open-p2"))!.start;
    const before = await k.places();
    const told = await k.edit([{ op: "newLine", part: "open", at, say: "Nobody knew yet.", room: true }]);
    expect(told).toContain('"Nobody knew yet." is ');
    expect(told).toContain("nothing is seen at");
    expect((await k.heard()).join(" ")).toBe([ONE, "Nobody knew yet.", TWO, ONE, TWO].join(" "));
    expect((await k.lines()).map((l) => l.text).slice(0, 3)).toEqual([ONE, "Nobody knew yet.", TWO]);
    const by = (await k.places()).get("two-p1")![0] - before.get("two-p1")![0];
    const id = (await k.lines())[1].id;
    expect(await k.edit([{ op: "removeLine", lineId: id }, { op: "shift", from: at + by, by: -by }])).toContain("Done");
    expect(await k.places()).toEqual(before);
    expect((await k.lines()).map((l) => l.text)).toEqual([ONE, TWO, ONE, TWO]);
    // Over another line it has no place, and that is said with where.
    expect(await k.edit([{ op: "newLine", part: "open", at: 20, say: "Nobody knew yet." }])).toMatch(/would lie over each other on t-narration at 0\.67/);
  });
});

describe("steps together", () => {
  it("are judged by what comes out, and named when it cannot be", async () => {
    await begin();
    await k.call("write_part", part(k.film, "open"));
    const [a, b] = [(await k.clip("open-p1"))!, (await k.clip("open-p2"))!];
    await k.hand(title("mine", a.start, 30));
    const before = await k.doc();
    expect(await k.edit([{ op: "moveClip", clipId: "open-p2", start: 0 }])).toMatch(/"open-p[12]" and "open-p[12]" would lie over each other on t-images/);
    expect(await k.edit([{ op: "moveClips", clipIds: ["open-p1"], by: -10 }])).toContain("before the video does");
    expect(await k.doc()).toEqual(before);
    // The same place taken and freed in one step, in whichever order.
    expect(await k.edit([{ op: "moveClip", clipId: "open-p2", start: 0 }, { op: "moveClip", clipId: "open-p1", start: b.duration }])).toContain("Done");
    expect((await pictures()).map((p) => [p.id, p.start])).toEqual([["open-p2", 0], ["open-p1", b.duration]]);
    const there = await k.places();
    expect(await k.edit([{ op: "shift", from: 0, by: 12 }])).toContain("nothing is seen at 0.00-0.40 s");
    for (const [id, [start, length]] of await k.places()) expect([start, length]).toEqual([there.get(id)![0] + 12, there.get(id)![1]]);
    expect(await k.theirs()).toEqual(["mine"]);
  });
});

describe("the video's own voice", () => {
  it("leaves two shots in the order they gave them, and the parts where they begin", async () => {
    await begin();
    await k.call("write_part", part(k.film, "zero"));
    await k.call("write_part", { part: { id: "one", title: "one", beats: [[0, 3], [6, 11]].map(([from, to]) => ({ film: k.film, from, to, sound: "silent" })) } });
    await k.call("write_part", part(k.film, "two"));
    const starts = await k.slots();
    await k.studio((d) => planReorder(d, "one-p1", "later"));
    expect(await k.slots()).toEqual(starts);
    expect(await k.call("record_final_voice")).not.toContain("Note");
    const shown = await pictures();
    expect(shown.map((p) => p.id)).toEqual(["zero-p1", "zero-p2", "one-p2", "one-p1", "two-p1", "two-p2"]);
    for (const [i, p] of shown.entries()) expect(p.start).toBe(i === 0 ? 0 : shown[i - 1].end);
    await own();
  });

  it("keeps the order of two lines they changed, and what they took from the opening", async () => {
    await begin();
    for (const id of ["zero", "one"]) await k.call("write_part", part(k.film, id, { beats: beatsOf(k.film, LINES) }));
    for (const of of ["v1-1", "c1", "p1"]) await k.studio((d) => planReorder(d, `one-${of}`, "later"));
    // The first line and its shot go, and the rest is pulled to the beginning.
    const gone = (await k.clip("zero-p2"))!.start;
    const rest = (await k.clips()).filter((c) => c.start >= gone).sort((a, b) => a.start - b.start);
    await k.hand(...["zero-v1-1", "zero-c1", "zero-p1"].map((clipId) => ({ op: "removeClip", clipId, ripple: false })), ...rest.map((c) => ({ op: "moveClip", clipId: c.id, start: c.start - gone })));
    const words = await k.heard();
    expect(await k.call("record_final_voice")).toContain("its recording was taken out");
    expect(await k.heard()).toEqual(words);
    expect((await k.slots()).get("zero")!.start).toBe(0);
    await own();
    // Nobody pays for a line that is not said.
    expect(k.ws.engine.requests.filter((r) => r.voiceId === PAID_VOICE.voiceId).map((r) => r.text).sort()).toEqual([TWO, THREE, ONE].sort());
    expect(await k.call("arrange_parts", { parts: ["one", "zero"] })).not.toContain("Nothing was changed");
    expect((await k.slots()).get("one")!.start).toBe(0);
  });

  it("keeps level, caption, cut and place of what they changed, each at the words it was at", async () => {
    await begin();
    await k.call("write_part", part(k.film, "open"));
    const [draft, second] = await k.voices();
    await k.studio((d) => planSplit(d, draft.id, draft.start + 50));
    const params = structuredClone(((await k.clip("open-c2")) as unknown as { capability: { params: { cues: Array<{ text: string }> } } }).capability.params);
    params.cues[0].text = "ALPHA";
    await k.hand(quieter(second.id, -7), { op: "setGraphicParams", clipId: "open-c2", params }, title("mine", second.start + 6, 20));
    const [words, count] = [await k.heard(), (await k.voices()).length];
    const told = await k.call("record_final_voice");
    expect(told).toContain("was cut by hand, and is cut at the same words");
    const now = await k.voices();
    expect(now).toHaveLength(count);
    expect(await k.heard()).toEqual(words);
    expect(now.at(-1)).toMatchObject({ id: second.id, gainDb: [{ frame: 0, value: -7 }] });
    expect(JSON.stringify(await k.clip("open-c2"))).toContain("ALPHA");
    expect((await k.clip("open-c2"))!.start).toBe(now.at(-1)!.start);
    expect((await k.clip("mine"))!.duration).toBe(20);
    expect((await k.clip("mine"))!.start - now.at(-1)!.start).toBeGreaterThan(0);
    expect(await k.theirs()).toEqual(expect.arrayContaining(["mine", "open-c2", second.id]));
    await own();
    // Laid once, there is nothing left to do.
    const { revision } = await k.doc();
    await k.call("record_final_voice");
    expect((await k.doc()).revision).toBe(revision);
  });

  it("is laid again in a part an undo took back to the draft, also when another part says the same", async () => {
    await begin();
    for (const id of ["open", "two"]) await k.call("write_part", part(k.film, id));
    await k.call("record_final_voice", { parts: ["two"] });
    await k.call("record_final_voice", { parts: ["open"] });
    await k.back("undo");
    await k.hand(quieter("open-v1-1"));
    await k.call("record_final_voice");
    await own();
  });

  it("says a line they worded as they worded it, captions too", async () => {
    await begin();
    await k.call("write_part", part(k.film, "open", { beats: [{ say: ONE, pauses: [{ after: "six", seconds: 0.5 }], pictures: [silent(k.film, 0)] }] }));
    await k.hand({ op: "editScriptLine", lineId: (await k.lines())[0].id, text: "Words of their own." });
    await k.call("record_final_voice");
    expect((await k.heard()).join(" ")).toBe("Words of their own.");
    expect(JSON.stringify(await k.clip("open-c1"))).toContain("their own");
    await own();
  });

  it("lets a frame they hold inside a quote stand, also where the quote ends its part", async () => {
    await begin();
    const media = await k.heardFilm();
    const quote = { film: k.film, from: 2, to: 5, sound: 0 };
    await k.call("write_part", part(k.film, "zero"));
    await k.call("write_part", part(k.film, "one", { beats: [...beatsOf(k.film, [ONE]), quote] }));
    await k.call("write_part", part(k.film, "two", { beats: [quote, ...beatsOf(k.film, [TWO])] }));
    const talks = async () => (await k.clips()).filter((c) => c.track === "t-footage").sort((a, b) => a.start - b.start);
    const [first, next] = await talks();
    await freeze(next.id, next.start, media);
    await freeze(first.id, first.start + 45, media);
    const held = (await talks()).map((c) => [c.kind, c.duration]);
    for (const again of [() => k.call("record_final_voice"), () => k.call("arrange_parts", { parts: ["two", "one", "zero"] }), () => k.call("arrange_parts", { parts: ["zero", "one", "two"] })]) {
      expect(await again()).not.toMatch(/Nothing was changed|Note/);
      expect((await talks()).map((c) => [c.kind, c.duration]).sort()).toEqual([...held].sort());
    }
    expect((await talks()).map((c) => [c.kind, c.duration])).toEqual(held);
    expect((await k.heard()).join(" ")).toBe([ONE, TWO, ONE, TWO].join(" "));
  });

  it("keeps shots a frame long, however much quicker it is", async () => {
    for (const at of [23, 29, 41]) {
      await begin({ rate: 1.25 });
      await k.call("write_part", part(k.film, "open"));
      await k.studio((d) => planSplit(d, "open-p1", at));
      const right = (await pictures())[1];
      await k.studio((d) => planSplit(d, right.id, at + 1));
      const before = (await pictures()).map((p) => p.id);
      expect(await k.call("record_final_voice")).not.toMatch(/Nothing was|Note/);
      const shown = await pictures();
      expect(shown.map((p) => p.id)).toEqual(before);
      for (const [i, p] of shown.entries()) expect(p.start).toBe(i === 0 ? 0 : shown[i - 1].end);
      await k.ws.dispose();
    }
  });

  it("leaves a line they put in the pause of another there, in a slower voice", async () => {
    await begin({ rate: 0.8 });
    await k.call("write_part", part(k.film, "open", { beats: [{ say: ONE, pauses: [{ after: "six", seconds: 3.5 }], captions: false, pictures: [silent(k.film, 0)] }, { say: TWO, captions: false, pictures: [silent(k.film, 8)] }] }));
    const [first, , other] = await k.voices();
    await k.studio((d) => planMove(d, other.id, end(first) + 2));
    const words = await k.heard();
    expect(words.slice(6, 8)).toEqual(["Alpha", "beta"]);
    expect(await k.call("record_final_voice")).not.toContain("Nothing was");
    expect(await k.heard()).toEqual(words);
    await own();
  });

  it.each([0, 1.5])("comes in on the words of a draft nobody spoke (a pause of %i s)", async (seconds) => {
    await begin({ voices: false, saying: uneven });
    const shots = ["four", "seven", "eleven"];
    await k.call("write_part", part(k.film, "open", { beats: [{ say: ONE, ...(seconds ? { pauses: [{ after: "six", seconds }] } : {}), pictures: [silent(k.film, 0), ...shots.map((on_words, i) => ({ ...silent(k.film, 3 * i + 3), on_words }))] }] }));
    expect(await k.voices()).toEqual([]);
    k.onlyOwnVoice();
    await k.call("record_final_voice");
    const said = await k.spoken();
    expect((await pictures()).slice(1).map((p) => p.start)).toEqual(shots.map((word) => said.find((w) => w.text === word)!.frame));
  });

  it("gives way to no more captions than those of the words it replaces", async () => {
    await begin();
    await k.call("write_part", part(k.film, "open"));
    const cues = (text: string, to: number) => ({ preset: "sentence", position: "raised", wrap: "balanced", voice: "narrator", accent: "#ff0000", cues: [{ start: 0, end: to, text }] });
    await k.studio((d) => planSplit(d, "open-c1", 60));
    const [one, two] = (await k.clips()).filter((c) => c.track === "t-captions").sort((a, b) => a.start - b.start);
    // They word the line and its two captions, and pull the next line's caption over its end.
    await k.hand(
      { op: "editScriptLine", lineId: (await k.lines())[0].id, text: "Words of their own, all of them." },
      { op: "setGraphicParams", clipId: one.id, params: cues("WORDS of their own", 50) },
      { op: "trimClip", clipId: two.id, edge: "out", toFrame: 100 },
      { op: "setGraphicParams", clipId: two.id, params: cues("ALL of them!", 30) },
      { op: "moveClip", clipId: "open-c2", start: 104 }
    );
    await k.call("record_final_voice");
    expect(wordsShown(await k.clips())).toEqual(["ALL of them!", TWO, "WORDS of their own"]);
    // Captions they only moved say the line's new words.
    await k.ws.dispose();
    await begin();
    await k.call("write_part", part(k.film, "open"));
    await k.studio((d) => planTrim(d, "open-c1", "out", 100));
    await k.studio((d) => planMove(d, "open-c2", 104));
    await k.hand({ op: "editScriptLine", lineId: (await k.lines())[0].id, text: "Words of their own." });
    await k.call("record_final_voice");
    expect(wordsShown(await k.clips())).toEqual([TWO, "Words of their own."]);
  });

  it.each([
    ["more words", `${ONE.slice(0, -1)}, and then thirteen.`, false],
    ["a comma", ONE.replace("six", "six,"), false],
    ["more words, over captions they cut", `So: ${ONE}`, true],
    ["other words, over captions they cut", "Words of their own, all of them.", true],
  ])("captions a line that they gave %s with all it says", async (_, text, cut) => {
    for (const silentDraft of [false, true]) {
      await begin(silentDraft ? { voices: false } : {});
      await k.call("write_part", part(k.film, "open"));
      if (cut) await k.studio((d) => planSplit(d, "open-c1", 30));
      await k.hand({ op: "editScriptLine", lineId: (await k.lines())[0].id, text });
      if (silentDraft) k.onlyOwnVoice();
      await k.call("record_final_voice");
      expect(wordsShown(await k.clips())).toEqual([TWO, text].sort());
      expect((await k.heard()).join(" ")).toBe(`${text} ${TWO}`);
      expect((await k.voices())[0].start).toBe(0);
      await k.ws.dispose();
    }
    await begin();
  });

  it("keeps a pause, and the level they set after it, where it leaves no quiet itself", async () => {
    const runsOn: Saying = (voice, word) => ({ length: 1, quiet: voice === PAID_VOICE.voiceId && word === 5 ? 0 : 120 });
    await begin({ rate: 1, saying: runsOn });
    await k.call("write_part", part(k.film, "open", { beats: [{ say: ONE, pauses: [{ after: "six", seconds: 1 }], pictures: [silent(k.film, 0)] }] }));
    const [first, second] = await k.voices();
    await k.hand(quieter(second.id, -9));
    const quiet = second.start - end(first);
    expect(await k.call("record_final_voice")).toContain("a pause where this voice leaves no quiet");
    const now = await k.voices();
    expect(now.map((v) => [v.id, v.gainDb[0].value])).toEqual([[first.id, 0], [second.id, -9]]);
    expect(now[1].start - end(now[0])).toBe(quiet);
    expect((await k.heard()).join(" ")).toBe(ONE);
    expect(await k.theirs()).toEqual([second.id]);
  });

  it("keeps pictures on their words beside a cut at the beginning of a word", async () => {
    let cut = 0;
    for (const nth of [2, 4, 5, 6, 8]) {
      await begin({ saying: touching });
      const shots = ["three", "five", "eight", "ten"];
      await k.call("write_part", part(k.film, "open", { beats: [{ say: ONE, pictures: [silent(k.film, 0), ...shots.map((on_words, i) => ({ ...silent(k.film, 3 * i + 3), on_words }))] }] }));
      const at = (await k.spoken())[nth].frame;
      // The Studio cuts nowhere the sound would be off by more than half a frame.
      if ((await k.byHand(...planSplit(await k.doc(), "open-v1-1", at)!.ops)).status === "applied") cut++;
      expect(await k.call("record_final_voice")).not.toContain("Nothing was");
      const said = await k.spoken();
      expect(said.map((w) => w.text).join(" ")).toBe(ONE);
      for (const [i, p] of (await pictures()).slice(1).entries()) expect(Math.abs(p.start - said.find((w) => w.text === shots[i])!.frame), shots[i]).toBeLessThanOrEqual(1);
      await k.ws.dispose();
    }
    expect(cut).toBeGreaterThan(1);
    await begin();
  });

  it("takes out a pause, moves one and sets a level when Claude asks for it, and says what it did not do", async () => {
    await begin();
    const pauses = [{ after: "six", seconds: 1 }];
    const spec = part(k.film, "open", { beats: [{ say: ONE, pauses, pictures: [silent(k.film, 0)] }] });
    await k.call("write_part", spec);
    // The part is the person's to keep, the line is not.
    await k.hand(title("mine", 5, 20));
    await k.studio((d) => planTrim(d, "open-p1", "out", 40));
    const lineId = (await k.lines())[0].id;
    expect(await k.voices()).toHaveLength(2);
    expect(await k.edit([{ op: "sayLine", lineId, pauses: [], voice_db: -4 }])).not.toMatch(/Nothing was|quiet/);
    expect((await k.voices()).map((v) => v.gainDb[0].value)).toEqual([-4]);
    expect(await k.edit([{ op: "sayLine", lineId, pauses: [{ after: "four", seconds: 1 }] }])).not.toMatch(/Nothing was|quiet/);
    const [first, second] = await k.voices();
    expect((await k.spoken()).find((w) => w.text === "five")!.frame).toBeGreaterThanOrEqual(second.start);
    expect(second.start - end(first)).toBeGreaterThan(10);
    // Cut by hand, it stays cut, and Claude is told.
    await k.studio((d) => planSplit(d, first.id, first.start + 12));
    const ask = "Take that pause out.";
    await k.say(ask);
    expect(await k.edit([{ op: "sayLine", lineId, pauses: [] }], ask)).toContain("were not made, because it was cut by hand");
  });

  it("is never paid for a line that could not be laid", async () => {
    await begin({ voices: false });
    expect(await k.call("write_part", part(k.film, "open", { beats: [{ say: ONE, pauses: [{ after: "thirteen", seconds: 1 }], pictures: [silent(k.film, 0)] }] }))).toContain('does not say "thirteen"');
  });

  it("speaks a line of a silent draft that they worded with its captions, and names captions of theirs over other words", async () => {
    await begin({ voices: false });
    await k.call("write_part", part(k.film, "open"));
    const lineId = (await k.lines())[0].id;
    const cues = (text: string) => ({ preset: "sentence", position: "raised", wrap: "balanced", voice: "narrator", accent: "#ff0000", cues: [{ start: 0, end: 20, text }] });
    await k.hand({ op: "editScriptLine", lineId, text: "Words of their own." }, { op: "setGraphicParams", clipId: "open-c1", params: cues("Words of their own.") });
    k.onlyOwnVoice();
    await k.call("record_final_voice");
    expect((await k.heard()).join(" ")).toBe(`Words of their own. ${TWO}`);
    expect(wordsShown(await k.clips())).toEqual([TWO, "Words of their own."]);
    await k.hand({ op: "setGraphicParams", clipId: "open-c1", params: cues("A joke of theirs") });
    await k.hand({ op: "editScriptLine", lineId, text: "Other words again." });
    expect(await k.call("record_final_voice")).toContain('"open-c1", captions of the person\'s, show words');
  });

  it("is rehearsed before it is paid for, and keeps how the person wrote down what the film says", async () => {
    await begin();
    await k.call("write_part", part(k.film, "open", { beats: [...beatsOf(k.film, [ONE]), { film: k.film, from: 12.4, to: 13.9, quote: "Open the door, Theo." }] }));
    const quoted = (await k.lines()).find((l) => l.speaker !== "narrator")!;
    await k.hand({ op: "editScriptLine", lineId: quoted.id, text: "Open the door, Theo!" });
    const paid = () => k.ws.engine.requests.filter((r) => r.voiceId === PAID_VOICE.voiceId).length;
    const { desk } = k.tools;
    const rehearse = vi.spyOn(Object.getPrototypeOf(desk) as typeof desk, "rehearse").mockRejectedValueOnce(new ToolRefusal("Nothing was changed: it has no place."));
    expect(await k.call("record_final_voice")).toContain("it has no place");
    expect(paid()).toBe(0);
    rehearse.mockRestore();
    await k.call("record_final_voice");
    expect(paid()).toBe(1);
    expect((await k.lines()).map((l) => l.text)).toEqual([ONE, "Open the door, Theo!"]);
  });

  it("is laid into a long video in which every part was touched", async () => {
    await begin();
    const many = Array.from({ length: 40 }, (_, i) => `p${i}`);
    for (const [i, id] of many.entries()) await k.call("write_part", part(k.film, id, { beats: [...beatsOf(k.film, [LINES[i % 3], LINES[(i + 1) % 3], LINES[(i + 2) % 3]]), ...Array.from({ length: 4 }, (_, n) => ({ film: k.film, from: n * 4, to: n * 4 + 3, sound: "silent" }))] }));
    for (const id of many) await k.hand(quieter(`${id}-v2-1`, -5));
    const [words, count] = [await k.heard(), (await k.clips()).length];
    expect((await k.slots()).get("p39")!.end / 30).toBeGreaterThan(15 * 60 - 60);
    expect(await k.call("record_final_voice")).toContain("120 of 120 lines");
    expect(await k.heard()).toEqual(words);
    expect(await k.clips()).toHaveLength(count);
  }, 120_000);
});

/** What captions show, whatever order they are in. */
const wordsShown = (clips: readonly Cut[]) => clips.flatMap((c) => (c.kind === "graphics" && captionTexts(c) ? [captionTexts(c)!.join(" ")] : [])).sort();
const SEEDS = Array.from({ length: Number(process.env.CREATORBRIO_TEST_CUTS ?? 20) }, (_, i) => i + 1 + Number(process.env.CREATORBRIO_TEST_FROM ?? 0));

describe("any cut of a person's", () => {
  it.each(SEEDS)("stands whatever Claude does after it (%i)", async (seed) => {
    // Some voices are as uneven as real ones, some drafts are silent, and some people word the lines.
    const [unspoken, words] = [seed % 5 === 4, seed % 4 === 3];
    await begin({ rate: [1.15, 0.85, 1][seed % 3], ...(seed % 6 === 1 ? { saying: touching } : seed % 2 ? { saying: uneven } : {}), ...(unspoken ? { voices: false } : {}) });
    const media = await k.heardFilm();
    const any = numbers(seed);
    const talk = { film: k.film, from: 2, to: 6, sound: 0 };
    const orders = [[ONE, TWO], [TWO, ONE], [THREE, ONE, TWO], [ONE, THREE, TWO]];
    const sounds = [{ film: k.film, from: 1, at: { beat: 1 }, seconds: 2 }];
    /** With a pause, and with shots that come in on words, now and then. */
    const told = (beat: ReturnType<typeof beatsOf>[number]) => {
      const [, , third, , fifth] = beat.say.replace(".", "").split(" ");
      return { ...beat, ...(any(4) === 0 ? { pauses: [{ after: third, seconds: 1 }] } : {}), ...(any(2) ? { pictures: [...beat.pictures, { ...silent(k.film, 11), on_words: fifth }] } : {}) };
    };
    const worded = ({ id, text }: { id: string; text: string }) => ({ lineId: id, text: ["Words of their own.", "They said so, and they said it twice, and then once more.", `${text.slice(0, -1)}, and so on.`, `So: ${text}`][any(4)] });
    const spec = (id: string) => part(k.film, id, { ...(any(2) ? { sounds } : {}), beats: [...(any(3) === 0 ? [talk] : []), ...beatsOf(k.film, orders[any(orders.length)]).map(told), ...(any(3) === 0 ? [talk] : [])] });
    const parts = ["one", "two", "three"];
    for (const id of parts) await k.call("write_part", spec(id));
    let edits = 0;
    /** What each part is. */
    const states = async () => {
      const doc = await k.doc();
      return new Map(parts.map((id) => [id, partState(doc, id)] as const));
    };
    /** What Claude left each part as, ever: an undo brings one of these back. */
    const left = new Map([...(await states())].map(([id, state]) => [id, new Set([state])] as const));
    const narrated = (doc: Awaited<ReturnType<Hands["doc"]>>) => (doc.script?.sections ?? []).flatMap((o) => o.lines).filter((l) => l.speaker === "narrator");
    /** What each line said whenever Claude had done something. */
    const texts = new Map<string, Set<string>>();
    const noted = async (spoken = true) => {
      for (const { id, text } of narrated(await k.doc())) if (spoken || [ONE, TWO, THREE].includes(text)) texts.set(id, (texts.get(id) ?? new Set()).add(text));
    };
    await noted();
    for (let round = 0; round < 5; round++) {
      for (let n = 0; n < 3; n++) {
        const all = await k.clips();
        const c = all[any(all.length)];
        const begins = c.track === "t-narration" && any(2) ? (await k.spoken()).map((w) => w.frame).filter((f) => f > c.start && f < end(c)) : [];
        const inside = begins.length > 0 ? begins[any(begins.length)] : c.start + 1 + any(Math.max(1, c.duration - 1));
        const doc = await k.doc();
        const hold = planFreeze(doc, c.id, inside, media);
        const lines = narrated(doc);
        const made = [
          planSplit(doc, c.id, inside),
          planTrim(doc, c.id, any(2) ? "in" : "out", inside),
          planTrim(doc, c.id, "out", inside + any(30)),
          planMove(doc, c.id, c.start + any(121) - 60),
          planRemove(doc, c.id),
          planReorder(doc, c.id, any(2) ? "earlier" : "later"),
          hold.ok ? hold.edit : null,
          { ops: [title(`theirs-${round}-${n}`, inside, 5 + any(60))] as ProductionOp[] },
          c.kind === "audio" ? { ops: [quieter(c.id, -1 - any(12))] as ProductionOp[] } : null,
          "sliver" as const,
          words && lines.length > 0 ? { ops: [{ op: "editScriptLine", ...worded(lines[any(lines.length)]) }] as ProductionOp[] } : null,
          "undo" as const,
          "redo" as const,
        ][any(13)];
        if (made === "undo" || made === "redo") await k.back(made);
        else if (made === "sliver") {
          // Cut twice, a frame apart.
          for (const at of [inside, inside + 1]) {
            const here = (await k.clips()).find((o) => o.track === c.track && o.start < at && end(o) > at);
            const cut = here && planSplit(await k.doc(), here.id, at);
            if (cut && (await k.byHand(...cut.ops)).status === "applied") edits++;
          }
        }
        else if (made && (await k.byHand(...made.ops)).status === "applied") edits++;
        if (any(8) === 0) k.restart();
      }

      const before = { doc: await k.doc(), clips: new Map((await k.clips()).map((c) => [c.id, c])), theirs: await k.theirs(), said: await k.spoken(), shown: await pictures(), slots: await k.slots(), states: await states() };
      const touched = (id: string) => !left.get(id)!.has(before.states.get(id)!);
      const scenes = (before.doc.storyboard?.scenes ?? []).map((s) => s.id);
      if (scenes.length === 0) break;
      const act = any(5);
      /** Every line was spoken, so what is heard can be compared. */
      const drafted = !unspoken || before.said.length === narrated(before.doc).flatMap((l) => l.text.split(" ")).length;
      if (act === 0 && unspoken) k.onlyOwnVoice();
      const again = narrated(before.doc)[any(Math.max(1, narrated(before.doc).length))];
      const paced = [{}, { pauses: [] }, { pauses: [{ after: again?.text.split(" ")[1], seconds: 0.8 }] }, { say: "Claude says it so." }][any(4)];
      const given = await [
        () => k.call("record_final_voice"),
        () => k.call("write_part", spec(scenes[any(scenes.length)])),
        () => k.call("arrange_parts", { parts: [...scenes.slice(1), scenes[0]] }),
        () => k.edit([{ op: "shift", from: any(400), by: 1 + any(60) }]),
        () => k.edit([{ op: "sayLine", lineId: again?.id ?? "none", ...paced }]),
      ][act]();
      const answer = given.split("\n---\n")[0];
      expect(answer).not.toMatch(/rejected|inside CreatorBrio|must be/);
      if (answer.includes("Nothing was changed")) {
        expect(await k.doc()).toEqual(before.doc);
        // Only what is theirs, or has no place, is refused, and never the video's own voice.
        expect(act === 0 ? answer : "").toBe("");
        expect(answer).toMatch(act === 1 ? /the person made or changed|would lie over|before the video does/ : act === 4 ? /the person made or changed|would lie over|revise_part|not known how|no line of|was written/ : /would lie over|before the video does/);
        continue;
      }
      const now = new Map((await k.clips()).map((c) => [c.id, c]));
      const after = await states();
      if (act === 1) for (const id of parts) if (after.get(id) !== before.states.get(id)) expect(touched(id), id).toBe(false);
      // Everything of theirs is there, shows the same, and is theirs.
      for (const id of before.theirs) {
        const [was, is] = [before.clips.get(id)!, now.get(id)!];
        // A piece of a line they worded anew goes with the words it said, and that is told.
        if (words && !is && was.kind === "audio" && answer.includes(`"${id}", a piece of`)) continue;
        // Pieces of a line's caption are one again once the line has other words.
        const showed = wordsShown([was])[0];
        if (words && !is && showed && narrated(before.doc).some((l) => [...texts.get(l.id)!].some((t) => t !== l.text && t.includes(showed)))) continue;
        expect(is, id).toBeDefined();
        expect(is.kind, id).toBe(was.kind);
        if (was.kind === "video" && is.kind === "video") expect(is.source.inUs, id).toBe(was.source.inUs);
      }
      expect(await k.theirs()).toEqual(expect.arrayContaining(before.theirs.filter((id) => now.has(id))));
      /** What a line said before is shown no more, unless Claude is told of it. */
      const oldWordsGone = (id: string) => {
        const scene = before.doc.storyboard!.scenes.find((o) => o.scriptLineIds.includes(id))!.id;
        const shownThere = wordsShown([...now.values()].filter((c) => c.sceneId === scene));
        if (!/captions (of the person's|away from)/.test(answer)) expect(shownThere.filter((t) => texts.get(id)!.has(t))).toEqual([]);
      };
      if (act === 4 && "say" in paced && !answer.includes("nobody says") && !texts.get(again.id)!.has(paced.say!)) {
        oldWordsGone(again.id);
        texts.get(again.id)!.add(paced.say!);
      }
      if (act === 0) {
        const said = await k.spoken();
        if (drafted && !words) {
          expect(said.map((w) => w.text)).toEqual(before.said.map((w) => w.text));
          // What came in on a word still does.
          for (const p of before.shown) {
            const word = before.said.findIndex((w) => w.frame === p.start);
            if (word >= 0) expect(Math.abs(now.get(p.id)!.start - said[word].frame), `${p.id} on "${said[word].text}"`).toBeLessThanOrEqual(3);
          }
        }
        // A line they worded since is heard as they worded it, and its old words are shown no more.
        for (const { id, text } of narrated(await k.doc())) {
          const earlier = texts.get(id)!;
          if (!earlier.has(text) && !answer.includes("nobody says")) {
            let at = 0;
            for (const w of said) if (w.text === text.split(" ")[at]) at++;
            expect(at, `"${text}" is heard`).toBe(text.split(" ").length);
            oldWordsGone(id);
          }
        }
        await own();
        // Pictures are in the same order, and those that met still do.
        const shown = await pictures();
        expect(shown.map((p) => p.id)).toEqual(before.shown.map((p) => p.id));
        for (const [i, p] of before.shown.entries()) if (i > 0 && p.start === before.shown[i - 1].end && !answer.includes("is over")) expect(shown[i].start, p.id).toBe(shown[i - 1].end);
      }
      if (act === 4 && !("say" in paced) && !words) {
        expect((await k.spoken()).map((w) => w.text)).toEqual(before.said.map((w) => w.text));
        expect((await pictures()).map((p) => p.id)).toEqual(before.shown.map((p) => p.id));
      }
      // No word on the picture is shown twice or goes without a word of it.
      if (act !== 1 && !(act === 4 && "say" in paced) && !words && !answer.includes("no room for all")) expect(wordsShown([...now.values()])).toEqual(wordsShown([...before.clips.values()]));
      if (act === 2) expect(after).toEqual(before.states);
      for (const id of parts) if (!touched(id)) left.get(id)!.add(after.get(id)!);
      // Words of theirs are only said by the next voice.
      await noted(act === 0);
    }
    expect(edits).toBeGreaterThan(0);
  });
});
