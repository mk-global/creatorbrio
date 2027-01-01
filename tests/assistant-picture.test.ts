/**
 * What the assistant can put on a video's picture (#615): transitions,
 * effects and motion graphics asked for in words. The plan and the timeline
 * are synthetic; nothing is drawn here.
 */
import { describe, expect, it } from "vitest";

import { readChange, work, type Change, type Finder, type Refs } from "@/lib/video/assistant/changes";
import { digest, refsOf } from "@/lib/video/assistant/digest";
import { changedScenes, draftOf, draftOps } from "@/lib/video/assistant/draft";
import { creativeLibraryOf, libraryInWords } from "@/lib/video/assistant/looks";
import { placed, placesShown, placesWanted } from "@/lib/video/assistant/places";
import { replacedBy, unchanged } from "@/lib/video/assistant/unchanged";
import { looksOf, shortlist, type Look } from "@/lib/video/picture/catalogue";
import { applyChangeSet, applyToHistory, createHistory, realizationDigest, undo, type ProductionHistory, type ProductionOp } from "@/lib/video/production/changes";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { EffectEdit, EffectRecipe, PictureEdit, TransitionRecipe } from "@/types/picture";
import type { Production, VideoClip } from "@/types/production";

const AT = "2027-01-01T10:00:00.000Z";
const FILM = "a".repeat(64);
const LINES: Array<[string, string]> = [["line-1", "The bakery opens at four."], ["line-2", "Then the oven fails."], ["line-3", "Nobody hears of it until noon."]];

function apply(history: ProductionHistory, ops: ProductionOp[], by: "user" | "system" = "user", id = `cs-${history.current.revision}`): ProductionHistory {
  const out = applyToHistory(history, { id, baseRevision: history.current.revision, at: AT, by, summary: "Synthetic", ops });
  if (out.result.status !== "applied") throw new Error(JSON.stringify(out.result));
  return out.history;
}
const scene = (id: string, lineIds: string[]) => ({
  id, title: `Title of ${id}`, purpose: "point" as const, scriptLineIds: lineIds, durationTargetMs: { min: 4_000, max: 4_000 },
  visual: { mode: "title-card" as const, description: "Synthetic", layers: [] }, audio: { sfx: [] }, captions: { emphasisWordIds: [] }, slots: [], frames: [],
});

/** Three scenes, a line each; the first shows two shots, the others one. */
function video(): ProductionHistory {
  const created = createHistory(newAutopilotProduction({ id: "prod-bakery", name: "The bakery", instruction: "A bakery's worst morning.", brandId: "default", format: "youtube", at: AT, fromCollection: true }));
  if (!created.ok) throw new Error(JSON.stringify(created.result));
  const history = apply(created.history, [
    { op: "addMedia", media: { mediaId: FILM, role: "b-roll", label: "Film" } },
    { op: "initScript", origin: "generated" },
    { op: "addScriptSection", section: { id: "sec-1", role: "hook", lines: [] }, afterSectionId: null },
    ...LINES.map(([id, text], i): ProductionOp => ({ op: "insertScriptLine", sectionId: "sec-1", afterLineId: i === 0 ? null : LINES[i - 1][0], line: { id, speaker: "narrator", text, claimIds: [], estimatedMs: 3_000 } })),
    { op: "initStoryboard", storyboardId: "board-1" },
    ...LINES.map(([id], i): ProductionOp => ({ op: "addScene", scene: scene(`scene-${i + 1}`, [id]), afterSceneId: i === 0 ? null : `scene-${i}` })),
    { op: "setStoryStructure", structure: { pattern: "story", hookSceneId: "scene-1", targetDurationMs: 60_000, rationale: "Synthetic", direction: { filmSound: "quiet", dialogueCaptions: true, ending: null } } },
  ]);
  const doc = structuredClone(history.current);
  const { fps } = doc.format;
  const track = doc.timeline.tracks.find((t) => t.kind === "video")!;
  const shots: Array<[string, string, number, number]> = [["clip-a", "scene-1", 0, 2], ["clip-b", "scene-1", 2, 2], ["clip-c", "scene-2", 4, 4], ["clip-d", "scene-3", 8, 4]];
  track.clips = shots.map(([id, sceneId, at, s], i) => ({ kind: "video", id, start: at * fps, duration: s * fps, sceneId, source: { mediaId: FILM, inUs: (100 + i * 50) * 1_000_000, outUs: (100 + i * 50 + s) * 1_000_000 }, provenance: { by: "user", changeSetId: "cs-0" } })) as never;
  return { ...history, current: doc };
}

