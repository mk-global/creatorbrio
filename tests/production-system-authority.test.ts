/**
 * Production-service authority in the engine (#281, under #278).
 *
 * The `system` actor is automatic production. It is narrower than a person:
 * bound to its open run and the protected-scene guard like an agent, limited
 * to an allow-list of operations, and the only actor that records automatic
 * advances, which are never approvals. A scene's realization fingerprint and
 * `diverged` flag are the engine's, computed from content alone.
 */
import { describe, expect, it } from "vitest";

import { admitProduction } from "@/lib/video/production";
import {
  applyChangeSet,
  applyToHistory,
  createHistory,
  heldBy,
  realizationDigest,
  SYSTEM_OPS,
  undo,
  type ChangeSetResult,
} from "@/lib/video/production/changes";
import type { Clip, GraphicsClip, Production, Scene } from "@/types/production";
import { hybridProduction } from "./helpers/production-fixtures";

const AT = "2026-11-30T10:00:00.000Z";
const EVIDENCE = ["a".repeat(64)];
const ADVANCE = { policy: "autopilot.realize@1", evidence: EVIDENCE };
const RUN = { run: { runId: "svc-1", scope: null } };
const scopedTo = (...sceneIds: string[]) => ({ run: { runId: "svc-1", scope: sceneIds.map((sceneId) => ({ kind: "scene" as const, sceneId })) } });

function cs(doc: Production, ops: unknown[], by: string, extra: Record<string, unknown> = {}) {
  const runId = by === "user" ? {} : { runId: "svc-1" };
  return { id: `cs-${by}`, baseRevision: doc.revision, at: AT, by, summary: "Test change", ops, ...runId, ...extra };
}
const svc = (doc: Production, ops: unknown[]) => cs(doc, ops, "system");
const person = (doc: Production, ops: unknown[]) => cs(doc, ops, "user");

function applied(result: ChangeSetResult): Production {
  if (result.status !== "applied") throw new Error(JSON.stringify(result, null, 1));
  expect(admitProduction(result.production).ok).toBe(true);
  return result.production;
}

function refused(result: ChangeSetResult, stage: string, code: string) {
  if (result.status !== "rejected") throw new Error(`expected a refusal, got ${result.status}`);
  expect(result.stage).toBe(stage);
  expect(result.issues.map((i) => i.code)).toContain(code);
}

const sceneOf = (doc: Production, id: string): Scene => doc.storyboard!.scenes.find((s) => s.id === id)!;

/**
 * The hybrid fixture with scene-h1's clips taken out of the scene by the
 * person, so it is a scene automatic production may fill: in the fixture
 * itself those clips are the person's, which the service never touches.
 */
function serviceProduction(): Production {
  const doc = hybridProduction();
  return applied(applyChangeSet(doc, person(doc, [{ op: "setClipScene", clipId: "hx-v1", sceneId: null }, { op: "setClipScene", clipId: "hx-a1", sceneId: null }])));
}

/** A title-card-like clip the service makes for scene-h1, on the graphics track before the diagram. */
function serviceCard(doc: Production) {
  const diagram = doc.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === "hx-diagram")! as GraphicsClip;
  const { provenance: _provenance, ...rest } = structuredClone(diagram);
  void _provenance;
  return { op: "insertClip", trackId: "hx-gfx", clip: { ...rest, id: "svc-card", start: 0, duration: 60, sceneId: "scene-h1" } };
}

describe("the system actor is bound to its run and an allow-list", () => {
  it("refuses an automatic change that belongs to no open run", () => {
    const doc = hybridProduction();
    const noRun = { ...svc(doc, [{ op: "editScene", sceneId: "scene-h1", patch: { title: "x" } }]) } as Record<string, unknown>;
    delete noRun.runId;
    refused(applyChangeSet(doc, noRun), "change_set", "forbidden");
  });

  it("refuses everything outside the allow-list, and every person-only decision", () => {
    const doc = hybridProduction();
    const forbidden: unknown[] = [
      { op: "renameProduction", name: "Renamed by automation" },
      { op: "removeMedia", mediaId: "1".repeat(64) },
      { op: "addComment", comment: { id: "c-svc", target: { kind: "scene", sceneId: "scene-h1" }, text: "Looks done", kind: "note" } },
      { op: "removeMarker", markerId: "m-1" },
      { op: "resolveComment", commentId: "c-1" },
      { op: "setScriptStatus", status: "approved" },
    ];
    for (const op of forbidden) refused(applyChangeSet(doc, svc(doc, [op]), RUN), "operations", "forbidden");
    for (const status of ["approved", "final", "locked", "rejected", "changes_requested"]) {
      refused(applyChangeSet(doc, svc(doc, [{ op: "setSceneStatus", sceneId: "scene-h1", status, advance: ADVANCE }]), RUN), "operations", "forbidden");
    }
    for (const name of ["renameProduction", "removeMedia", "addComment", "addMarker", "removeMarker", "resolveComment"]) {
      expect(SYSTEM_OPS.has(name as never)).toBe(false);
    }
  });

  it("keeps stage gates, media removal and realization records away from agents", () => {
    const doc = hybridProduction();
    for (const op of [{ op: "setStage", stage: "finishing" }, { op: "removeMedia", mediaId: "1".repeat(64) }, { op: "setSceneRealization", sceneId: "scene-h1", realization: null }]) {
      refused(applyChangeSet(doc, cs(doc, [op], "agent"), RUN), "operations", "forbidden");
    }
  });

  it("requires automatic stage and status changes to be recorded advances, and lets no one else record one", () => {
    const doc = hybridProduction();
    refused(applyChangeSet(doc, svc(doc, [{ op: "setSceneStatus", sceneId: "scene-h1", status: "producing" }]), RUN), "operations", "forbidden");
    refused(applyChangeSet(doc, svc(doc, [{ op: "setStage", stage: "finishing" }]), RUN), "operations", "forbidden");
    refused(applyChangeSet(doc, person(doc, [{ op: "setStage", stage: "finishing", advance: ADVANCE }])), "operations", "forbidden");
    refused(applyChangeSet(doc, cs(doc, [{ op: "setSceneStatus", sceneId: "scene-h1", status: "approved", advance: ADVANCE }], "agent"), RUN), "operations", "forbidden");
  });

  it("refuses a malformed advance before anything applies", () => {
    const doc = hybridProduction();
    for (const advance of [{ policy: "Approve everything!", evidence: [] }, { policy: "autopilot.realize@1", evidence: ["not-a-digest"] }, { policy: "autopilot.realize@1", evidence: [], runId: "x" }]) {
      refused(applyChangeSet(doc, svc(doc, [{ op: "setSceneStatus", sceneId: "scene-h1", status: "producing", advance }]), RUN), "change_set", "invalid_op");
    }
  });

  it("never lets a realization or advance travel with plan content, and commits a stage advance alone", () => {
    const doc = serviceProduction();
    const advance = { op: "setSceneStatus", sceneId: "scene-h1", status: "producing", advance: ADVANCE };
    refused(applyChangeSet(doc, svc(doc, [advance, { op: "editScene", sceneId: "scene-h1", patch: { title: "x" } }]), RUN), "operations", "forbidden");
    refused(applyChangeSet(doc, svc(doc, [{ op: "setSceneRealization", sceneId: "scene-h1", realization: { clipIds: ["hx-v1"] } }, { op: "editScriptLine", lineId: "line-1", text: "x" }]), RUN), "operations", "forbidden");
    refused(applyChangeSet(doc, svc(doc, [{ op: "setStage", stage: "finishing", advance: ADVANCE }, advance]), RUN), "operations", "forbidden");
    applied(applyChangeSet(doc, svc(doc, [advance, { op: "setGraphicParams", clipId: "hx-diagram", params: { style: "calm" } }]), scopedTo("scene-h1", "scene-h2")));
  });

  it("changes a producing or realized scene only when its run names that scene", () => {
    const doc = hybridProduction();
    const edit = [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "calm" } }];
    refused(applyChangeSet(doc, svc(doc, edit), RUN), "scope", "out_of_scope");
    refused(applyChangeSet(doc, svc(doc, edit), scopedTo("scene-h1")), "scope", "out_of_scope");
    applied(applyChangeSet(doc, svc(doc, edit), scopedTo("scene-h2")));
  });
});

