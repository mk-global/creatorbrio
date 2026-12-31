/** Transitions and effects changed by hand in the editor (#615): what lies on a shot, and each change as one edit of the stored list. */
import { describe, expect, it } from "vitest";

import { looksOf } from "@/lib/video/picture/catalogue";
import { channelAt } from "@/lib/video/picture/recipe";
import { anchorOf, findEdits } from "@/lib/video/picture/resolve";
import { applyChangeSet, type ProductionOp } from "@/lib/video/production/changes";
import { admitProduction } from "@/lib/video/production";
import { planLook, planTreatment, planWithout, stretchToSee, treatedClips, treatmentsOf, type TreatmentPlan } from "@/lib/video/studio/picture-edits";
import { laneViews } from "@/lib/video/studio/timeline-view";
import type { EffectEdit, EffectRecipe, PictureEdit } from "@/types/picture";
import { PRODUCTION_SCHEMA_VERSION, type Clip, type Production, type VideoClip } from "@/types/production";
import { footageProduction } from "./helpers/production-fixtures";

const looks = looksOf();
const look = (id: string) => looks.get(id)!;
const PROVENANCE = { by: "user" as const, changeSetId: "cs-test" };

function film(): Production {
  const base = footageProduction();
  const mediaId = base.media.find((m) => m.role === "b-roll" || m.role === "a-roll")!.mediaId;
  const clip = (id: string, start: number, duration: number, inUs: number): VideoClip => ({ kind: "video", id, start, duration, source: { mediaId, inUs, outUs: inUs + Math.round((duration * 1e6) / base.format.fps) }, provenance: PROVENANCE });
  return { ...base, script: null, storyboard: null, review: { comments: [] }, timeline: { ...base.timeline, markers: [], tracks: [{ id: "track-film", kind: "video", role: "b-roll", hidden: false, clips: [clip("a", 0, 60, 0), clip("b", 60, 60, 2_000_000), clip("c", 120, 8, 100_000)] }] } };
}
const clipOf = (doc: Production, id: string): Clip => doc.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === id)!;
let n = 0;
/** Stored as the page stores it: one change set of the person's. */
function stored(doc: Production, plan: TreatmentPlan): Production {
  if (!plan.ok) throw new Error(plan.reason);
  const out = applyChangeSet(doc, { id: `cs-${++n}`, baseRevision: doc.revision, at: "2027-01-01T10:00:00.000Z", by: "user", summary: plan.edit.summary, ops: plan.edit.ops });
  if (out.status !== "applied") throw new Error(JSON.stringify(out));
  expect(admitProduction(out.production).ok).toBe(true);
  return out.production;
}
const clips = (doc: Production) => JSON.stringify(doc.timeline.tracks);

