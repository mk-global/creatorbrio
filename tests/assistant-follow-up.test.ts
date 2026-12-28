import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// What automatic production makes of a request to the editing assistant (#556), with the real run controller, production
// store, media registry and render jobs (helpers/autopilot-fixtures.ts). The model, the voice and the renderer are
// stand-ins, so no network, model or provider is needed.

const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
const providers = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock("@/lib/research/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/research/providers")>();
  return { ...actual, configuredSearchProviders: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: providers.urls }) }] };
});
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probeGenerated } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probeGenerated(file, actual.UnsupportedMedia) };
});

import { VideoAssistant, type AssistantDeps } from "@/lib/video/assistant/editor";
import { AutopilotController } from "@/lib/video/autopilot/controller";
import { DEFAULT_ROUTES } from "@/lib/video/autopilot/runtime";
import { ProductionService } from "@/lib/video/autopilot/service";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { writeWav } from "@/lib/video/narration/wav";
import { RenderJobs } from "@/lib/video/render/jobs";
import type { Clip, Production } from "@/types/production";
import { BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { fakePipeline, untilAborted } from "./helpers/render-fixtures";

type Options = Partial<ConstructorParameters<typeof AutopilotController>[0]>;
let ws: AutopilotWorkspace;
let engine: StandInNarrationEngine;
let control: AutopilotController;
let assistant: VideoAssistant;
let answers: unknown[] = [];
const cwd = process.cwd();
let n = 0;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  providers.urls = [NARRATED_PAGE.url];
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
  await ws.create("Explain why morning light helps you sleep");
  await mkdir(path.join(ws.workdir, "data"), { recursive: true });
  process.chdir(ws.workdir);
  engine = new StandInNarrationEngine({ plan: "creator" });
});
afterEach(async () => {
  process.chdir(cwd);
  await control.stop(ID).catch(() => undefined);
  await control.idle(ID);
  vi.restoreAllMocks();
  await ws.dispose();
});