describe("autopilot transitions and the automatic-advance record", () => {
  it("moves a scene through production with recorded advances that are never approvals", () => {
    const doc = serviceProduction();
    const producing = applied(applyChangeSet(doc, svc(doc, [{ op: "setSceneStatus", sceneId: "scene-h1", status: "producing", advance: ADVANCE }]), scopedTo("scene-h1")));
    expect(sceneOf(producing, "scene-h1").status).toBe("producing");
    expect(sceneOf(producing, "scene-h1").advance).toEqual({ policy: "autopilot.realize@1", runId: "svc-1", at: AT, evidence: EVIDENCE });
    expect(sceneOf(producing, "scene-h1").approvals).toEqual([]);

    const realized = applied(applyChangeSet(producing, svc(producing, [
      serviceCard(producing),
      { op: "setSceneRealization", sceneId: "scene-h1", realization: { clipIds: ["svc-card"] } },
      { op: "setSceneStatus", sceneId: "scene-h1", status: "realized", advance: ADVANCE },
    ]), scopedTo("scene-h1")));
    const r = sceneOf(realized, "scene-h1").realization!;
    expect(r.fingerprint).toBe(realizationDigest(realized, "scene-h1"));
    expect(r.materializedAtRevision).toBe(realized.revision);
    expect(r.diverged).toBe(false);
    expect(sceneOf(realized, "scene-h1").approvals).toEqual([]);
  });

  it("refuses transitions outside the autopilot map", () => {
    const doc = serviceProduction();
    refused(applyChangeSet(doc, svc(doc, [{ op: "setSceneStatus", sceneId: "scene-h1", status: "realized", advance: ADVANCE }]), scopedTo("scene-h1")), "operations", "invalid_transition");
    refused(applyChangeSet(doc, svc(doc, [{ op: "setSceneStatus", sceneId: "scene-h2", status: "blocked", advance: ADVANCE }]), scopedTo("scene-h2")), "operations", "invalid_transition");
  });

  it("re-produces a realized scene only while its realization is not hand-edited", () => {
    const doc = hybridProduction();
    const again = [{ op: "setSceneStatus", sceneId: "scene-h2", status: "producing", advance: ADVANCE }];
    applied(applyChangeSet(doc, svc(doc, again), scopedTo("scene-h2")));
    const edited = applied(applyChangeSet(doc, person(doc, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "bold" } }])));
    expect(sceneOf(edited, "scene-h2").realization!.diverged).toBe(true);
    refused(applyChangeSet(edited, svc(edited, again), scopedTo("scene-h2")), "operations", "forbidden");
  });

  it("never records, replaces or clears a hand-edited realization, by any route", () => {
    const doc = hybridProduction();
    const clipIds = [...sceneOf(doc, "scene-h2").realization!.clipIds];
    const scope = scopedTo("scene-h2");
    // Unedited, the service may record the realization again.
    applied(applyChangeSet(doc, svc(doc, [{ op: "setSceneRealization", sceneId: "scene-h2", realization: { clipIds } }]), scope));

    const edited = applied(applyChangeSet(doc, person(doc, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "bold" } }])));
    const routes: unknown[][] = [
      // Re-record, then re-produce.
      [{ op: "setSceneRealization", sceneId: "scene-h2", realization: { clipIds } }, { op: "setSceneStatus", sceneId: "scene-h2", status: "producing", advance: ADVANCE }],
      // Clear, then re-produce.
      [{ op: "setSceneRealization", sceneId: "scene-h2", realization: null }, { op: "setSceneStatus", sceneId: "scene-h2", status: "producing", advance: ADVANCE }],
      // Overwrite the hand edit in place and record that as the realization.
      [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "light" } }, { op: "setSceneRealization", sceneId: "scene-h2", realization: { clipIds } }],
      // Clear alone.
      [{ op: "setSceneRealization", sceneId: "scene-h2", realization: null }],
    ];
    for (const ops of routes) refused(applyChangeSet(edited, svc(edited, ops), scope), "operations", "forbidden");
  });

  it("lets a person delete a clip automatic production made, and then leaves the scene to them (#513)", () => {
    const doc = hybridProduction();
    const before = sceneOf(doc, "scene-h2").realization!;
    const removed = before.clipIds[0];
    const edited = applied(applyChangeSet(doc, person(doc, [{ op: "removeClip", clipId: removed, ripple: false }])));
    const after = sceneOf(edited, "scene-h2").realization!;
    expect(after.clipIds).toEqual(before.clipIds.slice(1));
    expect(after.fingerprint).toBe(before.fingerprint);
    expect(after.diverged).toBe(true);
    refused(applyChangeSet(edited, svc(edited, [{ op: "setSceneRealization", sceneId: "scene-h2", realization: { clipIds: after.clipIds } }]), scopedTo("scene-h2")), "operations", "forbidden");
    // Automatic production's own records are still judged as they are: it cannot leave a list naming a clip that is gone.
    refused(applyChangeSet(doc, svc(doc, [{ op: "removeClip", clipId: removed, ripple: false }]), scopedTo("scene-h2")), "admission", "dangling_reference");
  });

  it("never changes or advances a hand-edited scene through its clips or its status", () => {
    const doc = hybridProduction();
    const edited = applied(applyChangeSet(doc, person(doc, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "bold" } }])));
    const scope = scopedTo("scene-h2");
    // Setting the clip back to what was realized, then re-producing.
    refused(applyChangeSet(edited, svc(edited, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "calm" } }]), scope), "scope", "forbidden");
    // Overwriting the hand edit with new content.
    refused(applyChangeSet(edited, svc(edited, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "light" } }]), scope), "scope", "forbidden");
    // A producing scene the person edited is not advanced to realized.
    const producing = applied(applyChangeSet(doc, svc(doc, [{ op: "setSceneStatus", sceneId: "scene-h2", status: "producing", advance: ADVANCE }]), scope));
    const editedWhileProducing = applied(applyChangeSet(producing, person(producing, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "bold" } }])));
    refused(applyChangeSet(editedWhileProducing, svc(editedWhileProducing, [{ op: "setSceneStatus", sceneId: "scene-h2", status: "realized", advance: ADVANCE }]), scope), "operations", "forbidden");
  });

  it("never realizes or changes a scene the person filled, or one they marked final", () => {
    const doc = hybridProduction();
    // scene-h1 holds the person's clips and no realization.
    refused(applyChangeSet(doc, svc(doc, [{ op: "setSceneStatus", sceneId: "scene-h1", status: "producing", advance: ADVANCE }]), scopedTo("scene-h1")), "operations", "forbidden");
    refused(applyChangeSet(doc, svc(doc, [{ op: "setSceneRealization", sceneId: "scene-h1", realization: { clipIds: ["hx-v1", "hx-a1"] } }]), scopedTo("scene-h1")), "operations", "forbidden");
    refused(applyChangeSet(doc, svc(doc, [{ op: "trimClip", clipId: "hx-v1", edge: "out", toFrame: 50 }]), scopedTo("scene-h1")), "scope", "forbidden");
    // scene-h2 marked final: its clips and realization stay as the person accepted them.
    const final = applied(applyChangeSet(doc, person(doc, [{ op: "setSceneStatus", sceneId: "scene-h2", status: "final" }])));
    const clipIds = [...sceneOf(final, "scene-h2").realization!.clipIds];
    refused(applyChangeSet(final, svc(final, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "light" } }, { op: "setSceneRealization", sceneId: "scene-h2", realization: { clipIds } }]), scopedTo("scene-h2")), "operations", "forbidden");
    refused(applyChangeSet(final, svc(final, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "light" } }]), scopedTo("scene-h2")), "scope", "forbidden");
  });

  it("never unholds a scene the person marked by editing its plan, or by removing and re-adding it", () => {
    const doc = hybridProduction();
    for (const status of ["final", "changes_requested"]) {
      const marked = applied(applyChangeSet(doc, person(doc, [{ op: "setSceneStatus", sceneId: "scene-h2", status }])));
      refused(applyChangeSet(marked, svc(marked, [{ op: "editScene", sceneId: "scene-h2", patch: { title: "Retitled" } }]), scopedTo("scene-h2")), "scope", "forbidden");
      const copy = structuredClone(sceneOf(marked, "scene-h2")) as unknown as Record<string, unknown>;
      for (const owned of ["provenance", "status", "approvals", "comments", "realization", "advance"]) delete copy[owned];
      refused(applyChangeSet(marked, svc(marked, [{ op: "removeScene", sceneId: "scene-h2" }, { op: "addScene", scene: copy, afterSceneId: "scene-h1" }]), scopedTo("scene-h2")), "scope", "forbidden");
    }
  });

  it("refuses an automatic-advance record written into a scene by a person or an agent", () => {
    const doc = hybridProduction();
    const scene = { ...structuredClone(sceneOf(doc, "scene-h1")), id: "scene-forged" } as unknown as Record<string, unknown>;
    for (const owned of ["provenance", "status", "approvals", "comments", "realization"]) delete scene[owned];
    scene.advance = { policy: "autopilot.realize@1", runId: "forged-run", at: AT, evidence: EVIDENCE };
    for (const by of ["user", "agent"]) {
      const r = applyChangeSet(doc, cs(doc, [{ op: "addScene", scene, afterSceneId: "scene-h2" }], by), by === "agent" ? RUN : undefined);
      refused(r, "change_set", "invalid_op");
    }
  });

  it("still moves a held scene as a whole when an earlier scene ripples", () => {
    const doc = serviceProduction();
    const edited = applied(applyChangeSet(doc, person(doc, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "bold" } }])));
    // The service fills scene-h1 with a longer card and ripples everything after it by the same amount.
    const ripple = edited.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.start >= 60).map((c) => ({ op: "moveClip", clipId: c.id, start: c.start + 30 })));
    const card = serviceCard(edited);
    const moved = applied(applyChangeSet(edited, svc(edited, [...ripple, { ...card, clip: { ...card.clip, duration: 90 } }, { op: "setSceneRealization", sceneId: "scene-h1", realization: { clipIds: ["svc-card"] } }]), scopedTo("scene-h1")));
    expect(sceneOf(moved, "scene-h2").realization!.diverged).toBe(true);
    expect(realizationDigest(moved, "scene-h2")).toBe(realizationDigest(edited, "scene-h2"));
  });

  it("keeps the author of a clip when automatic production moves it, and keeps its own stamp current on what it made", () => {
    const doc = serviceProduction();
    const edited = applied(applyChangeSet(doc, person(doc, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "bold" } }])));
    const clip = (d: Production, id: string) => (d.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === id) as Clip).provenance;
    expect(clip(edited, "hx-diagram").by).toBe("user");
    const first = applied(applyChangeSet(edited, svc(edited, [serviceCard(edited), { op: "setSceneRealization", sceneId: "scene-h1", realization: { clipIds: ["svc-card"] } }]), scopedTo("scene-h1")));
    expect(clip(first, "svc-card")).toEqual({ by: "system", changeSetId: "cs-system" });
    // The service moves a later scene as a whole, and one of its own clips.
    const ripple = first.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.start >= 60).map((c) => ({ op: "moveClip", clipId: c.id, start: c.start + 30 })));
    const moved = applied(applyChangeSet(first, cs(first, [...ripple, { op: "moveClip", clipId: "svc-card", start: 10 }], "system", { id: "cs-system-2" }), scopedTo("scene-h1")));
    expect((moved.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === "hx-diagram") as Clip).start).toBeGreaterThan(60);
    // The person's clip is still the person's, with the stamp it had.
    expect(clip(moved, "hx-diagram")).toEqual(clip(first, "hx-diagram"));
    expect(clip(moved, "hx-diagram").by).toBe("user");
    // What the service made is still its own, stamped by the move.
    expect(clip(moved, "svc-card")).toEqual({ by: "system", changeSetId: "cs-system-2" });
    // A person's move makes the clip theirs.
    const nudged = applied(applyChangeSet(moved, cs(moved, [{ op: "moveClip", clipId: "svc-card", start: 12 }], "user", { id: "cs-user-move" })));
    expect(clip(nudged, "svc-card")).toEqual({ by: "user", changeSetId: "cs-user-move" });
  });

  it("moves the stage only forward, and never to delivery or archive", () => {
    const doc = applied(applyChangeSet(hybridProduction(), person(hybridProduction(), [{ op: "setStage", stage: "storyboard" }])));
    const to = (stage: string) => applyChangeSet(doc, svc(doc, [{ op: "setStage", stage, advance: ADVANCE }]), RUN);
    expect(applied(to("assembly")).stage).toBe("assembly");
    for (const stage of ["delivered", "archived", "storyboard", "brief"]) refused(to(stage), "operations", "forbidden");
    // The person still decides delivery.
    expect(applied(applyChangeSet(doc, person(doc, [{ op: "setStage", stage: "delivered" }]))).stage).toBe("delivered");
  });

  it("never re-produces a hand-edited realization after a plan edit returns the scene to proposed", () => {
    const doc = hybridProduction();
    const edited = applied(applyChangeSet(doc, person(doc, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "bold" } }])));
    const retitled = applied(applyChangeSet(edited, person(edited, [{ op: "editScene", sceneId: "scene-h2", patch: { title: "Retitled" } }])));
    expect(sceneOf(retitled, "scene-h2").status).toBe("proposed");
    expect(sceneOf(retitled, "scene-h2").realization!.diverged).toBe(true);
    refused(applyChangeSet(retitled, svc(retitled, [{ op: "setSceneStatus", sceneId: "scene-h2", status: "producing", advance: ADVANCE }]), scopedTo("scene-h2")), "operations", "forbidden");
  });

  it("lets a change set's own scope name a protected scene under an unscoped run", () => {
    const doc = hybridProduction();
    const edit = [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "calm" } }];
    applied(applyChangeSet(doc, { ...svc(doc, edit), scope: { sceneIds: ["scene-h2"] } }, RUN));
    refused(applyChangeSet(doc, { ...svc(doc, edit), scope: { sceneIds: ["scene-h1"] } }, RUN), "scope", "out_of_scope");
  });

  it("drops the advance record when a person changes the status, the plan or the stage", () => {
    const doc = serviceProduction();
    const producing = applied(applyChangeSet(doc, svc(doc, [{ op: "setSceneStatus", sceneId: "scene-h1", status: "producing", advance: ADVANCE }]), scopedTo("scene-h1")));
    const blocked = applied(applyChangeSet(producing, person(producing, [{ op: "setSceneStatus", sceneId: "scene-h1", status: "blocked" }])));
    expect(sceneOf(blocked, "scene-h1").advance).toBeUndefined();
    const replanned = applied(applyChangeSet(producing, person(producing, [{ op: "editScene", sceneId: "scene-h1", patch: { title: "Retitled" } }])));
    expect(sceneOf(replanned, "scene-h1").status).toBe("proposed");
    expect(sceneOf(replanned, "scene-h1").advance).toBeUndefined();

    const staged = applied(applyChangeSet(doc, svc(doc, [{ op: "setStage", stage: "finishing", advance: { policy: "autopilot.stage@1", evidence: [] } }]), RUN));
    expect(staged.stageAdvance).toEqual({ policy: "autopilot.stage@1", runId: "svc-1", at: AT, evidence: [] });
    const personStage = applied(applyChangeSet(staged, person(staged, [{ op: "setStage", stage: "review" }])));
    expect(personStage.stageAdvance).toBeUndefined();
  });

  it("admits stored advance records only in their exact shape", () => {
    const doc = hybridProduction();
    const good = { ...doc, stageAdvance: { policy: "autopilot.stage@1", runId: "svc-1", at: AT, evidence: EVIDENCE } };
    expect(admitProduction(good).ok).toBe(true);
    const bad = { ...doc, stageAdvance: { policy: "autopilot.stage@1", at: AT, evidence: EVIDENCE } };
    expect(admitProduction(bad).ok).toBe(false);
    const asApproval = structuredClone(doc);
    (sceneOf(asApproval, "scene-h1") as unknown as Record<string, unknown>).advance = { policy: "autopilot.realize@1", runId: "svc-1", at: AT, evidence: EVIDENCE, by: "user" };
    expect(admitProduction(asApproval).ok).toBe(false);
  });
});

