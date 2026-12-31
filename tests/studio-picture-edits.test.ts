/** Transitions and effects changed by hand in the editor (#615): what lies on a shot, and each change as one edit of the stored list. */
import { describe, expect, it } from "vitest";

import { looksOf } from "@/lib/video/picture/catalogue";
import { applyChangeSet } from "@/lib/video/production/changes";
import { admitProduction } from "@/lib/video/production";
import { planLook, planTreatment, planWithout, stretchToSee, treatedClips, treatmentsOf, type TreatmentPlan } from "@/lib/video/studio/picture-edits";
import { laneViews } from "@/lib/video/studio/timeline-view";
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
