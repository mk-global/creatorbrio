/**
 * Held frames in the document (#513): what admission takes and refuses, and
 * what trimming, splitting and undoing do to a still that moves.
 */
import { describe, expect, it } from "vitest";

import { admitProduction, MAX_SOURCE_US, type LedgerMedia } from "@/lib/video/production";
import { applyChangeSet, applyToHistory, createHistory, undo, type ProductionOp } from "@/lib/video/production/changes";
import { framingFor, motionOf } from "@/lib/video/still-motion";
import type { Clip, Production, StillClip } from "@/types/production";
import { footageProduction, MEDIA } from "./helpers/production-fixtures";

const AT = "2026-12-24T09:00:00.000Z";
const PICTURE = { width: 1920, height: 1080 };
const CANVAS = { width: 1080, height: 1920 };
const PUSH = framingFor({ move: "push-in", closeness: "closer", focus: { x: 0.5, y: 0.5 } }, PICTURE, CANVAS, 60);

/** The footage fixture with one more picture track, holding a frame of the b-roll from frame 0 for 60 frames. */
function withHold(over: Record<string, unknown> = {}): Production {
  const doc = footageProduction();
  const clip = { kind: "still", id: "hold", start: 0, duration: 60, mediaId: MEDIA.bRoll, frameUs: 1_500_000, framing: PUSH, provenance: { by: "user", changeSetId: "cs-1" }, ...over } as StillClip;
  doc.timeline.tracks.push({ id: "t-hold", kind: "video", role: "b-roll", hidden: false, clips: [clip] });
  return doc;
}
const HOLD_AT = `timeline.tracks[${footageProduction().timeline.tracks.length}].clips[0]`;

const ledger = (durationUs: number): Map<string, LedgerMedia> =>
  new Map(
    footageProduction().media.map(({ mediaId, role }) => [mediaId, { kind: role === "music" ? "audio" : role === "logo" ? "image" : "video", ...(mediaId === MEDIA.bRoll ? { durationUs } : {}) } as LedgerMedia])
  );

function problems(doc: unknown, options?: Parameters<typeof admitProduction>[1]) {
  const result = admitProduction(doc, options);
  return result.ok ? [] : result.issues.map(({ code, path }) => ({ code, path }));
}

function apply(doc: Production, ops: ProductionOp[]): Production {
  const result = applyChangeSet(doc, { id: "cs-test", baseRevision: doc.revision, at: AT, by: "user", summary: "Test change", ops });
  if (result.status !== "applied") throw new Error(JSON.stringify(result));
  return result.production;
}
const still = (doc: Production, id: string) => doc.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === id) as StillClip;

describe("a held frame in the document", () => {
  it("names a video of the production and a moment of it, from its first microsecond to its last", () => {
    for (const frameUs of [0, 1_500_000, 1_999_999]) expect(problems(withHold({ frameUs }), { ledger: ledger(2_000_000) })).toEqual([]);
    expect(problems(withHold({ frameUs: 2_000_000 }), { ledger: ledger(2_000_000) })).toEqual([{ code: "out_of_range", path: `${HOLD_AT}.frameUs` }]);
  });

  it.each([
    ["a fraction", 1.5],
    ["a negative time", -1],
    ["a time beyond any source", MAX_SOURCE_US + 1],
    ["text", "1500000"],
    ["nothing", null],
  ])("refuses %s as the moment", (_, frameUs) => {
    expect(problems(withHold({ frameUs })).map((p) => p.path)).toContain(`${HOLD_AT}.frameUs`);
  });

  it("is refused on an image or a sound, as an image still is on a video", () => {
    const refused = [{ code: "inconsistent", path: `${HOLD_AT}.mediaId` }];
    expect(problems(withHold({ mediaId: MEDIA.logo }))).toEqual(refused);
    expect(problems(withHold({ mediaId: MEDIA.music }))).toEqual(refused);
    const doc = withHold();
    delete still(doc, "hold").frameUs;
    expect(problems(doc)).toEqual(refused);
  });
});

describe("editing a still that moves", () => {
  it("plays the same motion over its new length, whichever edge is trimmed", () => {
    const doc = withHold();
    const longer = still(apply(doc, [{ op: "trimClip", clipId: "hold", edge: "out", toFrame: 90 }]), "hold");
    expect(longer).toMatchObject({ start: 0, duration: 90, frameUs: 1_500_000 });
    expect(motionOf(longer.framing, PICTURE, CANVAS, 90)).toMatchObject({ move: "push-in", closeness: "closer" });
    const shorter = still(apply(doc, [{ op: "trimClip", clipId: "hold", edge: "in", toFrame: 45 }]), "hold");
    // A still has no source time to move, so its moment stays.
    expect(shorter).toMatchObject({ start: 45, duration: 15, frameUs: 1_500_000 });
    expect(motionOf(shorter.framing, PICTURE, CANVAS, 15)).toMatchObject({ move: "push-in", closeness: "closer" });
  });

  it("joins at the cut when split, both halves holding the same frame, and undo puts it back", () => {
    const created = createHistory(withHold());
    if (!created.ok) throw new Error(JSON.stringify(created.result));
    const start = created.history;
    const { history, result } = applyToHistory(start, { id: "cs-split", baseRevision: start.current.revision, at: AT, by: "user", summary: "Split", ops: [{ op: "splitClip", clipId: "hold", atFrame: 20, newClipId: "hold-2" }] });
    expect(result.status).toBe("applied");
    const [left, right] = [still(history.current, "hold"), still(history.current, "hold-2")];
    expect(left).toMatchObject({ start: 0, duration: 20, frameUs: 1_500_000 });
    expect(right).toMatchObject({ start: 20, duration: 40, frameUs: 1_500_000 });
    expect(left.framing!.at(-1)).toEqual({ frame: 20, value: right.framing![0].value });
    expect(right.framing!.at(-1)).toEqual({ frame: 40, value: PUSH[1].value });
    const undone = undo(history, { changeSetId: "cs-undo", at: AT }).history.current;
    expect(still(undone, "hold")).toEqual(still(start.current, "hold"));
    expect(still(undone, "hold-2")).toBeUndefined();
  });

  it("still crops a moving clip's framing at a trim, as before", () => {
    const doc = footageProduction();
    const framing = (d: Production) => (d.timeline.tracks[0].clips[0] as { framing?: { frame: number }[] }).framing!;
    const clip = doc.timeline.tracks[0].clips[0];
    const cut = clip.start + clip.duration - 10;
    const next = apply(doc, [{ op: "trimClip", clipId: clip.id, edge: "out", toFrame: cut }]);
    expect(framing(next)).toEqual(framing(doc).filter((k) => k.frame <= clip.duration - 10));
  });
});
