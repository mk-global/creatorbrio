/**
 * Typed scope targets (#280, under #278): a scoped change set or agent run may
 * change only what its targets name: a scene, claim, script section or line,
 * asset slot, music cue or package field. Each kind is checked both ways: a
 * change inside the target applies, the same change under another target is
 * refused, and so is anything outside every target.
 */
import { describe, expect, it } from "vitest";

import { admitProduction } from "@/lib/video/production";
import { applyChangeSet, beginRun, createHistory, applyToHistory, type ChangeSetResult, type ScopeTarget } from "@/lib/video/production/changes";
import type { Production } from "@/types/production";
import { footageProduction, scriptProduction } from "./helpers/production-fixtures";

const AT = "2026-11-30T10:00:00.000Z";

function scoped(doc: Production, ops: unknown[], targets: ScopeTarget[] | unknown[], by = "user") {
  return { id: "cs-scope", baseRevision: doc.revision, at: AT, by, summary: "Scoped change", ops, scope: { targets } };
}

function applied(result: ChangeSetResult): Production {
  if (result.status !== "applied") throw new Error(JSON.stringify(result, null, 1));
  expect(admitProduction(result.production).ok).toBe(true);
  return result.production;
}

function refused(result: ChangeSetResult, stage = "scope", code = "out_of_scope") {
  if (result.status !== "rejected") throw new Error(`expected a refusal, got ${result.status}`);
  expect(result.stage).toBe(stage);
  expect(result.issues.map((i) => i.code)).toContain(code);
}

const claim = (id: string): ScopeTarget => ({ kind: "claim", claimId: id });
const line = (id: string): ScopeTarget => ({ kind: "script-line", lineId: id });
const section = (id: string): ScopeTarget => ({ kind: "script-section", sectionId: id });
const slot = (sceneId: string, slotId: string): ScopeTarget => ({ kind: "asset-slot", sceneId, slotId });
const cue = (sceneId: string): ScopeTarget => ({ kind: "music-cue", sceneId });

