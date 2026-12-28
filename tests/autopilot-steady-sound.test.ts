import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// The sound under a passage (#582): what a video made before it keeps, byte for byte, and what a run started with
// `steadySound` gets in its place. The library is the synthetic fixture, its understanding is authored, the models are the
// stand-in CLI, and how loud the film is comes from the test: no sound is read.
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
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { ProductionService } from "@/lib/video/autopilot/service";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { findablesOf, MomentIndex } from "@/lib/video/library/understanding/moment-index";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { Clip, Production, VideoClip } from "@/types/production";
import { digest } from "@/lib/video/autopilot/fingerprint";
import type { LibrarySnapshot } from "@/types/source-library";
import type { MediaUnderstanding } from "@/types/understanding";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";
import { STORY, storedMoment } from "./helpers/understanding-fixtures";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const CLIP = FIXTURE_MEDIA.clip;
const S = 1_000_000;
/** The fixture's film with ten more shots of 4 s, inside the stretch where anyone speaks: enough to show under a minute of narration. */
const library = createSourceLibrary(longer(fixtureSnapshot()));
function longer(snapshot: LibrarySnapshot): LibrarySnapshot {
  const film = snapshot.analyses.find((a) => a.mediaId === CLIP)!;
  for (let i = film.shots.length; i < 16; i++) film.shots.push({ id: `shot${String(i + 1).padStart(3, "0")}`, startUs: i * 4 * S, endUs: (i + 1) * 4 * S });
  film.scenes.push({ id: "scene004", startUs: 24 * S, endUs: 64 * S, shotIds: film.shots.slice(6).map((s) => s.id), characters: [], summary: "They wait on the quay." });
  film.durationUs = 64 * S;
  film.transcript.words.push({ id: "w-last", text: "Goodbye.", startUs: 62 * S, endUs: 63 * S, kind: "word" });
  film.transcript.utterances.push({ id: "s-last", wordIds: ["w-last"] });
  return snapshot;
}
const SHOTS = library.analysis(CLIP)!.shots;
/** Moments of one 4 s shot each. The second is a title, and the third is the shot the dialogue scene plays. */
const SEEN: MediaUnderstanding = {
  mediaId: CLIP,
  by: { id: "creatorbrio.understanding", version: "1" },
  transcript: { id: "creatorbrio.subtitles", version: "1" },
  shots: SHOTS,
  moments: ([["A lantern swings", 0], ["A title card", 1], ["Someone warns another", 4], ["Someone lifts a letter", 8], ["A boat leaves", 11], ["A door stays shut", 14]] as const).map(([seen, shot], i) =>
    storedMoment(SHOTS, i + 1, shot, shot, { seen, kinds: i === 1 ? ["titles"] : ["action"], pictures: [{ atUs: (shot * 4 + 2) * S, shows: `close on: ${seen.toLowerCase()}`, use: [], means: "" }] })
  ),
  story: STORY,
};
const INDEX = new MomentIndex(findablesOf(SEEN, "Signal", false));
const watchedAll: PassDeps["moments"] = { holds: async () => ({ watched: [SEEN], index: INDEX, nameOf: () => "Signal" }) };

const observation = (text: string, quote: string) => ({ text, sensitive: false, evidence: [{ document: "D1", quote }] });
const RESEARCH = { claims: [observation("Someone warns that an opened door cannot be closed again.", "If we open it, we can’t close it again."), observation("Someone says the signal came back at dawn.", "The signal came back at dawn.")] };
const says = (role: string, ...lines: string[]) => ({ kind: "narrator", role, lines: lines.map((text) => ({ text, claims: ["C1"], tone: null, picture: null })) });
const SCRIPT = {
  hooks: [{ text: "The warning", technique: "contrast", rationale: "It raises the question by itself." }],
  chapters: [
    { title: "The warning", sections: [{ kind: "dialogue", role: "hook", lines: [{ claim: "C1", quotation: "If we open it, we can’t close it again." }] }, says("context", "That is about as clear as a warning gets, and still it does not do what a warning is supposed to do to the people who hear it, which is to make them stop.", "And yet nobody in the room moves, and nobody says what every one of them must be thinking about by now.")] },
    { title: "The answer", sections: [says("summary", "So this was never really about a door, and once you notice that, the whole of the conversation sounds different to you, right from the first word.")] },
  ],
};
/** What the editor reads, in the film's order: the lantern, the letter, the boat and the shut door. The title and the shot that speaks are not among them. */
const [LANTERN, LETTER, BOAT] = [1, 2, 3];
const SEARCH = { lines: ["L1", "L2", "L3"].map((line) => ({ line, notes: ["A lantern, a letter, a boat, a door, a title card and someone who warns another."], words: [] })) };
/** One of a line's shots, as the editor answers it: a moment by its number in the list, and one of its pictures. */
const shot = (moment: number, picture = 1, hold = false) => ({ moment, picture, hold });
const CHOICE = { lines: [{ line: "L1", shots: [shot(BOAT)], why: "Someone leaves, warned." }, { line: "L2", shots: [shot(LANTERN)], why: "Only the light moves." }, { line: "L3", shots: [shot(LETTER)], why: "What it was about." }] };