describe("a transition or effect set by hand (#615)", () => {
  it("is in a document of schema 17; one stored before is read as it was", () => {
    const doc = film();
    const read = admitProduction({ ...doc, schemaVersion: 16 });
    if (!read.ok) throw new Error(JSON.stringify(read.issues));
    expect(read.migratedFrom).toBe(16);
    expect(read.production).toEqual({ ...doc, schemaVersion: PRODUCTION_SCHEMA_VERSION });
  });

  it("goes on the shot, is seen in its properties and on the timeline, and moves no clip", () => {
    const doc = film();
    let now = stored(doc, planLook(doc, clipOf(doc, "b"), look("starter-dissolve"), "look-1"));
    now = stored(now, planLook(now, clipOf(now, "b"), look("starter-old-film"), "look-2"));
    expect(clips(now)).toBe(clips(doc));
    const on = treatmentsOf(now, clipOf(now, "b"))!;
    expect(on.into).toMatchObject({ id: "look-1", by: "user", from: { id: "starter-dissolve" } });
    expect(on.effects.map((e) => [e.edit.id, e.reach])).toEqual([["look-2", "shot"]]);
    expect(treatmentsOf(now, clipOf(now, "a"))).toMatchObject({ into: null, hasCut: false, effects: [] });
    expect([...treatedClips(now).keys()]).toEqual(["b"]);
    expect(laneViews(now, [])[0].clips.map((c) => Boolean(c.treated))).toEqual([false, true, false]);
  });

  it("puts another in its place and keeps one to a cut, with what was set on it by hand left behind", () => {
    const doc = film();
    let now = stored(doc, planLook(doc, clipOf(doc, "b"), look("starter-dissolve"), "look-1"));
    now = stored(now, planTreatment(now, clipOf(now, "b"), "look-1", { seconds: 0.6, strength: 1.5 }));
    expect(now.timeline.picture).toMatchObject([{ seconds: 0.6, strength: 1.5 }]);
    now = stored(now, planLook(now, clipOf(now, "b"), look("starter-dip-to-black"), "look-9", { replaces: now.timeline.picture![0] }));
    expect(now.timeline.picture).toHaveLength(1);
    expect(now.timeline.picture![0]).toMatchObject({ id: "look-1", from: { id: "starter-dip-to-black" } });
    expect(now.timeline.picture![0]).not.toHaveProperty("strength");
    expect(now.timeline.picture![0]).not.toHaveProperty("seconds");
    // Added again rather than replaced, it is still the only one on that cut.
    now = stored(now, planLook(now, clipOf(now, "b"), look("starter-dissolve"), "look-3"));
    expect(now.timeline.picture!.map((e) => e.id)).toEqual(["look-3"]);
  });

  it("goes back to as designed without a trace, reaches further, and loses its place when it does", () => {
    const doc = film();
    let now = stored(doc, planLook(doc, clipOf(doc, "b"), look("starter-push-in"), "look-1"));
    now = stored(now, planTreatment(now, clipOf(now, "b"), "look-1", { point: { x: 0.2, y: 0.3 }, strength: 0.5 }));
    expect(now.timeline.picture![0]).toMatchObject({ point: { x: 0.2, y: 0.3 }, strength: 0.5 });
    now = stored(now, planTreatment(now, clipOf(now, "b"), "look-1", { strength: 1, reach: "video" }));
    expect(now.timeline.picture![0]).toMatchObject({ over: { video: true } });
    expect(now.timeline.picture![0]).not.toHaveProperty("point");
    expect(now.timeline.picture![0]).not.toHaveProperty("strength");
    expect(treatmentsOf(now, clipOf(now, "a"))!.effects.map((e) => e.reach)).toEqual(["video"]);
    now = stored(now, planWithout(now, ["look-1"]));
    expect(now.timeline).not.toHaveProperty("picture");
  });

  it("says why it cannot, and stores nothing", () => {
    const doc = film();
    expect(planLook(doc, clipOf(doc, "b"), look("starter-old-film"), "look-1", { reach: "scene" })).toEqual({ ok: false, reason: "This shot is in no scene." });
    expect(planTreatment(doc, clipOf(doc, "b"), "gone", { strength: 1 })).toMatchObject({ ok: false });
    expect(planWithout(doc, ["gone"])).toMatchObject({ ok: false });
    // About one thing in the picture: it goes on the shot whatever was chosen, in the middle until it is moved.
    const plan = planLook(doc, clipOf(doc, "b"), look("starter-spotlight"), "look-1", { reach: "video" });
    expect(stored(doc, plan).timeline.picture![0]).toMatchObject({ over: { clip: { clipId: "b" } }, point: { x: 0.5, y: 0.45 } });
  });

  const cut = (doc: Production, ...ops: ProductionOp[]) => stored(doc, { ok: true, edit: { summary: "Cut", ops } } as unknown as TreatmentPlan);
  const placedIn = (doc: Production) => {
    const found = findEdits(doc);
    return { transitions: found.transitions.map((t) => [t.into.clip.id, t.after?.clip.id]), effects: found.effects.map((e) => [e.shot?.clip.id, e.startFrame, e.durationFrames]), idle: found.idle.length };
  };

  it("stays on a shot that is trimmed, however much of it goes", () => {
    const doc = film();
    let now = stored(doc, planLook(doc, clipOf(doc, "b"), look("starter-dissolve"), "look-1"));
    now = stored(now, planLook(now, clipOf(now, "b"), look("starter-old-film"), "look-2"));
    // Far shorter than half: the middle of what it showed is gone.
    const long = { ...now, timeline: { ...now.timeline, tracks: now.timeline.tracks.map((t) => ({ ...t, clips: (t.clips as VideoClip[]).filter((c) => c.id !== "c").map((c) => (c.id === "b" ? { ...c, duration: 300, source: { ...c.source, outUs: 12_000_000 } } : c)) })) } } as Production;
    long.timeline.picture = long.timeline.picture!.map((e) => (e.kind === "transition" ? { ...e, into: { clip: anchorOf(clipOf(long, "b") as VideoClip) } } : { ...e, over: { clip: anchorOf(clipOf(long, "b") as VideoClip) } }));
    const short = cut(long, { op: "trimClip", clipId: "b", edge: "out", toFrame: 90 });
    expect(placedIn(short)).toEqual({ transitions: [["b", "a"]], effects: [["b", 60, 30]], idle: 0 });
    const later = cut(long, { op: "trimClip", clipId: "b", edge: "in", toFrame: 330 });
    expect(placedIn(later).effects).toEqual([["b", 330, 30]]);
  });

  it("stays on its own cut when the shot is split, and an effect goes on across the split as it was", () => {
    const doc = film();
    let now = stored(doc, planLook(doc, clipOf(doc, "b"), look("starter-dissolve"), "look-1"));
    now = stored(now, planLook(now, clipOf(now, "b"), look("starter-push-in"), "look-2"));
    const whole = now.timeline.picture!.find((e) => e.id === "look-2")!.recipe as EffectRecipe;
    const split = cut(now, { op: "splitClip", clipId: "b", atFrame: 80, newClipId: "b2" });
    expect(placedIn(split)).toEqual({ transitions: [["b", "a"]], effects: [["b", 60, 20], ["b2", 80, 40]], idle: 0 });
    const parts = findEdits(split).effects.map((e) => e.edit.recipe);
    expect([parts[0].comes, parts[0].leaves, parts[1].comes, parts[1].leaves]).toEqual([whole.comes, 0, 0, whole.leaves]);
    for (const [name, track] of Object.entries(whole.layer.channels)) {
      for (const f of [0, 7, 19, 20, 33, 59]) {
        const [part, t] = f < 20 ? [parts[0], f / 19] : [parts[1], (f - 20) / 39];
        expect(channelAt(part.layer.channels[name], 0, t), `${name} ${f}`).toBeCloseTo(channelAt(track, 0, f / 59), 1);
      }
    }
  });

  it("is drawn once on what is left of a shot that was split, whichever part goes", () => {
    const doc = film();
    const now = stored(doc, planLook(doc, clipOf(doc, "b"), look("starter-push-in"), "look-1"));
    const split = (at: number) => cut(now, { op: "splitClip", clipId: "b", atFrame: at, newClipId: "b2" });
    const without = (id: string, at: number) => placedIn(cut(split(at), { op: "removeClip", clipId: id, ripple: false }));
    expect(without("b2", 110)).toEqual({ transitions: [], effects: [["b", 60, 50]], idle: 1 });
    expect(without("b", 70)).toEqual({ transitions: [], effects: [["b2", 70, 50]], idle: 1 });
  });

  it("can be split anywhere, with every effect the library begins with", () => {
    const doc = film();
    for (const [id, l] of looks) {
      if (l.recipe.kind !== "effect") continue;
      const now = stored(doc, planLook(doc, clipOf(doc, "b"), l, "look-1"));
      for (let at = 61; at < 120; at++) expect(placedIn(cut(now, { op: "splitClip", clipId: "b", atFrame: at, newClipId: "b2" })).effects, `${id} ${at}`).toHaveLength(2);
    }
  });

  it("leaves out an effect whose part of the shot is cut away, and keeps the time of one that stays", () => {
    const doc = film();
    const now = stored(doc, planLook(doc, clipOf(doc, "b"), look("starter-old-film"), "look-1"));
    const some = cut(now, { op: "setPictureEdits", edits: now.timeline.picture!.map((e) => ({ ...e, over: { ...(e as EffectEdit).over, from: 1, seconds: 0.5 } }) as PictureEdit) });
    expect(placedIn(some).effects).toEqual([["b", 90, 15]]);
    expect(placedIn(cut(some, { op: "trimClip", clipId: "b", edge: "in", toFrame: 80 })).effects).toEqual([["b", 90, 15]]);
    expect(placedIn(cut(some, { op: "splitClip", clipId: "b", atFrame: 80, newClipId: "b2" })).effects).toEqual([["b2", 90, 15]]);
    expect(cut(some, { op: "trimClip", clipId: "b", edge: "in", toFrame: 110 }).timeline).not.toHaveProperty("picture");
    expect(placedIn(cut(some, { op: "trimClip", clipId: "b", edge: "out", toFrame: 80 }))).toMatchObject({ effects: [] });
  });

  it("shows a transition from just before its cut, and an effect over its shot", () => {
    const doc = film();
    let now = stored(doc, planLook(doc, clipOf(doc, "b"), look("starter-dissolve"), "look-1"));
    now = stored(now, planLook(now, clipOf(now, "b"), look("starter-old-film"), "look-2"));
    const cut = stretchToSee(now, "look-1", clipOf(now, "b"))!;
    expect(cut.from).toBeLessThan(60 - 15);
    expect(cut.to).toBeGreaterThan(60 + 15);
    expect(stretchToSee(now, "look-2", clipOf(now, "b"))).toEqual({ from: 60, to: 120 });
  });
});