const history = async () => {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history;
};
const doc = async (): Promise<Production> => (await history()).current;
const steps = async () => (await history()).undo.map((s) => s.changeSetIds.length);
const clips = (d: Production): Clip[] => d.timeline.tracks.flatMap((t): Clip[] => t.clips);
const range = (d: Production, sceneId: string) => {
  const own = clips(d).filter((c) => c.sceneId === sceneId);
  return { start: Math.min(...own.map((c) => c.start)), end: Math.max(...own.map((c) => c.start + c.duration)) };
};
const lineTexts = (d: Production) => d.script!.sections.flatMap((s) => s.lines).map((l) => l.text);
const until = async (done: () => Promise<boolean>) => {
  for (let i = 0; i < 800 && !(await done()); i++) await new Promise((r) => setTimeout(r, 10));
  expect(await done()).toBe(true);
};
async function settled() {
  await control.idle(ID);
  await new Promise((r) => setTimeout(r, 50));
  await control.idle(ID);
  return (await control.status(ID))!;
}
async function personEdit(...ops: unknown[]) {
  const result = await ws.store.apply(ID, { id: `cs-hand-${++n}`, baseRevision: (await doc()).revision, at: new Date().toISOString(), by: "user", summary: "By hand", ops } as never);
  expect(result.status, JSON.stringify(result).slice(0, 400)).toBe("applied");
  control.notify(ID);
  return settled();
}
function assistantWith(extra: Partial<AssistantDeps> = {}) {
  return new VideoAssistant({
    store: ws.store, autopilot: control, follows: (s) => AutopilotController.follows(s as never), understood: async () => [], music: async () => [], watch: async () => [],
    finder: () => ({ film: async () => [], wordless: async () => null, words: async () => null }),
    now: () => new Date().toISOString(), newId: (prefix) => `${prefix}-${++n}`,
    caller: async () => ({ status: "succeeded", costUsd: 0, output: JSON.stringify(answers.shift()) }) as never,
    ...extra,
  });
}
const reply = (...changes: unknown[]) => ({ reply: "Done.", question: null, changes, lesson: null });
async function ask(text: string, ...changes: unknown[]) {
  answers = [reply(...changes)];
  await assistant.ask(ID, text, {});
  await assistant.idle(ID);
  return (await assistant.view(ID)).turns.at(-1)!;
}
/** A finished video without narration, or with it, and the assistant beside it. */
async function video(narrated: boolean, options: Options = {}) {
  control = new AutopilotController({
    dataDir: ws.workdir, store: ws.store, media: ws.media, renders: ws.renders, now: () => new Date().toISOString(),
    brand: async () => ({ ...BRAND, narration: { engine: "elevenlabs" as const, voiceId: "voice-1" } }),
    routes: async () => ({ ok: true, routes: DEFAULT_ROUTES }), debounceMs: 10, pollMs: 10, checkRender: async () => [],
    retrieve: async (urls) => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true as const, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false })),
    narration: () => ({ installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: false as const, reason: "no check in this test" }), transcribe: async () => "" } }),
    ...options,
  });
  assistant = assistantWith();
  await control.start(ID, 5, { pipeline: "narrated" });
  await settled();
  await personEdit({ op: "updateBrief", patch: { targetDurationMs: { min: 5_000, max: 600_000 } } });
  if (narrated) await control.setNarrationBudget(ID, 100_000);
  const status = await settled();
  expect(status.run.state, status.run.reason ?? "").toBe("idle");
}
const caption = (id: string, start: number, duration: number, text = "Shot on a phone") => ({ op: "insertClip", trackId: "t-captions", clip: { kind: "graphics", id, start, duration, layer: "front", capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", cues: [{ start: 0, end: duration, text }] } } } });
/** The next narration waits until it is let go. */
function holdNarration(): { asked: () => boolean; go: () => void } {
  const inner = engine.narrate.bind(engine);
  let go = () => undefined as void;
  let asked = false;
  const held = new Promise<void>((resolve) => (go = resolve));
  engine.narrate = async (...args) => {
    if (!asked) {
      asked = true;
      await held;
    }
    return inner(...args);
  };
  return { asked: () => asked, go };
}

describe("what a person placed outside the scenes, when scenes go or change places (#556)", { timeout: 180_000 }, () => {
  it("keeps its place in the film, and stops nothing", async () => {
    await video(false);
    await ask("No captions here", { do: "captions", scene: "S3", show: false });
    await settled();
    const before = await doc();
    const [, , third] = before.storyboard!.scenes;
    const end = Math.max(...before.storyboard!.scenes.map((s) => range(before, s.id).end));
    await personEdit(caption("mine", range(before, third.id).start + 5, 40), caption("end-card", end, 60, "Thank you"));
    const at = async (id: string, sceneId: string | null) => {
      const d = await doc();
      const clip = clips(d).find((c) => c.id === id)!;
      return clip.start - (sceneId ? range(d, sceneId).start : Math.max(...d.storyboard!.scenes.map((s) => range(d, s.id).end)));
    };
    const whole = async (state: { run: { state: string; reason: string | null } }) => {
      expect(state.run.state, state.run.reason ?? "").toBe("idle");
      expect([await at("mine", third.id), await at("end-card", null)]).toEqual([5, 0]);
      const d = await doc();
      // The scenes follow one another from the first frame, with no hole where one was.
      let next = 0;
      for (const s of d.storyboard!.scenes) {
        expect(range(d, s.id).start, s.id).toBe(next);
        next = range(d, s.id).end;
      }
    };
    expect((await ask("Cut the second scene", { do: "remove_scene", scene: "S2" })).state).toBe("changed");
    await whole(await settled());
    expect((await ask("Start with the last one", { do: "move_scene", scene: "S3", after: null })).state).toBe("changed");
    await whole(await settled());
    await ask("A longer end", { do: "add_line", line: "L1", place: "after", text: "And then do the same again tomorrow, and the day after that.", tone: null });
    await whole(await settled());
    // Taken back, everything is where it was.
    for (let i = 0; i < 3; i++) await ask("undo that");
    expect(clips(await doc()).find((c) => c.id === "mine")!.start).toBe(range(await doc(), third.id).start + 5);
    expect((await doc()).storyboard!.scenes).toHaveLength(before.storyboard!.scenes.length);
  });

  it("says where it went when its own scene goes, and changes nothing when it has nowhere to go", async () => {
    await video(false);
    await ask("No captions here", { do: "captions", scene: "S2", show: false });
    await settled();
    const before = await doc();
    const [, second, third] = before.storyboard!.scenes;
    await personEdit(caption("mine", range(before, second.id).start + 5, 30));
    const refused = await ask("Cut the second scene", { do: "remove_scene", scene: "S2" });
    expect(refused).toMatchObject({ state: "failed", changes: [], changeSetId: null, error: expect.stringMatching(/^Nothing changed: a caption that reads “Shot on a phone”, which you placed by hand at 0:\d\d(\.\d)?, would then lie on something else/) });
    expect((await doc()).storyboard!.scenes).toHaveLength(before.storyboard!.scenes.length);
    await ask("No captions there either", { do: "captions", scene: "S3", show: false });
    await settled();
    const turn = await ask("Cut the second scene", { do: "remove_scene", scene: "S2" });
    expect(turn.changes.at(-1)).toMatch(/^What you placed over “.*” by hand, a caption that reads “Shot on a phone”, now starts at 0:\d\d(\.\d)?$/);
    expect((await settled()).run.state).toBe("idle");
    expect(clips(await doc()).find((c) => c.id === "mine")!.start).toBe(range(await doc(), third.id).start);
  });
});

describe("what a person placed where a scene has to go (#556)", { timeout: 180_000 }, () => {
  /** The scene waits and names the clip; the run is not stopped by it. */
  const waits = async (status: Awaited<ReturnType<typeof settled>>, sceneId: string) => {
    expect(status.run.state, status.run.reason ?? "").toBe("idle");
    expect(status.report!.findings.filter((f) => f.code === "clip_in_the_way")).toEqual([
      { code: "clip_in_the_way", severity: "material", sceneId, message: expect.stringMatching(/^a caption you placed by hand at 0:\d\d is where this scene has to go now; move it or take it away/) },
    ]);
    expect(status.report!.steps.find((s) => s.kind === "render")).toMatchObject({ outcome: "skipped", why: "clip_in_the_way" });
  };

  it("is named when captions are shown again under it, and the scene is made once it is gone", async () => {
    await video(false);
    await ask("No captions here", { do: "captions", scene: "S2", show: false });
    await settled();
    const before = await doc();
    const second = before.storyboard!.scenes[1];
    await personEdit(caption("mine", range(before, second.id).start + 5, 30));
    expect((await ask("Show them again", { do: "captions", scene: "S2", show: true })).state).toBe("changed");
    await waits(await settled(), second.id);
    expect(clips(await doc()).find((c) => c.id === "mine")!.start).toBe(range(before, second.id).start + 5);
    const after = await personEdit({ op: "removeClip", clipId: "mine", ripple: false });
    expect(after.report!.findings.map((f) => f.code)).not.toContain("clip_in_the_way");
    expect(clips(await doc()).some((c) => c.id === `${second.id}-cap`)).toBe(true);
  });

  it("is named when a sentence goes and what follows would close up onto it, and taking the change back clears it", async () => {
    await video(true);
    await ask("No captions", { do: "captions", scene: null, show: false });
    await settled();
    const before = await doc();
    const scenes = before.storyboard!.scenes;
    const scene = scenes.find((s, i) => s.scriptLineIds.length > 1 && i < scenes.length - 1)!;
    const { end } = range(before, scene.id);
    await personEdit(caption("one", end - 150, 150, "One"), caption("two", end, 30, "Two"));
    const label = `L${scenes.flatMap((s) => s.scriptLineIds).indexOf(scene.scriptLineIds[1]) + 1}`;
    const turn = await ask("Cut that sentence", { do: "remove_line", line: label });
    expect(turn.state).toBe("changed");
    await waits(await settled(), scene.id);
    await assistant.undo(ID, turn.id);
    const back = await settled();
    expect(back.run.state).not.toBe("failed");
    expect(clips(await doc()).filter((c) => c.id === "one" || c.id === "two").map((c) => c.start)).toEqual([end - 150, end]);
  });
});

describe("a line the creator typed (#556)", { timeout: 180_000 }, () => {
  it("is changed without a question where the player is, and asked about from anywhere else", async () => {
    await video(false);
    const d = await doc();
    const scene = d.storyboard!.scenes[1];
    const id = scene.scriptLineIds[0];
    const label = `L${d.storyboard!.scenes.flatMap((s) => s.scriptLineIds).indexOf(id) + 1}`;
    await personEdit({ op: "editScriptLine", lineId: id, text: "Most people blame the night." });
    const from = async (frame: number) => {
      answers = [reply({ do: "rewrite", line: label, text: "Many people blame the night.", tone: null })];
      await assistant.ask(ID, "Make it softer", { frame });
      await assistant.idle(ID);
      return (await assistant.view(ID)).turns.at(-1)!.state;
    };
    expect(await from(0)).toBe("asking");
    expect(await from(range(await doc(), scene.id).start + 1)).toBe("changed");
  });
});

describe("narration taken back or split after a change (#556)", { timeout: 180_000 }, () => {
  it("buys nothing more once the change it is for is taken back", async () => {
    await video(true);
    const bought = engine.requests.length;
    const d = await doc();
    const all = d.storyboard!.scenes.flatMap((s) => s.scriptLineIds);
    const changes = d.storyboard!.scenes.map((s, i) => ({ do: "rewrite", line: `L${all.indexOf(s.scriptLineIds[0]) + 1}`, text: `This is another sentence for scene number ${i + 1}, said in other words.`, tone: null }));
    expect(changes.length).toBeGreaterThan(2);
    const waiting = holdNarration();
    const turn = await ask("Say all of it otherwise", ...changes);
    if (turn.state === "asking") {
      await assistant.decide(ID, turn.id, true);
      await assistant.idle(ID);
    }
    await until(async () => waiting.asked());
    await assistant.undo(ID, turn.id);
    waiting.go();
    await settled();
    // The one already asked for is all that is ever bought.
    expect(engine.requests.length - bought).toBe(1);
  });

  it("is heard on both sides of a cut a person makes inside a line, in a scene that lost a sentence", async () => {
    await video(true);
    const scenes = (await doc()).storyboard!.scenes;
    const scene = scenes.find((s) => s.scriptLineIds.length > 1)!;
    const label = `L${scenes.flatMap((s) => s.scriptLineIds).indexOf(scene.scriptLineIds[1]) + 1}`;
    expect((await ask("Cut that sentence", { do: "remove_line", line: label })).state).toBe("changed");
    await settled();
    const heard = async () => {
      const seen = await new ProductionService(ws.store, ws.media, ws.renders).preview(await doc());
      if (!seen.ok) throw new Error(JSON.stringify(seen.issues));
      return seen.plan.audio.length;
    };
    const before = await heard();
    const voice = clips(await doc()).find((c) => c.kind === "audio" && c.sceneId === scene.id)!;
    await personEdit({ op: "splitClip", clipId: voice.id, atFrame: voice.start + Math.floor(voice.duration / 2), newClipId: "second-half" });
    expect(await heard()).toBe(before + 1);
    // Half of a line alone is still not heard: it would say something the script does not.
    await personEdit({ op: "removeClip", clipId: "second-half", ripple: false });
    expect(await heard()).toBe(before - 1);
  });
});

describe("a yes to making a scene edited by hand again (#556)", { timeout: 300_000 }, () => {
  const byHand = async (sceneId: string) => {
    const title = clips(await doc()).find((c) => c.id === `${sceneId}-title`) as Extract<Clip, { kind: "graphics" }>;
    await personEdit({ op: "setGraphicParams", clipId: title.id, params: { ...(title.capability.params as Record<string, unknown>), title: "By hand" } });
  };
  const agree = async (text: string, change: unknown) => {
    const turn = await ask(text, change);
    expect(turn.state, `${text}: ${turn.error}`).toBe("asking");
    await assistant.decide(ID, turn.id, true);
    await assistant.idle(ID);
    const done = (await assistant.view(ID)).turns.at(-1)!;
    expect(done.state, `${text}: ${done.error}`).toBe("changed");
    return { turn: done, status: await settled() };
  };

  it("is kept for every kind of change", async () => {
    await video(false);
    const second = (await doc()).storyboard!.scenes[1].id;
    await byHand(second);
    const changes = [
      { do: "rewrite", line: "L2", text: "Most people blame a bad night on the night.", tone: null },
      { do: "title", scene: "S2", text: "Other" },
      { do: "pause", line: "L2", seconds: 2 },
      { do: "remove_scene", scene: "S2" },
    ];
    for (const change of changes) {
      const { turn, status } = await agree(change.do, change);
      expect(status.run.state).toBe("idle");
      const d = await doc();
      const scene = d.storyboard!.scenes.find((s) => s.id === second);
      if (scene) {
        expect(scene.realization).toBeDefined();
        expect(JSON.stringify(clips(d))).not.toContain("By hand");
      }
      await assistant.undo(ID, turn.id);
      await settled();
      expect(JSON.stringify(clips(await doc()))).toContain("By hand");
    }
  });

  it("is kept for a scene the person marked final", async () => {
    await video(false);
    const second = (await doc()).storyboard!.scenes[1].id;
    await personEdit({ op: "setSceneStatus", sceneId: second, status: "final" });
    const { turn, status } = await agree("Say it plainly", { do: "rewrite", line: "L2", text: "Most people blame a bad night on the night.", tone: null });
    expect(status.run.state).toBe("idle");
    const shown = clips(await doc()).find((c) => c.id === `${second}-cap`) as Extract<Clip, { kind: "graphics" }>;
    expect(JSON.stringify(shown.capability.params)).toContain("Most people");
    await assistant.undo(ID, turn.id);
    await settled();
    expect((await doc()).storyboard!.scenes[1].status).toBe("final");
  });

  it("leaves what lies over and after the last scene where it is, and makes its ending", async () => {
    await video(false);
    const n = (await doc()).storyboard!.scenes.length;
    await ask("No captions here", { do: "captions", scene: `S${n}`, show: false });
    await settled();
    const last = (await doc()).storyboard!.scenes.at(-1)!;
    const at = range(await doc(), last.id);
    await personEdit(caption("mine", at.start + 5, 20), caption("end-card", at.end, 60, "Thank you"));
    await byHand(last.id);
    await agree("Another title at the end", { do: "title", scene: `S${n}`, text: "A stronger end" });
    const start = async (id: string) => clips(await doc()).find((c) => c.id === id)!.start;
    expect(range(await doc(), last.id)).toEqual(at);
    expect([await start("mine"), await start("end-card")]).toEqual([at.start + 5, at.end]);
  });
});

describe("a hand edit of a scene that lost a line (#556)", { timeout: 300_000 }, () => {
  it.each([[0, 0], [0, 1], [1, 0], [1, 1]])("is not told as changed narration: scene %i, line %i", async (which, drop) => {
    await video(true);
    const d = await doc();
    const scene = d.storyboard!.scenes.filter((s) => s.scriptLineIds.length > 1)[which];
    const label = `L${d.storyboard!.scenes.flatMap((s) => s.scriptLineIds).indexOf(scene.scriptLineIds[drop]) + 1}`;
    expect((await ask("Cut that sentence", { do: "remove_line", line: label })).state).toBe("changed");
    await settled();
    const title = clips(await doc()).find((c) => c.id === `${scene.id}-title`) as Extract<Clip, { kind: "graphics" }>;
    const after = await personEdit({ op: "setGraphicParams", clipId: title.id, params: { ...(title.capability.params as Record<string, unknown>), title: "By hand" } });
    expect(after.report!.findings.map((f) => f.code)).not.toContain("hand_edit_kept");
  });
});

describe("what is undone with an edit (#556)", { timeout: 180_000 }, () => {
  it("is not what the person asked for otherwise afterwards", async () => {
    await video(false);
    await personEdit({ op: "renameProduction", name: "Another name" });
    const before = await steps();
    await control.setNarrationBudget(ID, 100_000);
    await settled();
    expect(engine.requests.length).toBeGreaterThan(0);
    const after = await steps();
    expect(after.length).toBeGreaterThan(before.length);
    expect(after.slice(0, before.length)).toEqual(before);
  });

  it("never leaves the edit before it unfinished: what that one still needs is made again without buying it", async () => {
    await video(true);
    const waiting = holdNarration();
    const first = await ask("Say it otherwise", { do: "rewrite", line: "L4", text: "In one small study, people who saw early light fell asleep sooner that same night.", tone: null });
    await until(async () => waiting.asked());
    const second = await ask("A better title", { do: "title", scene: "S1", text: "A better title" });
    waiting.go();
    await settled();
    const heard = async () => {
      const seen = await new ProductionService(ws.store, ws.media, ws.renders).preview(await doc());
      return seen.ok ? seen.plan.audio.length : seen.issues;
    };
    const all = await heard();
    const bought = engine.requests.length;
    expect((await assistant.view(ID)).undoable).toBe(second.id);
    await assistant.undo(ID, second.id);
    expect((await settled()).run.state).toBe("idle");
    expect(await heard()).toBe(all);
    expect(engine.requests.length).toBe(bought);
    const view = await assistant.view(ID);
    expect(view.undoable).toBe(first.id);
    expect(view.turns.map((t) => t.undone ?? false)).toEqual([false, true]);
    expect((await doc()).storyboard!.scenes[0].title).not.toBe("A better title");
    // Taking back the only edit left pauses, as it always has.
    await assistant.undo(ID, first.id);
    expect((await settled()).run.state).toBe("paused_for_history");
  });
});

describe("a review's improvements and the run (#557)", { timeout: 180_000 }, () => {
  const idea = (title: string, ...changes: unknown[]) => ({ title, scene: "S1", problem: "It is over before it is felt.", fix: "Give it time.", changes });
  const reviewed = async (...ideas: unknown[]) => {
    answers = [{ works: "The first line.", ideas }];
    await assistant.review(ID, false);
    await assistant.idle(ID);
    return (await assistant.view(ID)).turns.at(-1)!;
  };

  it("finishes the edit before them when the video goes back to what was kept while it was still worked on", async () => {
    await video(true);
    const review = await reviewed(
      idea("Say it plainly", { do: "rewrite", line: "L4", text: "In one small study, people who saw early light fell asleep sooner that same night.", tone: null }),
      idea("A better title", { do: "title", scene: "S1", text: "A better title" })
    );
    const takes = (d: Production) => d.timeline.tracks.find((t) => t.id === "t-narration")!.clips.length;
    const all = takes(await doc());
    const waiting = holdNarration();
    await assistant.apply(ID, review.id, ["idea-1"]);
    await until(async () => waiting.asked());
    const second = await assistant.apply(ID, review.id, ["idea-2"]);
    await assistant.idle(ID);
    waiting.go();
    await settled();
    const bought = engine.requests.length;
    await assistant.goBack(ID, second.id);
    expect((await settled()).run.state).toBe("idle");
    expect(takes(await doc())).toBe(all);
    expect(engine.requests.length).toBe(bought);
    expect((await assistant.view(ID)).turns[0].review!.ideas.map((i) => i.made)).toEqual([true, false]);
  });

  it("offers the version kept before them after a server that ended just as they were stored", async () => {
    await video(false);
    const review = await reviewed(idea("A better title", { do: "title", scene: "S1", text: "A better title" }));
    const title = (await doc()).storyboard!.scenes[0].title;
    let applied = false;
    const apply = ws.store.apply.bind(ws.store);
    const store = vi.spyOn(ws.store, "apply").mockImplementation(async (...args) => {
      await apply(...args);
      applied = true;
      return new Promise(() => undefined);
    });
    const turn = await assistantWith().apply(ID, review.id, ["idea-1"]);
    await until(async () => applied);
    store.mockRestore();
    const again = assistantWith();
    const { turns } = await again.view(ID);
    expect(turns.at(-1)).toMatchObject({ id: turn.id, state: "changed", kept: true });
    expect(turns[0].review!.ideas[0].made).toBe(true);
    await again.goBack(ID, turn.id);
    expect((await doc()).storyboard!.scenes[0].title).toBe(title);
  });
});

describe("clips that touch, and music changed by hand (#559)", { timeout: 180_000 }, () => {
  it("moves a caption with its scene when the scene before it grows, also where it touches another", async () => {
    await video(true);
    for (const scene of ["S2", "S3"]) await ask("No captions here", { do: "captions", scene, show: false });
    await settled();
    const third = (await doc()).storyboard!.scenes[2].id;
    const { start } = range(await doc(), third);
    await personEdit(caption("mine-a", start - 40, 40), caption("mine-b", start, 30));
    const line = (await doc()).storyboard!.scenes[1].scriptLineIds[0];
    const label = `L${(await doc()).script!.sections.flatMap((s) => s.lines).findIndex((l) => l.id === line) + 1}`;
    expect((await ask("Let it rest", { do: "pause", line: label, seconds: 3 })).state).toBe("changed");
    expect((await settled()).run.state).toBe("idle");
    const now = await doc();
    expect(range(now, third).start).toBeGreaterThan(start);
    expect(clips(now).find((c) => c.id === "mine-b")!.start).toBe(range(now, third).start);
  });

  it("moves a song placed by hand with the scene it starts in, also when it begins where another ends (#559)", async () => {
    await video(true);
    const file = path.join(await mkdtemp(path.join(tmpdir(), "music-")), "Slow morning.wav");
    await writeFile(file, writeWav(Int16Array.from({ length: 60 * 16_000 }, (_, i) => Math.round(Math.sin(i / 9) * 16_000)), 16_000));
    const { record: song } = await ws.media.importPath(file);
    const before = await doc();
    const [, second, third] = before.storyboard!.scenes.map((s) => s.id);
    const { start } = range(before, third);
    const frames = (n: number) => Math.round((n * 1_000_000) / before.format.fps);
    const clip = (id: string, at: number, duration: number) => ({ op: "insertClip" as const, trackId: "t-music", clip: { kind: "audio" as const, id, start: at, duration, source: { mediaId: song.mediaId, inUs: 0, outUs: frames(duration) }, gainDb: [] } });
    await personEdit({ op: "addMedia", media: { mediaId: song.mediaId, role: "music", label: "Slow morning" } }, clip("song-a", 0, start), clip("song-b", start, 60));
    const line = before.storyboard!.scenes.find((s) => s.id === second)!.scriptLineIds.at(-1);
    const label = `L${before.script!.sections.flatMap((s) => s.lines).findIndex((l) => l.id === line) + 1}`;
    expect((await ask("Let it rest", { do: "pause", line: label, seconds: 3 })).state).toBe("changed");
    expect((await settled()).run.state).toBe("idle");
    const now = await doc();
    expect(range(now, third).start).toBeGreaterThan(start);
    expect(clips(now).find((c) => c.id === "song-b")!.start).toBe(range(now, third).start);
    expect(clips(now).find((c) => c.id === "song-a")!.start).toBe(0);
  });

  it("never leaves the music that was not touched under other scenes, or after the video", async () => {
    await video(true);
    const file = path.join(await mkdtemp(path.join(tmpdir(), "music-")), "Slow morning.wav");
    await writeFile(file, writeWav(Int16Array.from({ length: 120 * 16_000 }, (_, i) => Math.round(Math.sin(i / 9) * 16_000)), 16_000));
    const { record: song } = await ws.media.importPath(file);
    const before = await doc();
    const [first, second, third] = before.storyboard!.scenes.map((s) => s.id);
    await personEdit({ op: "setStoryStructure", structure: { ...before.storyboard!.structure!, music: { mediaId: song.mediaId, level: "quiet", scenes: [first, third] } } });
    const music = async () => (await doc()).timeline.tracks.find((t) => t.id === "t-music")!.clips as Clip[];
    const over = async (clip: Clip, sceneId: string) => {
      const at = range(await doc(), sceneId);
      expect([clip.start, clip.start + clip.duration]).toEqual([at.start, at.end]);
    };
    expect(await music()).toHaveLength(2);
    await over((await music())[1], third);

    await personEdit({ op: "setClipFades", clipId: (await music())[0].id, fadeInFrames: 12, fadeOutFrames: 0 });
    expect((await ask("Cut the second scene", { do: "remove_scene", scene: "S2" })).state).toBe("changed");
    const { run } = await settled();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect((await doc()).storyboard!.scenes.map((s) => s.id)).not.toContain(second);
    await over((await music())[0], first);
    await over((await music())[1], third);
  });
});

describe("a request and the run it relies on (#556)", { timeout: 180_000 }, () => {
  it("keeps a question waiting while production is stopped, and the scene edited by hand as it is", async () => {
    await video(false);
    const scene = (await doc()).storyboard!.scenes[1];
    const title = clips(await doc()).find((c) => c.id === `${scene.id}-title`) as Extract<Clip, { kind: "graphics" }>;
    await personEdit({ op: "setGraphicParams", clipId: title.id, params: { ...(title.capability.params as Record<string, unknown>), title: "By hand" } });
    const turn = await ask("A breath", { do: "pause", line: "L2", seconds: 2 });
    expect(turn.state).toBe("asking");
    await control.stop(ID);
    const before = JSON.stringify(await doc());
    await expect(assistant.decide(ID, turn.id, true)).rejects.toMatchObject({ code: "not_following", message: expect.stringContaining("Press Resume above, then answer this.") });
    expect(JSON.stringify(await doc())).toBe(before);
    expect((await assistant.view(ID)).turns.at(-1)!.state).toBe("asking");
    await control.resume(ID);
    await settled();
    await assistant.decide(ID, turn.id, true);
    await assistant.idle(ID);
    await settled();
    expect(clips(await doc()).filter((c) => c.sceneId === scene.id).length).toBeGreaterThan(0);
  });

  it("knows after a restart that a change was made, and offers to take it back", async () => {
    await video(false);
    let applied = false;
    const apply = ws.store.apply.bind(ws.store);
    const store = vi.spyOn(ws.store, "apply").mockImplementation(async (...args) => {
      await apply(...args);
      applied = true;
      // The server ends here: nothing more of the request is written.
      return new Promise(() => undefined);
    });
    const ending = assistantWith();
    answers = [reply({ do: "rewrite", line: "L1", text: "Light in the morning helps you sleep at night.", tone: null })];
    const turn = await ending.ask(ID, "Say it otherwise", {});
    await until(async () => applied);
    store.mockRestore();
    const view = await assistantWith().view(ID);
    expect(view.turns.at(-1)).toMatchObject({ id: turn.id, state: "changed", error: null, changes: [expect.stringContaining("Light in the morning")] });
    expect(view.undoable).toBe(turn.id);
    expect(lineTexts(await doc())[0]).toBe("Light in the morning helps you sleep at night.");
  });

  it("accepts the length of each of two requests made one after the other", async () => {
    await video(true);
    await personEdit({ op: "updateBrief", patch: { targetDurationMs: { min: 5_000, max: 14_000 } } });
    const waiting = holdNarration();
    await ask("Longer", { do: "add_line", line: "L2", place: "after", text: "And there is a good deal more to it than most people ever stop to think about.", tone: null });
    await until(async () => waiting.asked());
    await ask("Longer still", { do: "add_line", line: "L5", place: "after", text: "It costs nothing, it needs no equipment at all, and you will notice the difference within a week or two of trying it.", tone: null });
    waiting.go();
    const status = await settled();
    expect(status.run.state, status.run.reason ?? "").toBe("idle");
    expect(status.report!.findings.map((f) => f.code)).not.toContain("narration_expected_off_target");
    expect(status.run.lengthGranted).toBeUndefined();
    expect((await doc()).timeline.tracks.find((t) => t.id === "t-narration")!.clips).toHaveLength((await doc()).storyboard!.scenes.length);
  });

  it("warns of the length before the first take when a small change would have more spoken than it said", async () => {
    let voice: Record<string, unknown> = {};
    control = new AutopilotController({
      dataDir: ws.workdir, store: ws.store, media: ws.media, renders: ws.renders, now: () => new Date().toISOString(),
      brand: async () => ({ ...BRAND, ...voice }) as never,
      routes: async () => ({ ok: true, routes: DEFAULT_ROUTES }), debounceMs: 10, pollMs: 10, checkRender: async () => [],
      retrieve: async (urls) => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true as const, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false })),
      narration: () => ({ installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: false as const, reason: "no check in this test" }), transcribe: async () => "" } }),
    });
    assistant = assistantWith();
    await control.start(ID, 5, { pipeline: "narrated", narrationCapCharacters: 100_000 });
    await settled();
    await personEdit({ op: "updateBrief", patch: { targetDurationMs: { min: 60_000, max: 90_000 } } });
    voice = { narration: { engine: "elevenlabs", voiceId: "voice-1" } };
    const turn = await ask("Say this otherwise", { do: "rewrite", line: "L1", text: "What if one small change tonight gave you a calmer morning?", tone: null });
    expect(turn.narration).toMatchObject({ scenes: 1 });
    const status = await settled();
    expect(status.report!.findings.map((f) => f.code)).toContain("narration_expected_off_target");
    expect(engine.requests).toHaveLength(0);
  });

  it("goes on saying what the check of a take found when a line of it is removed", async () => {
    const heard = { ready: async () => ({ ok: true as const, identity: "stand-in@1" }), transcribe: async () => "nothing like the words at all" };
    await video(true, { narration: () => ({ installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: heard }) });
    const found = async () => (await control.status(ID))!.report!.findings.filter((f) => f.code === "narration_mismatch").map((f) => f.sceneId);
    const d = await doc();
    const scene = d.storyboard!.scenes.find((s) => s.scriptLineIds.length > 1)!;
    const label = `L${d.storyboard!.scenes.flatMap((s) => s.scriptLineIds).indexOf(scene.scriptLineIds[1]) + 1}`;
    expect(await found()).toContain(scene.id);
    const bought = engine.requests.length;
    expect((await ask("Cut that sentence", { do: "remove_line", line: label })).state).toBe("changed");
    await settled();
    expect(engine.requests.length).toBe(bought);
    expect(await found()).toContain(scene.id);
  });
});