let ws: AutopilotWorkspace;
let service: ProductionService;
let calls: ModelCall[];
const answer = (role: string, value: unknown) => writeFile(path.join(ws.fakeDir, `output-${role}.json`), JSON.stringify(value));

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  calls = [];
  await answer("researcher", RESEARCH);
  await answer("director", SCRIPT);
  await answer("footage-search", SEARCH);
  await answer("footage-editor", CHOICE);
  await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: 64 * S }]);
  // Its picture and its sound, as the render plan reads them.
  const record = path.join(ws.media.objectDir(CLIP), "record.json");
  const stored = JSON.parse(await readFile(record, "utf8"));
  stored.facts.video = { codec: "h264", width: 640, height: 360, rotation: 0, frameRate: { num: 24, den: 1 }, variableFrameRate: false, pixelFormat: "yuv420p", bitDepth: 8, color: { primaries: null, transfer: null, matrix: null, range: null }, dynamicRange: "sdr" };
  stored.facts.audio = { codec: "aac", channels: 2, sampleRate: 48_000, track: 0 };
  await writeFile(record, JSON.stringify(stored));
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "Why they open the door", fromCollection: true }));
  if (created.status !== "applied") throw new Error(created.status);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
async function pass({ moments = watchedAll, chooses = true, capUsd = 8, graphics }: { moments?: PassDeps["moments"]; chooses?: boolean; capUsd?: number; graphics?: PassDeps["graphics"] } = {}) {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(capUsd, AT, 100_000);
    run.pipeline = "narrated";
    run.source = { collectionId: COLLECTION, ...(chooses ? { choosesFootage: true as const } : {}) };
  }
  const real = new ModelRuntime(DEFAULT_ROUTES);
  const engine = new StandInNarrationEngine({ plan: "creator" });
  const deps: PassDeps = {
    service, ledger: l, library, moments, ...(graphics ? { graphics } : {}),
    runtime: Object.assign(Object.create(null), { route: real.route.bind(real), call: (call: ModelCall) => (calls.push(call), real.call(call)) }) as ModelRuntime,
    brand: { ...BRAND, narration: { engine: "elevenlabs", voiceId: "voice-1" } },
    signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [], measureFrames: async (_, at) => at.map(() => null),
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: true, identity: "stand-in" }), transcribe: async () => "" } },
  };
  return new Pass(deps, run, ID, "test").execute();
}
async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}
const clipsOf = (d: Production, trackId: string, sceneId?: string) => ((d.timeline.tracks.find((t) => t.id === trackId)?.clips ?? []) as Clip[]).filter((c) => sceneId === undefined || c.sceneId === sceneId).sort((a, b) => a.start - b.start);
async function edit(ops: unknown[]) {
  const d = await doc();
  const applied = await ws.store.apply(ID, { id: `cs-person-${d.revision}`, baseRevision: d.revision, at: AT, by: "user", summary: "An edit", ops } as never);
  expect(applied.status, JSON.stringify(applied)).toBe("applied");
}
/** A silence of two seconds after the first line of the second scene. */
const pause = async (ms = 2_000) => {
  const scene = (await doc()).storyboard!.scenes[1];
  await edit([{ op: "editScene", sceneId: scene.id, patch: { cut: { pauses: [{ lineId: scene.scriptLineIds[0], ms }] } } }]);
};
/** A moment of film that plays by itself, after the second scene. */
const moment = async () => {
  const [, second] = (await doc()).storyboard!.scenes;
  const stamps = new Set(["id", "status", "approvals", "comments", "provenance", "realization", "advance"]);
  const plan = Object.fromEntries(Object.entries(structuredClone(second)).filter(([key]) => !stamps.has(key)));
  await edit([{ op: "addScene", afterSceneId: second.id, scene: { ...plan, id: "beat-1", scriptLineIds: [], cut: { moment: { mediaId: CLIP, inUs: 40 * S, outUs: 44 * S } } } }]);
};

describe("a video made before the steady sound (#582)", { timeout: 120_000 }, () => {
  /** Everything its timeline plays and what its scenes are recorded as made with, less the stamps. */
  const kept = async () => {
    const d = await doc();
    const tracks = d.timeline.tracks.map((t) => ({ id: t.id, clips: (t.clips as Clip[]).map((c) => ({ ...c, provenance: undefined })) }));
    const scenes = d.storyboard!.scenes.map((s) => s.realization?.fingerprint);
    const records = (await ledger().listSteps()).filter((r) => r.kind === "realize").map((r) => [r.unit, r.inputs.footage, r.outputs.laidFor, r.outputs.realization]);
    // What the finished video is made from, which its render is known by.
    const compiled = await service.preview(d);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    return digest({ tracks, scenes, records: records.map((r) => JSON.stringify(r)).sort(), plan: { ...compiled.plan, revision: undefined } });
  };

  it("has the clips, the records and the levels it had, also where its creator changes it", async () => {
    const found = [];
    await pass();
    found.push(await kept());
    await moment();
    await pass();
    found.push(await kept());
    await pause();
    await pass();
    found.push(await kept());
    // The film was heard in that silence, at the level it always was.
    expect(clipsOf(await doc(), "t-images", "scene-2").flatMap((c) => (c as VideoClip).audio?.gainDb.map((k) => k.value) ?? [])).toContain(-10);
    const third = (await doc()).storyboard!.scenes.at(-1)!;
    await edit([{ op: "editScriptLine", lineId: third.scriptLineIds[0], text: "So the door was only ever a door, and the letter is what they were all of them talking about from the very start." }]);
    await pass();
    found.push(await kept());
    // Taken from the app as it was before the steady sound (4104d19): a value here is never replaced to make this pass.
    expect(found).toEqual([
      "43ab8cd4bf851a62ebe88c873d12829dcab2368007170fc89a8fd9b7e9e5e00a",
      "be6d37810618149e1219402b801c86d1fed3f1b4c1223d4dc04d1298e35f89f4",
      "96edea97dab8ef1f65b2a34e666e067277ca60f21fde484edf145ab98b1ec44a",
      "73e3e7e749800998a62a849ed991367d7de434bc6cac05fb32de2ef8e20d7e6f",
    ]);
    expect((await pass()).report.committedChangeSets).toBe(0);
  });
});
