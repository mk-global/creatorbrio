import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFile } from "node:fs/promises";
import path from "node:path";

// Beat scenes (#460, A4 of #398): a storyboard scene with no script lines, a
// pause at its planned length. Automatic production does not make one yet; a
// person can, and the source-driven script will. It is realized with its visual
// and no caption, counts at its planned length, is reviewed with the chapter
// around it, and a repair leaves it where it is. The model is the stand-in CLI.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

// Where FFmpeg is missing (CI, #142), ffprobe is stood in for on the generated PNG stills only, as in the other pass tests.
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { Pass } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { beatChapters, chapterViews } from "@/lib/video/autopilot/editorial";
import { repairOps, roomMs, sectionsOf } from "@/lib/video/autopilot/editorial-repair";
import { ownedClips, sceneMs } from "@/lib/video/autopilot/materialize";
import { expectedNarratedMs } from "@/lib/video/autopilot/narration-length";
import { DEFAULT_WPM } from "@/lib/video/autopilot/scene-length";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { RunRecord } from "@/lib/video/autopilot/types";
import type { Production, Scene } from "@/types/production";
import { AT, BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

const BEAT_MS = 2_500;

let ws: AutopilotWorkspace;
let service: ProductionService;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const retrieve = async (urls: string[]): Promise<SourceOutcome[]> => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false }));

async function pass() {
  const l = new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
  let run: RunRecord | null = await l.readRun();
  if (!run) {
    run = l.newRun(5, AT);
    run.pipeline = "narrated";
  }
  const deps = {
    service,
    ledger: l,
    runtime: new ModelRuntime(DEFAULT_ROUTES),
    brand: BRAND,
    signal: new AbortController().signal,
    now: () => new Date().toISOString(),
    log: () => undefined,
    pollMs: 10,
    checkRender: async () => [],
    search: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: [NARRATED_PAGE.url] }) }],
    retrieve,
  };
  return new Pass(deps, run, ID, "test").execute();
}

async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}

/** A beat scene as a person sends it: no lines, its planned length, after `afterSceneId` (null for first). */
async function addBeat(afterSceneId: string | null, id = "beat-1") {
  const d = await doc();
  // The first scene's plan, without what the engine owns, as a new scene with no lines.
  const plan: Record<string, unknown> = { ...d.storyboard!.scenes[0] };
  for (const owned of ["provenance", "status", "approvals", "comments", "realization", "advance"]) delete plan[owned];
  const scene = { ...plan, id, title: "A held look", scriptLineIds: [], durationTargetMs: { min: BEAT_MS, max: BEAT_MS } };
  const result = await ws.store.apply(ID, { id: `cs-${id}`, baseRevision: d.revision, at: AT, by: "user", summary: "Add a beat", ops: [{ op: "addScene", scene, afterSceneId }] } as never);
  expect(result.status, JSON.stringify(result)).toBe("applied");
}

const sceneOf = (d: Production, id: string): Scene => d.storyboard!.scenes.find((x) => x.id === id)!;
/** The same production with one scene's plan stamped as automatic production's, as the source-driven script will make beats. */
const asAutomatic = (d: Production, id: string): Production => ({ ...d, storyboard: { ...d.storyboard!, scenes: d.storyboard!.scenes.map((x) => (x.id === id ? { ...x, provenance: { by: "system" as const, changeSetId: "cs-system" } } : x)) } });

describe("a beat scene a person adds", () => {
  it("is realized with its visual at its planned length, no caption and no narration, and the video is rendered", { timeout: 120_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const scenes = (await doc()).storyboard!.scenes;
    await addBeat(scenes[0].id);
    const { run, report } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(report.findings.filter((f) => f.sceneId === "beat-1")).toEqual([]);
    const d = await doc();
    expect(sceneOf(d, "beat-1").status).toBe("realized");
    const clips = ownedClips(d, "beat-1").map((o) => o.clip);
    expect(clips.map((c) => c.id).sort()).toEqual(["beat-1-bg", "beat-1-title"]);
    for (const clip of clips) expect(clip.duration).toBe(Math.round((BEAT_MS / 1000) * d.format.fps));
    expect(report.steps.filter((s) => s.kind === "render").map((s) => s.outcome)).toEqual(["ran"]);
    expect(d.stage).toBe("review");
  });
});

