import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFile } from "node:fs/promises";
import path from "node:path";

// A finished draft is watched and improved before the video is done (#584): with a stand-in voice while the video's own is
// paid for, a few looks at most, and what is still wrong told. The real controller, store, media and render jobs; the
// models, voices, renderer and the one who watches are stand-ins, so no network is needed.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probeGenerated } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probeGenerated(file, actual.UnsupportedMedia) };
});

import type { DraftLook } from "@/lib/video/assistant/editor";
import type { DraftReview } from "@/lib/video/assistant/types";
import { draftOf, draftOps } from "@/lib/video/assistant/draft";
import { AutopilotController } from "@/lib/video/autopilot/controller";
import { digest, fingerprint } from "@/lib/video/autopilot/fingerprint";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { narrateInputs, takeTranscript } from "@/lib/video/autopilot/narration";
import { DEFAULT_ROUTES } from "@/lib/video/autopilot/runtime";
import { DEFAULT_NARRATION_MODELS } from "@/lib/video/narration/config";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { NarrationError, type NarrationRequest, type NarrationTake } from "@/lib/video/narration/types";
import type { ProductionOp } from "@/lib/video/production/changes";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { Clip, NarrationEngineName, Production } from "@/types/production";
import { BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

let ws: AutopilotWorkspace;
let control: AutopilotController;
let engines: Record<NarrationEngineName, StandInNarrationEngine>;
let kept: string[][] = [];
let looks: Array<Pick<DraftLook, "free" | "standIn" | "seriousOnly"> & { bought: number }>;
let n = 0;

const doc = async (): Promise<Production> => {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
};
const history = async () => {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.undo;
};
const steps = () => new Ledger(path.join(ws.workdir, "video"), ID, "a-test").listSteps();
/** A change of the person's. */
async function byHand(ops: ProductionOp[], id = `cs-hand-${++n}`): Promise<string> {
  const at = await doc();
  const result = await ws.store.apply(ID, { id, baseRevision: at.revision, at: new Date().toISOString(), by: "user", summary: "By hand", ops } as never);
  if (result.status !== "applied") throw new Error(JSON.stringify(result));
  return id;
}
/** Puts a scene's title at the top, which is the person's edit of its clips. */
async function editByHand(sceneId: string): Promise<string> {
  const params = (await doc()).timeline.tracks.flatMap((t): Clip[] => t.clips).flatMap((c) => (c.id === `${sceneId}-title` && c.kind === "graphics" ? [c.capability.params as Record<string, never>] : []))[0];
  return byHand([{ op: "setGraphicParams", clipId: `${sceneId}-title`, params: { ...params, align: "top" } }]);
}
/** Which voice a scene speaks with, by the engine its take was asked of. */
async function speaksWith(sceneId: string): Promise<"local" | "elevenlabs" | null> {
  const clip = (await doc()).timeline.tracks.find((t) => t.id === STUDIO_TRACKS.narration)?.clips.find((c) => c.sceneId === sceneId);
  const record = clip?.kind === "audio" && (await steps()).find((s) => s.kind === "narrate" && s.outputs.mediaId === clip.source.mediaId && s.unit === sceneId);
  return !record ? null : record.inputs.engine === digest("local") ? "local" : "elevenlabs";
}
/** The voice that stands in: its recording of a text is another file than the video's own voice makes of it, as with real voices. */
class LocalVoice extends StandInNarrationEngine {
  async narrate(request: NarrationRequest): Promise<NarrationTake> {
    const take = await super.narrate(request);
    const wav = Buffer.from(take.wav);
    wav[wav.length - 2] ^= 1;
    return { ...take, wav };
  }
}
const nothing: DraftReview = { failed: null, stopped: false, changed: [], open: [], costUsd: 0.2 };
/** A look that changes the title of the first scene, as automatic production's own. */
const improves = (more: Partial<DraftReview> = {}) => async (look: DraftLook): Promise<DraftReview> => {
  const at = await doc();
  const title = `Better ${++n}`;
  expect(await look.commit({ id: `cs-look-${n}`, baseRevision: at.revision, summary: title, scenes: [at.storyboard!.scenes[0].id], ops: [{ op: "editScene", sceneId: at.storyboard!.scenes[0].id, patch: { title, durationTargetMs: { min: 9_000 + n * 500, max: 9_000 + n * 500 } } }] as never })).toBe("applied");
  return { ...nothing, changed: [title], ...more };
};

async function video(said: Array<(look: DraftLook) => Promise<DraftReview>>, options: { local?: boolean; engine?: NarrationEngineName; renderIdleMs?: number; checkRender?: () => Promise<[]> } = {}) {
  const local = options.local ?? true;
  control = new AutopilotController({
    dataDir: ws.workdir, store: ws.store, media: ws.media, renders: ws.renders, now: () => new Date().toISOString(),
    brand: async () => ({ ...BRAND, narration: { engine: options.engine ?? ("elevenlabs" as const), voiceId: "voice-1" } }),
    routes: async () => ({ ok: true, routes: DEFAULT_ROUTES }), debounceMs: 10, pollMs: 10, checkRender: options.checkRender ?? (async () => []), renderIdleMs: options.renderIdleMs,
    search: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: [NARRATED_PAGE.url] }) }],
    retrieve: async (urls) => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true as const, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false })),
    narration: () => ({ installation: { elevenlabs: { configured: true }, local: { configured: local } }, engine: (name) => engines[name], transcriber: { ready: async () => ({ ok: false as const, reason: "no check in this test" }), transcribe: async () => "" }, draftVoice: async () => "stand-in" }),
    watchDraft: async (_id, look) => {
      kept.push([...look.keep]);
      looks.push({ free: look.free, standIn: look.standIn, seriousOnly: look.seriousOnly, bought: engines.elevenlabs.requests.length });
      return (said.shift() ?? (async () => nothing))(look);
    },
  });
  await control.start(ID, 45, { pipeline: "narrated", narrationCapCharacters: 100_000, watches: true });
  await control.idle(ID);
  return (await control.status(ID))!;
}
const resumed = async () => {
  await control.resume(ID);
  await control.idle(ID);
  return (await control.status(ID))!;
};
/** Undoes until a change is taken back, with everything since, and goes on. */
async function takenBack(changeSetId: string) {
  while ((await history()).some((s) => s.changeSetIds.includes(changeSetId))) await ws.store.undo(ID, { changeSetId: `cs-undo-${++n}`, at: new Date().toISOString() });
  return resumed();
}
const codes = (status: { report: { findings: Array<{ code: string; message: string }> } | null }) => status.report!.findings.filter((f) => f.code.startsWith("watched") || f.code.startsWith("draft")).map((f) => f.message);

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  looks = [];
  kept = [];
  engines = { elevenlabs: new StandInNarrationEngine({ plan: "creator" }), local: new LocalVoice({ plan: "creator" }) };
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
  await ws.create("Explain why morning light helps you sleep");
  const at = await doc();
  await ws.store.apply(ID, { id: "cs-target", baseRevision: at.revision, at: new Date().toISOString(), by: "user", summary: "Length", ops: [{ op: "updateBrief", patch: { targetDurationMs: { min: 20_000, max: 600_000 } } }] } as never);
});
afterEach(async () => {
  await control.stop(ID).catch(() => undefined);
  await control.idle(ID);
  vi.restoreAllMocks();
  await ws.dispose();
});