const NONE = {} as Finder;
const LOOKS = looksOf();
let n = 0;
async function make(doc: Production, changes: Change[], refs: Refs = refsOf(doc, {}), graphics = true) {
  const draft = draftOf(doc);
  const worked = await work(draft, changes, refs, new Map(), NONE, { newId: (prefix) => `${prefix}-${++n}`, usedFilm: [], speechMs: () => 3_000, tones: false, looks: LOOKS, graphics });
  return { draft, ...worked, ops: draftOps(draft) };
}
const read = (value: unknown): Change => {
  const r = readChange(value);
  if (!r.ok) throw new Error(r.message);
  return r.change;
};
const dissolve = (into: string, more: object = {}) => read({ do: "transition", into, look: "starter-dissolve", seconds: null, why: "Hours have passed.", ...more });

describe("transitions and effects asked for in words (#615)", () => {
  it("puts one on the picture as one step, moves nothing, and is taken back whole", async () => {
    const history = video();
    const made = await make(history.current, [dissolve("S2"), read({ do: "effect", over: "P1", look: "starter-old-film", strength: 0.6, why: "It was years ago." })]);
    expect(made.problems).toEqual([]);
    expect(made.changes).toEqual(["Dissolve into “Then the oven fails.”", "Old film over the shot at “The bakery opens at four.”"]);
    expect(changedScenes(made.draft).size).toBe(0);
    expect(made.ops.map((o) => o.op)).toEqual(["setPictureEdits"]);
    const after = apply(history, made.ops, "user", "cs-look");
    expect(after.current.timeline.picture).toMatchObject([
      { kind: "transition", into: { scene: "scene-2" }, by: "user", why: "Hours have passed.", from: { id: "starter-dissolve", name: "Dissolve" } },
      { kind: "effect", over: { clip: { clipId: "clip-a", sceneId: "scene-1", film: { mediaId: FILM, us: 101_000_000 } } }, strength: 0.6 },
    ]);
    expect(after.current.timeline.tracks).toEqual(history.current.timeline.tracks);
    const back = undo(after, { changeSetId: "cs-undo", at: AT });
    expect(back.history.current.timeline.picture).toBeUndefined();
  });

  it("puts another in place of the one on the same cut, by its scene or by its shot, and changes or removes the one that is named", async () => {
    let history = video();
    history = apply(history, (await make(history.current, [dissolve("S2"), dissolve("P2")])).ops);
    const again = await make(history.current, [read({ do: "transition", into: "P3", look: "starter-soft-wipe", seconds: 0.6 })]);
    expect(again.draft.picture.map((e) => [e.from?.name, "seconds" in e ? e.seconds : undefined])).toEqual([["Dissolve", undefined], ["Soft wipe", 0.6]]);
    history = apply(history, again.ops);
    const refs = refsOf(history.current, {});
    const changed = await make(history.current, [read({ do: "adjust", treatment: "T2", look: "starter-dip-to-black" }), read({ do: "remove_treatment", treatment: "T1" })], refs);
    expect(changed.changes).toEqual(["Dip to black in place of Soft wipe at “Then the oven fails.”", "Dissolve at “The bakery opens at four.” is gone"]);
    // What it was shortened to belonged to the look that is gone.
    expect(changed.draft.picture).toHaveLength(1);
    expect(changed.draft.picture[0]).not.toHaveProperty("seconds");
    // Nor is the reason given for the look before a reason for this one (#615).
    const reasoned = (why?: string) => make({ ...history.current, timeline: { ...history.current.timeline, picture: history.current.timeline.picture!.map((e) => ({ ...e, why: "It goes as softly as it came." })) } }, [read({ do: "adjust", treatment: "T2", look: "starter-dip-to-black", ...(why ? { why } : {}) })], refs);
    expect((await reasoned()).draft.picture[1]).not.toHaveProperty("why");
    expect((await reasoned("The night ends here.")).draft.picture[1]).toMatchObject({ why: "The night ends here." });
    const same = await make(history.current, [read({ do: "adjust", treatment: "T1" })], refs);
    expect(same).toMatchObject({ changes: [], idle: [{ at: 0 }], ops: [] });
  });

  it("says what a look takes the place of (#627)", async () => {
    const history = apply(video(), (await make(video().current, [dissolve("S2")])).ops);
    const again = await make(history.current, [dissolve("S2", { look: "starter-iris" }), read({ do: "effect", over: "P1", look: "starter-old-film", why: "" })]);
    expect(again.changes).toEqual(["Iris into “Then the oven fails.”, in place of Dissolve there before", "Old film over the shot at “The bakery opens at four.”"]);
    expect(again.draft.picture.map((e) => e.from?.name)).toEqual(["Iris", "Old film"]);
    // Where two ideas of one review want the same cut, the second is known to take the first one's away.
    const both = await make(video().current, [dissolve("S2"), dissolve("S2", { look: "starter-iris" })]);
    expect(both.undone).toEqual([{ by: 1, of: 0 }]);
  });

  it("refuses what is not there, what cannot lie there, and an effect that has lost its thing", async () => {
    const { current } = video();
    const wrong = await make(current, [
      dissolve("S9"),
      dissolve("S2", { look: "starter-spotlight" }),
      dissolve("S2", { look: "technique-of-nobody" }),
      read({ do: "effect", over: "P1", look: "starter-spotlight", at: "the ring", why: "" }),
      read({ do: "effect", over: "S1", look: "starter-spotlight", at: "the ring", why: "" }),
      read({ do: "adjust", treatment: "T1", strength: 0.5 }),
    ]);
    expect(wrong.failed).toEqual([0, 1, 2, 3, 4, 5]);
    expect(wrong.problems[3]).toContain("could not be found in that shot");
    expect(wrong.ops).toEqual([]);
    for (const bad of [{ do: "transition", into: "S2", look: "x", seconds: 9 }, { do: "effect", over: "P1", look: "x", strength: 4 }, { do: "transition", look: "x" }, { do: "add_graphic", line: "L1", what: "" }]) expect(readChange(bad).ok).toBe(false);
  });

  it("sends no picture of the footage for a look that lies the same wherever the thing is", async () => {
    const { current } = video();
    const over = (look: string) => read({ do: "effect", over: "P1", look, at: "the oven door", why: "" });
    const wanted = (changes: Change[], doc: Production = current) => placesWanted(doc, changes, refsOf(doc, {}), looksOf()).length;
    expect(wanted([over("starter-black-and-white")])).toBe(0);
    expect(wanted([over("starter-spotlight")])).toBe(1);
    const treated = (look: string) => {
      const doc = structuredClone(current);
      const recipe = structuredClone(looksOf().get(look)!.recipe) as EffectRecipe;
      doc.timeline.picture = [{ id: "look-1", kind: "effect", over: { clip: refsOf(current, {}).shots!.get("P1")! }, recipe, point: { x: 0.5, y: 0.5 }, by: "user" }];
      return doc;
    };
    const at = (look: string | null) => read({ do: "adjust", treatment: "T1", look, at: "the oven door", why: look && "" });
    expect([wanted([at(null)], treated("starter-black-and-white")), wanted([at(null)], treated("starter-spotlight"))]).toEqual([0, 1]);
    expect([wanted([at("starter-black-and-white")], treated("starter-spotlight")), wanted([at("starter-spotlight")], treated("starter-black-and-white"))]).toEqual([0, 1]);
    const doc = treated("starter-black-and-white");
    expect((await make(doc, [at(null)], refsOf(doc, {}))).problems[0]).toContain("is about the whole picture");
  });

  it("finds in the picture what an effect is about, and has no place for what is not there", async () => {
    const { current } = video();
    const refs = refsOf(current, {});
    const changes = [read({ do: "effect", over: "P1", look: "starter-spotlight", at: "the oven door", why: "" }), read({ do: "effect", over: "P3", look: "starter-magnifier", at: "a coin", why: "" }), read({ do: "effect", over: "S1", look: "starter-old-film", at: null, why: "" })];
    const wanted = placesWanted(current, changes, refs, looksOf());
    const asked: number[] = [];
    const shown = await placesShown(current, wanted, async ({ us }) => (asked.push(us), Buffer.from("jpeg")), new AbortController().signal);
    expect(shown.filter((b) => b.type === "image")).toHaveLength(6);
    expect(Math.min(...asked)).toBeGreaterThan(100_000_000);
    placed(wanted, { places: { "1": { x: 0.31, y: 0.62 }, "2": null } });
    const made = await make(current, changes, refs);
    expect(made.failed).toEqual([1]);
    expect(made.draft.picture[0]).toMatchObject({ point: { x: 0.31, y: 0.62 }, from: { id: "starter-spotlight" } });
    placed(wanted, { places: { "1": { x: 4, y: 0.62 } } });
    expect((changes[0] as { point?: unknown }).point).toBeNull();
  });

  it("is not put over what the person did to the same picture since it was thought of", async () => {
    let history = video();
    const refs = refsOf(history.current, {});
    const change = dissolve("S2");
    const was = replacedBy(history.current, change, refs);
    expect(unchanged(history.current, change, refs, was)).toBe(true);
    history = apply(history, (await make(history.current, [dissolve("S2", { look: "starter-iris" })])).ops);
    expect(unchanged(history.current, change, refs, was)).toBe(false);
    expect(replacedBy(history.current, read({ do: "remove_treatment", treatment: "T4" }), refs)).toBeNull();
  });

  it("is part of the scene its shot is in, whatever scene it names, for a change held to some scenes", () => {
    const { current } = video();
    const over = (clipId: string, sceneId: string): ProductionOp => ({ op: "setPictureEdits", edits: [{ id: "look-1", kind: "effect", by: "agent", over: { clip: { clipId, sceneId } }, recipe: LOOKS.get("starter-old-film")!.recipe as EffectRecipe }] });
    const put = (op: ProductionOp) => applyChangeSet(current, { id: "cs-scoped", baseRevision: current.revision, at: AT, by: "user", summary: "Scoped", ops: [op], scope: { sceneIds: ["scene-1"] } }).status;
    expect([put(over("clip-a", "scene-1")), put(over("clip-c", "scene-2")), put(over("clip-c", "scene-1"))]).toEqual(["applied", "rejected", "rejected"]);
  });

  it("asks for a motion graphic without making one, and never on the film's own words or in a scene edited by hand", async () => {
    const history = video();
    // A scene is the creator's until automatic production has made it.
    const theirs = await make(history.current, [read({ do: "add_graphic", line: "L1", what: "The hour" })]);
    expect(theirs.problems[0]).toContain("by hand");
    const doc = structuredClone(history.current);
    for (const t of doc.timeline.tracks) t.clips = [];
    for (const s of doc.storyboard!.scenes) s.provenance = { by: "system", changeSetId: "cs-0" } as never;
    const made = await make(doc, [read({ do: "add_graphic", line: "L1", to: null, what: "The hour the bakery opens" })]);
    expect(made.problems).toEqual([]);
    expect(made.draft.structure!.wishes).toMatchObject([{ fromLineId: "line-1", toLineId: "line-1", what: "The hour the bakery opens" }]);
    expect(made.draft.structure!.graphics).toBeUndefined();
    expect((await make(doc, [read({ do: "add_graphic", line: "L1", to: "L3", what: "All" })])).problems[0]).toContain("same scene");
    // Asked again before the first request was answered: the graphic both stand for is still remembered.
    const shown = structuredClone(doc);
    shown.storyboard!.structure!.graphics = [{ id: "graphic-1", fromLineId: "line-1", toLineId: "line-1", removed: true } as never];
    shown.storyboard!.structure!.wishes = [{ id: "wish-0", fromLineId: "line-1", toLineId: "line-1", what: "A clock", instead: ["graphic-1"] }];
    const again = await make(shown, [read({ do: "add_graphic", line: "L1", to: null, what: "A map" })]);
    expect(again.draft.structure!.wishes).toMatchObject([{ what: "A map", instead: ["graphic-1"] }]);
    expect((await make(doc, [read({ do: "add_graphic", line: "L1", what: "All" })], undefined, false)).problems[0]).toContain("before motion graphics");
  });

  it("tells the model what each shot is, what lies on the picture and what can be put there", async () => {
    let history = video();
    history = apply(history, (await make(history.current, [dissolve("S2")])).ops);
    const { current: doc } = history;
    const refs = refsOf(doc, {});
    const base = { doc, askedMs: doc.brief.targetDurationMs, context: {}, watched: [], turns: [], findings: [], asked: "Look", footage: true, tones: false, typed: new Set<string>(), last: null } as const;
    const text = digest({ ...base, refs, library: libraryInWords(creativeLibraryOf([]), "a memory") });
    expect(text).toContain("P3 0:04.0 (4 s)");
    expect(text).toContain("T1 Dissolve: transition into S2 at 0:04.0, 1 s (the creator's own, because Hours have passed)");
    expect(text).toContain("- starter-dissolve: Dissolve (1 s, calm).");
    // As it was for a look at a video from before.
    const before = digest({ ...base, refs: { ...refs, shots: undefined, treatments: undefined } });
    expect(before).not.toMatch(/P1 |TRANSITIONS|WHAT YOU CAN/);
  });
});