describe("a beat scene's chapter", () => {
  it("is the chapter of the scene before it, or after it when it comes first", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    const first = (await doc()).storyboard!.scenes;
    await addBeat(null, "beat-first");
    await addBeat(first[first.length - 1].id, "beat-last");
    const d = await doc();
    const chapters = d.script!.chapters!;
    const beats = beatChapters(d);
    expect(beats.get("beat-first")).toBe(chapters[0].id);
    expect(beats.get("beat-last")).toBe(chapters[chapters.length - 1].id);
  });

  it("reviews a beat's automatic title with that chapter, and leaves a person's out", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    const scenes = (await doc()).storyboard!.scenes;
    await addBeat(scenes[0].id);
    const written = (d: Production) => new Set(d.script!.sections.flatMap((s) => s.lines.map((l) => l.id)));
    const mine = await doc();
    const chapter = beatChapters(mine).get("beat-1")!;
    const viewOf = (d: Production) => chapterViews(d, written(d)).find((v) => v.chapter.id === chapter)!;
    expect(viewOf(mine).titles.flatMap((t) => t.sceneIds)).not.toContain("beat-1");
    const automatic = asAutomatic(mine, "beat-1");
    expect(viewOf(automatic).titles).toContainEqual({ text: "A held look", sceneIds: ["beat-1"] });
    // No other chapter sees it.
    for (const v of chapterViews(automatic, written(automatic)).filter((x) => x.chapter.id !== chapter)) expect(v.titles.flatMap((t) => t.sceneIds)).not.toContain("beat-1");
  });
});

describe("a chapter repair next to a beat scene", () => {
  it("resizes the scenes on either side of it and never moves or resizes the beat", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    const scenes = (await doc()).storyboard!.scenes;
    // The beat sits between the first chapter's two sections' scenes.
    await addBeat(scenes[0].id);
    const d = await doc();
    const view = chapterViews(d, new Set(d.script!.sections.flatMap((s) => s.lines.map((l) => l.id))))[0];
    const before = sectionsOf(view);
    expect(before.length).toBe(2);
    // The repair moves the second section's first line across the beat, into the first section.
    const [first, second] = before;
    const sections = [
      { ...first, lines: [...first.lines, second.lines[0]] },
      { ...second, lines: second.lines.slice(1) },
    ];
    const { ops, sceneIds } = repairOps(d, { findings: [], before, sections }, DEFAULT_WPM);
    const resized = ops.filter((o): o is Extract<typeof o, { op: "editScene" }> => o.op === "editScene").map((o) => o.sceneId).sort();
    const showing = (sectionId: string) => d.storyboard!.scenes.find((x) => x.scriptLineIds.includes(d.script!.sections.find((y) => y.id === sectionId)!.lines[0].id))!.id;
    expect(resized).toEqual([showing(first.sectionId), showing(second.sectionId)].sort());
    expect(JSON.stringify(ops)).not.toContain("beat-1");
    expect(sceneIds).not.toContain("beat-1");
    expect(ops.some((o) => o.op === "reorderScenes" || o.op === "removeScene" || o.op === "addScene")).toBe(false);
  });
});

describe("a beat scene a person adds, for the review", () => {
  it("buys no review: its title is theirs, and no chapter's review changes", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    const calls = await ws.modelCalls();
    await addBeat((await doc()).storyboard!.scenes[0].id);
    const { report } = await pass();
    expect(await ws.modelCalls()).toBe(calls);
    expect(report.steps.filter((s) => s.kind === "review-chapter").map((s) => s.outcome).every((o) => o === "reused")).toBe(true);
  });

  it("joins the chapter of the last line heard before it, when the scene before it spans two chapters", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    await addBeat((await doc()).storyboard!.scenes[0].id);
    const d = await doc();
    const chapters = d.script!.chapters!;
    const lastLineOfChapter2 = d.script!.sections.find((x) => x.id === chapters[1].sectionIds[0])!.lines[0].id;
    // The scene before the beat is made to show a line of each chapter, the second chapter's last.
    const spanning: Production = { ...d, storyboard: { ...d.storyboard!, scenes: d.storyboard!.scenes.map((x, i) => (i === 0 ? { ...x, scriptLineIds: [...x.scriptLineIds, lastLineOfChapter2] } : x)) } };
    expect(beatChapters(spanning).get("beat-1")).toBe(chapters[1].id);
  });
});

describe("a beat scene's length", () => {
  it("is its planned length in the realized length, the narration estimate and the repair's length guard", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    const without = await doc();
    await addBeat(without.storyboard!.scenes[0].id);
    const withBeat = await doc();
    const beat = sceneOf(withBeat, "beat-1");
    expect(sceneMs(beat, null)).toBe(BEAT_MS);
    const frames = (ms: number) => Math.round((ms * withBeat.format.fps) / 1000);
    expect(frames(expectedNarratedMs(withBeat, new Map(), new Map()) - expectedNarratedMs(without, new Map(), new Map()))).toBe(frames(BEAT_MS));
    expect(frames(roomMs(without) - roomMs(withBeat))).toBe(frames(BEAT_MS));
  });
});
