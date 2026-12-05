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
