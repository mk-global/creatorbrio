import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFile } from "node:fs/promises";
import path from "node:path";

// Whole passes over a plan with motion graphics (#531): each is laid out where its words are said, follows a new take,
// stays as a person changed it, and never makes a scene theirs. The graphics are written into the plan here, as the
// step that chooses them does. The library is the synthetic fixture, the models the stand-in CLI and the narration
// engine the stand-in.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { Ledger } from "@/lib/video/autopilot/ledger";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { ProductionService } from "@/lib/video/autopilot/service";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import type { MediaRecord } from "@/lib/video/media/registry";
import { STARTERS } from "@/lib/video/motion/starters";
import type { MotionGraphic, MotionValues } from "@/lib/video/motion/types";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { readTranscript } from "@/lib/video/narration/transcripts";
import { heldBy } from "@/lib/video/production/changes";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { graphicBasis } from "@/lib/video/production/planned-graphics";
import { sceneSpan } from "@/lib/video/production/scene-span";
import { compile } from "@/lib/video/render/compile";
import { profileFor } from "@/lib/video/render/profile";
import type { AudioClip, Clip, GraphicsClip, PlannedGraphic, Production } from "@/types/production";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const library = createSourceLibrary(fixtureSnapshot());
const WARNING = "If we open it, we can’t close it again.";
const RESEARCH = { claims: [{ text: "Someone warns that an opened door cannot be closed again.", sensitive: false, evidence: [{ document: "D1", quote: WARNING }] }] };
const says = (role: string, ...lines: string[]) => ({ kind: "narrator", role, lines: lines.map((text) => ({ text, claims: ["C1"], tone: null, picture: null })) });
const FIRST = "That is about as clear as a warning gets, and still it does not make anyone in the room stop and think.";
const SECOND = "And yet nobody says a word about it, and of all the people who hear a warning like that one, forty percent go on all the same.";
const SCRIPT = {
  hooks: [{ text: "The warning", technique: "contrast", rationale: "It raises the question by itself." }],
  chapters: [
    { title: "The warning", sections: [{ kind: "dialogue", role: "hook", lines: [{ claim: "C1", quotation: WARNING }] }, says("context", FIRST, SECOND)] },
    { title: "The answer", sections: [says("summary", "So this was never really about a door, and once you notice that, the whole of the conversation sounds different to you.")] },
  ],
};

let ws: AutopilotWorkspace;
let service: ProductionService;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(RESEARCH));
  await writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(SCRIPT));
  await registerMedia(ws.workdir, [{ mediaId: FIXTURE_MEDIA.clip, kind: "video", durationUs: 24_000_000 }]);
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "Why they open the door", fromCollection: true }));
  if (created.status !== "applied") throw new Error(created.status);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
async function pass() {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(8, AT, 100_000);
    run.pipeline = "narrated";
    run.source = { collectionId: FIXTURE_COLLECTIONS.shorts };
  }
  const engine = new StandInNarrationEngine({ plan: "creator" });
  const deps: PassDeps = {
    service, ledger: l, library, runtime: new ModelRuntime(DEFAULT_ROUTES),
    brand: { ...BRAND, narration: { engine: "elevenlabs", voiceId: "voice-1" } },
    signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [], measureFrames: async (_, at) => at.map(() => null),
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: true, identity: "stand-in" }), transcribe: async () => "" } },
  };
  const { run: after, report } = await new Pass(deps, run, ID, "test").execute();
  expect(after.state, after.reason ?? "").toBe("idle");
  return report;
}
const load = async () => {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state;
};
const doc = async (): Promise<Production> => (await load()).history.current;
async function edit(...ops: unknown[]) {
  const d = await doc();
  const applied = await ws.store.apply(ID, { id: `cs-person-${d.revision}`, baseRevision: d.revision, at: AT, by: "user", summary: "An edit", ops } as never);
  expect(applied.status, JSON.stringify(applied)).toBe("applied");
}