describe("typed scope targets", () => {
  it("confines a change to one claim", () => {
    const doc = footageProduction();
    const edit = [{ op: "upsertClaim", claim: { ...doc.research!.claims[0], text: "Agents plan, act and observe" } }];
    applied(applyChangeSet(doc, scoped(doc, edit, [claim("claim-1")])));
    refused(applyChangeSet(doc, scoped(doc, edit, [claim("claim-other")])));
    const added = [{ op: "upsertClaim", claim: { id: "claim-new", text: "A new claim", sourceIds: ["src-1"], status: "supported", sensitive: false } }];
    applied(applyChangeSet(doc, scoped(doc, added, [claim("claim-new")])));
    refused(applyChangeSet(doc, scoped(doc, [...edit, { op: "renameProduction", name: "Elsewhere" }], [claim("claim-1")])));
  });

  it("confines a change to one script line", () => {
    const doc = footageProduction();
    const edit = [{ op: "editScriptLine", lineId: "line-1", text: "Your agent loops." }];
    applied(applyChangeSet(doc, scoped(doc, edit, [line("line-1")])));
    refused(applyChangeSet(doc, scoped(doc, edit, [line("line-2")])));
  });

  it("confines a change to one script section, including lines added to it", () => {
    const doc = footageProduction();
    const insert = [{ op: "insertScriptLine", sectionId: "sec-point", afterLineId: null, line: { id: "line-new", speaker: "narrator", text: "A new line", claimIds: [] } }];
    applied(applyChangeSet(doc, scoped(doc, insert, [section("sec-point")])));
    refused(applyChangeSet(doc, scoped(doc, insert, [section("sec-hook")])));
    refused(applyChangeSet(doc, scoped(doc, [{ op: "editScriptLine", lineId: "line-1", text: "x" }], [section("sec-point")])));
  });

  it("confines a change to one asset slot", () => {
    const doc = footageProduction();
    const choose = [{ op: "selectSlotAsset", sceneId: "scene-point", slotId: "slot-music", assetId: null }];
    applied(applyChangeSet(doc, scoped(doc, choose, [slot("scene-point", "slot-music")])));
    refused(applyChangeSet(doc, scoped(doc, choose, [slot("scene-point", "slot-broll")])));
    refused(applyChangeSet(doc, scoped(doc, [...choose, { op: "editScene", sceneId: "scene-point", patch: { title: "New title" } }], [slot("scene-point", "slot-music")])));
  });

  it("confines a change to one scene's music cue", () => {
    const doc = footageProduction();
    const scene = doc.storyboard!.scenes.find((s) => s.id === "scene-point")!;
    const calmer = [{ op: "editScene", sceneId: "scene-point", patch: { audio: { ...scene.audio, musicCue: { ...scene.audio.musicCue!, intensity: "low" } } } }];
    applied(applyChangeSet(doc, scoped(doc, calmer, [cue("scene-point")])));
    refused(applyChangeSet(doc, scoped(doc, calmer, [cue("scene-hook")])));
    const sfxToo = [{ op: "editScene", sceneId: "scene-point", patch: { audio: { ...scene.audio, sfx: [], musicCue: { ...scene.audio.musicCue!, intensity: "low" } } } }];
    expect(scene.audio.sfx.length).toBeGreaterThan(0);
    refused(applyChangeSet(doc, scoped(doc, sfxToo, [cue("scene-point")])));
  });

  it("grants a slot or music-cue target no lifecycle authority over a protected scene", () => {
    const doc = scriptProduction();
    const scene = doc.storyboard!.scenes.find((s) => s.status === "approved")!;
    const slotId = scene.slots[0].id;
    const created = createHistory(doc);
    if (!created.ok) throw new Error("fixture not admitted");
    for (const target of [slot(scene.id, slotId), cue(scene.id)]) {
      const begun = beginRun(created.history, { runId: "run-narrow", scope: [target] });
      const h = begun.history;
      const agent = (ops: unknown[]) => ({ id: "cs-a", baseRevision: h.current.revision, at: AT, by: "agent", runId: "run-narrow", summary: "Agent change", ops });
      const promote = applyToHistory(h, agent([{ op: "setSceneStatus", sceneId: scene.id, status: "producing" }]));
      expect(promote.result.status).toBe("rejected");
      if (promote.result.status === "rejected") expect(promote.result.issues.map((i) => i.code)).toContain("out_of_scope");
    }
    const begun = beginRun(created.history, { runId: "run-slot", scope: [slot(scene.id, slotId)] });
    const choose = { id: "cs-a", baseRevision: begun.history.current.revision, at: AT, by: "agent", runId: "run-slot", summary: "Choose", ops: [{ op: "selectSlotAsset", sceneId: scene.id, slotId, assetId: null }] };
    expect(applyToHistory(begun.history, choose).result.status).toBe("applied");
  });

  it("still compares every other scene whole, provenance included", () => {
    const doc = footageProduction();
    const music = doc.storyboard!.scenes.find((s) => s.id === "scene-point")!.slots.find((s) => s.id === "slot-music")!;
    expect(music.selectedAssetId).toBeTruthy();
    // Choosing the asset already chosen changes nothing it shows but re-stamps scene-point's provenance, which a scope naming only scene-hook must refuse.
    const noOp = [{ op: "selectSlotAsset", sceneId: "scene-point", slotId: "slot-music", assetId: music.selectedAssetId }];
    refused(applyChangeSet(doc, { ...scoped(doc, noOp, []), scope: { sceneIds: ["scene-hook"] } }));
    applied(applyChangeSet(doc, { ...scoped(doc, noOp, []), scope: { sceneIds: ["scene-point"] } }));
  });

  it("accepts a package-field target and refuses anything outside it", () => {
    const doc = footageProduction();
    refused(applyChangeSet(doc, scoped(doc, [{ op: "renameProduction", name: "Renamed" }], [{ kind: "package-field", deliverableId: "deliv-reel", field: "label" }])));
  });

  it("keeps scene ids working as scene targets, alone or beside typed targets", () => {
    const doc = scriptProduction();
    const sceneId = doc.storyboard!.scenes[0].id;
    const edit = [{ op: "editScene", sceneId, patch: { title: "Retitled" } }];
    applied(applyChangeSet(doc, { ...scoped(doc, edit, []), scope: { sceneIds: [sceneId] } }));
    applied(applyChangeSet(doc, { ...scoped(doc, edit, [claim("claim-x")]), scope: { sceneIds: [sceneId], targets: [claim("claim-x")] } }));
  });

  it("refuses malformed targets and an empty scope", () => {
    const doc = footageProduction();
    const ops = [{ op: "renameProduction", name: "x" }];
    for (const bad of [{ kind: "chapter", chapterId: "c1" }, { kind: "claim" }, { kind: "claim", claimId: "c1", extra: true }, { kind: "package-field", deliverableId: "d", field: "title" }, "not an object!"]) {
      refused(applyChangeSet(doc, scoped(doc, ops, [bad])), "change_set", "invalid_change_set");
    }
    refused(applyChangeSet(doc, { ...scoped(doc, ops, []), scope: {} }), "change_set", "invalid_change_set");
  });

  it("binds an agent run to typed targets and refuses widening them", () => {
    const created = createHistory(footageProduction());
    if (!created.ok) throw new Error("fixture not admitted");
    const begun = beginRun(created.history, { runId: "run-claim", scope: [claim("claim-1")] });
    expect(begun.result.status).toBe("applied");
    const h = begun.history;
    expect(h.run?.scope).toEqual([claim("claim-1")]);
    const doc = h.current;
    const edit = [{ op: "upsertClaim", claim: { ...doc.research!.claims[0], text: "Changed" } }];
    const inRun = { id: "cs-a", baseRevision: doc.revision, at: AT, by: "agent", runId: "run-claim", summary: "Agent claim edit", ops: edit };
    expect(applyToHistory(h, inRun).result.status).toBe("applied");
    const widened = applyToHistory(h, { ...inRun, scope: { targets: [claim("claim-1"), line("line-1")] } });
    expect(widened.result.status).toBe("rejected");
    const outside = applyToHistory(h, { ...inRun, ops: [{ op: "editScriptLine", lineId: "line-1", text: "x" }] });
    expect(outside.result.status).toBe("rejected");
    expect(beginRun(created.history, { runId: "run-bad", scope: [{ kind: "nope" } as unknown as ScopeTarget] }).result.status).toBe("rejected");
    expect(beginRun(created.history, { runId: "run-scenes", scope: ["scene-point"] }).history.run?.scope).toEqual([{ kind: "scene", sceneId: "scene-point" }]);
  });
});