/** A captions clip as automatic production makes it for scene-h1: two cues of text over 60 frames. */
function serviceCaptions(): Record<string, unknown> {
  return {
    op: "insertClip",
    trackId: "hx-gfx",
    clip: {
      kind: "graphics",
      id: "svc-cap",
      start: 0,
      duration: 60,
      capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", cues: [{ start: 0, end: 30, text: "One two." }, { start: 30, end: 60, text: "Three four." }] } },
      layer: "front",
      sceneId: "scene-h1",
    },
  };
}
const CUES = (...cues: Array<[number, number, string]>) => ({ preset: "sentence", position: "lower", cues: cues.map(([start, end, text]) => ({ start, end, text })) });

describe("a captions clip automatic production made stays its own through changes that write no words (#345)", () => {
  function captioned(): Production {
    const doc = serviceProduction();
    return applied(applyChangeSet(doc, svc(doc, [serviceCaptions(), { op: "setSceneRealization", sceneId: "scene-h1", realization: { clipIds: ["svc-cap"] } }]), scopedTo("scene-h1")));
  }
  const clipOf = (d: Production, id: string) => d.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === id) as GraphicsClip | undefined;
  const stamp = (d: Production, id: string) => clipOf(d, id)!.provenance;
  const SYSTEM = { by: "system", changeSetId: "cs-system" };
  const edit = (doc: Production, ops: unknown[], by = "user") => applied(applyChangeSet(doc, cs(doc, ops, by, { id: `cs-${by}-edit` }), by === "agent" ? RUN : undefined));

  it("keeps the stamp it had through a person's trim, move and re-timing, which write no words", () => {
    const doc = captioned();
    expect(stamp(doc, "svc-cap")).toEqual(SYSTEM);
    // What the Studio sends for a trim: the trim and the cues spread over the shorter clip.
    const trimmed = edit(doc, [{ op: "trimClip", clipId: "svc-cap", edge: "out", toFrame: 45 }, { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."], [30, 45, "Three four."]) }]);
    expect(clipOf(trimmed, "svc-cap")!.duration).toBe(45);
    expect(stamp(trimmed, "svc-cap")).toEqual(SYSTEM);
    expect(stamp(edit(trimmed, [{ op: "moveClip", clipId: "svc-cap", start: 5 }]), "svc-cap")).toEqual(SYSTEM);
    expect(stamp(edit(doc, [{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 20, "One two."], [20, 60, "Three four."]) }]), "svc-cap")).toEqual(SYSTEM);
    // A new look is no new words either.
    expect(stamp(edit(doc, [{ op: "setGraphicParams", clipId: "svc-cap", params: { ...CUES([0, 30, "One two."], [30, 60, "Three four."]), position: "center" } }]), "svc-cap")).toEqual(SYSTEM);
  });

  it("keeps it when an agent only times the clip, and never when automatic production's own stamp is not what the clip had", () => {
    const doc = captioned();
    const timing = [{ op: "trimClip", clipId: "svc-cap", edge: "out", toFrame: 45 }, { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."], [30, 45, "Three four."]) }];
    expect(stamp(edit(doc, timing, "agent"), "svc-cap")).toEqual(SYSTEM);
    // A clip a person typed was never automatic: an agent timing it makes it the agent's, never automatic production's.
    const typed = edit(doc, [{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 60, "My own words."]) }]);
    expect(stamp(typed, "svc-cap")).toEqual({ by: "user", changeSetId: "cs-user-edit" });
    expect(stamp(edit(typed, [{ op: "trimClip", clipId: "svc-cap", edge: "out", toFrame: 45 }, { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 45, "My own words."]) }], "agent"), "svc-cap").by).toBe("agent");
    expect(stamp(edit(typed, [{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 60, "My own words."]) }], "agent"), "svc-cap").by).toBe("agent");
    // Typing the old words back is a change by the person, to a clip that was already theirs.
    const back = edit(typed, [{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."], [30, 60, "Three four."]) }]);
    expect(stamp(back, "svc-cap").by).toBe("user");
    // A clip a person made is never automatic production's, with whatever words and timing.
    const own = serviceCaptions();
    const end = Math.max(...doc.timeline.tracks.find((t) => t.id === "hx-gfx")!.clips.map((c) => c.start + c.duration));
    (own.clip as { id: string }).id = "own-cap";
    (own.clip as { start: number }).start = end + 10;
    const made = edit(doc, [own]);
    expect(stamp(made, "own-cap").by).toBe("user");
    // An agent that only moves it makes room: the clip stays the person's (#622). One that writes its words takes it.
    expect(stamp(edit(made, [{ op: "moveClip", clipId: "own-cap", start: end + 20 }], "agent"), "own-cap")).toEqual(stamp(made, "own-cap"));
    expect(stamp(edit(made, [{ op: "setGraphicParams", clipId: "own-cap", params: CUES([0, 60, "Other words."]) }], "agent"), "own-cap").by).toBe("agent");
  });

  it("takes the clip for whoever changes a word, adds or removes a cue, or makes it again", () => {
    const doc = captioned();
    const theirs = (ops: unknown[]) => expect(stamp(edit(doc, ops), "svc-cap")).toEqual({ by: "user", changeSetId: "cs-user-edit" });
    theirs([{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two!"], [30, 60, "Three four."]) }]);
    theirs([{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 20, "One two."], [20, 40, "Three four."], [40, 60, "Five."]) }]);
    // Cues cut away with no trim are the person's words removed, not a trim.
    theirs([{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 60, "One two."]) }]);
    theirs([{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "Three four."], [30, 60, "One two."]) }]);
    const again = (serviceCaptions().clip as Record<string, unknown>);
    theirs([{ op: "removeClip", clipId: "svc-cap", ripple: false }, { op: "insertClip", trackId: "hx-gfx", clip: again }]);
  });

  it("refuses to move a captions clip that still holds the script's words out of its scene, and allows it once the person writes their own", () => {
    const doc = captioned();
    // A realization the person cleared lists no clip, which is what lets a clip leave: admission alone does not stop it.
    const clear = { op: "setSceneRealization", sceneId: "scene-h1", realization: null };
    const refuse = (ops: unknown[], by = "user") => {
      const result = applyChangeSet(doc, cs(doc, ops, by, { id: `cs-${by}-edit` }), by === "agent" ? RUN : undefined);
      refused(result, "operations", "forbidden");
      expect(result.status === "rejected" && result.issues[0].message).toContain("write its words first");
    };
    refuse([clear, { op: "setClipScene", clipId: "svc-cap", sceneId: null }]);
    refuse([clear, { op: "setClipScene", clipId: "svc-cap", sceneId: "scene-h2" }]);
    // Cues cut away are still the script's words.
    refuse([clear, { op: "trimClip", clipId: "svc-cap", edge: "out", toFrame: 30 }, { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."]) }, { op: "setClipScene", clipId: "svc-cap", sceneId: null }]);
    // Half of a split is the clip it was split from.
    refuse([
      clear,
      { op: "splitClip", clipId: "svc-cap", atFrame: 30, newClipId: "svc-cap-2" },
      { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."]) },
      { op: "setGraphicParams", clipId: "svc-cap-2", params: CUES([0, 30, "Three four."]) },
      { op: "setClipScene", clipId: "svc-cap-2", sceneId: null },
    ]);
    // Removing the scene and detaching its clips is the same move.
    refuse([{ op: "removeScene", sceneId: "scene-h1" }, { op: "setClipScene", clipId: "svc-cap", sceneId: null }]);
    // An agent is held to it too, once a person has cleared the realization.
    const cleared = edit(doc, [clear]);
    refused(applyChangeSet(cleared, cs(cleared, [{ op: "setClipScene", clipId: "svc-cap", sceneId: null }], "agent"), RUN), "operations", "forbidden");
    // Writing words in the same change set makes the clip the person's own, which they may place anywhere.
    const own = edit(doc, [clear, { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 60, "My own words."]) }, { op: "setClipScene", clipId: "svc-cap", sceneId: null }]);
    expect(stamp(own, "svc-cap")).toEqual({ by: "user", changeSetId: "cs-user-edit" });
    expect(clipOf(own, "svc-cap")!.sceneId).toBeUndefined();
    // Removing the clip is how a person gets rid of one.
    expect(clipOf(edit(doc, [clear, { op: "removeClip", clipId: "svc-cap", ripple: false }]), "svc-cap")).toBeUndefined();
    // A clip no one stamped `system` may be moved as before.
    const typed = edit(doc, [{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 60, "My own words."]) }]);
    const cleared2 = edit(typed, [clear]);
    expect(clipOf(edit(cleared2, [{ op: "setClipScene", clipId: "svc-cap", sceneId: null }]), "svc-cap")!.sceneId).toBeUndefined();
  });

  it("keeps it when a trim cuts cues away and what is left is an unchanged run of them, and takes it for any other cut", () => {
    const doc = captioned();
    const cut = edit(doc, [{ op: "trimClip", clipId: "svc-cap", edge: "out", toFrame: 30 }, { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."]) }]);
    expect(stamp(cut, "svc-cap")).toEqual(SYSTEM);
    const front = edit(doc, [{ op: "trimClip", clipId: "svc-cap", edge: "in", toFrame: 30 }, { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "Three four."]) }]);
    expect(stamp(front, "svc-cap")).toEqual(SYSTEM);
    // A trim that also changes what is left is a change of words.
    const changed = edit(doc, [{ op: "trimClip", clipId: "svc-cap", edge: "out", toFrame: 30 }, { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two, edited."]) }]);
    expect(stamp(changed, "svc-cap").by).toBe("user");
    // Cues cut away with no trim are not a trim.
    expect(stamp(edit(doc, [{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."]) }]), "svc-cap").by).toBe("user");
  });

  it("keeps both halves of a split automatic when each half's cue texts are an unchanged run of the clip's, a single cue included", () => {
    const doc = captioned();
    const split = edit(doc, [
      { op: "splitClip", clipId: "svc-cap", atFrame: 30, newClipId: "svc-cap-2" },
      { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."]) },
      { op: "setGraphicParams", clipId: "svc-cap-2", params: CUES([0, 30, "Three four."]) },
    ]);
    expect(stamp(split, "svc-cap")).toEqual(SYSTEM);
    expect(stamp(split, "svc-cap-2")).toEqual(SYSTEM);
    // One cue over the whole clip, split in the middle: each half holds the same text as the clip did.
    const single = serviceProduction();
    const oneCue = { ...serviceCaptions(), clip: { ...(serviceCaptions().clip as object), capability: { id: "captions.timed", version: "1.0.0", params: CUES([0, 60, "One two."]) } } };
    const base = applied(applyChangeSet(single, svc(single, [oneCue, { op: "setSceneRealization", sceneId: "scene-h1", realization: { clipIds: ["svc-cap"] } }]), scopedTo("scene-h1")));
    const halves = edit(base, [
      { op: "splitClip", clipId: "svc-cap", atFrame: 30, newClipId: "svc-cap-2" },
      { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."]) },
      { op: "setGraphicParams", clipId: "svc-cap-2", params: CUES([0, 30, "One two."]) },
    ]);
    expect(stamp(halves, "svc-cap")).toEqual(SYSTEM);
    expect(stamp(halves, "svc-cap-2")).toEqual(SYSTEM);
    // An agent's split the same.
    expect(stamp(edit(doc, [{ op: "splitClip", clipId: "svc-cap", atFrame: 30, newClipId: "svc-cap-2" }, { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."]) }, { op: "setGraphicParams", clipId: "svc-cap-2", params: CUES([0, 30, "Three four."]) }], "agent"), "svc-cap-2")).toEqual(SYSTEM);
  });

  it("makes only the half whose words changed the person's, in the same change set or a later one, and no half of a clip they made automatic", () => {
    const doc = captioned();
    const ops = (second: string) => [
      { op: "splitClip", clipId: "svc-cap", atFrame: 30, newClipId: "svc-cap-2" },
      { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."]) },
      { op: "setGraphicParams", clipId: "svc-cap-2", params: CUES([0, 30, second]) },
    ];
    const together = edit(doc, ops("Three four, edited."));
    expect(stamp(together, "svc-cap")).toEqual(SYSTEM);
    expect(stamp(together, "svc-cap-2")).toEqual({ by: "user", changeSetId: "cs-user-edit" });
    const split = edit(doc, ops("Three four."));
    const later = edit(split, [{ op: "setGraphicParams", clipId: "svc-cap-2", params: CUES([0, 30, "Three four, edited."]) }]);
    expect(stamp(later, "svc-cap")).toEqual(SYSTEM);
    expect(stamp(later, "svc-cap-2").by).toBe("user");
    // A half whose words are not a run of the clip's (it is a split of a clip that was already the person's) is not automatic.
    const typed = edit(doc, [{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 60, "My own words."]) }]);
    const theirs = edit(typed, [{ op: "splitClip", clipId: "svc-cap", atFrame: 30, newClipId: "svc-cap-2" }, { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "My own words."]) }, { op: "setGraphicParams", clipId: "svc-cap-2", params: CUES([0, 30, "My own words."]) }]);
    expect(stamp(theirs, "svc-cap").by).toBe("user");
    expect(stamp(theirs, "svc-cap-2").by).toBe("user");
  });

  /** Two splits in one change set: the clip into svc-cap and svc-cap-2, then svc-cap-2 into svc-cap-2 and svc-cap-3, each half holding its own cues. */
  const chained = (third: string) => [
    { op: "splitClip", clipId: "svc-cap", atFrame: 20, newClipId: "svc-cap-2" },
    { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 20, "One two."]) },
    { op: "setGraphicParams", clipId: "svc-cap-2", params: CUES([0, 10, "One two."], [10, 40, "Three four."]) },
    { op: "splitClip", clipId: "svc-cap-2", atFrame: 30, newClipId: "svc-cap-3" },
    { op: "setGraphicParams", clipId: "svc-cap-2", params: CUES([0, 10, "One two."]) },
    { op: "setGraphicParams", clipId: "svc-cap-3", params: CUES([0, 30, third]) },
  ];

  it("traces a half of a half to the clip it came from, through every split in the change set", () => {
    const doc = captioned();
    const split = edit(doc, chained("Three four."));
    for (const id of ["svc-cap", "svc-cap-2", "svc-cap-3"]) expect(stamp(split, id), id).toEqual(SYSTEM);
    // The second-generation half whose words changed is the person's, the others are not.
    const edited = edit(doc, chained("Three four, edited."));
    expect(stamp(edited, "svc-cap")).toEqual(SYSTEM);
    expect(stamp(edited, "svc-cap-2")).toEqual(SYSTEM);
    expect(stamp(edited, "svc-cap-3")).toEqual({ by: "user", changeSetId: "cs-user-edit" });
  });

  it("refuses to move a half of a half out of its scene while it holds the script's words, and a clip made again is not the one that was there", () => {
    const doc = captioned();
    const clear = { op: "setSceneRealization", sceneId: "scene-h1", realization: null };
    refused(applyChangeSet(doc, cs(doc, [clear, ...chained("Three four."), { op: "setClipScene", clipId: "svc-cap-3", sceneId: null }], "user")), "operations", "forbidden");
    refused(applyChangeSet(doc, cs(doc, [clear, ...chained("Three four."), { op: "setClipScene", clipId: "svc-cap-3", sceneId: "scene-h2" }], "user")), "operations", "forbidden");
    // Removed and inserted again in another scene, under the same id, it is a clip the person made: authoring, and no detaching.
    const again = serviceCaptions().clip as Record<string, unknown>;
    const made = edit(doc, [clear, { op: "removeClip", clipId: "svc-cap", ripple: false }, { op: "insertClip", trackId: "hx-gfx", clip: { ...again, sceneId: "scene-h2" } }]);
    expect(stamp(made, "svc-cap")).toEqual({ by: "user", changeSetId: "cs-user-edit" });
    expect(clipOf(made, "svc-cap")!.sceneId).toBe("scene-h2");
  });

  it("keeps the surviving half automatic when one change set splits a caption and removes the original, as two change sets do (#357)", () => {
    const doc = captioned();
    const split = [
      { op: "splitClip", clipId: "svc-cap", atFrame: 30, newClipId: "svc-cap-2" },
      { op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 30, "One two."]) },
      { op: "setGraphicParams", clipId: "svc-cap-2", params: CUES([0, 30, "Three four."]) },
    ];
    // The scene's realization names the clip, so the person clears it to remove the clip, as the Studio's delete would have to.
    const clear = { op: "setSceneRealization", sceneId: "scene-h1", realization: null };
    const remove = { op: "removeClip", clipId: "svc-cap", ripple: false };
    const together = edit(doc, [clear, ...split, remove]);
    expect(clipOf(together, "svc-cap")).toBeUndefined();
    expect(stamp(together, "svc-cap-2")).toEqual(SYSTEM);
    // The Studio's way, in two change sets, gives the same.
    expect(stamp(edit(edit(doc, [clear, ...split]), [remove]), "svc-cap-2")).toEqual(SYSTEM);
    // A clip removed and inserted again under its id is a new clip, and so is a half split from it after.
    const again = serviceCaptions().clip as Record<string, unknown>;
    const remade = edit(doc, [remove, { op: "insertClip", trackId: "hx-gfx", clip: again }, ...split]);
    expect(stamp(remade, "svc-cap")).toEqual({ by: "user", changeSetId: "cs-user-edit" });
    expect(stamp(remade, "svc-cap-2")).toEqual({ by: "user", changeSetId: "cs-user-edit" });
  });

  it("makes an automatic caption the person's, with the words it holds, in one step that undo takes back (#357)", () => {
    const doc = captioned();
    const created = createHistory(doc);
    if (!created.ok) throw new Error("fixture not admitted");
    const kept = applyToHistory(created.history, person(doc, [{ op: "keepCaptionWords", clipId: "svc-cap" }]));
    if (kept.result.status !== "applied") throw new Error(JSON.stringify(kept.result));
    const now = kept.history.current;
    expect(stamp(now, "svc-cap")).toEqual({ by: "user", changeSetId: "cs-user" });
    // Nothing but whose words they are changes.
    expect(clipOf(now, "svc-cap")!.capability).toEqual(clipOf(doc, "svc-cap")!.capability);
    // A scene whose caption is the person's is theirs: automatic production never realizes it again over their words.
    expect(heldBy(now, sceneOf(now, "scene-h1"))).toBe("edited by hand");
    expect(sceneOf(now, "scene-h1").realization!.diverged).toBe(true);
    const again = applyChangeSet(now, svc(now, [{ op: "removeClip", clipId: "svc-cap", ripple: false }, serviceCaptions(), { op: "setSceneRealization", sceneId: "scene-h1", realization: { clipIds: ["svc-cap"] } }]), scopedTo("scene-h1"));
    refused(again, "operations", "forbidden");
    // Undo gives the caption back to automatic production, and the scene is as the pass made it again.
    const undone = undo(kept.history, { changeSetId: "cs-undo", at: AT });
    expect(stamp(undone.history.current, "svc-cap")).toEqual(SYSTEM);
    expect(heldBy(undone.history.current, sceneOf(undone.history.current, "scene-h1"))).toBeNull();
  });

  it("lets only a person keep a caption's words, only on a captions clip, and refuses any other field", () => {
    const doc = captioned();
    const keep = { op: "keepCaptionWords", clipId: "svc-cap" };
    refused(applyChangeSet(doc, cs(doc, [keep], "agent"), RUN), "operations", "forbidden");
    refused(applyChangeSet(doc, svc(doc, [keep]), RUN), "operations", "forbidden");
    expect(SYSTEM_OPS.has("keepCaptionWords" as never)).toBe(false);
    refused(applyChangeSet(doc, person(doc, [{ op: "keepCaptionWords", clipId: "hx-diagram" }])), "operations", "invalid_op");
    refused(applyChangeSet(doc, person(doc, [{ op: "keepCaptionWords", clipId: "no-such-clip" }])), "operations", "not_found");
    refused(applyChangeSet(doc, person(doc, [{ ...keep, words: ["Other words."] }])), "change_set", "invalid_op");
  });

  it("never keeps a caption's words in a locked scene, nor outside the scope a person's change set names (#357)", () => {
    let locked = captioned();
    for (const status of ["approved", "producing", "realized", "final", "locked"]) locked = edit(locked, [{ op: "setSceneStatus", sceneId: "scene-h1", status }]);
    // Whose words a caption holds decides what it shows, so a locked scene's caption stays automatic production's, as its words stay.
    refused(applyChangeSet(locked, person(locked, [{ op: "keepCaptionWords", clipId: "svc-cap" }])), "operations", "forbidden");
    const doc = captioned();
    const keep = (sceneId: string) => applyChangeSet(doc, cs(doc, [{ op: "keepCaptionWords", clipId: "svc-cap" }], "user", { scope: { sceneIds: [sceneId] } }));
    refused(keep("scene-h2"), "scope", "out_of_scope");
    expect(stamp(applied(keep("scene-h1")), "svc-cap").by).toBe("user");
  });

  it("lets an agent's scoped change set move or edit a caption with no scene when what it shows stays the same, and refuses a change to its words (#372)", () => {
    // A captions clip with no scene, stamped automatic: it shows its own words whoever's they are.
    const base = serviceProduction();
    const { sceneId: _sceneId, ...clip }: Record<string, unknown> = { ...(serviceCaptions().clip as Record<string, unknown>), id: "free-cap" };
    void _sceneId;
    const doc = applied(applyChangeSet(base, svc(base, [{ op: "insertClip", trackId: "hx-gfx", clip }]), RUN));
    expect(stamp(doc, "free-cap").by).toBe("system");
    const agent = (ops: unknown[]) => applyChangeSet(doc, cs(doc, ops, "agent"), scopedTo("scene-h2"));
    const params = clipOf(doc, "free-cap")!.capability.params;
    // A move to where it is, or its parameters sent as they are: the agent's stamp, nothing it shows changed.
    expect(stamp(applied(agent([{ op: "moveClip", clipId: "free-cap", start: 0 }])), "free-cap").by).toBe("agent");
    expect(stamp(applied(agent([{ op: "setGraphicParams", clipId: "free-cap", params }])), "free-cap").by).toBe("agent");
    // Other words outside the scope are a change to what it shows.
    refused(agent([{ op: "setGraphicParams", clipId: "free-cap", params: CUES([0, 60, "Other words."]) }]), "scope", "out_of_scope");
  });

  it("lets a caption whose words the person kept leave its scene in the same change set, as writing words does", () => {
    const doc = captioned();
    const clear = { op: "setSceneRealization", sceneId: "scene-h1", realization: null };
    const moved = edit(doc, [clear, { op: "keepCaptionWords", clipId: "svc-cap" }, { op: "setClipScene", clipId: "svc-cap", sceneId: null }]);
    expect(stamp(moved, "svc-cap").by).toBe("user");
    expect(clipOf(moved, "svc-cap")!.sceneId).toBeUndefined();
  });

  it("treats a realized scene whose caption a person made again, with the same words, as theirs (#357)", () => {
    const doc = captioned();
    const again = edit(doc, [{ op: "removeClip", clipId: "svc-cap", ripple: false }, serviceCaptions()]);
    expect(stamp(again, "svc-cap").by).toBe("user");
    expect(heldBy(again, sceneOf(again, "scene-h1"))).toBe("edited by hand");
    // A trim, which leaves the caption automatic, leaves a scene whose clips are otherwise as realized to automatic production as before.
    expect(heldBy(doc, sceneOf(doc, "scene-h1"))).toBeNull();
  });

  it("is undone with the change: an undo brings the stamp of the content it restores", () => {
    const created = createHistory(captioned());
    if (!created.ok) throw new Error("fixture not admitted");
    const edited = applyToHistory(created.history, person(created.history.current, [{ op: "setGraphicParams", clipId: "svc-cap", params: CUES([0, 60, "My own words."]) }]));
    expect(stamp(edited.history.current, "svc-cap").by).toBe("user");
    const undone = undo(edited.history, { changeSetId: "cs-undo", at: AT });
    expect(stamp(undone.history.current, "svc-cap")).toEqual(SYSTEM);
  });
});

describe("realization divergence is scene-relative and a function of content", () => {
  it("keeps a rippled scene undiverged and marks a hand edit, which reverting clears", () => {
    const doc = hybridProduction();
    expect(sceneOf(doc, "scene-h2").realization!.diverged).toBe(false);
    const rippled = applied(applyChangeSet(doc, person(doc, [
      { op: "trimClip", clipId: "hx-v1", edge: "out", toFrame: 45 },
      { op: "trimClip", clipId: "hx-a1", edge: "out", toFrame: 45 },
      { op: "moveClip", clipId: "hx-diagram", start: 45 },
      { op: "moveClip", clipId: "hx-narr", start: 45 },
    ])));
    expect(sceneOf(rippled, "scene-h2").realization!.diverged).toBe(false);

    const clips = doc.timeline.tracks.flatMap((t) => t.clips as Clip[]);
    const original = (clips.find((c) => c.id === "hx-diagram") as GraphicsClip).capability.params;
    const edited = applied(applyChangeSet(rippled, person(rippled, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "bold" } }])));
    expect(sceneOf(edited, "scene-h2").realization!.diverged).toBe(true);
    const reverted = applied(applyChangeSet(edited, person(edited, [{ op: "setGraphicParams", clipId: "hx-diagram", params: original }])));
    expect(sceneOf(reverted, "scene-h2").realization!.diverged).toBe(false);
  });

  it("stays consistent through undo", () => {
    const created = createHistory(hybridProduction());
    if (!created.ok) throw new Error("fixture not admitted");
    const edit = applyToHistory(created.history, person(created.history.current, [{ op: "setGraphicParams", clipId: "hx-diagram", params: { style: "bold" } }]));
    expect(sceneOf(edit.history.current, "scene-h2").realization!.diverged).toBe(true);
    const undone = undo(edit.history, { changeSetId: "cs-undo", at: AT });
    expect(undone.result.status).toBe("applied");
    expect(sceneOf(undone.history.current, "scene-h2").realization!.diverged).toBe(false);
  });

  it("marks a scene diverged when one of its clips moves relative to the others", () => {
    const doc = hybridProduction();
    const nudged = applied(applyChangeSet(doc, person(doc, [{ op: "moveClip", clipId: "hx-narr", start: 70 }])));
    expect(sceneOf(nudged, "scene-h2").realization!.diverged).toBe(true);
    expect(sceneOf(nudged, "scene-h1").realization).toBeUndefined();
  });
});