describe("a library of any size is read in bounds (#615)", () => {
  const many = new Map<string, Look>([...LOOKS].concat(Array.from({ length: 900 }, (_, i) => {
    const base = [...LOOKS.values()][i % LOOKS.size];
    return [`technique-${i}`, { ...base, id: `technique-${i}`, name: i === 700 ? "Ledger page turns" : `Look ${i}`, summary: i === 700 ? "The page of an account book turns." : "A look." }];
  })));

  it("reads those that answer the words, those already used and some of every kind", () => {
    const read = shortlist(many, "open the accounts book at the page", { keep: new Set(["technique-333"]) });
    const ids = read.map((l) => l.id);
    expect(read.length).toBeLessThanOrEqual(56);
    expect(ids).toEqual(expect.arrayContaining(["technique-700", "technique-333"]));
    const kinds = (looks: Iterable<Look>) => new Set([...looks].map((l) => (l.recipe.kind === "transition" ? l.recipe.mix.shape : "effect")));
    expect(kinds(read)).toEqual(kinds(many.values()));
    expect(shortlist(LOOKS, "anything")).toHaveLength(LOOKS.size);
  });
});

describe("transitions and effects on a scene that is not the actor's to change (#626)", () => {
  /** The video as automatic production makes it: every scene's film laid by it, with its record. */
  const produced = (): Production => {
    const doc = structuredClone(video().current);
    for (const clip of shots(doc)) clip.provenance = { by: "system", changeSetId: "cs-0" };
    for (const s of doc.storyboard!.scenes) recorded(doc, s.id);
    return doc;
  };
  const shots = (doc: Production) => doc.timeline.tracks.find((t) => t.kind === "video")!.clips as VideoClip[];
  const sceneOf = (doc: Production, id: string) => doc.storyboard!.scenes.find((s) => s.id === id)!;
  const recorded = (doc: Production, id: string) =>
    Object.assign(sceneOf(doc, id), { status: "realized", realization: { clipIds: shots(doc).filter((c) => c.sceneId === id).map((c) => c.id), materializedAtRevision: doc.revision, fingerprint: realizationDigest(doc, id), diverged: false } });

  const old = LOOKS.get("starter-old-film")!.recipe as EffectRecipe;
  const soft = LOOKS.get("starter-dissolve")!.recipe as TransitionRecipe;
  const over = (clipId: string, sceneId: string, id = `on-${clipId}`): EffectEdit => ({ id, kind: "effect", over: { clip: { clipId, sceneId } }, recipe: old, by: "system" });
  const into = (clipId: string, sceneId: string): PictureEdit => ({ id: `into-${clipId}`, kind: "transition", into: { clip: { clipId, sceneId } }, recipe: soft, by: "system" });
  const range = (from: string, to: string): PictureEdit => ({ id: "on-scenes", kind: "effect", over: { scenes: { from, to } }, recipe: old, by: "system" });
  const whole: PictureEdit = { id: "on-all", kind: "effect", over: { video: true }, recipe: old, by: "system" };

  const set = (doc: Production, edits: PictureEdit[], by: "user" | "agent" | "system" = "system", scope?: object) =>
    applyChangeSet(doc, { id: "cs-look", baseRevision: doc.revision, at: AT, by, summary: "A look", ops: [{ op: "setPictureEdits", edits }], ...(by === "user" ? {} : { runId: "run-1" }), ...(scope ? { scope } : {}) }, by === "user" ? {} : { run: { runId: "run-1", scope: null } });
  const outcome = (...args: Parameters<typeof set>) => {
    const r = set(...args);
    return r.status === "rejected" ? `${r.stage}:${r.issues.map((i) => i.code).join()}` : r.status;
  };

  const HELD: Array<[string, (doc: Production) => void]> = [
    ["approved", (doc) => void (sceneOf(doc, "scene-2").status = "approved")],
    ["locked", (doc) => void (sceneOf(doc, "scene-2").status = "locked")],
    ["edited by hand", (doc) => void Object.assign(shots(doc)[2].source, { inUs: shots(doc)[2].source.inUs + 500_000, outUs: shots(doc)[2].source.outUs + 500_000 })],
    ["made by hand", (doc) => {
      shots(doc)[2].provenance = { by: "user", changeSetId: "cs-hand" };
      Object.assign(sceneOf(doc, "scene-2"), { status: video().current.storyboard!.scenes[1].status });
      delete sceneOf(doc, "scene-2").realization;
    }],
  ];

  it.each(HELD)("automatic production puts none on a scene that is %s, at either of its cuts or over it, and still treats the others", (_, hold) => {
    const doc = produced();
    for (const edit of [over("clip-c", "scene-2"), into("clip-c", "scene-2"), into("clip-d", "scene-3"), whole, range("scene-1", "scene-2")]) {
      expect(outcome(doc, [edit]), `its own scene: ${edit.id}`).toBe("applied");
    }
    hold(doc);
    for (const edit of [over("clip-c", "scene-2"), into("clip-c", "scene-2"), into("clip-d", "scene-3"), whole, range("scene-1", "scene-2")]) {
      expect(outcome(doc, [edit]), edit.id).toBe("scope:forbidden");
    }
    for (const edit of [over("clip-a", "scene-1"), over("clip-d", "scene-3"), into("clip-b", "scene-1"), range("scene-1", "scene-1")]) expect(outcome(doc, [edit]), edit.id).toBe("applied");
  });

  it("says which scene and why, and changes nothing", () => {
    const doc = produced();
    sceneOf(doc, "scene-2").status = "approved";
    const was = structuredClone(doc);
    const r = set(doc, [over("clip-a", "scene-1"), over("clip-c", "scene-2")]);
    expect(r).toMatchObject({ status: "rejected", issues: [{ opIndex: 0, path: "ops[0].edits", message: 'the scene "Title of scene-2" was marked approved by the person, so the transitions and effects on it stay as they are' }] });
    expect(doc).toEqual(was);
  });

  it("keeps what lies on a held scene as it is: it may be neither changed, removed nor drawn in another order, and is in nobody's way", () => {
    const doc = produced();
    const [mine, warm] = [over("clip-c", "scene-2"), { ...over("clip-c", "scene-2", "warm"), recipe: LOOKS.get("starter-warm-memory")!.recipe as EffectRecipe }];
    doc.timeline.picture = [mine, warm];
    sceneOf(doc, "scene-2").status = "approved";
    expect(outcome(doc, [mine, warm, over("clip-a", "scene-1")])).toBe("applied");
    for (const edits of [[mine], [{ ...mine, strength: 0.2 }, warm], [warm, mine]]) expect(outcome(doc, edits)).toBe("scope:forbidden");
    // Nor does one that has lost its film stop anything, or its own removal.
    const idle = { ...over("clip-x", "scene-2", "lost"), over: { clip: { clipId: "clip-x", sceneId: "scene-2", source: { mediaId: FILM, atUs: 900_000_000 } } } } as unknown as PictureEdit;
    doc.timeline.picture = [mine, warm, idle];
    expect(outcome(doc, [mine, warm])).toBe("applied");
  });

  it("keeps a look on the very shot, frames and cut of a held scene where it lies, though it is the same look", () => {
    const doc = produced();
    const part = (clipId: string, from: number, seconds: number): PictureEdit => ({ ...over(clipId, "scene-1", "part"), over: { clip: { clipId, sceneId: "scene-1" }, from, seconds } });
    const cut = (clipId: string): PictureEdit => ({ ...into(clipId, "scene-1"), id: "cut" });
    doc.timeline.picture = [part("clip-a", 0, 0.5), cut("clip-b")];
    const moves: PictureEdit[][] = [[part("clip-b", 0, 0.5), cut("clip-b")], [part("clip-a", 0.5, 0.5), cut("clip-b")], [part("clip-a", 0, 1), cut("clip-b")], [part("clip-a", 0, 0.5), cut("clip-a")]];
    for (const edits of moves) expect(outcome(doc, edits)).toBe("applied");
    sceneOf(doc, "scene-1").status = "approved";
    for (const edits of moves) {
      expect(outcome(doc, edits)).toBe("scope:forbidden");
      expect(outcome(doc, edits, "agent")).toBe("scope:out_of_scope");
      expect(outcome(doc, edits, "user")).toBe("applied");
    }
    expect(outcome(doc, [...doc.timeline.picture, over("clip-d", "scene-3")])).toBe("applied");
    sceneOf(doc, "scene-1").status = "locked";
    for (const edits of moves) expect(outcome(doc, edits, "user")).toBe("scope:forbidden");
  });

  it("holds an agent to approved and made scenes unless its scope names them, and never counts film as made by hand against it", () => {
    const doc = video().current;
    expect(outcome(doc, [over("clip-c", "scene-2")], "agent")).toBe("applied");
    sceneOf(doc, "scene-2").status = "approved";
    expect(outcome(doc, [over("clip-c", "scene-2")], "agent")).toBe("scope:out_of_scope");
    expect(outcome(doc, [over("clip-c", "scene-2")], "agent", { sceneIds: ["scene-2"] })).toBe("applied");
    const made = produced();
    expect(outcome(made, [over("clip-c", "scene-2")], "agent")).toBe("scope:out_of_scope");
    sceneOf(made, "scene-2").status = "locked";
    expect(outcome(made, [over("clip-c", "scene-2")], "agent", { sceneIds: ["scene-2"] })).toBe("scope:forbidden");
  });

  it("is not got round by an edit that only comes to lie there later in the same change", () => {
    const doc = produced();
    sceneOf(doc, "scene-2").status = "locked";
    const run = (ops: ProductionOp[], by: "user" | "agent" | "system") => {
      const r = applyChangeSet(doc, { id: "cs-round", baseRevision: doc.revision, at: AT, by, summary: "Round", ops, ...(by === "user" ? {} : { runId: "run-1" }) }, by === "user" ? {} : { run: { runId: "run-1", scope: null } });
      return r.status === "rejected" ? [r.stage, r.issues.find((i) => i.message.includes("is locked"))?.code] : r.status;
    };
    // The scenes stand the other way round while the range is set, so it is on nothing then.
    const order = (ids: string[]): ProductionOp => ({ op: "reorderScenes", sceneIds: ids.map((n) => `scene-${n}`) });
    const ops: ProductionOp[] = [order(["3", "2", "1"]), { op: "setPictureEdits", edits: [range("scene-1", "scene-3")] }, order(["1", "2", "3"])];
    for (const by of ["user", "agent"] as const) expect(run(ops, by), by).toEqual(["scope", "forbidden"]);
  });

  it("is refused, and not fallen over, when the clip a change set takes out again was never well formed", () => {
    const doc = produced();
    const track = doc.timeline.tracks.find((t) => t.kind === "video")!.id;
    const ops = [
      { op: "insertClip", trackId: track, clip: { kind: "video", id: "clip-bad", start: 9_000, duration: 30 } },
      { op: "setPictureEdits", edits: [{ ...over("clip-gone", "scene-1"), over: { clip: { clipId: "clip-gone", film: { mediaId: FILM, us: 1 } } } }] },
      { op: "removeClip", clipId: "clip-bad", ripple: false },
    ];
    expect(() => applyChangeSet(doc, { id: "cs-bad", baseRevision: doc.revision, at: AT, by: "user", summary: "Bad", ops })).not.toThrow();
  });

  it("leaves the person free in every scene they have not locked", () => {
    const doc = produced();
    sceneOf(doc, "scene-2").status = "approved";
    for (const edit of [over("clip-c", "scene-2"), whole, into("clip-d", "scene-3")]) expect(outcome(doc, [{ ...edit, by: "user" }], "user")).toBe("applied");
    sceneOf(doc, "scene-2").status = "locked";
    expect(outcome(doc, [{ ...whole, by: "user" }], "user")).toBe("scope:forbidden");
    expect(outcome(doc, [{ ...over("clip-a", "scene-1"), by: "user" }], "user")).toBe("applied");
  });

  it("keeps automatic production off a shot the person placed outside the scenes", () => {
    const doc = produced();
    const last = shots(doc)[3];
    const loose = { ...structuredClone(last), id: "clip-loose", start: last.start + last.duration, provenance: { by: "user" as const, changeSetId: "cs-hand" } };
    delete (loose as { sceneId?: string }).sceneId;
    shots(doc).push(loose);
    const on = { ...over("clip-loose", ""), over: { clip: { clipId: "clip-loose" } } } as PictureEdit;
    expect([outcome(doc, [on]), outcome(doc, [whole]), outcome(doc, [over("clip-d", "scene-3")]), outcome(doc, [on], "user")]).toEqual(["scope:forbidden", "scope:forbidden", "applied", "applied"]);
  });
});