describe("a draft watched before the video is done (#584)", { timeout: 60_000 }, () => {
  it("is spoken by a voice that costs nothing until it is right; the video's own is bought once, and its video looked at last", async () => {
    const { run, report } = await video([improves(), async () => nothing, async () => ({ ...nothing, open: ["At 0:10 the picture is empty."] })]);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(looks.map((l) => [l.free, l.seriousOnly])).toEqual([[true, false], [true, false], [false, true]]);
    expect(looks.map((l) => l.standIn)).toEqual([true, true, false]);
    // Nothing was bought while the draft was open, and each scene once after.
    expect(looks.slice(0, 2).map((l) => l.bought)).toEqual([0, 0]);
    const scenes = (await doc()).storyboard!.scenes;
    expect(engines.elevenlabs.requests).toHaveLength(scenes.length);
    expect(engines.local.requests.length).toBeGreaterThanOrEqual(scenes.length);
    expect(scenes[0].title).toMatch(/^Better/);
    expect(run.draft).toMatchObject({ looks: 3, closed: true, done: true });
    expect((await doc()).voice).toMatchObject({ engine: "elevenlabs", voiceId: "voice-1" });
    // What is still wrong is told, also by a later pass over the same video.
    expect(codes({ report })).toEqual(["At 0:10 the picture is empty."]);
    await control.resume(ID);
    await control.idle(ID);
    expect(codes((await control.status(ID))!)).toEqual(["At 0:10 the picture is empty."]);
    expect(looks).toHaveLength(3);
    // The looks are paid from the video's budget.
    expect(run.budget.spentUsd).toBeGreaterThanOrEqual(0.6);
  });

  it("buys the video's own voice without waiting for the person, also when the draft misses its length: it was heard, and watched (#402)", async () => {
    // The same miss holds a run that watches no draft (autopilot-length-warning.test.ts).
    const shorter = async (look: DraftLook) => {
      const at = await doc();
      await ws.store.apply(ID, { id: "cs-short", baseRevision: at.revision, at: new Date().toISOString(), by: "user", summary: "Length", ops: [{ op: "updateBrief", patch: { targetDurationMs: { min: 5_000, max: 15_000 } } }] } as never);
      return improves()(look);
    };
    const { run } = await video([shorter]);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(run.lengthWarning).toBeUndefined();
    expect(engines.elevenlabs.requests).toHaveLength((await doc()).storyboard!.scenes.length);
  });

  it("is told which lines the person brought back after a correction (#594)", async () => {
    const answer = (role: string, value: unknown) => writeFile(path.join(ws.fakeDir, `output-${role}.json`), JSON.stringify(value));
    await answer("critic.1", { findings: [{ line: "L1", rubric: "clarity", severity: "material", problem: "Too vague.", fix: "Say it plainly." }] });
    await answer("critic", { findings: [] });
    await answer("repairer", { lines: [{ line: "L1", text: "Light in the morning sets the clock you sleep by.", claims: [] }] });
    await video([async () => ({ ...nothing, failed: "Not now." })], { engine: "local" });
    const repair = (await steps()).find((s) => s.kind === "repair-chapter" && s.status === "succeeded")!;
    const corrected = Object.keys(JSON.parse(repair.outputs.decided) as object);
    expect(corrected.length).toBeGreaterThan(0);
    await takenBack(repair.changeSetId!);
    expect(kept[0]).toEqual([]);
    expect(kept.at(-1)).toHaveLength(1);
    expect(corrected).toContain(kept.at(-1)![0]);
  });

  it("goes round a few times at most, however much is found", async () => {
    const { run } = await video([improves(), improves(), improves({ open: ["Still dark at 0:03."] }), improves()]);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(looks).toHaveLength(3);
    expect(run.draft).toMatchObject({ done: true, open: { told: ["Still dark at 0:03."] } });
    expect(codes((await control.status(ID))!)).toEqual(["Still dark at 0:03."]);
  });

  it("counts a look whose changes the rules refuse, tells what it found, and never watches the same draft again for it (#603)", async () => {
    const refused = async (look: DraftLook): Promise<DraftReview> => {
      const at = await doc();
      const said = await look.commit({ id: `cs-look-${++n}`, baseRevision: at.revision, summary: "No such scene", scenes: [at.storyboard!.scenes[0].id], ops: [{ op: "editScene", sceneId: "scene-none", patch: { title: "Gone" } }] });
      expect(said).toBe("refused");
      return { ...nothing, open: ["At 0:10 the picture is empty."] };
    };
    const { run, report } = await video([refused, refused, refused], { engine: "local" });
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(looks).toHaveLength(1);
    expect(run.draft).toMatchObject({ looks: 1, done: true });
    expect(codes({ report })).toEqual(["At 0:10 the picture is empty."]);
  });

  it("uses the video's own voice where none stands in, and then changes only what costs nothing", async () => {
    const { run } = await video([async () => nothing], { local: false });
    expect(run.state).toBe("idle");
    expect(looks.map((l) => [l.free, l.seriousOnly])).toEqual([[false, false]]);
    expect(run.draft).toMatchObject({ voice: null, done: true });
    expect(engines.local.requests).toHaveLength(0);
  });

  it("needs no stand-in for a voice that costs nothing", async () => {
    const { run, report } = await video([async () => ({ ...nothing, open: ["At 0:10 the picture is empty."] })], { engine: "local" });
    expect(looks.map((l) => [l.free, l.standIn])).toEqual([[true, false]]);
    expect(run.draft).toMatchObject({ looks: 1, done: true });
    expect(engines.elevenlabs.requests).toHaveLength(0);
    // It is a finished video by itself, and what is still wrong is told with it.
    expect((await doc()).stage).toBe("review");
    expect(run.labels.some((l) => l.startsWith("auto-review"))).toBe(true);
    expect(codes({ report })).toEqual(["At 0:10 the picture is empty."]);
  });

  it("reaches review also when the only look was stopped, or could not be made", async () => {
    const { run } = await video([async () => ({ ...nothing, failed: "Stopped. Nothing changed.", stopped: true })], { engine: "local" });
    expect(run).toMatchObject({ state: "idle", draft: { done: true } });
    expect((await doc()).stage).toBe("review");
  });

  it("reaches review, and says that nobody watched it, when no look could be made", async () => {
    const fails = async () => ({ ...nothing, failed: "Claude's review could not be read." });
    await video([fails, fails, fails], { engine: "local" });
    await resumed();
    await resumed();
    const { run, report } = await resumed();
    expect(looks).toHaveLength(3);
    expect(run).toMatchObject({ state: "idle", draft: { done: true } });
    expect((await doc()).stage).toBe("review");
    expect(codes({ report })).toEqual([expect.stringContaining("The finished video was not watched: it could not be, after several tries")]);
  });

  it("goes on with the video's own voice when the one that stands in fails", async () => {
    vi.spyOn(engines.local, "narrate").mockRejectedValue(new NarrationError("transient", "provider_unavailable", "the local server stopped"));
    const { run } = await video([async () => nothing]);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(run.draft).toMatchObject({ voice: null, done: true });
    expect(engines.elevenlabs.requests).toHaveLength((await doc()).storyboard!.scenes.length);
  });

  it("buys nothing while the draft could not be watched, and goes on when resumed", async () => {
    const { run } = await video([async () => ({ ...nothing, failed: "Claude did not answer." })]);
    expect(run).toMatchObject({ state: "failed", reason: "the finished draft could not be watched: Claude did not answer. Resume tries again" });
    expect(engines.elevenlabs.requests).toHaveLength(0);
    await control.resume(ID);
    await control.idle(ID);
    expect((await control.status(ID))!.run).toMatchObject({ state: "idle", draft: { done: true } });
  });

  it("keeps the voice that stands in when the run is stopped while it speaks: nothing is bought before the first look", async () => {
    let stopped: Promise<unknown> = Promise.resolve();
    vi.spyOn(engines.local, "narrate").mockImplementationOnce(async ({ signal }) => {
      stopped = control.stop(ID);
      if (!signal!.aborted) await new Promise((resolve) => signal!.addEventListener("abort", resolve, { once: true }));
      throw new NarrationError("cancelled", "cancelled", "the narration was stopped");
    });
    const { run } = await video([async () => nothing]);
    await stopped;
    expect(run).toMatchObject({ state: "stopped", draft: { looks: 0, voice: { voiceId: "stand-in" } } });
    expect((await resumed()).run).toMatchObject({ state: "idle", draft: { done: true } });
    expect(looks.map((l) => [l.free, l.bought])).toEqual([[true, 0], [false, (await doc()).storyboard!.scenes.length]]);
  });

  it("has the voice that stands in speak as fast as the video's own, and records the speed it was asked for with every take", async () => {
    // Another video of this installation had the video's own voice speak 180 words a minute.
    const other = new Ledger(path.join(ws.workdir, "video"), "auto-other", "a-test");
    const text = "garden silver window forest bright simple orange yellow planet moment";
    for (const unit of ["scene-1", "scene-2", "scene-3"]) {
      const take = await engines.elevenlabs.narrate({ text, voiceId: "voice-1", direction: { rate: 1 }, usage: "commercial", previousText: null, nextText: null });
      const fp = fingerprint({ kind: "narrate", unit, inputs: narrateInputs("elevenlabs", { voiceId: "voice-1", engine: "elevenlabs", model: DEFAULT_NARRATION_MODELS.elevenlabs!, defaultDirection: { rate: 1 }, lexiconId: null }, { rate: 1 }, text) });
      await other.writeTake(fp.fingerprint, { mediaId: "c".repeat(64), provenance: take.provenance, transcript: takeTranscript("c".repeat(64), take) });
      await other.writeStep({ kind: "narrate", unit, fingerprint: fp.fingerprint, status: "succeeded", inputs: fp.inputs, outputs: { mediaId: "c".repeat(64), durationUs: String(Math.round((10 * 60_000_000) / 180)) }, changeSetId: null, findings: [], proposal: null, costUsd: null, model: null, failure: null, at: new Date().toISOString() });
    }
    await video([async () => nothing]);
    expect(new Set(engines.local.requests.map((r) => r.direction.rate))).toEqual(new Set([1.2]));
    const said = (await steps()).filter((s) => s.kind === "narrate");
    const asked = (engine: string) => said.filter((s) => s.inputs.engine === digest(engine)).map((s) => (s.proposal as { standIn?: unknown }).standIn);
    expect(asked("local")).toEqual(asked("local").map(() => ({ speed: 1.2 })));
    expect(asked("local").length).toBeGreaterThan(0);
    expect(new Set(asked("elevenlabs"))).toEqual(new Set([undefined]));
  });

  it("says of a scene edited by hand during the draft that it still speaks with the voice that stood in, and what gives it the video's own", async () => {
    let edited = "";
    const { run, report } = await video([
      async () => {
        edited = await editByHand("scene-2");
        return nothing;
      },
    ]);
    expect(run).toMatchObject({ state: "idle", draft: { done: true } });
    expect([await speaksWith("scene-1"), await speaksWith("scene-2")]).toEqual(["elevenlabs", "local"]);
    const held = report!.findings.filter((f) => f.sceneId === "scene-2" && f.severity === "material");
    expect(held.map((f) => f.code)).toEqual(["narration_draft_voice"]);
    expect(held[0].message).toContain("ask the assistant for a change to this scene and agree that it is made again");
    // It is not finished while two voices tell it.
    expect((await doc()).stage).toBe("assembly");

    // Undone, with everything since, and gone on with.
    const undone = await takenBack(edited);
    expect(undone.report!.findings.map((f) => f.code)).not.toContain("narration_draft_voice");
    expect(await speaksWith("scene-2")).toBe("elevenlabs");
    expect((await doc()).stage).toBe("review");
  });

  it.each<[string, () => Promise<unknown>]>([
    ["edited by hand", () => editByHand("scene-2")],
    ["marked final", () => byHand([{ op: "setSceneStatus", sceneId: "scene-2", status: "final" }])],
  ])("gives a scene %s the video's own voice once the person agrees to have it made again", async (_, hold) => {
    const { report } = await video([async () => (await hold(), nothing)]);
    expect(report!.findings.find((f) => f.code === "narration_draft_voice")!.message).toContain("ask the assistant");
    // As the assistant stores a change the person agreed to.
    const draft = draftOf(await doc());
    const scene = draft.scenes.find((s) => s.id === "scene-2")!;
    scene.cut = { ...scene.cut, pauses: [{ lineId: scene.scriptLineIds[0], ms: 1_000 }] };
    await byHand(draftOps(draft, new Set(["scene-2"])));
    control.notify(ID, "edit", { soon: true });
    await control.idle(ID);
    expect(await speaksWith("scene-2")).toBe("elevenlabs");
    expect((await control.status(ID))!.report!.findings.map((f) => f.code)).not.toContain("narration_draft_voice");
    expect((await doc()).stage).toBe("review");
  });

  it("says of a locked scene that only an undo gives it the video's own voice", async () => {
    let marked = "";
    const { report } = await video([
      async () => {
        marked = await byHand([{ op: "setSceneStatus", sceneId: "scene-2", status: "final" }]);
        await byHand([{ op: "setSceneStatus", sceneId: "scene-2", status: "locked" }]);
        return nothing;
      },
    ]);
    const [held, ...more] = report!.findings.filter((f) => f.sceneId === "scene-2" && f.severity === "material");
    expect(more).toEqual([]);
    expect(held).toMatchObject({ code: "narration_draft_voice", message: expect.stringContaining("a locked scene cannot be changed, so to have it narrated again, undo until that is taken back") });
    expect(held.message).not.toContain("assistant");
    await takenBack(marked);
    expect(await speaksWith("scene-2")).toBe("elevenlabs");
  });

  it("looks at the video an edit makes, never at the file from before it, and stores the look as a step of its own", async () => {
    let edit = "";
    let checks = 0;
    let atLook = 0;
    const improving = improves();
    await video([(look) => ((atLook = checks), improving(look))], {
      renderIdleMs: 20,
      checkRender: async () => {
        // The person renames a scene just as the first file is there.
        if (++checks === 1) {
          edit = await byHand([{ op: "editScene", sceneId: "scene-3", patch: { title: "By their own hand" } }]);
          control.notify(ID, "edit", { soon: true });
        }
        return [];
      },
    });
    await vi.waitFor(async () => expect((await control.status(ID))!.run.draft).toMatchObject({ done: true }), { timeout: 40_000, interval: 50 });
    await control.idle(ID);
    // The first file was never looked at.
    expect(atLook).toBe(2);
    // An undo takes back the look, or the edit with what was made of it, and never both.
    const look = `cs-look-${n}`;
    const holding = (await history()).filter((s) => s.changeSetIds.includes(look) || s.changeSetIds.includes(edit));
    expect(holding.map((s) => [s.changeSetIds.includes(edit), s.changeSetIds.includes(look), s.runId === null])).toEqual([[true, false, true], [false, true, false]]);
    expect(holding[1].changeSetIds).toEqual([`${look}-scenes`, look]);
  });

  it.each([undefined, 20])("ends what belongs to an edit with the look after it, also when that finds nothing: undoing the edit leaves the voice that was bought (%s)", async (renderIdleMs) => {
    let checks = 0;
    await video([async () => nothing], {
      renderIdleMs,
      checkRender: async () => {
        if (++checks === 1) {
          await byHand([{ op: "editScene", sceneId: "scene-3", patch: { title: "By their own hand" } }], "cs-before");
          control.notify(ID, "edit", { soon: true });
        }
        return [];
      },
    });
    await vi.waitFor(async () => expect((await control.status(ID))!.run.draft).toMatchObject({ done: true }), { timeout: 40_000, interval: 50 });
    await control.idle(ID);
    const after = (await history()).slice((await history()).findIndex((s) => s.changeSetIds.includes("cs-before")) + 1);
    expect(engines.elevenlabs.requests.length).toBeGreaterThan(0);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((s) => s.runId !== null)).toBe(true);
  });

  it("keeps a look apart also from an edit made while it runs", async () => {
    const { run } = await video([
      async (look) => {
        await byHand([{ op: "editScene", sceneId: "scene-3", patch: { title: "By their own hand" } }], "cs-meanwhile");
        control.notify(ID, "edit", { soon: true });
        // Until the run has heard of it.
        await new Promise((resolve) => setTimeout(resolve, 200));
        return improves()(look);
      },
    ]);
    expect(run.state, run.reason ?? "").toBe("idle");
    const look = `cs-look-${n}`;
    const holding = (await history()).filter((s) => s.changeSetIds.includes("cs-meanwhile") || s.changeSetIds.includes(look));
    expect(holding.map((s) => s.changeSetIds)).toEqual([["cs-meanwhile"], [`${look}-scenes`, look]]);
  });

  it("pauses for an undo made during a look, whose cost counts and whose try does not", async () => {
    const undoes = async (look: DraftLook): Promise<DraftReview> => {
      const { revision } = await doc();
      await ws.store.undo(ID, { changeSetId: `cs-undo-${++n}`, at: new Date().toISOString() });
      expect(await look.commit({ id: `cs-look-${n}`, baseRevision: revision, summary: "Late", scenes: [], ops: [] })).toBe("refused");
      return { ...nothing, open: ["It drags."], costUsd: 1.5 };
    };
    const { run } = await video([undoes]);
    expect(run).toMatchObject({ state: "paused_for_history", draft: { looks: 0 } });
    expect(run.draft!.closed).toBeUndefined();
    expect(run.budget.spentUsd).toBeGreaterThanOrEqual(1.5);
    expect(engines.elevenlabs.requests).toHaveLength(0);
    // Gone on with, the draft is looked at as if for the first time.
    expect((await resumed()).run).toMatchObject({ state: "idle", draft: { looks: 2, done: true } });
    expect(looks.map((l) => l.bought)).toEqual([0, 0, (await doc()).storyboard!.scenes.length]);
  });

  it("does not count a look that found nothing in a video undone or edited meanwhile (#584)", async () => {
    // The first look improves the draft; its improvements are taken back while the second one, which then has nothing to say, is made.
    const undone = async (): Promise<DraftReview> => {
      await ws.store.undo(ID, { changeSetId: `cs-undo-${++n}`, at: new Date().toISOString() });
      return { ...nothing, costUsd: 1.5 };
    };
    const { run } = await video([improves(), undone]);
    expect(run).toMatchObject({ state: "paused_for_history", draft: { looks: 1 } });
    expect([run.draft!.closed, engines.elevenlabs.requests.length]).toEqual([undefined, 0]);
    expect(run.budget.spentUsd).toBeGreaterThanOrEqual(1.5);
    // Gone on with, the video as it is now is watched before anything is bought.
    expect((await resumed()).run).toMatchObject({ state: "idle", draft: { done: true } });
    expect(looks.map((l) => l.bought).slice(0, 3)).toEqual([0, 0, 0]);
  });

  it("watches a line written by hand during a look before it is said by the video's own voice (#584)", async () => {
    const mine = "Morning light tells the body when to sleep, many hours later.";
    const written = async (): Promise<DraftReview> => {
      const line = (await doc()).script!.sections[0].lines[0];
      await byHand([{ op: "editScriptLine", lineId: line.id, text: mine }]);
      return nothing;
    };
    const { run } = await video([written]);
    expect(run).toMatchObject({ state: "idle", draft: { done: true } });
    expect(looks.map((l) => l.bought).slice(0, 2)).toEqual([0, 0]);
    expect(engines.local.requests.some((r) => r.text.includes(mine))).toBe(true);
  });

  it("watches the video again when an edit made during a look kept its own improvement from being stored (#584)", async () => {
    const overtaken = async (look: DraftLook): Promise<DraftReview> => {
      const at = await doc();
      await byHand([{ op: "editScriptLine", lineId: at.script!.sections[0].lines[0].id, text: "Morning light tells the body when to sleep, many hours later." }]);
      expect(await look.commit({ id: "cs-overtaken", baseRevision: at.revision, summary: "Late", scenes: [], ops: [{ op: "editScene", sceneId: at.storyboard!.scenes[0].id, patch: { title: "Late" } }] as never })).toBe("conflict");
      return nothing;
    };
    const { run } = await video([overtaken]);
    expect(run).toMatchObject({ state: "idle", draft: { done: true } });
    expect(looks.map((l) => l.bought).slice(0, 2)).toEqual([0, 0]);
  });

  it("does not watch a video again because a version of it was named during the look (#584)", async () => {
    const { run } = await video([async () => { expect((await ws.store.label(ID, "Mine")).status).toBe("applied"); return nothing; }]);
    expect(run).toMatchObject({ state: "idle", draft: { done: true } });
    // One look at the draft, one at the finished video.
    expect(looks.map((l) => l.bought)).toEqual([0, (await doc()).storyboard!.scenes.length]);
  });

  it("buys nothing however often Claude could not be asked, and counts a cost nobody told as all that was set aside", async () => {
    const refused = async () => ({ ...nothing, failed: "your Claude plan's usage limit is reached", uncounted: "refused" as const, costUsd: 0 });
    let status = await video([refused, refused, refused, refused, refused, async () => ({ ...nothing, failed: "Claude did not answer", costUsd: null })]);
    const before = status.run.budget;
    for (let i = 0; i < 4; i++) status = await resumed();
    expect(looks).toHaveLength(5);
    expect(status.run).toMatchObject({ state: "failed", draft: { looks: 0 }, budget: { spentUsd: before.spentUsd, uncertainUsd: before.uncertainUsd } });
    expect(engines.elevenlabs.requests).toHaveLength(0);
    status = await resumed();
    expect(status.run.budget.spentUsd + status.run.budget.uncertainUsd).toBeCloseTo(before.spentUsd + before.uncertainUsd + 4);
    expect((await resumed()).run).toMatchObject({ state: "idle", draft: { done: true } });
  });

  it("a look the creator stopped closes the draft, and the video is finished", async () => {
    const { run } = await video([async () => ({ ...nothing, failed: "Stopped. Nothing changed.", stopped: true })]);
    expect(run.state).toBe("idle");
    expect(engines.elevenlabs.requests.length).toBeGreaterThan(0);
  });
});
