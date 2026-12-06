import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// A run paused for the person's undo by the schema 3 code (#342 audit, finding
// hold-digest-schema-version): the fixture is that code's own data, written by
// 0a8677c after automatic production finished and the person undid its last
// step, with only the machine name made synthetic. Read by the schema 4 code,
// a notification that changes nothing must keep the pause, never commit over
// the undo and never clear the person's redo.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { ProductionStore } from "@/lib/video/production/store";
import { MediaRegistry } from "@/lib/video/media/registry";
import { RenderJobs } from "@/lib/video/render/jobs";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { AutopilotController } from "@/lib/video/autopilot/controller";
import { DEFAULT_ROUTES } from "@/lib/video/autopilot/runtime";
import { fakePipeline } from "./helpers/render-fixtures";
import { BRAND, FAKE_CLAUDE, OUTLINE, PRODUCTION_ID } from "./helpers/autopilot-fixtures";

const FIXTURE = path.join(__dirname, "fixtures", "autopilot-paused-schema-3");
let workdir = "";

afterEach(async () => {
  delete process.env.FAKE_CLAUDE_DIR;
  if (workdir) await rm(workdir, { recursive: true, force: true });
});

describe("a run paused for the person's history before schema 4 (#342)", () => {
  it("stays paused after the upgrade when a notification changes nothing", { timeout: 120_000 }, async () => {
    workdir = await mkdtemp(path.join(tmpdir(), "creatorbrio-upgrade-hold-"));
    for (const d of ["video", "video-media", "video-renders"]) await cp(path.join(FIXTURE, d), path.join(workdir, d), { recursive: true });
    // The working folders the schema 3 code left empty, which git cannot hold.
    for (const d of [path.join("video", PRODUCTION_ID, "tmp"), path.join("video-media", "tmp"), path.join("video-renders", ".staging")]) await mkdir(path.join(workdir, d), { recursive: true });
    // The fixture is schema 3 data with a hold the schema 3 code saved.
    const snapshots = path.join(workdir, "video", PRODUCTION_ID, "snapshots");
    for (const f of await readdir(snapshots)) expect(JSON.parse(await readFile(path.join(snapshots, f), "utf-8")).schemaVersion).toBe(3);
    const saved = JSON.parse(await readFile(path.join(workdir, "video", PRODUCTION_ID, "autopilot", "run.json"), "utf-8"));
    expect(saved).toMatchObject({ state: "paused_for_history", historyHold: { content: "842f638c716a30b80ef1f87cd0d4f73b6e89988cc49ee54e5ad41b3fcd9e5586" } });

    const fakeDir = path.join(workdir, "fake-claude");
    await mkdir(fakeDir);
    await writeFile(path.join(fakeDir, "calls"), "0");
    await writeFile(path.join(fakeDir, "claude.cjs"), FAKE_CLAUDE);
    await chmod(path.join(fakeDir, "claude.cjs"), 0o755);
    await writeFile(path.join(fakeDir, "output.json"), JSON.stringify(OUTLINE));
    cli.path = path.join(fakeDir, "claude.cjs");
    process.env.FAKE_CLAUDE_DIR = fakeDir;

    const media = new MediaRegistry({ dataDir: workdir });
    const store = new ProductionStore({ root: path.join(workdir, "video"), ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG });
    const pipeline = fakePipeline();
    const renders = new RenderJobs({ root: path.join(workdir, "video-renders"), pipeline, backoff: () => 0 });
    await renders.start();
    const controller = new AutopilotController({
      dataDir: workdir,
      store,
      media,
      renders,
      now: () => new Date().toISOString(),
      brand: async () => BRAND,
      routes: async () => ({ ok: true, routes: DEFAULT_ROUTES }),
      debounceMs: 10,
      pollMs: 10,
      checkRender: async () => [],
    });
    const load = async () => {
      const loaded = await store.load(PRODUCTION_ID);
      if (loaded.status !== "ok") throw new Error(loaded.status);
      return loaded.state;
    };
    try {
      const before = await load();
      expect(before.history.redo).toHaveLength(1);
      // A person opens an agent run and discards it: nothing changes, and the server notifies the run.
      expect((await store.beginRun(PRODUCTION_ID, { runId: "run-agent" })).status).toBe("applied");
      expect((await store.endRun(PRODUCTION_ID, { runId: "run-agent", decision: "discard", changeSetId: "cs-discard", at: new Date().toISOString() })).status).toBe("applied");
      controller.notify(PRODUCTION_ID, "history");
      await new Promise((resolve) => setTimeout(resolve, 80));
      await controller.idle(PRODUCTION_ID);

      const after = await load();
      const status = (await controller.status(PRODUCTION_ID))!;
      // A pass really ran and decided to stay paused, so the test can never pass vacuously.
      const run = JSON.parse(await readFile(path.join(workdir, "video", PRODUCTION_ID, "autopilot", "run.json"), "utf-8"));
      expect(run.passes).toBe(saved.passes + 1);
      expect(status.run.state).toBe("paused_for_history");
      expect(after.history.current.revision).toBe(before.history.current.revision);
      expect(after.history.current.stage).toBe(before.history.current.stage);
      expect(after.history.redo).toHaveLength(1);
      expect(Number(await readFile(path.join(fakeDir, "calls"), "utf-8"))).toBe(0);
      expect(pipeline.calls).toHaveLength(0);
    } finally {
      await controller.stop(PRODUCTION_ID).catch(() => undefined);
      await controller.idle(PRODUCTION_ID);
      renders.stop();
      await renders.idle();
    }
  });
});
