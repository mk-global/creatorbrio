import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";

// Automatic production (#283, under #278): the run controller against the real
// store, media registry and render jobs, on the shared setup
// (helpers/autopilot-fixtures.ts). The model is a subprocess standing in for
// the Claude CLI and the render pipeline is the test fake, so no network and
// no model are needed. Where FFmpeg is missing (CI, #142), ffprobe is stood in
// for on the generated PNG stills only (helpers/probe-stand-in.ts).

const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { AutopilotController, planTimer } from "@/lib/video/autopilot/controller";
import { DEFAULT_ROUTES } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import type { Production } from "@/types/production";
import { AT, BRAND, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

let ws: AutopilotWorkspace;
const controllers: AutopilotController[] = [];

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
});

afterEach(async () => {
  for (const c of controllers.splice(0)) {
    await c.stop(ID).catch(() => undefined);
    await c.idle(ID);
  }
  await ws.dispose();
});

function controller(overrides: Partial<ConstructorParameters<typeof AutopilotController>[0]> = {}): AutopilotController {
  const c = new AutopilotController({
    dataDir: ws.workdir,
    store: ws.store,
    media: ws.media,
    renders: ws.renders,
    now: () => new Date().toISOString(),
    brand: async () => BRAND,
    routes: async () => ({ ok: true, routes: DEFAULT_ROUTES }),
    debounceMs: 10,
    pollMs: 10,
    checkRender: async () => [],
    ...overrides,
  });
  controllers.push(c);
  return c;
}

async function current() {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state;
}

async function doc(): Promise<Production> {
  return (await current()).history.current;
}

/** Runs one pass through notify and returns the run's status after it. */
async function reconcile(c: AutopilotController) {
  c.notify(ID);
  await new Promise((r) => setTimeout(r, 30));
  await c.idle(ID);
  return (await c.status(ID))!;
}

function ran(status: Awaited<ReturnType<AutopilotController["status"]>>) {
  return status!.report!.steps.filter((s) => s.outcome === "ran").map((s) => `${s.kind}:${s.unit}`).sort();
}

describe("one instruction", () => {
  it("produces a verified 16:9 title-card video with one model call, then a reconcile executes nothing", { timeout: 60_000 }, async () => {
    await ws.create();
    const c = controller();
    const started = await c.start(ID);
    expect(started.ok).toBe(true);
    await c.idle(ID);

    const status = (await c.status(ID))!;
    expect(status.run.state).toBe("idle");
    expect(await ws.modelCalls()).toBe(1);
    const argv = JSON.parse(await readFile(path.join(ws.fakeDir, "argv.json"), "utf-8")) as string[];
    expect(argv).toEqual(expect.arrayContaining(["--model", "opus", "--effort", "medium"]));
    expect(JSON.parse(await readFile(path.join(ws.fakeDir, "stdin"), "utf-8"))).toMatchObject({ instruction: "Explain three habits for better sleep", brand: "Synthetic Brand" });

    const d = await doc();
    expect(d.format).toMatchObject({ width: 1920, height: 1080 });
    expect(d.stage).toBe("review");
    expect(d.stageAdvance).toMatchObject({ policy: "autopilot.stage@1" });
    expect(d.storyboard!.scenes.map((s) => s.status)).toEqual(["realized", "realized", "realized"]);
    for (const s of d.storyboard!.scenes) {
      expect(s.realization).toMatchObject({ diverged: false });
      expect(s.advance).toMatchObject({ policy: "autopilot.realize@1" });
      expect(s.approvals).toEqual([]);
    }
    // Scenes follow one another from frame 0.
    const titles = d.timeline.tracks.find((t) => t.id === "t-titles")!.clips;
    expect(titles.map((c) => c.start)).toEqual([0, titles[0].duration, titles[0].duration + titles[1].duration]);
    expect(ws.pipeline.calls).toHaveLength(1);
    expect(ws.pipeline.calls[0].request.profileId).toBe("youtube");
    // The background is generated media with an origin, and rights recorded separately.
    const bg = d.media.find((m) => m.label === "Brand background")!;
    const record = (await ws.media.list()).find((m) => m.mediaId === bg.mediaId)!;
    expect(record.provenance.origin).toMatchObject({ kind: "generated", generator: "creatorbrio.brand-background", model: null });
    expect(record.provenance.rights.status).not.toBe("unknown");

    expect(status.run.budget.spentUsd).toBeCloseTo(0.04);
    expect(status.report!.costUsd).toBeCloseTo(0.04);
    // Automatic labels the service owns, one per stage reached.
    const state = await current();
    expect(Object.keys(state.history.labels).filter((l) => l.startsWith("auto-")).length).toBeGreaterThanOrEqual(3);
    expect(status.run.labels.length).toBeGreaterThanOrEqual(3);

    const again = await reconcile(c);
    expect(ran(again)).toEqual([]);
    expect(again.report!.committedChangeSets).toBe(0);
    expect(again.report!.steps.every((s) => s.outcome === "reused" || s.outcome === "skipped")).toBe(true);
    expect(await ws.modelCalls()).toBe(1);
    expect(ws.pipeline.calls).toHaveLength(1);
    expect((await current()).generation).toBe(state.generation);
  });
});