const graphicOf = (id: string, values: MotionValues): MotionGraphic => {
  const starter = STARTERS.find((s) => s.id === `starter-${id}`)!;
  return { design: structuredClone(starter.design), values, style: {}, speed: 1, place: { x: 0, y: 0, scale: 1 }, from: { id: starter.id, name: starter.name } };
};
const STATISTIC = graphicOf("statistic", { value: 40, label: "go on all the same" });
const LABEL = graphicOf("lower-third", { name: "Theo", role: "By the door" });
const linesOf = (d: Production) => d.storyboard!.scenes.slice(1).flatMap((s) => s.scriptLineIds);
const entry = (d: Production, id: string, line: number, graphic: MotionGraphic, landsOn?: string): PlannedGraphic => {
  const lineId = linesOf(d)[line];
  return { id, fromLineId: lineId, toLineId: lineId, basis: graphicBasis(d, lineId, lineId)!, kind: "statistic", graphic, why: "It is the point of the line.", ...(landsOn ? { landsOn } : {}) };
};
/** Writes graphics into the plan as automatic production does. */
async function plan(graphics: PlannedGraphic[]) {
  const { history, generation } = await load();
  const runId = service.newRunId();
  expect((await service.beginRun(ID, runId, null, generation)).status).toBe("applied");
  const { current } = history;
  const applied = await service.apply(ID, { runId, changeSetId: "cs-plan", baseRevision: current.revision, summary: "Graphics", ops: [{ op: "setStoryStructure", structure: { ...current.storyboard!.structure!, graphics } }] });
  expect(applied.status, JSON.stringify(applied)).toBe("applied");
  expect((await service.keepRun(ID, runId)).status).toBe("applied");
}
/** A narrated video with a label over the first of its narrator's lines and a statistic on the second. */
async function made() {
  await pass();
  const d = await doc();
  await plan([entry(d, "g-label", 0, LABEL), entry(d, "g-number", 1, STATISTIC, "forty percent")]);
  return pass();
}

const clips = (d: Production) => d.timeline.tracks.flatMap((t) => [...t.clips] as Clip[]);
const clipOf = (d: Production, id: string) => clips(d).find((c) => c.id === id) as GraphicsClip;
const entryOf = (d: Production, id: string) => d.storyboard!.structure!.graphics!.find((g) => g.id === id)!;
const scene = (d: Production, n: number) => d.storyboard!.scenes[n - 1];
const realized = (report: Awaited<ReturnType<typeof pass>>, n: number) => report.steps.find((s) => s.kind === "realize" && s.unit === `scene-${n}`)!;
const notShown = (report: Awaited<ReturnType<typeof pass>>) => report.findings.filter((f) => f.code === "graphic_not_shown");
/** The frame of the video a word is heard at, read from the take the video plays. */
async function heardAt(d: Production, word: string): Promise<number> {
  for (const voice of clips(d).filter((c): c is AudioClip => c.kind === "audio" && c.sceneId === "scene-2")) {
    const { words } = (await readTranscript(ws.store.root, ID, voice.source.mediaId))!;
    const said = words.find((w) => w.text === word && w.startUs >= voice.source.inUs && w.startUs < voice.source.outUs);
    if (said) return voice.start + Math.round(((said.startUs - voice.source.inUs) * d.format.fps) / 1_000_000);
  }
  throw new Error(`"${word}" is not heard`);
}
/** A plan whose graphics are all inside their scenes, none over another. */
function expectInPlace(d: Production) {
  const shown = clips(d).filter((c): c is GraphicsClip => "plannedAt" in c).sort((a, b) => a.start - b.start);
  for (const [i, c] of shown.entries()) {
    const span = sceneSpan(d, c.sceneId!)!;
    expect(c.start).toBeGreaterThanOrEqual(span.start);
    expect(c.start + c.duration).toBeLessThanOrEqual(span.end);
    if (i > 0) expect(c.start).toBeGreaterThanOrEqual(shown[i - 1].start + shown[i - 1].duration);
  }
}
/** Which of the plan's graphics an export of the video draws, and what it says of those it does not. */
function drawn(d: Production) {
  const kinds = new Map(clips(d).flatMap((c) => (c.kind === "graphics" ? [] : [[c.kind === "still" ? c.mediaId : c.source.mediaId, c.kind] as const])));
  const video = { width: 1920, height: 1080, rotation: 0, dynamicRange: "sdr", fps: 30 };
  const audio = { sampleRate: 48_000, channels: 2 };
  const media = new Map([...kinds].map(([mediaId, kind]) => [mediaId, { version: 2, mediaId, kind: kind === "still" ? "image" : kind, facts: { kind, durationUs: 600_000_000, video: kind === "audio" ? null : video, audio: kind === "still" ? null : audio }, provenance: { origin: { kind: "generated", generator: "x" }, rights: { status: "usable" } } } as unknown as MediaRecord]));
  const result = compile(d, media, { profile: profileFor(d.format), catalog: DEFAULT_CATALOG });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return { ids: result.plan.graphics.map((g) => g.clipId).filter((id) => id.startsWith("g-")), notices: (result.notices ?? []).map((n) => [n.code, n.clipId]) };
}
const LONGER = "That is, if you listen to it again, about as clear as a warning ever gets, and still it does not make a single one of them in the room stop and think.";

