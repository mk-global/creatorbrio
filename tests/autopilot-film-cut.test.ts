import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// The film a video plays with its own sound (#600), through the pass: where it is cut, how loud it is beside the narrator,
// what is heard of it beside its picture, and its captions, in a run marked `craft` and not in one without the mark. The
// library is the synthetic fixture, the models are the stand-in CLI, and what is heard in the film comes from the test.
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
import { VOICE_STEP_US, type FilmCue, type FilmHearing, type HeardFilm } from "@/lib/video/media/film-hearing";
import type { AudioClip, Clip, Production, SourceRange, VideoClip } from "@/types/production";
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
/** The same film with its credits over one stretch. */
const printing = (from: number, to: number): PassDeps["moments"] => ({ holds: async () => ({ watched: [{ ...SEEN, moments: SEEN.moments.map((m, i) => (i === 2 ? { ...m, printed: [{ startUs: from * S, endUs: to * S, words: "credits" }] } : m)) }], index: INDEX, nameOf: () => "Signal" }) });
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

const WORDS = library.analysis(CLIP)!.transcript.words;
/** Its subtitles: one for each sentence, a little longer than it. */
const CUES = library.analysis(CLIP)!.transcript.utterances.map((u): FilmCue => {
  const said = u.wordIds.map((id) => WORDS.find((w) => w.id === id)!);
  return { startUs: said[0].startUs, endUs: said.at(-1)!.endUs + 300_000, text: said.map((w) => w.text).join(" ") };
});
/** What is heard in the film: each sentence at -20 dB in a room of -60, and all else as the test says. */
function ears(heard: (range: SourceRange) => Partial<HeardFilm> = () => ({})): FilmHearing {
  return {
    cues: async (range) => CUES.filter((c) => c.startUs < range.outUs && c.endUs > range.inUs),
    voice: async (range) => Array.from({ length: Math.floor((range.outUs - range.inUs) / VOICE_STEP_US) }, (_, i) => {
      const at = range.inUs + i * VOICE_STEP_US;
      return WORDS.some((w) => w.startUs <= at && at < w.endUs) ? -20 : -60;
    }),
    heard: async (range) => ({ kind: "room", lufs: -30, ...heard(range) }),
  };
}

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
async function pass({ craft = true, hearing = ears(), moments = watchedAll }: { craft?: boolean; hearing?: FilmHearing | null; moments?: PassDeps["moments"] } = {}) {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(8, AT, 100_000);
    run.pipeline = "narrated";
    run.source = { collectionId: COLLECTION, choosesFootage: true, steadySound: true, ...(craft ? { craft: true as const } : {}) };
  }
  const real = new ModelRuntime(DEFAULT_ROUTES);
  const engine = new StandInNarrationEngine({ plan: "creator" });
  const deps: PassDeps = {
    service, ledger: l, library, moments, ...(hearing ? { hearing } : {}),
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
/** A moment of film that plays by itself, after one of the scenes. */
const moment = async (from = 40, to = 44, after = 1) => {
  const { scenes } = (await doc()).storyboard!;
  const second = scenes[1];
  const stamps = new Set(["id", "status", "approvals", "comments", "provenance", "realization", "advance"]);
  const plan = Object.fromEntries(Object.entries(structuredClone(second)).filter(([key]) => !stamps.has(key)));
  await edit([{ op: "addScene", afterSceneId: scenes[after].id, scene: { ...plan, id: "beat-1", scriptLineIds: [], cut: { moment: { mediaId: CLIP, inUs: from * S, outUs: to * S } } } }]);
};

const videoClip = async (id: string) => (await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === id) as VideoClip;
const beside = async () => clipsOf(await doc(), "t-beside") as AudioClip[];
const played = ({ source, duration }: VideoClip | AudioClip) => [source.inUs, source.inUs + Math.round((duration * S) / 30)];
/** How loud each of the finished video's sounds is at a time, by clip. */
async function gains(atUs: number) {
  const compiled = await service.preview(await doc());
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
  return new Map(compiled.plan.audio.map((a) => {
    const i = a.envelope.findIndex((p) => p.atUs >= atUs);
    const [p, q] = [a.envelope[i - 1] ?? a.envelope[i], a.envelope[i]];
    const inside = a.envelope[0].atUs <= atUs && i >= 0;
    return [a.clipId, inside ? (q.atUs === p.atUs ? q.gain : p.gain + ((q.gain - p.gain) * (atUs - p.atUs)) / (q.atUs - p.atUs)) : 0] as const;
  }));
}
/** The first word quoted begins at 16.4 s and the last one ends at 18.8 s. */
const SAID = [16.4 * S, WORDS.findLast((w) => w.startUs < 20 * S)!.endUs];

describe("film that plays with its own sound (#600)", { timeout: 120_000 }, () => {
  beforeEach(() => {
    vi.spyOn(service, "filmLevels").mockImplementation(async (range) => {
      const pieces = (tone: number) => Array.from({ length: Math.floor((range.outUs - range.inUs) / 500_000) - 2 }, () => tone);
      return { levels: Array.from({ length: Math.floor((range.outUs - range.inUs) / 100_000) }, () => -50), tones: pieces(6), beeps: pieces(8) };
    });
    vi.spyOn(service, "loudness").mockResolvedValue(-24);
  });

  it("keeps a quotation whole, at one level beside the narrator, and is kept as it was measured", async () => {
    await pass({ hearing: ears(() => ({ lufs: -18 })) });
    const film = await videoClip("scene-1-dialogue");
    const [from, to] = played(film);
    expect(from).toBeLessThanOrEqual(SAID[0]);
    expect(to).toBeGreaterThan(SAID[1]);
    expect(film.audio!.gainDb).toEqual([{ frame: 0, value: -6 }]);
    expect((film.audio!.fadeInFrames ?? 0) / 30).toBeLessThanOrEqual((SAID[0] - from) / S + 0.04);
    // Measured once: a film that is louder, or is not there, changes nothing afterwards.
    const { report } = await pass({ hearing: ears(() => ({ lufs: -10 })) });
    expect(report.committedChangeSets).toBe(0);
    expect((await pass({ hearing: null })).report.committedChangeSets).toBe(0);
  });

  it("goes on after its picture under the next scene, at the same level, and is not lowered at the cut", async () => {
    await pass({ hearing: ears(() => ({ lufs: -18 })) });
    const film = await videoClip("scene-1-dialogue");
    const [trail, ...others] = await beside();
    expect(others).toEqual([]);
    expect(trail).toMatchObject({ id: "scene-2-trail", start: film.start + film.duration, gainDb: [{ frame: 0, value: -6 }], fadeInFrames: 0, fadeOutFrames: trail.duration, source: { mediaId: CLIP, inUs: played(film)[1] } });
    expect(film.audio!.fadeOutFrames).toBe(0);
    const cut = ((film.start + film.duration) * S) / 30;
    const [before, after] = [(await gains(cut - 1_000)).get(film.id)!, (await gains(cut + 1_000)).get(trail.id)!];
    expect(Math.abs(20 * Math.log10(after / before))).toBeLessThan(1);
    // The narrator is what lowers it.
    const narrator = clipsOf(await doc(), "t-narration", "scene-2")[0];
    expect((await gains(((narrator.start + 6) * S) / 30)).get(trail.id)!).toBeLessThan(before * 0.3);
  });

  it("turns the narrator down to a quotation quieter than it, and turns no film up", async () => {
    await pass({ hearing: ears(() => ({ lufs: -27 })) });
    expect((await videoClip("scene-1-dialogue")).audio!.gainDb).toEqual([]);
    const voices = clipsOf(await doc(), "t-narration") as AudioClip[];
    expect(voices.length).toBeGreaterThan(1);
    for (const voice of voices) expect(voice.gainDb).toEqual([{ frame: 0, value: -3, ease: "hold" }]);
  });

  it("is set beside the voice that speaks now, never beside one the video had before", async () => {
    await pass({ hearing: ears(() => ({ lufs: -27 })) });
    await edit([{ op: "setVoice", voice: { ...(await doc()).voice!, voiceId: "voice-2" } }]);
    vi.spyOn(service, "loudness").mockResolvedValue(-30);
    await pass({ hearing: ears(() => ({ lufs: -27 })) });
    for (const voice of clipsOf(await doc(), "t-narration") as AudioClip[]) expect(voice.gainDb).toEqual([]);
  });

  it("shows the first word of what it quotes where the cut lies inside that word's time", async () => {
    // Somebody else is heard until 16.42 s and the quotation from 16.5 s, though the transcript has its first word from 16.4 s.
    const late: FilmHearing = {
      ...ears(),
      cues: async (range) => [{ startUs: 15 * S, endUs: 16.42 * S, text: "Leave it." }, ...(await ears().cues(range))!.map((c) => (c.startUs === SAID[0] ? { ...c, startUs: 16.5 * S } : c))].sort((a, b) => a.startUs - b.startUs),
      voice: async (range) => Array.from({ length: Math.floor((range.outUs - range.inUs) / VOICE_STEP_US) }, (_, i) => {
        const at = range.inUs + i * VOICE_STEP_US;
        return at > 16.42 * S && at < 16.5 * S ? -60 : -20;
      }),
    };
    await pass({ hearing: late });
    expect((await videoClip("scene-1-dialogue")).source.inUs).toBeGreaterThan(SAID[0]);
    const [caption] = clipsOf(await doc(), "t-captions", "scene-1");
    const { cues } = (caption.kind === "graphics" && caption.capability.params) as unknown as { cues: Array<{ text: string }> };
    expect(cues.map((c) => c.text).join(" ")).toMatch(/^If we open it/);
  });

  it("has its captions raised only where the film prints words of its own (#602)", async () => {
    const at = async () => (clipsOf(await doc(), "t-captions").map((c) => c.kind === "graphics" && [c.sceneId, (c.capability.params as { position?: string }).position]));
    await pass({ moments: printing(16, 18) });
    const positions = new Map(await at() as Array<[string, string]>);
    expect(positions.get("scene-1")).toBe("raised");
    expect([...positions.values()].filter((p) => p === "raised")).toHaveLength(1);
    // Words printed elsewhere in the film move nothing.
    await pass({ moments: printing(40, 42) });
    expect(new Map(await at() as Array<[string, string]>).get("scene-1")).toBe("lower");
  });

  it("goes straight on from a quotation to the moment after it, without a gap or a fade", async () => {
    await pass();
    const end = played(await videoClip("scene-1-dialogue"))[1];
    await moment(end / S + 0.3, end / S + 3.3, 0);
    // The person's own moment is where the plan says; what is played begins where the quotation ends.
    await pass();
    const [said, shown] = [await videoClip("scene-1-dialogue"), await videoClip("beat-1-moment")];
    expect([shown.start, shown.source.inUs]).toEqual([said.start + said.duration, played(said)[1]]);
    expect([said.audio!.fadeOutFrames, shown.audio!.fadeInFrames]).toEqual([0, 0]);
  });

  it("begins before the blow a moment shows", async () => {
    await pass({ hearing: ears(() => ({ lufs: -20 })) });
    await moment();
    await pass({ hearing: ears((range) => (range.inUs < 40 * S && range.outUs > 41 * S ? { kind: "effects", onsets: [39.7 * S], lufs: -16 } : { lufs: -20 })) });
    const shown = await videoClip("beat-1-moment");
    expect(shown.source.inUs).toBe(39.4 * S);
    // Two dB under a narrator at -24.
    expect(shown.audio!.gainDb).toEqual([{ frame: 0, value: -10 }]);
    expect((await beside()).map((c) => c.id).sort()).toEqual(["scene-2-lead", "scene-2-trail", "scene-3-trail"]);
    expect([shown.audio!.fadeInFrames, shown.audio!.fadeOutFrames]).toEqual([0, 0]);
    const lead = (await beside()).find((c) => c.id === "scene-2-lead")!;
    expect([lead.start + lead.duration, lead.source.outUs, lead.fadeInFrames]).toEqual([shown.start, shown.source.inUs, lead.duration]);
  });

  it("leaves nothing of a moment beside it once it is taken away", async () => {
    await pass();
    await moment();
    await pass();
    expect((await beside()).map((c) => c.id).sort()).toEqual(["scene-2-lead", "scene-2-trail", "scene-3-trail"]);
    const its = (await doc()).timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === "beat-1"));
    await edit([...its.map((c) => ({ op: "removeClip", clipId: c.id, ripple: false })), { op: "removeScene", sceneId: "beat-1" }]);
    await pass();
    expect((await beside()).map((c) => c.id)).toEqual(["scene-2-trail"]);
    expect((await pass()).report.committedChangeSets).toBe(0);
  });

  it("shows a moment that holds only a song with the sound of its place", async () => {
    await pass();
    await moment();
    await pass({ hearing: ears((range) => (range.inUs >= 38 * S ? { kind: "music", lufs: -14 } : {})) });
    const shown = await videoClip("beat-1-moment");
    expect(shown.audio!.gainDb).toEqual([{ frame: 0, value: -96 }]);
    const room = clipsOf(await doc(), "t-room", "beat-1") as AudioClip[];
    expect([room[0].start, room.at(-1)!.start + room.at(-1)!.duration]).toEqual([shown.start, shown.start + shown.duration]);
    // A silent picture is no voice: the room under it is as loud as it was laid.
    const middle = ((shown.start + shown.duration / 2) * S) / 30;
    const at = room.find((c) => c.start <= shown.start + shown.duration / 2 && shown.start + shown.duration / 2 < c.start + c.duration)!;
    expect(20 * Math.log10((await gains(middle)).get(at.id)!)).toBeCloseTo(at.gainDb[0].value, 0);
    expect((await beside()).some((c) => c.sceneId === "scene-3")).toBe(false);
    expect((await pass()).report.committedChangeSets).toBe(0);
  });

  it("is cut by the transcript, and says so, when nothing can be heard here", async () => {
    const { report } = await pass({ hearing: null });
    expect(report.findings.filter((f) => f.code === "film_not_heard")).toMatchObject([{ severity: "info" }]);
    const [from, to] = played(await videoClip("scene-1-dialogue"));
    expect(from).toBeLessThanOrEqual(SAID[0]);
    expect(to).toBeGreaterThanOrEqual(SAID[1]);
    expect(await beside()).toEqual([]);
    // Heard later, it is cut by what is heard.
    await pass({ hearing: ears(() => ({ lufs: -18 })) });
    expect((await videoClip("scene-1-dialogue")).audio!.gainDb).toEqual([{ frame: 0, value: -6 }]);
  });

  it("changes nothing of a run without the mark", async () => {
    const listened = vi.fn(async () => null);
    await pass({ craft: false, hearing: { heard: listened, cues: listened, voice: listened } });
    expect(listened).not.toHaveBeenCalled();
    const film = await videoClip("scene-1-dialogue");
    expect(film.audio).toEqual({ gainDb: [], fadeInFrames: 5, fadeOutFrames: 5 });
    expect(await beside()).toEqual([]);
  });
});
