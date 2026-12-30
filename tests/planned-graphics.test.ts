import { work, type Finder } from "@/lib/video/assistant/changes";
import { draftOf, draftOps } from "@/lib/video/assistant/draft";
import { digest, refsOf } from "@/lib/video/assistant/digest";
import { leftBehind } from "@/lib/video/autopilot/graphics-plan";
import { describe, expect, it } from "vitest";

// The motion graphics of the plan (#531): the engine writes down what a person does to one, nobody but automatic
// production says which there are, the scene they lie in is not measured or held by them, and one is drawn only while
// what it was made from still says the same. Synthetic scenes at 30 frames a second, through the real engine.
import { layoutOps, realizeOps, realizedAsDesired, clipsTakenFirst } from "@/lib/video/autopilot/materialize";
import { musicStretches } from "@/lib/video/autopilot/music";
import { scenesMs } from "@/lib/video/autopilot/narration-length";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import type { MediaRecord } from "@/lib/video/media/registry";
import { STARTERS } from "@/lib/video/motion/starters";
import type { MotionGraphic } from "@/lib/video/motion/types";
import { admitProduction } from "@/lib/video/production";
import { applyChangeSet, applyToHistory, automaticRecordIssues, createHistory, heldBy, realizationDigest, undo, type ChangeSetResult } from "@/lib/video/production/changes";
import { claimBasis } from "@/lib/video/production/claims";
import { newAutopilotProduction, STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { graphicBasis } from "@/lib/video/production/planned-graphics";
import { sceneSpan } from "@/lib/video/production/scene-span";
import { compile } from "@/lib/video/render/compile";
import { profileFor } from "@/lib/video/render/profile";
import { lengthRange, refreshed } from "@/lib/video/studio/motion-library";
import { planMove, planNudge, planRemove, planReorder, planSplit, planTrim } from "@/lib/video/studio/edits";
import { sceneRanges } from "@/lib/video/studio/story";
import type { ProductionOp } from "@/lib/video/studio/types";
import { PRODUCTION_SCHEMA_VERSION, type GraphicsClip, type JsonValue, type PlannedGraphic, type Production } from "@/types/production";

const AT = "2026-12-27T09:00:00.000Z";
const BACKGROUND = "b".repeat(64);
const ADVANCE = { policy: "autopilot.realize@1", evidence: ["a".repeat(64)] };
const CONTEXT = { capabilities: DEFAULT_CATALOG };
const RUN = { ...CONTEXT, run: { runId: "svc-1", scope: null } };

const cs = (doc: Production, ops: unknown[], by = "user", extra: object = {}) => ({ id: "cs-test", baseRevision: doc.revision, at: AT, by, summary: "Test", ops, ...(by === "user" ? {} : { runId: "svc-1" }), ...extra });
const applied = (result: ChangeSetResult): Production => {
  if (result.status !== "applied") throw new Error(JSON.stringify(result).slice(0, 600));
  return result.production;
};
const person = (doc: Production, ops: unknown[]) => applied(applyChangeSet(doc, cs(doc, ops), CONTEXT));
const system = (doc: Production, ops: unknown[], ...sceneIds: string[]) => applied(applyChangeSet(doc, cs(doc, ops, "system", sceneIds.length > 0 ? { scope: { sceneIds } } : {}), RUN));
const refusal = (result: ChangeSetResult) => (result.status === "rejected" ? result.issues.map((i) => i.code) : [result.status]);

const graphicOf = (value: number, label: string): MotionGraphic => ({ design: structuredClone(STARTERS.find((s) => s.id === "starter-statistic")!.design), values: { value, label }, style: {}, speed: 1, place: { x: 0, y: 0, scale: 1 }, from: { id: "starter-statistic", name: "Counting percentage" } });
const LINE = "The trail climbs forty percent of the way before noon.";
const lineOf = (id: string, text: string, claimIds: string[] = []) => ({ id, speaker: "narrator", text, claimIds });

/** Three narrated scenes of 10 seconds, each realized by automatic production, with a graphic planned and laid in the first and the second. */
function planned(): Production {
  const base = newAutopilotProduction({ id: "plan-1", name: "A trail", at: AT, format: "youtube", instruction: "Explain the trail" });
  const claim = { id: "claim-1", text: "The trail climbs 40% before noon.", sourceIds: ["src-1"], status: "supported" as const, sensitive: false, evidence: [{ sourceId: "src-1", quote: "it climbs forty percent of the way before noon" }] };
  const research = { questions: [], status: "draft", claims: [claim], sources: [{ id: "src-1", url: "https://example.com/trail", title: "A trail", kind: "url", retrievedBy: "source-retrieval", retrievedAt: AT, reliability: "primary", blob: "c".repeat(64) }] } as unknown as Production["research"];
  const scene = (n: number, lines: string[]) => ({ id: `scene-${n}`, title: `Part ${n}`, purpose: "point", scriptLineIds: lines, durationTargetMs: { min: 10_000, max: 10_000 }, visual: { mode: "title-card", description: "A card", layers: [] }, audio: { sfx: [] }, captions: { emphasisWordIds: [] }, slots: [], status: "proposed", approvals: [], comments: [], frames: [], provenance: { by: "system", changeSetId: "cs-0" } });
  let doc = {
    ...base,
    media: [{ mediaId: BACKGROUND, role: "image", label: "Brand background" }],
    research,
    script: { origin: "generated", hookOptions: [], selectedHookId: null, status: "draft", sections: [{ id: "sec-1", role: "point", lines: [lineOf("line-1", LINE, ["claim-1"]), lineOf("line-2", "Then it rests."), lineOf("line-3", "The second part begins."), lineOf("line-4", "And the last one ends it.")] }] },
    storyboard: { id: "board", status: "draft", structure: { pattern: "explainer", hookSceneId: "scene-1", targetDurationMs: 30_000, rationale: "It opens on the climb." }, scenes: [scene(1, ["line-1", "line-2"]), scene(2, ["line-3"]), scene(3, ["line-4"])] },
  } as unknown as Production;
  const stored = doc.research!.claims[0];
  stored.verification = { verdict: "supported", reason: "The passage says so.", quoteCheck: "found", basis: claimBasis(doc, stored) };
  for (const id of ["scene-1", "scene-2", "scene-3"]) doc = system(doc, realizeOps(doc, doc.storyboard!.scenes.find((s) => s.id === id)!, BACKGROUND, ADVANCE), id);

  const entry = (id: string, from: string, to: string, value: number): PlannedGraphic => ({ id, fromLineId: from, toLineId: to, basis: graphicBasis(doc, from, to)!, kind: "statistic", graphic: graphicOf(value, "of the climb"), why: "It is the figure the line turns on." });
  doc = system(doc, [
    { op: "setStoryStructure", structure: { ...doc.storyboard!.structure!, graphics: [entry("graphic-1", "line-1", "line-2", 40), entry("graphic-2", "line-3", "line-3", 60)] } },
    { op: "addTrack", index: doc.timeline.tracks.length, track: { id: STUDIO_TRACKS.motion, kind: "graphics", hidden: false, clips: [] } },
  ]);
  return system(doc, [layOf(doc, "graphic-1", "scene-1", 60, 60), layOf(doc, "graphic-2", "scene-2", 330, 30)], "scene-1", "scene-2");
}
const layOf = (doc: Production, id: string, sceneId: string, start: number, plannedAt: number) => {
  const { graphic } = doc.storyboard!.structure!.graphics!.find((g) => g.id === id)!;
  return { op: "insertClip", trackId: STUDIO_TRACKS.motion, clip: { kind: "graphics", id, start, duration: 150, layer: "front", sceneId, plannedAt, capability: { id: "graphics.motion", version: "1.0.0", params: graphic } } };
};
const DOC = planned();
const entryOf = (doc: Production, id = "graphic-1") => doc.storyboard!.structure!.graphics!.find((g) => g.id === id)!;
const clipOf = (doc: Production, id = "graphic-1") => doc.timeline.tracks.flatMap((t) => [...t.clips]).find((c) => c.id === id) as GraphicsClip;
const sceneOf = (doc: Production, id: string) => doc.storyboard!.scenes.find((s) => s.id === id)!;
const ops = (edit: { ops: ProductionOp[] } | null) => {
  if (!edit) throw new Error("no edit");
  return edit.ops;
};
const params = (graphic: MotionGraphic) => graphic as unknown as JsonValue;

describe("a document with graphics in its plan", () => {
  it("is what a stored one of schema 14 becomes, which is otherwise unchanged", () => {
    const { graphics: _graphics, ...structure } = DOC.storyboard!.structure!;
    void _graphics;
    const old = { ...DOC, schemaVersion: 14, storyboard: { ...DOC.storyboard!, structure }, timeline: { ...DOC.timeline, tracks: DOC.timeline.tracks.filter((t) => t.id !== STUDIO_TRACKS.motion) } };
    const read = admitProduction(old, CONTEXT);
    if (!read.ok) throw new Error(JSON.stringify(read.issues));
    expect(read.migratedFrom).toBe(14);
    expect(JSON.stringify(read.production)).toBe(JSON.stringify({ ...old, schemaVersion: PRODUCTION_SCHEMA_VERSION }));
  });

  const withEntry = (change: (entry: Record<string, unknown>) => void, doc = structuredClone(DOC)) => {
    change(entryOf(doc) as unknown as Record<string, unknown>);
    const read = admitProduction(doc, CONTEXT);
    return read.ok ? [] : read.issues.map((i) => `${i.code} ${i.path}`);
  };
  it("is refused when an entry is not one, says the same id twice or cannot be drawn, and not when a line is gone", () => {
    const at = "storyboard.structure.graphics";
    expect(withEntry(() => {})).toEqual([]);
    expect(withEntry((e) => (e.toLineId = "line-gone"))).toEqual([]);
    expect(withEntry((e) => (e.id = "graphic-2"))).toEqual([`duplicate_id ${at}[1].id`]);
    expect(withEntry((e) => (e.graphic = { ...graphicOf(1, "x"), design: { inputs: [] } }))[0]).toContain(`invalid_value ${at}[0].graphic`);
    expect(withEntry((e) => (e.graphic = { values: {} }))).toEqual([`invalid_value ${at}[0].graphic`]);
    expect(withEntry((e) => (e.changed = { graphic: { ...graphicOf(1, "x"), values: { value: 400 } } }))[0]).toContain(`${at}[0].changed.graphic.values.value`);
    expect(withEntry((e) => (e.changed = { offset: -20, duration: 0 }))).toEqual([`out_of_range ${at}[0].changed.duration`]);
    expect(withEntry((e) => (e.changed = { placed: false }))).toEqual([`invalid_value ${at}[0].changed.placed`]);
    expect(withEntry((e) => (e.kind = "poem"))).toEqual([`invalid_value ${at}[0].kind`]);
    expect(withEntry((e) => (e.basis = "yes"))).toEqual([`invalid_id ${at}[0].basis`]);
    expect(withEntry((e) => (e.why = ""))).toEqual([`invalid_value ${at}[0].why`]);
    expect(withEntry((e) => (e.removed = false))).toEqual([`invalid_value ${at}[0].removed`]);
    expect(withEntry((e) => (e.claimIds = []))).toEqual([`unknown_field ${at}[0]`]);
  });

  it("holds a planned clip to its scene, and lets it be wanted from before the scene begins", () => {
    const doc = structuredClone(DOC);
    clipOf(doc).plannedAt = -12;
    expect(admitProduction(doc, CONTEXT).ok).toBe(true);
    delete clipOf(doc).sceneId;
    const read = admitProduction(doc, CONTEXT);
    expect(read.ok ? [] : read.issues.map((i) => i.path)).toEqual([expect.stringMatching(/clips\[0\]\.plannedAt$/)]);
  });

  it("cannot be created by a person with them", () => {
    expect(automaticRecordIssues(DOC).map((i) => i.path)).toEqual(expect.arrayContaining(["storyboard.structure.graphics", expect.stringMatching(/^timeline\.tracks\[\d+\]\.clips\[0\]\.plannedAt$/)]));
  });
});

describe("a graphic the assistant takes away (#603)", () => {
  it("is out of the plan and off the timeline, whether a person asked or a look at the draft did", async () => {
    const draft = draftOf(DOC);
    const refs = refsOf(DOC, {});
    const done = await work(draft, [{ do: "graphic", graphic: "G1" }], refs, new Map(), {} as Finder, { newId: () => "x", usedFilm: [], speechMs: () => 0, tones: false });
    expect(done).toMatchObject({ problems: [], changes: [expect.stringContaining("The trail climbs")] });
    const ops = draftOps(draft, new Set());
    const reopened = system(DOC, [{ op: "editScene", sceneId: "scene-1", patch: { title: "Part 1" } }], "scene-1");
    for (const after of [person(DOC, ops), system(reopened, ops, "scene-1")]) {
      expect(entryOf(after).removed).toBe(true);
      expect(clipOf(after)).toBeUndefined();
      expect(entryOf(after, "graphic-2").removed).toBeUndefined();
      expect(refsOf(after, {}).graphics).toEqual(new Map([["G1", "graphic-2"]]));
    }
  });
});

describe("a graphic a look at the draft takes out of a scene that lists it (#603)", () => {
  const listed = () => {
    const { take, clipIds } = sceneOf(DOC, "scene-1").realization!;
    return system(DOC, [{ op: "setSceneRealization", sceneId: "scene-1", realization: { clipIds: [...clipIds, "graphic-1"], ...(take ? { take } : {}) } }], "scene-1");
  };
  it("is listed there no longer, and every other scene is recorded as it was", async () => {
    const doc = listed();
    const draft = draftOf(doc);
    await work(draft, [{ do: "graphic", graphic: "G1" }], refsOf(doc, {}), new Map(), {} as Finder, { newId: () => "x", usedFilm: [], speechMs: () => 0, tones: false });
    const wanted = draftOps(draft, new Set());
    // As the assistant works it out, automatic production's own change set is refused.
    expect(() => system(doc, wanted, "scene-1")).toThrow(/dangling|timeline does not hold/);
    const { taken, planned } = clipsTakenFirst(doc, wanted);
    const after = system(system(doc, taken, "scene-1"), planned, "scene-1");
    expect(entryOf(after).removed).toBe(true);
    expect(clipOf(after)).toBeUndefined();
    expect(sceneOf(after, "scene-1").realization!.clipIds).toEqual(sceneOf(DOC, "scene-1").realization!.clipIds);
    expect(sceneOf(after, "scene-2").realization).toEqual(sceneOf(doc, "scene-2").realization);
  });

  it("changes nothing where no listed clip goes, or its scene goes with it", () => {
    const doc = listed();
    const edits: ProductionOp[] = [{ op: "editScene", sceneId: "scene-2", patch: { title: "Then" } }];
    expect(clipsTakenFirst(doc, edits)).toEqual({ taken: [], planned: edits });
    const cut: ProductionOp[] = [{ op: "removeClip", clipId: "graphic-1", ripple: false }, { op: "removeScene", sceneId: "scene-1" }];
    expect(clipsTakenFirst(doc, cut)).toEqual({ taken: [], planned: cut });
  });
});

describe("what a person does to a planned graphic", () => {
  it("is kept in the plan, and never makes the scene theirs", () => {
    const louder = { ...graphicOf(40, "of the climb"), speed: 1.5, style: { palette: { accent: "#ff0000" } } };
    const lower = { ...graphicOf(40, "of the climb"), place: { x: 0, y: 5, scale: 1 } };
    const cases: Array<[string, unknown[], PlannedGraphic["changed"], true?]> = [
      ["moved", ops(planMove(DOC, "graphic-1", 90)), { offset: 30, duration: 150 }],
      ["nudged", ops(planNudge(DOC, "graphic-1", -10)), { offset: -10, duration: 150 }],
      ["cut at its start", ops(planTrim(DOC, "graphic-1", "in", 75)), { offset: 15, duration: 135 }],
      ["cut at its end", ops(planTrim(DOC, "graphic-1", "out", 180)), { duration: 120 }],
      ["restyled", [{ op: "setGraphicParams", clipId: "graphic-1", params: params(louder) }], { graphic: louder }],
      ["put elsewhere", [{ op: "setGraphicParams", clipId: "graphic-1", params: params(lower) }], { graphic: lower, placed: true }],
      ["reworded", [{ op: "setGraphicParams", clipId: "graphic-1", params: params(graphicOf(41, "of it")) }], { graphic: graphicOf(41, "of it") }],
      ["deleted", ops(planRemove(DOC, "graphic-1")), undefined, true],
    ];
    for (const [what, edit, changed, removed] of cases) {
      const doc = person(DOC, edit);
      expect(entryOf(doc).changed, what).toEqual(changed);
      expect(entryOf(doc).removed, what).toBe(removed);
      expect(entryOf(doc).graphic, what).toEqual(entryOf(DOC).graphic);
      expect(entryOf(doc, "graphic-2"), what).toEqual(entryOf(DOC, "graphic-2"));
      expect(heldBy(doc, sceneOf(doc, "scene-1")), what).toBeNull();
      expect(sceneOf(doc, "scene-1").realization!.diverged, what).toBe(false);
    }
  });

  it("adds up over several edits, and is nothing again once taken back by hand", () => {
    let doc = person(DOC, ops(planMove(DOC, "graphic-1", 90)));
    doc = person(doc, [{ op: "setGraphicParams", clipId: "graphic-1", params: params(graphicOf(41, "of it")) }]);
    doc = person(doc, ops(planTrim(doc, "graphic-1", "out", 200)));
    expect(entryOf(doc).changed).toEqual({ offset: 30, duration: 110, graphic: graphicOf(41, "of it") });
    doc = person(doc, [{ op: "setGraphicParams", clipId: "graphic-1", params: params(graphicOf(40, "of the climb")) }]);
    expect(entryOf(doc).changed).toEqual({ offset: 30, duration: 110 });
  });

  it("measures a move from where the graphic was wanted, also when it was kept inside its scene", () => {
    const clamped = structuredClone(DOC);
    Object.assign(clipOf(clamped), { start: 140, duration: 160, plannedAt: 200 });
    expect(entryOf(person(clamped, ops(planMove(clamped, "graphic-1", 120)))).changed).toEqual({ offset: -80, duration: 160 });
    // Cut at its end alone, it begins where it was all the same.
    expect(entryOf(person(clamped, ops(planTrim(clamped, "graphic-1", "out", 280)))).changed).toEqual({ offset: -60, duration: 140 });
    // Back where it is wanted, it is not moved any more.
    const moved = person(DOC, ops(planMove(DOC, "graphic-1", 90)));
    expect(entryOf(person(moved, ops(planMove(moved, "graphic-1", 60)))).changed).toEqual({ duration: 150 });
  });

  it("is its place also when they put it back where it was designed, after a pass moved it", () => {
    const lifted = structuredClone(DOC);
    clipOf(lifted).capability.params = params({ ...graphicOf(40, "of the climb"), place: { x: 0, y: -10.6, scale: 1 } });
    const put = person(lifted, [{ op: "setGraphicParams", clipId: "graphic-1", params: params(graphicOf(40, "of the climb")) }]);
    expect(entryOf(put).changed).toEqual({ placed: true });
    // And stays so with their next change; a change of pace alone says nothing of its place.
    const faster = { ...graphicOf(40, "of the climb"), speed: 2 };
    expect(entryOf(person(put, [{ op: "setGraphicParams", clipId: "graphic-1", params: params(faster) }])).changed).toEqual({ graphic: faster, placed: true });
    expect(entryOf(person(lifted, [{ op: "setGraphicParams", clipId: "graphic-1", params: params({ ...faster, place: { x: 0, y: -10.6, scale: 1 } }) }])).changed).toEqual({ graphic: faster });
  });

  it("is not a change when the graphic only goes along with its scene, or its scene changes around it", () => {
    const shift = DOC.timeline.tracks.flatMap((t) => t.clips.filter((c) => c.start >= 300).map((c) => ({ op: "moveClip", clipId: c.id, start: c.start + 45 }))).reverse();
    const later = person(DOC, shift);
    expect(clipOf(later, "graphic-2").start).toBe(375);
    expect(entryOf(later, "graphic-2")).toEqual(entryOf(DOC, "graphic-2"));
    const others = DOC.timeline.tracks.flatMap((t) => t.clips.filter((c) => c.sceneId === "scene-2" && c.id !== "graphic-2").map((c) => (c.id === "scene-2-cap" ? { op: "removeClip", clipId: c.id, ripple: false } : { op: "trimClip", clipId: c.id, edge: "in", toFrame: 310 })));
    const around = person(DOC, others);
    expect(sceneSpan(around, "scene-2")).toEqual({ start: 310, end: 600 });
    expect(entryOf(around, "graphic-2")).toEqual(entryOf(DOC, "graphic-2"));
  });

  it("is taken back with one undo, clip and plan together", () => {
    const made = createHistory(DOC, CONTEXT);
    if (!made.ok) throw new Error("not admitted");
    for (const edit of [ops(planRemove(DOC, "graphic-1")), ops(planMove(DOC, "graphic-1", 90))]) {
      const edited = applyToHistory(made.history, cs(DOC, edit), CONTEXT);
      expect(edited.result.status).toBe("applied");
      const { current } = undo(edited.history, { changeSetId: "cs-undo", at: AT }, CONTEXT).history;
      expect(entryOf(current)).toEqual(entryOf(DOC));
      expect(clipOf(current)).toEqual(clipOf(DOC));
    }
  });

  it("does not excuse another hand edit of the scene", () => {
    const doc = person(DOC, [{ op: "trimClip", clipId: "scene-1-title", edge: "out", toFrame: 280 }, { op: "moveClip", clipId: "graphic-1", start: 70 }]);
    expect(heldBy(doc, sceneOf(doc, "scene-1"))).toBe("edited by hand");
    // Automatic production leaves the graphics of a scene that is theirs as they are, too.
    expect(refusal(applyChangeSet(doc, cs(doc, [{ op: "removeClip", clipId: "graphic-1", ripple: false }], "system", { scope: { sceneIds: ["scene-1"] } }), RUN))).toEqual(["forbidden"]);
  });

  it("is passed over when its scene went too", () => {
    const gone = DOC.timeline.tracks.flatMap((t) => t.clips.filter((c) => c.sceneId === "scene-2").map((c) => ({ op: "removeClip", clipId: c.id, ripple: false })));
    const doc = person(DOC, [...gone, { op: "removeScene", sceneId: "scene-2" }]);
    expect(entryOf(doc, "graphic-2")).toEqual(entryOf(DOC, "graphic-2"));
  });
});

describe("which graphics there are", () => {
  it("is not anyone else's to say: a structure sent whole neither forges nor loses one", () => {
    const structure = DOC.storyboard!.structure!;
    const forged = [{ ...entryOf(DOC), graphic: graphicOf(99, "of everything"), basis: "f".repeat(64) }];
    const { graphics: _graphics, ...without } = structure;
    void _graphics;
    for (const by of ["user", "agent"]) {
      for (const next of [{ ...structure, rationale: "Another.", graphics: forged }, { ...without, rationale: "Another." }]) {
        const doc = applied(applyChangeSet(DOC, cs(DOC, [{ op: "setStoryStructure", structure: next }], by), by === "user" ? CONTEXT : RUN));
        expect(doc.storyboard!.structure).toEqual({ ...structure, rationale: "Another." });
      }
    }
    const none = person({ ...DOC, storyboard: { ...DOC.storyboard!, structure: without } }, [{ op: "setStoryStructure", structure: { ...without, graphics: forged } }]);
    expect(none.storyboard!.structure).toEqual(without);
  });

  it("is not lost by taking the structure away, which nobody else can while it holds one", () => {
    const clear = { op: "setStoryStructure", structure: null };
    const back = { op: "setStoryStructure", structure: DOC.storyboard!.structure! };
    const deleted = person(DOC, ops(planRemove(DOC, "graphic-1")));
    for (const [by, context] of [["user", CONTEXT], ["agent", RUN]] as const) {
      expect(refusal(applyChangeSet(deleted, cs(deleted, [clear], by), context))).toEqual(["forbidden"]);
      expect(refusal(applyChangeSet(deleted, cs(deleted, [back, clear], by), context))).toEqual(["forbidden"]);
      expect(applied(applyChangeSet(deleted, cs(deleted, [clear, back], by), context)).storyboard).toEqual(deleted.storyboard);
    }
    const { graphics: _graphics, ...without } = DOC.storyboard!.structure!;
    void _graphics;
    expect(person({ ...DOC, storyboard: { ...DOC.storyboard!, structure: without } }, [clear]).storyboard!.structure).toBeNull();
  });

  it("keeps a graphic whole and in its scene, and its mark automatic production's, for a person and an agent", () => {
    const forbidden = [
      { ...layOf(DOC, "graphic-1", "scene-3", 700, 100), clip: { ...layOf(DOC, "graphic-1", "scene-3", 700, 100).clip, id: "mine" } },
      { op: "splitClip", clipId: "graphic-1", atFrame: 100, newClipId: "graphic-1b" },
      { op: "setClipScene", clipId: "graphic-1", sceneId: null },
      { op: "setClipScene", clipId: "graphic-1", sceneId: "scene-2" },
    ];
    for (const op of forbidden) {
      expect(refusal(applyChangeSet(DOC, cs(DOC, [op]), CONTEXT)), op.op).toEqual(["forbidden"]);
      expect(refusal(applyChangeSet(DOC, cs(DOC, [op], "agent"), RUN)), op.op).toEqual(["forbidden"]);
    }
  });

  it("lets an agent change a graphic of the scene it was given, and of no other", () => {
    const move = [{ op: "moveClip", clipId: "graphic-1", start: 80 }];
    const agent = (sceneId: string) => applyChangeSet(DOC, cs(DOC, move, "agent", { scope: { sceneIds: [sceneId] } }), RUN);
    expect(entryOf(applied(agent("scene-1"))).changed).toEqual({ offset: 20, duration: 150 });
    expect(refusal(agent("scene-2"))).toContain("out_of_scope");
  });
});

describe("a scene is measured without its planned graphics", () => {
  /** The first graphic dragged past the end of its scene, the second to before its own, as only a request to the API can. */
  const dragged = person(DOC, [{ op: "moveClip", clipId: "graphic-2", start: 295 }, { op: "moveClip", clipId: "graphic-1", start: 1000 }]);

  it("by its length, its place and its music", () => {
    expect(sceneSpan(dragged, "scene-1")).toEqual({ start: 0, end: 300 });
    expect(sceneRanges(dragged)).toEqual(sceneRanges(DOC));
    expect(scenesMs(dragged)).toBe(30_000);
    const withMusic = { ...dragged, storyboard: { ...dragged.storyboard!, structure: { ...dragged.storyboard!.structure!, music: { mediaId: "d".repeat(64), level: "quiet" as const, scenes: ["scene-1"] } } } };
    expect(musicStretches(withMusic)).toEqual([{ from: 0, to: 300 }]);
    expect(realizationDigest(dragged, "scene-1")).toBe(realizationDigest(DOC, "scene-1"));
  });

  it("so one dragged past its scene does not break the next pass", () => {
    let doc = person(dragged, [{ op: "editScene", sceneId: "scene-1", patch: { durationTargetMs: { min: 12_000, max: 12_000 } } }]);
    for (const id of ["scene-1", "scene-2"]) doc = system(doc, realizeOps(doc, sceneOf(doc, id), BACKGROUND, ADVANCE), id);
    expect(["scene-1", "scene-2", "scene-3"].map((id) => sceneSpan(doc, id))).toEqual([{ start: 0, end: 360 }, { start: 360, end: 660 }, { start: 660, end: 960 }]);
    expect(layoutOps(doc).ops).toEqual([]);
    expect(realizedAsDesired(doc, sceneOf(doc, "scene-3"), BACKGROUND)).toBe(true);
  });

  it("and a scene laid out at the start of the video takes along one that began before it", () => {
    const { ops: moves, moved } = layoutOps(dragged, { order: ["scene-2", "scene-3"], without: new Set(["scene-1-bg", "scene-1-title", "scene-1-cap", "graphic-1"]) });
    expect(moved).toEqual(["scene-2", "scene-3"]);
    expect(moves).toContainEqual({ op: "moveClip", clipId: "graphic-2", start: 0 });
  });
});

describe("the Studio's edits of a planned graphic", () => {
  it("stop at its scene", () => {
    expect(planMove(DOC, "graphic-1", 900)!.ops).toEqual([{ op: "moveClip", clipId: "graphic-1", start: 150 }]);
    expect(planMove(DOC, "graphic-2", 0)!.ops).toEqual([{ op: "moveClip", clipId: "graphic-2", start: 300 }]);
    expect(planNudge(DOC, "graphic-2", -500)!.ops).toEqual([{ op: "moveClip", clipId: "graphic-2", start: 300 }]);
    expect(planTrim(DOC, "graphic-1", "out", 900)!.ops).toEqual([{ op: "trimClip", clipId: "graphic-1", edge: "out", toFrame: 300 }]);
    expect(planTrim(DOC, "graphic-2", "in", 0)!.ops).toEqual([{ op: "trimClip", clipId: "graphic-2", edge: "in", toFrame: 300 }]);
    expect(lengthRange(DOC, clipOf(DOC)).max).toBe(240);
  });

  it("neither split it nor swap it into another scene", () => {
    expect(planSplit(DOC, "graphic-1", 100)).toBeNull();
    expect(planReorder(DOC, "graphic-1", "later")).toBeNull();
    expect(planReorder(DOC, "graphic-2", "earlier")).toBeNull();
    const both = structuredClone(DOC);
    Object.assign(clipOf(both), { start: 310, duration: 20, sceneId: "scene-2" });
    expect(planReorder(both, "graphic-1", "later")!.ops).toHaveLength(2);
  });
});

describe("whether a planned graphic is drawn", () => {
  const media = new Map([[BACKGROUND, { version: 2, mediaId: BACKGROUND, kind: "image", facts: { kind: "image", video: { width: 1920, height: 1080, rotation: 0, dynamicRange: "sdr" }, audio: null }, provenance: { origin: { kind: "generated", generator: "x" }, rights: { status: "usable" } } } as unknown as MediaRecord]]);
  const drawn = (doc: Production) => {
    const result = compile(doc, media, { profile: profileFor(doc.format), catalog: DEFAULT_CATALOG });
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return { ids: result.plan.graphics.map((g) => g.clipId).filter((id) => id.startsWith("graphic-")), notices: (result.notices ?? []).map((n) => [n.code, n.clipId]) };
  };
  const BOTH = { ids: ["graphic-1", "graphic-2"], notices: [] };
  const WITHHELD = { ids: ["graphic-2"], notices: [["graphic_withheld", "graphic-1"]] };
  const reword = (value: number) => ({ op: "setGraphicParams", clipId: "graphic-1", params: params(graphicOf(value, "of it")) });
  const rewrite = { op: "editScriptLine", lineId: "line-1", text: "The trail climbs thirty percent of the way before noon." };
  /** Another claim behind the line, whose verdict is no longer about it. */
  const refute = { op: "upsertClaim", claim: { id: "claim-1", text: "The trail climbs 30% before noon.", sourceIds: ["src-1"], status: "supported", sensitive: false, evidence: [{ sourceId: "src-1", quote: "it climbs forty percent of the way before noon" }] } };

  it("is, while its lines say what they said, however it looks and wherever it is", () => {
    expect(drawn(DOC)).toEqual(BOTH);
    expect(drawn(person(DOC, [{ op: "moveClip", clipId: "graphic-1", start: 90 }, { op: "setGraphicParams", clipId: "graphic-1", params: params({ ...graphicOf(40, "of the climb"), speed: 2 }) }]))).toEqual(BOTH);
    expect(drawn(person(DOC, [{ op: "editScriptLine", lineId: "line-4", text: "Another ending." }]))).toEqual(BOTH);
  });

  it("is not once a line is rewritten or deleted, or a claim it cites no longer stands, also after an edit of its pace or place", () => {
    const paced = person(DOC, [{ op: "moveClip", clipId: "graphic-1", start: 90 }, { op: "setGraphicParams", clipId: "graphic-1", params: params({ ...graphicOf(40, "of the climb"), speed: 2, style: { palette: { accent: "#ff0000" } }, place: { x: 0, y: -5, scale: 0.9 } }) }]);
    for (const doc of [DOC, paced]) {
      expect(drawn(person(doc, [rewrite]))).toEqual(WITHHELD);
      expect(drawn(person(doc, [refute]))).toEqual(WITHHELD);
      expect(drawn(person(doc, [{ op: "editScene", sceneId: "scene-1", patch: { scriptLineIds: ["line-1"] } }, { op: "removeScriptLine", lineId: "line-2" }]))).toEqual(WITHHELD);
    }
    // A line it is about that rests on the same claims, but says something else, in a scene no pass will make again.
    expect(drawn(person(DOC, [{ op: "editScriptLine", lineId: "line-2", text: "Then it falls." }, { op: "setSceneStatus", sceneId: "scene-1", status: "final" }]))).toEqual(WITHHELD);
  });

  it("is with a person's own words over a rewritten line, but never while a claim it cites is held", () => {
    expect(drawn(person(DOC, [rewrite, reword(30)]))).toEqual(BOTH);
    expect(drawn(person(DOC, [refute, reword(30)]))).toEqual(WITHHELD);
  });

  it("is not made theirs by writing out what it already said", () => {
    const doc = structuredClone(DOC);
    entryOf(doc).graphic.values = { value: 40 };
    clipOf(doc).capability.params = params({ ...graphicOf(40, ""), values: { value: 40 } });
    const same = { ...graphicOf(40, ""), values: { value: 40, label: "of the route is behind us" } };
    expect(drawn(person(doc, [rewrite, { op: "setGraphicParams", clipId: "graphic-1", params: params(same) }]))).toEqual(WITHHELD);
  });

  it("is not made theirs by taking the library's version of its design, whatever that leaves out or adds", () => {
    const chosen = graphicOf(40, "of the climb before the hut");
    const doc = structuredClone(DOC);
    entryOf(doc).graphic = chosen;
    clipOf(doc).capability.params = params(chosen);
    const [value, label] = chosen.design.inputs;
    const note = { id: "note", type: "text", label: "Note", default: "In all", max: 40 };
    const versions = [[value, label], [value, label, note], [value, { ...label, default: "of it", max: 12 }], [value], [value, { ...label, id: "caption" }]];
    for (const inputs of versions) {
      const says = new Set(inputs.map((i) => i.id));
      const design = JSON.parse(JSON.stringify({ ...chosen.design, poster: 2.5, inputs }).replaceAll("{{label}}", says.has("label") ? "{{label}}" : says.has("caption") ? "{{caption}}" : "of it"));
      const library = { ...chosen, design, values: { value: 12, ...(says.has("label") ? { label: "of a route" } : {}), ...(says.has("note") ? { note: "So far" } : {}) } } as MotionGraphic;
      const taken = refreshed(chosen, library);
      const theirs = { op: "setGraphicParams", clipId: "graphic-1", params: params(taken) };
      expect(drawn(person(doc, [theirs])), JSON.stringify(inputs)).toEqual(BOTH);
      expect(drawn(person(doc, [theirs, rewrite])), JSON.stringify(inputs)).toEqual(WITHHELD);
      // With a figure of their own it is theirs.
      expect(drawn(person(doc, [{ ...theirs, params: params({ ...taken, values: { ...taken.values, value: 30 } }) }, rewrite])), JSON.stringify(inputs)).toEqual(BOTH);
    }
  });

  it("is not in the scene its lines were moved out of, which a person holds and nothing clears", () => {
    // The second scene is theirs, so its clips stay; its line is now said in the first.
    const moved = person(DOC, [{ op: "trimClip", clipId: "scene-2-title", edge: "out", toFrame: 580 }, { op: "editScene", sceneId: "scene-2", patch: { scriptLineIds: [] } }, { op: "editScene", sceneId: "scene-1", patch: { scriptLineIds: ["line-1", "line-2", "line-3"] } }]);
    expect(drawn(moved)).toEqual({ ids: ["graphic-1"], notices: [["graphic_withheld", "graphic-2"]] });
    expect(leftBehind(moved)).toEqual([expect.objectContaining({ code: "graphic_not_shown", sceneId: "scene-2", lineIds: ["line-3"], message: expect.stringContaining("moved to another scene") })]);
    expect(leftBehind(DOC)).toEqual([]);
  });

  it("is not when the plan no longer holds it", () => {
    expect(drawn({ ...DOC, storyboard: { ...DOC.storyboard!, structure: null } })).toEqual({ ids: [], notices: [["graphic_withheld", "graphic-1"], ["graphic_withheld", "graphic-2"]] });
  });
});

describe("what the assistant reads of the graphics in a video (#572)", () => {
  it("is what each says and when, so one can be found by its words", () => {
    const read = digest({ doc: DOC, askedMs: DOC.brief.targetDurationMs, context: {}, refs: refsOf(DOC, {}), watched: [], turns: [], findings: [], asked: "Where is the forty percent?", footage: false, tones: false, typed: new Set(), last: null });
    expect(read).toContain('0:02.0-0:07.0 a motion graphic G1: "40% / of the climb"');
    expect(read.match(/a motion graphic G\d: /g)).toHaveLength(2);
  });
});