describe("a video whose plan has motion graphics", { timeout: 120_000 }, () => {
  it("shows them on their words, above the captions and clear of them, and changes nothing else", async () => {
    await pass();
    const before = await doc();
    expect(before.timeline.tracks.some((t) => t.id === "t-motion")).toBe(false);
    const inputs = async () => (await ledger().listSteps()).filter((s) => s.kind === "realize").map((s) => [s.unit, Object.keys(s.inputs).includes("graphics")]);
    expect((await inputs()).every(([, has]) => !has)).toBe(true);
    await plan([entry(before, "g-label", 0, LABEL), entry(before, "g-number", 1, STATISTIC, "forty percent")]);
    const report = await pass();

    const d = await doc();
    const fps = d.format.fps;
    const number = clipOf(d, "g-number");
    // The statistic is complete as "forty" is said: its opening takes 2.4 seconds.
    expect(number.start).toBe((await heardAt(d, "forty")) - Math.round(2.4 * fps));
    expect(number).toMatchObject({ sceneId: "scene-2", plannedAt: number.start - sceneSpan(d, "scene-2")!.start, provenance: { by: "system" }, capability: { id: "graphics.motion", params: { values: STATISTIC.values, place: STATISTIC.place } } });
    // The label starts with its line, and stands above the captions that are said meanwhile.
    const label = clipOf(d, "g-label");
    expect(label.start).toBe(sceneSpan(d, "scene-2")!.start);
    expect((label.capability.params as unknown as MotionGraphic).place.y).toBeLessThan(0);
    expectInPlace(d);
    const order = d.timeline.tracks.map((t) => t.id);
    expect(order.indexOf("t-motion")).toBeGreaterThan(order.indexOf("t-captions"));
    expect(order.indexOf("t-fade")).toBe(order.indexOf("t-motion") + 1);
    expect(notShown(report)).toEqual([]);

    // Everything else is as it was, but the scene's stamps, and only its evidence names graphics.
    const slice = (x: Production) => clips(x).filter((c) => !("plannedAt" in c)).map((c) => ({ ...c, provenance: undefined }));
    expect(slice(d)).toEqual(slice(before));
    expect(heldBy(d, scene(d, 2))).toBeNull();
    expect((await inputs()).filter(([, has]) => has)).toEqual([["scene-2", true]]);
    expect(drawn(d)).toEqual({ ids: ["g-label", "g-number"], notices: [] });

    expect((await pass()).committedChangeSets).toBe(0);
  });

  it("keeps what a person did to each when their words are said again, and the scene stays automatic", async () => {
    await made();
    const d = await doc();
    const [label, number] = [clipOf(d, "g-label"), clipOf(d, "g-number")];
    const theirs = { ...(number.capability.params as unknown as MotionGraphic), values: { value: 41, label: "go on" }, speed: 1.5 };
    await edit({ op: "moveClip", clipId: number.id, start: number.start + 12 }, { op: "trimClip", clipId: number.id, edge: "out", toFrame: number.start + 112 }, { op: "setGraphicParams", clipId: number.id, params: theirs }, { op: "removeClip", clipId: label.id, ripple: false });
    // It is as they left it, so nothing is made again.
    expect((await pass()).committedChangeSets).toBe(0);
    expect(entryOf(await doc(), "g-number").changed).toEqual({ offset: 12, duration: 100, graphic: theirs });

    await edit({ op: "editScriptLine", lineId: linesOf(d)[0], text: LONGER });
    const report = await pass();
    const after = await doc();
    expect(realized(report, 2).outcome).toBe("ran");
    const moved = clipOf(after, "g-number");
    // The words come later now, and it with them, their 12 frames after where it would be by itself.
    const at = (await heardAt(after, "forty")) - Math.round(2.4 * d.format.fps);
    expect(await heardAt(after, "forty")).toBeGreaterThan((await heardAt(d, "forty")) + 30);
    expect([moved.start, moved.duration]).toEqual([at + 12, 100]);
    expect(moved.capability.params).toEqual(theirs);
    expect(clipOf(after, "g-label")).toBeUndefined();
    expect(entryOf(after, "g-label").removed).toBe(true);
    expect(heldBy(after, scene(after, 2))).toBeNull();
    expectInPlace(after);
    expect((await pass()).committedChangeSets).toBe(0);
  });

  it("has a deleted graphic back with one undo, clip and plan together, and the pass after leaves both", async () => {
    await made();
    const before = await doc();
    await edit({ op: "removeClip", clipId: "g-number", ripple: false });
    expect(entryOf(await doc(), "g-number").removed).toBe(true);
    expect((await ws.store.undo(ID, { changeSetId: "cs-person-undo", at: AT })).status).toBe("applied");
    expect(clipOf(await doc(), "g-number")).toEqual(clipOf(before, "g-number"));
    expect(entryOf(await doc(), "g-number")).toEqual(entryOf(before, "g-number"));
    // The person presses Continue.
    const { generation } = await load();
    await ledger().updateRun((r) => ({ ...r!, continuedAtGeneration: generation, historyHold: null }));
    expect((await pass()).committedChangeSets).toBe(0);
  });

  it("goes with its line to another scene, unless the person keeps the one it was in", async () => {
    await made();
    const d = await doc();
    const [two, three] = [scene(d, 2), scene(d, 3)];
    const moveTo = (from: string, to: string, scenes: Record<string, string[]>) => [from, to].map((sceneId) => ({ op: "editScene", sceneId, patch: { scriptLineIds: scenes[sceneId] } }));
    const [first, second] = two.scriptLineIds;
    await edit(...moveTo(two.id, three.id, { [two.id]: [first], [three.id]: [second, ...three.scriptLineIds] }));
    await pass();
    expect(clipOf(await doc(), "g-number").sceneId).toBe(three.id);
    expectInPlace(await doc());
    // And back to the scene before, which is made first.
    await edit(...moveTo(three.id, two.id, { [two.id]: [first, second], [three.id]: three.scriptLineIds }));
    await pass();
    expect(clipOf(await doc(), "g-number").sceneId).toBe(two.id);
    expectInPlace(await doc());

    const said = clips(await doc()).find((c) => c.kind === "graphics" && c.sceneId === two.id && c.capability.id === "captions.timed") as GraphicsClip;
    await edit({ op: "setGraphicParams", clipId: said.id, params: { ...(said.capability.params as object), position: "center" } });
    await edit(...moveTo(two.id, three.id, { [two.id]: [first], [three.id]: [second, ...three.scriptLineIds] }));
    expect(heldBy(await doc(), scene(await doc(), 2))).toBe("edited by hand");
    await pass();
    expect(clipOf(await doc(), "g-number").sceneId).toBe(two.id);
  });

  it("moves one clear of the captions again after a person changed only its pace, and leaves their place alone", async () => {
    await made();
    const params = async () => clipOf(await doc(), "g-label").capability.params as unknown as MotionGraphic;
    const automatic = await params();
    await edit({ op: "setGraphicParams", clipId: "g-label", params: { ...automatic, speed: 1.2 } });
    expect(entryOf(await doc(), "g-label").changed!.graphic).toEqual({ ...LABEL, speed: 1.2 });
    await pass();
    expect(await params()).toEqual({ ...automatic, speed: 1.2 });
    await edit({ op: "setGraphicParams", clipId: "g-label", params: { ...automatic, place: { x: 3, y: 1, scale: 1 } } });
    await pass();
    expect((await params()).place).toEqual({ x: 3, y: 1, scale: 1 });
    // "As designed", straight from where the pass had put it.
    expect((await ws.store.undo(ID, { changeSetId: "cs-person-undo", at: AT })).status).toBe("applied");
    expect((await params()).place).toEqual(automatic.place);
    const { generation } = await load();
    await ledger().updateRun((r) => ({ ...r!, continuedAtGeneration: generation, historyHold: null }));
    await edit({ op: "setGraphicParams", clipId: "g-label", params: { ...automatic, speed: 1.2, place: { x: 0, y: 0, scale: 1 } } });
    await pass();
    expect((await params()).place).toEqual({ x: 0, y: 0, scale: 1 });
  });

  it("leaves one where the person moved it, though another could be shown if it began earlier", async () => {
    await pass();
    const d = await doc();
    await plan([entry(d, "g-first", 1, STATISTIC, "And yet"), entry(d, "g-number", 1, STATISTIC, "like that one")]);
    expect(notShown(await pass())).toHaveLength(1);
    const first = clipOf(await doc(), "g-first");
    await edit({ op: "moveClip", clipId: first.id, start: first.start + 60 });
    await pass();
    expect(clipOf(await doc(), "g-first")).toMatchObject({ start: first.start + 60, duration: first.duration });
    expect((await pass()).committedChangeSets).toBe(0);
  });

  it("keeps where one begins when only its end was cut, also one that began early to be read", async () => {
    await pass();
    const d = await doc();
    await plan([entry(d, "g-number", 1, STATISTIC, "same")]);
    await pass();
    const laid = await doc();
    const { start, duration, plannedAt } = clipOf(laid, "g-number");
    expect(start - sceneSpan(laid, "scene-2")!.start).toBeLessThan(plannedAt!);
    await edit({ op: "trimClip", clipId: "g-number", edge: "out", toFrame: start + duration - 15 });
    await pass();
    expect(clipOf(await doc(), "g-number")).toMatchObject({ start, duration: duration - 15 });
    expect((await pass()).committedChangeSets).toBe(0);
  });

  it("brings back one that was dragged out of its scene, over another scene's", async () => {
    await pass();
    const d = await doc();
    await plan([entry(d, "g-number", 1, STATISTIC, "forty percent"), entry(d, "g-last", 2, STATISTIC)]);
    await pass();
    const laid = await doc();
    const last = clipOf(laid, "g-last");
    // Each into another scene, as only a request to the API can, with a line of the first scene said again.
    await edit({ op: "moveClip", clipId: "g-last", start: 0 }, { op: "moveClip", clipId: "g-number", start: last.start }, { op: "editScriptLine", lineId: linesOf(d)[0], text: LONGER });
    const report = await pass();
    const after = await doc();
    expect(report.findings.map((f) => f.code)).not.toContain("clip_in_the_way");
    expectInPlace(after);
    expect(clipOf(after, "g-number")).toBeDefined();
    expect(clipOf(after, "g-last").start).toBe(sceneSpan(after, "scene-3")!.start);
    expect((await pass()).committedChangeSets).toBe(0);
  });

  it("leaves out one there is no time for and says so, and one whose line now says something else", async () => {
    await pass();
    const d = await doc();
    // Two on one line: the later cannot be read.
    await plan([entry(d, "g-number", 1, STATISTIC, "And yet"), entry(d, "g-label", 1, LABEL, "And yet forty")]);
    const report = await pass();
    expect(notShown(report)).toEqual([{ code: "graphic_not_shown", severity: "info", sceneId: "scene-2", message: 'the motion graphic "Sweep name label" is not shown, because there is not enough time for it to be read where its lines are said; it stays in the plan and is shown once it has a place' }]);
    expect([clipOf(await doc(), "g-number") !== undefined, clipOf(await doc(), "g-label")]).toEqual([true, undefined]);
    expect(notShown(await pass())).toHaveLength(1);

    await edit({ op: "editScriptLine", lineId: linesOf(d)[1], text: SECOND.replace("forty", "sixty") });
    await pass();
    const after = await doc();
    expect(clips(after).filter((c) => "plannedAt" in c)).toEqual([]);
    expect(after.storyboard!.structure!.graphics).toHaveLength(2);
  });

  it("leaves the graphics of a scene the person holds as they are, and never says it is out of date for their own change to one", async () => {
    await made();
    const d = await doc();
    const said = clips(d).find((c) => c.kind === "graphics" && c.sceneId === "scene-2" && c.capability.id === "captions.timed") as GraphicsClip;
    const number = clipOf(d, "g-number");
    await edit({ op: "setGraphicParams", clipId: said.id, params: { ...(said.capability.params as object), position: "center" } }, { op: "moveClip", clipId: number.id, start: number.start + 20 });
    const report = await pass();
    expect(heldBy(await doc(), scene(await doc(), 2))).toBe("edited by hand");
    // Its film would be laid out anew, as any such scene's; its graphics are nothing to say.
    expect(report.findings.filter((f) => f.code === "hand_edit_kept").map((f) => f.message).join()).not.toContain("graphics");
    expect(clipOf(await doc(), "g-number").start).toBe(number.start + 20);
    expect(report.committedChangeSets).toBe(0);
  });

  it("asks for a graphic of a held scene to be moved when the next scene's has to go there, instead of failing", async () => {
    await pass();
    const d = await doc();
    await plan([entry(d, "g-number", 1, STATISTIC, "like that one"), entry(d, "g-last", 2, STATISTIC)]);
    await pass();
    const laid = await doc();
    const { start } = clipOf(laid, "g-number");
    // Everything of the scene but its graphic now ends in the middle of it.
    const cut = clips(laid).filter((c) => c.sceneId === "scene-2" && !("plannedAt" in c) && c.start + c.duration > start + 60);
    await edit(...cut.map((c) => (c.start >= start + 60 || (c.kind === "graphics" && c.capability.id === "captions.timed") ? { op: "removeClip", clipId: c.id, ripple: false } : { op: "trimClip", clipId: c.id, edge: "out", toFrame: start + 60 })));
    const report = await pass();
    expect(report.findings.find((f) => f.code === "clip_in_the_way")!.message).toMatch(/^the motion graphic at \d+:\d\d is where a scene has to go now/);
    await edit({ op: "removeClip", clipId: "g-number", ripple: false });
    expect((await pass()).findings.map((f) => f.code)).not.toContain("clip_in_the_way");
    expectInPlace(await doc());
  });
});
