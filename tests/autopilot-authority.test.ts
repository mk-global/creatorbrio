import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

// Automatic production's authority (#283, under #278): the production
// service is the only way automatic production changes a production, and it
// reaches no history command; its fingerprints count what a step's output
// depends on and nothing the server stamps. Against the real store with
// synthetic data and a stand-in CLI, no model or network.

const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { ProductionService } from "@/lib/video/autopilot/service";
import { Pass } from "@/lib/video/autopilot/pass";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { digest, fingerprint, productionSlice, sceneSlice } from "@/lib/video/autopilot/fingerprint";
import type { Production } from "@/types/production";
import { AT, BRAND, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

let ws: AutopilotWorkspace;
let service: ProductionService;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
});

afterEach(async () => {
  await ws.dispose();
});

describe("the production service", () => {
  it("has exactly its own members, and none of the store's history commands", () => {
    const members = Object.getOwnPropertyNames(ProductionService.prototype).filter((m) => m !== "constructor").sort();
    expect(members).toEqual(["apply", "beginRun", "cancelRender", "clipWords", "filmLevels", "finishedRender", "footageName", "generatedDir", "historySince", "keepInterruptedRun", "keepRun", "label", "levelAt", "load", "loudness", "mediaFile", "mediaKind", "musicPiece", "narrationAudio", "newRunId", "originalName", "pictureSize", "preview", "previewFile", "readRender", "readSourceText", "readTranscript", "registerGenerated", "removeOwnLabels", "renderAskedAgain", "renderFile", "requestRender", "storeRoot", "writeSourceText", "writeTranscript"]);
    for (const forbidden of ["undo", "redo", "restoreLabel", "recover", "removeLabels", "endRun", "resolveInterruptedRun", "create"]) expect(members).not.toContain(forbidden);
    // Nor through a field at runtime: the store it holds is a true private field.
    expect(Object.keys(service)).toEqual([]);
    expect((service as unknown as Record<string, unknown>).store).toBeUndefined();
  });

  it("keeps an interrupted service run only once its owner is gone, and only its own", async () => {
    await ws.create();
    const runId = service.newRunId();
    const loaded = await service.load(ID);
    expect(loaded.status).toBe("ok");
    const begun = await service.beginRun(ID, runId, null, (loaded as { state: { generation: number } }).state.generation);
    expect(begun.status).toBe("applied");
    // This process owns the open run, so it is alive.
    expect(await service.keepInterruptedRun(ID, runId)).toEqual({ status: "owner_alive" });
    expect(() => service.apply(ID, { runId: "agent-run", changeSetId: "cs-x", baseRevision: 1, summary: "x", ops: [] })).toThrow();
    expect(() => service.keepRun(ID, "agent-run")).toThrow();
    expect((await service.keepRun(ID, runId)).status).toBe("applied");
  });

  it("refuses a run id it did not issue, and labels it does not own", async () => {
    await ws.create();
    expect(() => service.beginRun(ID, "agent-run", null, 0)).toThrow();
    expect(() => service.label(ID, "Final cut", 0)).toThrow();
    expect(() => service.removeOwnLabels(ID, ["auto-review-1"], [], 0)).toThrow();
  });

  it("is reached by no route under the API", async () => {
    // Neither by import, under any name, nor by a call shaped like its commits.
    const sources: string[] = [];
    for (const dir of ["src/lib/video/production/api", "src/app/api/video"]) {
      for (const entry of await readdir(path.resolve(__dirname, "..", dir), { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && /\.tsx?$/.test(entry.name)) sources.push(await readFile(path.join(entry.parentPath, entry.name), "utf-8"));
      }
    }
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.some((s) => /autopilot\/service["']|\bProductionService\b/.test(s))).toBe(false);
    expect(sources.some((s) => /service\.(apply|beginRun|keepRun|keepInterruptedRun|removeOwnLabels)\(/i.test(s))).toBe(false);
  });
});

describe("fingerprints", () => {
  it("ignore server stamps and keep substantive content and usage intent", { timeout: 30_000 }, async () => {
    await ws.create();
    // One pass realizes every scene, so the scene carries a realization and an automatic advance.
    const ledger = new Ledger(path.join(ws.workdir, "video"), ID, "test");
    const deps = { service, ledger, runtime: new ModelRuntime(DEFAULT_ROUTES), brand: BRAND, signal: new AbortController().signal, now: () => AT, log: () => undefined, pollMs: 10, checkRender: async () => [] };
    await new Pass(deps, ledger.newRun(2, AT), ID, "test").execute();
    const loaded = await ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    const d = loaded.state.history.current;
    const scene = d.storyboard!.scenes[0];
    expect(scene.realization).toBeTruthy();
    const stamped = { ...scene, provenance: { by: "user" as const, changeSetId: "other", at: "2030-01-01T00:00:00.000Z" }, advance: undefined, realization: { ...scene.realization!, materializedAtRevision: 999, diverged: true } };
    expect(digest(sceneSlice(stamped as typeof scene))).toBe(digest(sceneSlice(scene)));
    expect(digest(sceneSlice({ ...scene, title: "Different" }))).not.toBe(digest(sceneSlice(scene)));
    expect(digest(productionSlice({ ...d, revision: 1234, updatedAt: "2030-01-01T00:00:00.000Z" }))).toBe(digest(productionSlice(d)));
    expect(digest(productionSlice({ ...d, usageIntent: "personal" as Production["usageIntent"] }))).not.toBe(digest(productionSlice(d)));
    // A field named like a stamp outside a stamp's path still counts.
    expect(fingerprint({ kind: "k", unit: "u", inputs: { a: { updatedAt: 1 } } }).fingerprint).not.toBe(fingerprint({ kind: "k", unit: "u", inputs: { a: { updatedAt: 2 } } }).fingerprint);
  });
});