describe("the finished video and Export (#556)", { timeout: 180_000 }, () => {
  it("never gives up a render the person exported, whatever is changed meanwhile", async () => {
    let slow = false;
    const renders = new RenderJobs({
      root: path.join(ws.workdir, "video-renders-2"),
      pipeline: fakePipeline(async (input) => {
        if (slow) await untilAborted((input as unknown as { signal: AbortSignal }).signal);
      }),
      backoff: () => 0,
    });
    await renders.start();
    await video(false, { renders, renderIdleMs: 150 });
    const profile = (await renders.list(ID))[0].profileId;
    const running = async () => (await renders.list(ID)).find((j) => j.state === "running") ?? null;
    slow = true;
    // Its own render, which nobody else asked for, is given up for the next edit.
    await ask("A title", { do: "title", scene: "S1", text: "A better title" });
    await until(async () => (await running()) !== null);
    const own = (await running())!.renderId;
    await ask("Another", { do: "title", scene: "S2", text: "Another title" });
    await until(async () => (await renders.read(ID, own))!.state === "cancelled");
    // The next one is exported too, and stays.
    await until(async () => (await running()) !== null);
    const joined = await renders.request(await doc(), profile);
    expect(joined.created).toBe(false);
    const { passes } = (await control.status(ID))!.run;
    await ask("One more", { do: "title", scene: "S3", text: "A third title" });
    await until(async () => (await control.status(ID))!.run.passes > passes + 1);
    expect(renders.cancelPending(joined.job.renderId)).toBe(false);
    expect((await renders.read(ID, joined.job.renderId))!.state).toBe("running");
    slow = false;
    await renders.cancel(ID, joined.job.renderId);
    await settled();
    renders.stop();
    await renders.idle();
  });

  it("takes what the person exported while editing went on as the finished video, and does not make it twice", async () => {
    await video(false, { renderIdleMs: 1_500 });
    await ask("A title", { do: "title", scene: "S1", text: "A better title" });
    await control.idle(ID);
    await until(async () => (await control.status(ID))!.run.renderDue === true);
    const exported = await ws.renders.request(await doc(), (await ws.renders.list(ID))[0].profileId);
    expect(exported.created).toBe(true);
    await until(async () => (await ws.renders.read(ID, exported.job.renderId))!.state === "succeeded");
    expect((await control.status(ID))!.run.renderDue).toBe(true);
    await until(async () => (await control.status(ID))!.run.renderDue === undefined);
    await settled();
    expect((await ws.renders.list(ID)).filter((j) => j.snapshotSha256 === exported.job.snapshotSha256)).toHaveLength(1);
  });
});