describe("the run's lifecycle", () => {
  it("shows a just-started run as running, not interrupted", { timeout: 60_000 }, async () => {
    await ws.create();
    const c = controller();
    const started = await c.start(ID);
    expect(started.ok && started.status.run.state).toBe("running");
    expect(started.ok && started.status.active).toBe(true);
    await c.idle(ID);
  });

  it("reads a run the server stopped during as interrupted, and resumes only when asked", { timeout: 60_000 }, async () => {
    await ws.create();
    const ledger = new Ledger(path.join(ws.workdir, "video"), ID, "test");
    await ledger.writeRun({ ...ledger.newRun(2, AT), state: "running" });
    const c = controller();
    expect((await c.status(ID))!.run.state).toBe("interrupted");
    c.notify(ID);
    await new Promise((r) => setTimeout(r, 40));
    await c.idle(ID);
    expect(await ws.modelCalls()).toBe(0);
    expect((await c.resume(ID)).ok).toBe(true);
    await c.idle(ID);
    expect((await c.status(ID))!.run.state).toBe("idle");
    expect(await ws.modelCalls()).toBe(1);
  });

  it("stops a run at once, even while its pass is still setting up", { timeout: 30_000 }, async () => {
    await ws.create();
    await ws.scenario("hang");
    let entered!: () => void;
    const inSetup = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const c = controller({
      brand: async () => {
        entered();
        await gate;
        return { name: BRAND.name, colors: null };
      },
    });
    await c.start(ID);
    await inSetup;
    // The pass is between taking its lease and calling the model: Stop must still reach it.
    const stopping = c.stop(ID);
    // Let Stop issue its abort while the pass still waits here, then let the pass go on.
    await new Promise((r) => setTimeout(r, 100));
    release();
    const outcome = await Promise.race([stopping, new Promise<"hung">((r) => setTimeout(() => r("hung"), 5_000))]);
    expect(outcome).not.toBe("hung");
    expect((await c.status(ID))!.run.state).toBe("stopped");
    expect(await ws.modelCalls()).toBe(0);
  });

  it("debounces edits up to the deadline, and never postpones a pass asked for at once", () => {
    const deadline = 12_000;
    // A first edit waits out the debounce.
    expect(planTimer(null, 1_000, 4_000, deadline)).toEqual({ fireAt: 5_000, urgent: false });
    // Another edit postpones a pass only edits asked for: the debounce.
    expect(planTimer({ fireAt: 5_000, urgent: false }, 2_000, 4_000, deadline)).toEqual({ fireAt: 6_000, urgent: false });
    // A stream of edits is capped by the deadline, so it cannot starve the pass.
    expect(planTimer({ fireAt: 11_000, urgent: false }, 10_000, 4_000, deadline)).toEqual({ fireAt: 12_000, urgent: false });
    // A history command brings a waiting pass forward and marks it urgent.
    expect(planTimer({ fireAt: 6_000, urgent: false }, 2_000, 0, deadline)).toEqual({ fireAt: 2_000, urgent: true });
    // An edit right after it never pushes the urgent pass back.
    expect(planTimer({ fireAt: 2_000, urgent: true }, 2_001, 4_000, deadline)).toBe("keep");
    expect(planTimer({ fireAt: 2_000, urgent: true }, 2_001, 0, deadline)).toBe("keep");
  });
});
