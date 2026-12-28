import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// The sound under a passage (#582): what a video made before it keeps, byte for byte, and what a run started with
// `steadySound` gets in its place. The library is the synthetic fixture, its understanding is authored, the models are the
// stand-in CLI, and how loud the film is comes from the test, but for the one that mixes a real one.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { measureLevels } from "@/lib/video/autopilot/film-levels";
import { digest } from "@/lib/video/autopilot/fingerprint";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { ProductionService } from "@/lib/video/autopilot/service";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { findablesOf, MomentIndex } from "@/lib/video/library/understanding/moment-index";
import { probeFile } from "@/lib/video/media/facts";
import { runTool } from "@/lib/video/media/tools";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { masterAudio } from "@/lib/video/render/audio-master";
import { profileFor } from "@/lib/video/render/profile";
import { boostsAboveUnity, previewElements } from "@/lib/video/studio/preview-plan";
import type { Heard } from "@/lib/video/autopilot/room-tone";
import type { AudioClip, Clip, Production, SourceRange, VideoClip } from "@/types/production";
import type { LibrarySnapshot } from "@/types/source-library";
import type { MediaUnderstanding } from "@/types/understanding";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { FFMPEG_MISSING, registerMedia } from "./helpers/media-fixtures";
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
  // The preview file its picture is measured on (#581), which is there throughout.
  await writeFile(path.join(ws.media.objectDir(CLIP), "proxy.mp4"), "a preview");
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
async function pass({ steady = false, moments = watchedAll }: { steady?: boolean; moments?: PassDeps["moments"] } = {}) {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(8, AT, 100_000);
    run.pipeline = "narrated";
    run.source = { collectionId: COLLECTION, choosesFootage: true, ...(steady ? { steadySound: true as const } : {}) };
  }
  const real = new ModelRuntime(DEFAULT_ROUTES);
  const engine = new StandInNarrationEngine({ plan: "creator" });
  const deps: PassDeps = {
    service, ledger: l, library, moments,
    runtime: Object.assign(Object.create(null), { route: real.route.bind(real), call: (call: ModelCall) => (calls.push(call), real.call(call)) }) as ModelRuntime,
    brand: { ...BRAND, narration: { engine: "elevenlabs", voiceId: "voice-1" } },
    signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [], measureFrames: async (_, at) => at.map(() => null), measureFilm: async () => [],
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

describe("one steady sound under each narrated scene (#582)", { timeout: 120_000 }, () => {
  const pieces = (range: SourceRange, tone: number) => Array.from({ length: Math.floor((range.outUs - range.inUs) / 500_000) - 2 }, () => tone);
  /** A stretch as it is heard: at one level throughout, and as tonal throughout as a room (6 dB) or a score (20 dB). */
  const heard = (range: SourceRange, db: number, tone: number): Heard => ({ levels: Array.from({ length: Math.floor((range.outUs - range.inUs) / 100_000) }, () => db), tones: pieces(range, tone), beeps: pieces(range, 8) });
  /** The level of every stretch of the film while it can be read; the test narrator is a quiet one, so -50 dBFS is a room under it. */
  const levels = (db: number) => vi.spyOn(service, "filmLevels").mockImplementation(async (range) => heard(range, db, 6));
  const roomOf = async (sceneId?: string) => clipsOf(await doc(), "t-room", sceneId) as AudioClip[];
  const film = async (sceneId: string) => clipsOf(await doc(), "t-images", sceneId).filter((c): c is VideoClip => c.kind === "video");
  const spanOf = (clips: readonly Clip[]) => [clips[0].start, Math.max(...clips.map((c) => c.start + c.duration))];
  const quiet = async (sceneId: string, level: "off" | "quiet" | "present") => edit([{ op: "editScene", sceneId, patch: { cut: { filmSound: level } } }]);

  it("plays under the whole of a scene at one level, from film nobody speaks in, and no picture's own sound with it", async () => {
    levels(-50);
    await pass({ steady: true });
    await pause();
    const { report } = await pass();
    expect(report.findings.filter((f) => f.code.includes("sound"))).toEqual([]);
    const d = await doc();
    expect(d.timeline.tracks.find((t) => t.id === "t-room")).toMatchObject({ kind: "audio", role: "ambience", muted: false });
    for (const sceneId of ["scene-2", "scene-3"]) {
      const room = await roomOf(sceneId);
      const shown = await film(sceneId);
      expect(shown.length).toBeGreaterThan(0);
      // Where the pictures changed level, and a level opened, there is nothing of theirs to hear.
      for (const clip of shown) expect(clip.audio?.gainDb).toEqual([{ frame: 0, value: -96 }]);
      expect(spanOf(room)).toEqual(spanOf(shown));
      for (const [i, clip] of room.entries()) {
        if (i > 0) expect(clip.start).toBe(room[i - 1].start + room[i - 1].duration);
        expect(clip.gainDb).toEqual(room[0].gainDb);
        expect(clip.gainDb).toHaveLength(1);
        expect(clip.gainDb[0].value).toBeLessThan(0);
        // After the fixture's last word but one, with room, and before its last.
        expect(clip.source.inUs).toBeGreaterThanOrEqual(22.25 * S);
        expect(clip.source.outUs).toBeLessThanOrEqual(61.65 * S);
      }
    }
    // The film speaks for itself in the scene that quotes it, and nothing lies under that.
    expect(await roomOf("scene-1")).toEqual([]);
    // The video ends on it as it does on its picture.
    expect((await roomOf("scene-3")).at(-1)!.fadeOutFrames).toBe(30);
    expect((await roomOf("scene-2")).at(-1)!.fadeOutFrames).toBe(5);
  });

  it("keeps what it laid when nothing changed, also when the film cannot be read then", async () => {
    levels(-50);
    await pass({ steady: true });
    const before = await roomOf();
    expect(before.length).toBeGreaterThan(0);
    const heard = vi.spyOn(service, "filmLevels").mockClear().mockResolvedValue(null);
    const { report } = await pass();
    expect(report.committedChangeSets).toBe(0);
    expect(report.findings.filter((f) => f.code === "film_sound_not_read")).toEqual([]);
    expect(heard).not.toHaveBeenCalled();
    expect(await roomOf()).toEqual(before);
  });

  it("keeps the level and the clips its creator changed", async () => {
    levels(-50);
    await pass({ steady: true });
    const [mine] = await roomOf("scene-2");
    await edit([{ op: "setClipKeyframes", clipId: mine.id, property: "gainDb", keyframes: [{ frame: 0, value: -30 }] }]);
    const { report } = await pass();
    expect(report.findings.filter((f) => f.code === "hand_edit_kept")).toEqual([]);
    expect((await roomOf("scene-2"))[0].gainDb).toEqual([{ frame: 0, value: -30 }]);
  });

  it("gives none to a scene its creator changed by hand, also when it is asked for afterwards", async () => {
    levels(-50);
    await pass({ steady: true });
    await quiet("scene-2", "off");
    await quiet("scene-3", "off");
    await pass();
    expect(await roomOf()).toEqual([]);
    const [shown] = await film("scene-2");
    await edit([{ op: "setClipKeyframes", clipId: shown.id, property: "gainDb", keyframes: [{ frame: 0, value: -12 }] }]);
    const mine = await film("scene-2");
    await quiet("scene-2", "quiet");
    await quiet("scene-3", "quiet");
    await pass();
    expect(await roomOf("scene-2")).toEqual([]);
    expect(await film("scene-2")).toEqual(mine);
    expect((await roomOf("scene-3")).length).toBeGreaterThan(0);
  });

  it("says which scene waits for a film that cannot be read, renders nothing yet, and goes on when it can", async () => {
    vi.spyOn(service, "filmLevels").mockResolvedValue(null);
    const { report } = await pass({ steady: true });
    expect(report.findings.filter((f) => f.code === "film_sound_not_read")).toMatchObject([{ sceneId: "scene-2", severity: "material", resumable: true }, { sceneId: "scene-3", severity: "material", resumable: true }]);
    expect(report.steps.find((s) => s.kind === "render")?.outcome).not.toBe("ran");
    expect((await doc()).storyboard!.scenes.map((s) => s.realization !== undefined)).toEqual([true, false, false]);
    vi.restoreAllMocks();
    levels(-50);
    const again = (await pass()).report;
    expect(again.findings.filter((f) => f.code === "film_sound_not_read")).toEqual([]);
    expect(again.steps.find((s) => s.kind === "render")?.outcome).toBe("ran");
    expect((await roomOf("scene-2")).length).toBeGreaterThan(0);
  });

  it("names the scenes no film has a sound for, and finishes the video", async () => {
    const heard = vi.spyOn(service, "filmLevels").mockResolvedValue({ levels: [], tones: [], beeps: [] });
    const { report } = await pass({ steady: true });
    const none = (r: typeof report) => r.findings.filter((f) => f.code === "no_film_sound").map((f) => [f.sceneId, f.severity]);
    expect(none(report)).toEqual([["scene-2", "info"], ["scene-3", "info"]]);
    expect(report.steps.find((s) => s.kind === "render")?.outcome).toBe("ran");
    expect(await roomOf()).toEqual([]);
    heard.mockClear();
    const again = (await pass()).report;
    expect(none(again)).toEqual(none(report));
    expect(again.committedChangeSets).toBe(0);
    expect(heard).not.toHaveBeenCalled();
  });

  it("plays no music that nobody named, says so, and leaves its silences to the creator's own", async () => {
    vi.spyOn(service, "filmLevels").mockImplementation(async (range) => heard(range, -50, 20));
    vi.spyOn(service, "musicPiece").mockResolvedValue({ mediaId: CLIP, durationUs: 60 * S, lufs: -14, name: "Mine.wav" });
    await pass({ steady: true });
    await pause();
    await edit([{ op: "setStoryStructure", structure: { ...(await doc()).storyboard!.structure!, music: { mediaId: CLIP, level: "quiet", scenes: null } } }]);
    const { report } = await pass();
    expect(report.findings.filter((f) => f.code === "no_film_sound").map((f) => f.sceneId)).toEqual(["scene-2", "scene-3"]);
    expect(await roomOf()).toEqual([]);
    const music = clipsOf(await doc(), "t-music") as AudioClip[];
    expect(music.length).toBeGreaterThan(0);
    // Nothing of the film is to be heard there, so the creator's music is not held down for it.
    for (const clip of music) expect(new Set(clip.gainDb.map((k) => k.value)).size).toBe(1);
  });

  it("plays no film that is far too loud for a room, and says so", async () => {
    levels(-20);
    const { report } = await pass({ steady: true });
    expect(report.findings.filter((f) => f.code === "no_film_sound").map((f) => [f.sceneId, f.severity, f.message.includes("steady stretch")])).toEqual([["scene-2", "info", true], ["scene-3", "info", true]]);
    expect(await roomOf()).toEqual([]);
  });

  it("names a scene whose only sound is nearly none, now and in every pass that keeps it", async () => {
    levels(-75);
    const { report } = await pass({ steady: true });
    const faint = (r: typeof report) => r.findings.filter((f) => f.code === "no_film_sound").map((f) => [f.sceneId, f.severity, f.message.includes("very faint")]);
    expect(faint(report)).toEqual([["scene-2", "info", true], ["scene-3", "info", true]]);
    expect((await roomOf("scene-2")).length).toBeGreaterThan(0);
    const again = (await pass()).report;
    expect(again.committedChangeSets).toBe(0);
    expect(faint(again)).toEqual(faint(report));
  });

  it("names a narrated scene that shows no film", async () => {
    levels(-50);
    // The film is no video any more once the scenes are planned, so they show the brand's background.
    vi.spyOn(service, "mediaKind").mockImplementation(async () => ((await doc()).storyboard ? null : "video"));
    const { report } = await pass({ steady: true });
    expect(report.findings.filter((f) => f.code === "no_film_sound").map((f) => [f.sceneId, f.severity, f.message.includes("shows no film")])).toEqual([["scene-2", "info", true], ["scene-3", "info", true]]);
  });

  it("does not play a song the library names, and says so when there is nothing else", async () => {
    levels(-50);
    const sung = (fromS: number): PassDeps["moments"] => ({ holds: async () => ({ watched: [{ ...SEEN, moments: SEEN.moments.map((m) => (m.endUs > 20 * S ? { ...m, startUs: fromS * S, endUs: 62 * S, seen: "A woman sings as the boat leaves" } : m)) }], index: INDEX, nameOf: () => "Signal" }) });
    await pass({ steady: true, moments: sung(20) });
    // What is left is the short stretch between two lines, repeated.
    const room = await roomOf("scene-2");
    expect(room.length).toBeGreaterThan(1);
    for (const clip of room) expect(clip.source.outUs).toBeLessThanOrEqual(20 * S);
    await edit(["scene-2", "scene-3"].map((sceneId) => ({ op: "editScene", sceneId, patch: { cut: { filmSound: "present" } } })));
    const { report } = await pass({ moments: sung(10) });
    expect(report.findings.filter((f) => f.code === "no_film_sound").map((f) => f.sceneId)).toEqual(["scene-2", "scene-3"]);
    expect(await roomOf()).toEqual([]);
  });

  it("lets a moment of film come in and go over half a second, only in a run started with it", async () => {
    levels(-50);
    await pass({ steady: true });
    await moment();
    await pass();
    const [beat] = clipsOf(await doc(), "t-footage", "beat-1") as VideoClip[];
    expect([beat.audio?.fadeInFrames, beat.audio?.fadeOutFrames]).toEqual([15, 15]);
    expect((await pass()).report.committedChangeSets).toBe(0);
  });

  it("tells a film without sound from one that cannot be read", async () => {
    const range = { mediaId: CLIP, inUs: 0, outUs: 2 * S };
    // The fixture's file is no film.
    expect(await service.filmLevels(range)).toBeNull();
    expect(await service.filmLevels({ ...range, mediaId: "0".repeat(64) })).toBeNull();
    const film = (await ws.media.get(CLIP))!;
    vi.spyOn(ws.media, "get").mockResolvedValue({ ...film, facts: { ...film.facts, audio: undefined } });
    expect(await service.filmLevels(range)).toEqual({ levels: [], tones: [], beeps: [] });
  });

  // Mixed from its plan with a real film as long as the fixture: a room's quiet noise throughout, a loud tone where its words are, and no sound at all for a while.
  it.skipIf(FFMPEG_MISSING !== null)("is heard in the finished mix, in every silence and in the preview the same", async () => {
    const file = path.join(ws.workdir, "room.mp4");
    const words = library.analysis(CLIP)!.transcript.words.filter((w) => w.kind === "word");
    const said = words.map((w) => `between(t,${w.startUs / S},${w.endUs / S})`).join("+");
    await runTool("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=s=160x90:r=24:d=64", "-f", "lavfi", "-i", "anoisesrc=d=64:a=0.02:c=pink:seed=7:r=48000", "-f", "lavfi", "-i", "sine=frequency=700:sample_rate=48000:duration=64",
      "-filter_complex", `[1:a]volume=0:enable='between(t,36,41)'[room];[2:a]volume='if(${said},3,0)':eval=frame[said];[room][said]amix=inputs=2:normalize=0,aformat=channel_layouts=stereo[a]`, "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", file], { timeoutMs: 60_000 });
    const { audio } = await probeFile(file);
    vi.spyOn(service, "filmLevels").mockImplementation((range, signal) => measureLevels(file, audio!, range, signal));
    await pass({ steady: true });
    await pause();
    await pass();
    const d = await doc();
    const compiled = await service.preview(d);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    const { plan } = compiled;

    // The preview plays each piece of it by itself, at the level the mix gives it, which no player has to boost.
    const rooms = plan.audio.filter((a) => a.trackId === "t-room");
    expect(rooms).toHaveLength((await roomOf()).length);
    for (const sound of rooms) {
      expect(previewElements(plan).find((e) => e.clipId === sound.clipId)).toMatchObject({ tag: "audio", file: "proxy.mp4", mediaId: CLIP, layer: null, sound });
      expect(boostsAboveUnity(sound.envelope)).toBe(false);
    }

    const files = new Map<string, { path: string; channels: number }>([[CLIP, { path: file, channels: 2 }]]);
    for (const { mediaId } of plan.audio) if (!files.has(mediaId)) files.set(mediaId, { path: (await service.mediaFile(mediaId))!, channels: 1 });
    const at = (name: string) => path.join(ws.workdir, name);
    const graphFor = async (name: string, run: { graph: string }) => (await writeFile(at(`${name}.graph`), run.graph), ["-/filter_complex", at(`${name}.graph`)]);
    const { file: mixed } = await masterAudio({ plan, profile: profileFor(d.format), files, at, graphFor, signal: new AbortController().signal });
    const levelsOf: number[] = [];
    for (let inUs = 0; inUs < (plan.durationFrames / 30) * S; inUs += 20 * S) levelsOf.push(...(await measureLevels(mixed, { codec: "pcm", channels: 2, sampleRate: 48_000 }, { inUs, outUs: inUs + 20 * S })).levels);
    // From the first narrated scene to where the video begins to fade, no moment without any sound, also where one scene follows another.
    const narrated = levelsOf.slice(Math.ceil((await roomOf("scene-2"))[0].start / 3), Math.floor(plan.durationFrames / 3) - 11);
    expect(Math.min(...narrated)).toBeGreaterThan(-68);
    // The silence of two seconds sounds like one room, from beginning to end.
    const [before, after] = clipsOf(d, "t-narration", "scene-2");
    const silence = levelsOf.slice(Math.ceil((before.start + before.duration) / 3) + 4, Math.floor(after.start / 3) - 1);
    // Past the third of a second the mix takes to let it up after the voice.
    expect(silence.length).toBeGreaterThan(9);
    expect(Math.max(...silence) - Math.min(...silence)).toBeLessThan(10);
  });
});
