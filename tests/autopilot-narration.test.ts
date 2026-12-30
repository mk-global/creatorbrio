import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

// Narration in automatic production (#348, under #274), with the stand-in CLI
// and the stand-in engine: no network. ffprobe is stood in for on the PNG
// stills and WAV takes where FFmpeg is missing (CI, #142).
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probeGenerated } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probeGenerated(file, actual.UnsupportedMedia) };
});

import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { Ledger, remainingNarrationCharacters } from "@/lib/video/autopilot/ledger";
import { framesFor, ownedClips, sceneMs } from "@/lib/video/autopilot/materialize";
import { fingerprint } from "@/lib/video/autopilot/fingerprint";
import { earlierNarrateInputs, expectedCharacters, JOIN_TAIL_MS, joinTailMs, narrationText, NARRATION_TAIL_MS, sectionDirection, voiceToFix } from "@/lib/video/autopilot/narration";
import { comparableWords, MAX_WORD_DIFFERENCE, wordDifference, whisperTranscriber, type Transcriber } from "@/lib/video/autopilot/narration-check";
import { DEFAULT_NARRATION_MODELS, engineFor, narrationInstallation, voiceSnapshot } from "@/lib/video/narration/config";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { readTranscript } from "@/lib/video/narration/transcripts";
import { NarrationError, type NarrationRequest, type NarrationTake } from "@/lib/video/narration/types";
import { writeWav } from "@/lib/video/narration/wav";
import type { WordTranscriber } from "@/lib/video/narration/whisper";
import { narratableClaimIds } from "@/lib/video/production/claims";
import { takeSaysOnly, wordCues } from "@/lib/video/production/narration";
import { newAutopilotProduction, STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { CAPTION_LIMITS } from "@/lib/video/capabilities/captions";
import { planReorder, planSplit } from "@/lib/video/studio/edits";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { RenderEvidence } from "@/lib/video/autopilot/checks";
import type { Finding, ReconcileReport, RunRecord } from "@/lib/video/autopilot/types";
import type { AudioClip, Claim, Clip, GraphicsClip, Production, Scene, VoiceSettings } from "@/types/production";
import type { BrandNarration } from "@/types/brand";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { chromiumPath } from "./helpers/native-pdf";
import { AT, BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

const NARRATION: BrandNarration = { engine: "elevenlabs", voiceId: "voice-1" };

let ws: AutopilotWorkspace;
let service: ProductionService;
let engine: StandInNarrationEngine;
let heard: Transcriber;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
  engine = new StandInNarrationEngine({ plan: "creator" });
  // Hears exactly the words the take's transcript names: the media id is the folder of its stored original.
  heard = {
    ready: async () => ({ ok: true, identity: "stand-in-transcriber" }),
    transcribe: async (file) => (await readTranscript(ws.store.root, ID, path.basename(path.dirname(file))))!.words.map((w) => w.text).join(" "),
  };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");

const retrieve = async (urls: string[]): Promise<SourceOutcome[]> => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false }));

async function pass(options: { cap?: number | null; narration?: Partial<NonNullable<PassDeps["narration"]>> | null; brand?: BrandNarration | null; log?: PassDeps["log"]; signal?: AbortSignal; watches?: true; realRenderCheck?: boolean; checkRender?: PassDeps["checkRender"] } = {}) {
  const l = ledger();
  let run: RunRecord | null = await l.readRun();
  if (!run) {
    run = l.newRun(5, AT, options.cap === null ? 0 : (options.cap ?? 100_000));
    run.pipeline = "narrated";
    if (options.watches) run.watches = true;
  }
  const narration = options.narration === null ? undefined : { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: heard, ...(options.narration ?? {}) };
  const deps: PassDeps = {
    service,
    ledger: l,
    runtime: new ModelRuntime(DEFAULT_ROUTES),
    brand: { ...BRAND, ...(options.brand === null ? {} : { narration: options.brand ?? NARRATION }) },
    signal: options.signal ?? new AbortController().signal,
    now: () => new Date().toISOString(),
    log: options.log ?? (() => undefined),
    pollMs: 10,
    checkRender: options.checkRender ?? (options.realRenderCheck ? undefined : async () => []),
    search: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: [NARRATED_PAGE.url] }) }],
    retrieve,
    narration,
  };
  return new Pass(deps, run, ID, "test").execute();
}

async function current() {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state;
}
const doc = async (): Promise<Production> => (await current()).history.current;

/**
 * A target the stand-in voice's narration of the fixture's script meets (it runs about 26 seconds), set before the first
 * pass, so a test about narrating again is not held by the warning a script expected to miss its length gets (#402).
 */
async function targetTheNarrationMeets() {
  await personChange([{ op: "updateBrief", patch: { targetDurationMs: { min: 20_000, max: 600_000 } } }]);
}

async function personChange(ops: unknown[]) {
  const d = await doc();
  const result = await ws.store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: d.revision, at: AT, by: "user", summary: "Edit", ops } as never);
  expect(result.status).toBe("applied");
}

/** The person presses Continue after a history command. */
async function pressContinue() {
  const continuedAt = (await current()).generation;
  await ledger().updateRun((r) => ({ ...r!, state: "running", continuedAtGeneration: continuedAt, historyHold: null }));
}

const roles = async () => (await readFile(path.join(ws.fakeDir, "roles"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const steps = (report: ReconcileReport, kind: string) => report.steps.filter((s) => s.kind === kind);
const ran = (report: ReconcileReport, kind: string) => steps(report, kind).filter((s) => s.outcome === "ran").map((s) => s.unit);
const lines = (d: Production) => d.script!.sections.flatMap((s) => s.lines);
const claimByText = (d: Production, prefix: string) => d.research!.claims.find((c) => c.text.startsWith(prefix))!;
const sent = (claim: Claim, change: Partial<Claim>): Claim => {
  const out = { ...claim, ...change };
  delete out.verification;
  return out;
};
const track = (d: Production, id: string) => d.timeline.tracks.find((t) => t.id === id);
const voiceClip = (d: Production, scene: Scene) => (track(d, STUDIO_TRACKS.narration)?.clips as AudioClip[] | undefined)?.find((c) => c.sceneId === scene.id);
const captionClip = (d: Production, scene: Scene) => (track(d, STUDIO_TRACKS.captions)!.clips as GraphicsClip[]).find((c) => c.sceneId === scene.id);
const cuesOf = (clip: GraphicsClip | undefined) => (clip?.capability.params as { cues: Array<{ start: number; end: number; text: string }> } | undefined)?.cues ?? [];
const said = (d: Production, s: Scene) => narrationText(d, s, narratableClaimIds(d));
const speakingScenes = (d: Production) => d.storyboard!.scenes.filter((s) => said(d, s) !== "");
const transcriptOf = async (mediaId: string) => (await readTranscript(ws.store.root, ID, mediaId))!;
/** The characters the stand-in charges for every scene's take: the text sent, respellings applied. */
const charactersFor = (d: Production, scenes: Scene[]) => scenes.reduce((sum, s) => sum + expectedCharacters(said(d, s), sectionDirection(d.voice!, d, s, narratableClaimIds(d)), "elevenlabs", DEFAULT_NARRATION_MODELS.elevenlabs), 0);
/** The compiled captions of a scene's clip, as preview, render and export show them. */
const compiledCaptions = async (d: Production, scene: Scene) => {
  const compiled = await service.preview(d);
  if (!compiled.ok) throw new Error(compiled.issues.map((i) => i.code).join(", "));
  const clip = captionClip(d, scene);
  return { plan: compiled.plan, text: compiled.plan.captions.filter((c) => c.clipId === clip?.id).map((c) => c.text).join(" ") };
};

/** A voice equal to the production's own with the given changes, as a person would set it. */
function voiceWith(d: Production, change: { voiceId?: string; pronunciations?: Record<string, string> }): VoiceSettings {
  const base = d.voice!;
  return { ...base, ...(change.voiceId ? { voiceId: change.voiceId } : {}), defaultDirection: { ...base.defaultDirection, ...(change.pronunciations ? { pronunciations: change.pronunciations } : {}) } };
}

// ---------------------------------------------------------------------------

describe("what a take says and how it is captioned", () => {
  it("captions every word exactly as said, each phrase from when its first word is said, never crossing a sentence", () => {
    const words = "Most of us blame a bad night on the night itself. But the hours before bed set the stage, and light is the loudest signal of all.".split(" ").map((text, i) => ({ text, frame: 100 + i * 9 }));
    const cues = wordCues(words, 100, 1000)!;
    expect(cues.map((c) => c.text).join(" ")).toBe(words.map((w) => w.text).join(" "));
    expect(cues[0].start).toBe(0);
    expect(cues.at(-1)!.end).toBe(900);
    expect(cues.some((c) => c.text.includes("itself. But"))).toBe(false);
    for (let i = 1; i < cues.length; i++) {
      expect(words.some((w) => cues[i].text.startsWith(w.text) && w.frame - 100 === cues[i].start), cues[i].text).toBe(true);
      expect(cues[i].start).toBe(cues[i - 1].end);
      expect([...cues[i].text].length).toBeLessThanOrEqual(CAPTION_LIMITS.text);
    }
    // Words said outside the window are not in it.
    expect(wordCues(words, 100, 109)!.map((c) => c.text)).toEqual(["Most"]);
  });

  it("refuses to caption rather than cut a word the captions cannot show", () => {
    expect(wordCues([{ text: "x".repeat(CAPTION_LIMITS.text + 1), frame: 0 }], 0, 90)).toBeNull();
    expect(wordCues([], 0, 90)).toEqual([]);
  });

  it("hears a take only while it says nothing but whole lines that may be narrated, in order", () => {
    const take = "Most of us blame a bad night. But light matters.".split(" ").map((text, i) => ({ text, startUs: i * 1000, endUs: i * 1000 + 500 }));
    expect(takeSaysOnly(take, ["Most of us blame a bad night.", "But light matters."])).toBe(true);
    // A line released or added since is passed over; one held, deleted or rewritten makes the take silent.
    expect(takeSaysOnly(take, ["Most of us blame a bad night.", "A new line.", "But light matters."])).toBe(true);
    expect(takeSaysOnly(take, ["But light matters."])).toBe(false);
    expect(takeSaysOnly(take, ["Most of us blame a bad night.", "But light matters a lot."])).toBe(false);
    expect(takeSaysOnly([], ["Anything."])).toBe(false);
  });

  it("compares what is heard with what is written by words, ignoring case, punctuation and hyphens", () => {
    expect(comparableWords("Twenty-one people's NIGHTS.")).toEqual(["twenty", "one", "peoples", "nights"]);
    expect(wordDifference("The night itself.", "the night itself")).toBe(0);
    expect(wordDifference("The night itself.", "the day itself")).toBeCloseTo(1 / 3);
    expect(wordDifference("One two three four five.", "")).toBe(1);
  });

  it("says why whisper.cpp cannot check narration here, and never that it passed", async () => {
    expect(await whisperTranscriber({}).ready()).toMatchObject({ ok: false });
    expect(await whisperTranscriber({ CREATORBRIO_WHISPER_MODEL: "relative/model.bin" }).ready()).toMatchObject({ ok: false });
    expect(await whisperTranscriber({ CREATORBRIO_WHISPER_MODEL: path.join(ws.workdir, "no-such-model.bin") }).ready()).toMatchObject({ ok: false });
  });
});

describe("a narrated run", () => {
  it("narrates every scene once, fixes the voice first, places each take, captions its words exactly and renders", { timeout: 60_000 }, async () => {
    await ws.create("Explain why morning light helps you sleep");
    expect((await doc()).voice).toBeNull();
    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    const d = await doc();
    // The brand's voice was fixed into the production before its first take, its engine and model named.
    expect(d.voice).toEqual({ ...voiceSnapshot(NARRATION)!, engine: "elevenlabs", model: DEFAULT_NARRATION_MODELS.elevenlabs });
    const scenes = speakingScenes(d);
    expect(scenes.length).toBeGreaterThan(1);
    // Once per scene, in NFC, with the neighbouring text for continuity and the model the voice names.
    expect(engine.requests.map((r) => r.text)).toEqual(scenes.map((s) => said(d, s)));
    expect(engine.requests.every((r) => r.model === DEFAULT_NARRATION_MODELS.elevenlabs && r.usage === d.usageIntent)).toBe(true);
    expect(engine.requests[0].previousText).toBeNull();
    expect(engine.requests[1].previousText).toBe(said(d, scenes[0]));
    expect(ran(report, "narrate")).toEqual(scenes.map((s) => s.id));
    // Only script lines are spoken, never a hook option that is not one ("Your evenings decide your mornings.").
    const unspoken = d.script!.hookOptions.filter((h) => !lines(d).some((l) => l.text === h.text));
    expect(unspoken.length).toBeGreaterThan(0);
    for (const hook of unspoken) expect(engine.requests.some((r) => r.text.includes(hook.text)), hook.text).toBe(false);

    expect(track(d, STUDIO_TRACKS.narration)).toMatchObject({ kind: "audio", role: "voice" });
    for (const scene of scenes) {
      const clip = voiceClip(d, scene)!;
      expect(clip, scene.id).toBeDefined();
      expect(d.media.find((m) => m.mediaId === clip.source.mediaId)!.role).toBe("narration");
      const durationUs = (await ws.media.get(clip.source.mediaId))!.facts.durationUs!;
      expect(clip.source).toMatchObject({ inUs: 0, outUs: durationUs });
      // The scene's clips are as long as its take and a short silence; its plan is left as the script made it.
      const frames = framesFor(d, sceneMs(scene, { mediaId: clip.source.mediaId, durationUs, words: [] }));
      const owned = ownedClips(d, scene.id).map((o) => o.clip as Clip);
      expect(Math.max(...owned.map((c) => c.start + c.duration)) - Math.min(...owned.map((c) => c.start))).toBe(frames);
      // What the take says, what the captions store and what the compiler shows are the scene's words, exactly.
      expect((await transcriptOf(clip.source.mediaId)).words.map((w) => w.text).join(" ")).toBe(said(d, scene));
      expect(cuesOf(captionClip(d, scene)).map((c) => c.text).join(" ")).toBe(said(d, scene));
      expect((await compiledCaptions(d, scene)).text).toBe(said(d, scene));
    }
    const { plan } = await compiledCaptions(d, scenes[0]);
    expect(plan.audio.filter((a) => a.trackId === STUDIO_TRACKS.narration)).toHaveLength(scenes.length);
    // The characters the engine reported are the run's narration spend.
    expect(run.budget.narrationCharacters).toBe(charactersFor(d, scenes));
    // Each take was checked against its words, and the video rendered and reached review.
    expect(steps(report, "check-narration").map((s) => s.outcome)).toEqual(scenes.map(() => "ran"));
    expect(report.findings.filter((f) => f.severity === "material")).toEqual([]);
    expect(ws.pipeline.calls).toHaveLength(1);
    expect(d.stage).toBe("review");
    // The take is generated media whose rights stay unknown until a policy decides (#275).
    expect((await ws.media.get(voiceClip(d, scenes[0])!.source.mediaId))!.provenance).toMatchObject({ origin: { kind: "generated", generator: "creatorbrio.narration" }, rights: { status: "unknown" } });
    // The neighbours are recorded with the take, not fingerprinted.
    const record = (await ledger().listSteps()).find((r) => r.kind === "narrate" && r.unit === scenes[1].id)!;
    expect(Object.keys(record.inputs).sort()).toEqual(["direction", "engine", "engineVersion", "generator", "model", "text", "voiceId"]);
    expect(record.proposal).toMatchObject({ context: { previous: expect.any(String), next: expect.any(String) } });

    // Settled: the next pass buys nothing, checks nothing again and commits nothing.
    const revision = d.revision;
    const again = await pass();
    expect(engine.requests).toHaveLength(scenes.length);
    expect(steps(again.report, "narrate").map((s) => s.outcome)).toEqual(scenes.map(() => "reused"));
    expect(steps(again.report, "check-narration").map((s) => s.outcome)).toEqual(scenes.map(() => "reused"));
    expect(again.report.committedChangeSets).toBe(0);
    expect((await doc()).revision).toBe(revision);
    expect(again.run.budget.narrationCharacters).toBe(run.budget.narrationCharacters);

    // A later change to the brand's voice never reaches a production already narrated.
    const later = await pass({ brand: { engine: "elevenlabs", voiceId: "voice-9", model: "eleven_v3" } });
    expect(engine.requests).toHaveLength(scenes.length);
    expect(later.report.committedChangeSets).toBe(0);
  });

  it("plays one scene's narration quieter where its plan says so, buys nothing for it, and exports it at that level (#556)", { timeout: 60_000 }, async () => {
    await ws.create();
    await targetTheNarrationMeets();
    await pass();
    const before = await doc();
    const [scene, ...others] = speakingScenes(before);
    const bought = engine.requests.length;
    await personChange([{ op: "editScene", sceneId: scene.id, patch: { cut: { ...scene.cut, voiceDb: -5 } } }]);

    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    expect(engine.requests.length).toBe(bought);
    expect(ran(report, "realize")).toEqual([scene.id]);
    const after = await doc();
    expect(voiceClip(after, scene)!).toMatchObject({ source: voiceClip(before, scene)!.source, gainDb: [{ frame: 0, value: -5 }] });
    for (const s of others) expect(voiceClip(after, s)).toEqual(voiceClip(before, s));
    // What the preview draws and the export mixes is one plan, and it holds the level.
    const { plan } = await compiledCaptions(after, scene);
    const level = (s: Scene) => Math.max(...plan.audio.find((a) => a.clipId === voiceClip(after, s)!.id)!.envelope.map((p) => p.gain));
    expect(level(scene)).toBeCloseTo(10 ** (-5 / 20), 3);
    for (const s of others) expect(level(s)).toBeCloseTo(1, 3);
  });

  it("lays the creator's music under the narrator at a level set from both, and keeps it fitting as the video changes (#559)", { timeout: 90_000 }, async () => {
    await ws.create();
    await targetTheNarrationMeets();
    await pass();
    const file = path.join(await mkdtemp(path.join(tmpdir(), "music-")), "Slow morning.wav");
    // A loud piece of 16 seconds, shorter than the video, so that it has to begin again.
    await writeFile(file, writeWav(Int16Array.from({ length: 16 * 16_000 }, (_, i) => Math.round(Math.sin(i / 9) * 16_000)), 16_000));
    const { record: media } = await ws.media.importPath(file);
    const bought = engine.requests.length;
    const structure = (await doc()).storyboard!.structure!;
    await personChange([{ op: "setStoryStructure", structure: { ...structure, music: { mediaId: media.mediaId, level: "quiet", scenes: null } } }]);
    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    expect(engine.requests.length).toBe(bought);
    expect(ran(report, "realize")).toEqual([]);

    const musicOf = (d: Production) => d.timeline.tracks.find((t) => t.id === "t-music")!.clips as AudioClip[];
    const endOf = (d: Production) => Math.max(...d.timeline.tracks.filter((t) => t.id !== "t-music").flatMap((t) => (t.clips as Clip[]).map((c) => c.start + c.duration)));
    const laid = await doc();
    const clips = musicOf(laid);
    expect(clips.length).toBeGreaterThan(1);
    expect(clips[0].start).toBe(0);
    for (const [i, c] of clips.entries()) if (i > 0) expect(c.start).toBe(clips[i - 1].start + clips[i - 1].duration);
    expect(clips.at(-1)!.start + clips.at(-1)!.duration).toBe(endOf(laid));
    expect(clips.at(-1)!.fadeOutFrames).toBeGreaterThan(0);
    // Far louder than a voice as it was recorded, so it is brought well under it, and lower still while the voice is heard.
    expect(clips[0].gainDb[0].value).toBeLessThan(-6);
    const { plan } = await compiledCaptions(laid, speakingScenes(laid)[0]);
    expect(plan.audio.filter((a) => a.role === "music").map((a) => a.clipId)).toEqual(clips.map((c) => c.id));

    // Again without a change: nothing moves.
    await pass();
    expect(musicOf(await doc())).toEqual(clips);

    // A sound of the person's that is not music is nothing to it, and a song of theirs moves with the scene it starts in.
    const second = speakingScenes(laid)[1];
    const from = voiceClip(laid, second)!.start;
    await personChange([{ op: "addTrack", track: { id: "t-sounds", kind: "audio", role: "sfx", muted: false, clips: [] }, index: laid.timeline.tracks.length }, { op: "insertClip", trackId: "t-sounds", clip: { kind: "audio", id: "slam", start: from, duration: 30, source: { mediaId: media.mediaId, inUs: 0, outUs: 1_000_000 }, gainDb: [] } }]);

    // A longer silence makes the video longer, and the music still ends with it.
    const [scene] = speakingScenes(laid);
    await personChange([{ op: "editScene", sceneId: scene.id, patch: { cut: { ...scene.cut, pauses: [{ lineId: scene.scriptLineIds.at(-1)!, ms: 4_000 }] } } }]);
    await pass();
    const longer = await doc();
    expect(endOf(longer)).toBeGreaterThan(endOf(laid));
    const refitted = musicOf(longer);
    expect(longer.timeline.tracks.find((t) => t.id === "t-sounds")!.clips[0].start).toBe(voiceClip(longer, second)!.start);
    expect(refitted.at(-1)!.start + refitted.at(-1)!.duration).toBe(endOf(longer));

    // One the person changed themselves is theirs from then on.
    await personChange([{ op: "setClipFades", clipId: refitted[0].id, fadeInFrames: 45, fadeOutFrames: 0 }]);
    const touched = musicOf(await doc());
    await personChange([{ op: "editScene", sceneId: scene.id, patch: { cut: { ...scene.cut, pauses: [] } } }]);
    const { report: after, run: last } = await pass();
    expect(last.state).toBe("idle");
    const kept = await doc();
    expect(musicOf(kept)[0]).toEqual(touched[0]);
    // What automatic production laid beside it is not heard after the shorter video.
    expect(musicOf(kept).at(-1)!.start + musicOf(kept).at(-1)!.duration).toBe(endOf(kept));
    expect(after.findings.map((f) => f.code)).toContain("music_by_hand");
  });

  it("gives a new video its brand's music, and says so when the file is gone (#559)", { timeout: 90_000 }, async () => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), "music-")), "Theme.wav");
    await writeFile(file, writeWav(Int16Array.from({ length: 20 * 16_000 }, (_, i) => Math.round(Math.sin(i / 9) * 16_000)), 16_000));
    const { record: media } = await ws.media.importPath(file);
    const playbook = { music: { mediaId: media.mediaId, name: "Theme.wav", level: "present" as const } };
    expect((await ws.store.create(newAutopilotProduction({ id: ID, name: "Sleep", at: AT, format: "youtube", instruction: "Explain three habits for better sleep", playbook }))).status).toBe("applied");
    await targetTheNarrationMeets();
    await pass();
    const made = await doc();
    expect(made.storyboard!.structure!.music).toEqual({ mediaId: media.mediaId, level: "present", scenes: null });
    expect((made.timeline.tracks.find((t) => t.id === "t-music")!.clips as AudioClip[]).every((c) => c.source.mediaId === media.mediaId && c.provenance.by === "system")).toBe(true);

    // Music asked for only where nobody narrates plays nowhere, and the report says so.
    await personChange([{ op: "setStoryStructure", structure: { ...made.storyboard!.structure!, music: { mediaId: media.mediaId, level: "present", scenes: [] } } }]);
    expect((await pass()).report.findings.map((f) => f.code)).toContain("music_nowhere");

    // A sound CreatorBrio made has no right on record, so it is never laid, whatever a plan says.
    const take = voiceClip(made, speakingScenes(made)[0])!.source.mediaId;
    await personChange([{ op: "setStoryStructure", structure: { ...made.storyboard!.structure!, music: { mediaId: take, level: "quiet", scenes: null } } }]);
    expect((await pass()).report.findings.map((f) => f.code)).toContain("music_missing");
    expect((await doc()).timeline.tracks.find((t) => t.id === "t-music")!.clips).toEqual([]);

    const gone = { ...made.storyboard!.structure!, music: { mediaId: "f".repeat(64), level: "quiet" as const, scenes: null } };
    await personChange([{ op: "setStoryStructure", structure: gone }]);
    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    expect(report.findings.map((f) => f.code)).toContain("music_missing");
    expect((await doc()).timeline.tracks.find((t) => t.id === "t-music")!.clips).toEqual([]);
  });

  it("keeps the music at its level when a pass stops before it narrates (#559)", { timeout: 90_000 }, async () => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), "music-")), "Theme.wav");
    await writeFile(file, writeWav(Int16Array.from({ length: 40 * 16_000 }, (_, i) => Math.round(Math.sin(i / 9) * 16_000)), 16_000));
    const { record: media } = await ws.media.importPath(file);
    await ws.create();
    await targetTheNarrationMeets();
    await pass();
    const structure = (await doc()).storyboard!.structure!;
    await personChange([{ op: "setStoryStructure", structure: { ...structure, music: { mediaId: media.mediaId, level: "quiet", scenes: null } } }]);
    await pass();
    const d = await doc();
    const gains = (p: Production) => (p.timeline.tracks.find((t) => t.id === "t-music")!.clips as AudioClip[]).map((c) => c.gainDb[0].value);
    const before = gains(d);
    expect(before.length).toBeGreaterThan(0);
    await writeFile(path.join(ws.fakeDir, "output-reviser.json"), JSON.stringify({ nothing: "usable" }));
    await personChange([{ op: "upsertClaim", claim: sent(claimByText(d, "People who saw"), { text: "In one study of 40 adults, people who saw morning light soon after waking fell asleep earlier that night." }) }]);
    expect((await pass()).run.state).toBe("failed");
    expect(gains(await doc())).toEqual(before);
  });

  it("re-narrates and re-times only the scene whose line a claim correction rewrote", { timeout: 60_000 }, async () => {
    await ws.create();
    await targetTheNarrationMeets();
    await pass();
    const d = await doc();
    const scenes = speakingScenes(d);
    const cited = lines(d).find((l) => l.claimIds.length > 0)!;
    const scene = scenes.find((s) => s.scriptLineIds.includes(cited.id))!;
    const takes = new Map(scenes.map((s) => [s.id, voiceClip(d, s)!.source.mediaId]));
    const bought = engine.requests.length;
    await personChange([{ op: "upsertClaim", claim: sent(claimByText(d, "People who saw"), { text: "In one study of 40 adults, people who saw morning light soon after waking fell asleep earlier that night." }) }]);

    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    expect(engine.requests.length - bought).toBe(1);
    expect(ran(report, "narrate")).toEqual([scene.id]);
    expect(ran(report, "check-narration")).toEqual([scene.id]);
    expect(ran(report, "realize")).toEqual([scene.id]);
    expect(steps(report, "narrate").filter((s) => s.outcome === "reused")).toHaveLength(scenes.length - 1);
    const after = await doc();
    for (const s of scenes) {
      if (s.id === scene.id) expect(voiceClip(after, s)!.source.mediaId).not.toBe(takes.get(s.id));
      else expect(voiceClip(after, s)!.source.mediaId).toBe(takes.get(s.id));
    }
    expect((await compiledCaptions(after, scene)).text).toBe(said(after, scene));
  });

  it("re-narrates only the scenes that say a word whose pronunciation changed, with no research, verification or script", { timeout: 60_000 }, async () => {
    await ws.create();
    await targetTheNarrationMeets();
    await pass();
    const d = await doc();
    const scenes = speakingScenes(d);
    // A word said in exactly one scene.
    const cores = (s: Scene) => new Set(said(d, s).split(/\s+/).map((w) => w.replace(/^\p{P}+|\p{P}+$/gu, "").toLowerCase()));
    const target = scenes.find((s) => [...cores(s)].some((w) => w.length > 4 && scenes.every((o) => o === s || !cores(o).has(w))))!;
    const word = [...cores(target)].find((w) => w.length > 4 && scenes.every((o) => o === target || !cores(o).has(w)))!;
    const models = (await roles()).length;
    const bought = engine.requests.length;
    await personChange([{ op: "setVoice", voice: voiceWith(d, { pronunciations: { [word]: "ex-AM-pul", unsaid: "NEV-er" } }) }]);

    const { report } = await pass();
    expect(engine.requests.length - bought).toBe(1);
    // Only the pronunciation the scene uses is sent and fingerprinted.
    expect(engine.requests.at(-1)!.direction.pronunciations).toEqual({ [word]: "ex-AM-pul" });
    expect(ran(report, "narrate")).toEqual([target.id]);
    expect((await roles()).length).toBe(models);
    for (const kind of ["research", "verify-claim", "script", "revise-line", "review-chapter"]) expect(ran(report, kind), kind).toEqual([]);
  });

  it("sends each spoken line's pauses and emphasis at the take's word positions, never a scene's own, and only safe pronunciations the text says", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = structuredClone(await doc());
    const ok = narratableClaimIds(d);
    const byId = new Map(lines(d).map((l) => [l.id, l]));
    const scene = speakingScenes(d).find((s) => s.scriptLineIds.length >= 2 && said(d, s) === s.scriptLineIds.map((id) => byId.get(id)!.text).join(" "))!;
    expect(scene, "a scene of two lines that may both be narrated").toBeDefined();
    const [first, second] = scene.scriptLineIds.map((id) => byId.get(id)!);
    const firstCount = first.text.split(/\s+/).length;
    const word = first.text.split(/\s+/)[0].replace(/^\p{P}+|\p{P}+$/gu, "");
    first.delivery = { rate: 1.2, pausesMs: [{ afterWordIndex: 0, ms: 300 }, { afterWordIndex: 999, ms: 100 }], emphasis: [1, 999], pronunciations: { [word]: "RE-spelled", "two words": "NEV-er", "\u202Eword": "NEV-er", unsaid: "NEV-er" } };
    second.delivery = { rate: 0.8, pausesMs: [{ afterWordIndex: 0, ms: 200 }], emphasis: [0] };
    scene.audio.voiceDirection = { rate: 1.1, pausesMs: [{ afterWordIndex: 0, ms: 500 }], emphasis: [0] };

    expect(sectionDirection(d.voice!, d, scene, ok)).toEqual({
      rate: 1.1,
      pausesMs: [{ afterWordIndex: 0, ms: 300 }, { afterWordIndex: firstCount, ms: 200 }],
      emphasis: [1, firstCount],
      pronunciations: { [word]: "RE-spelled" },
    });
  });

  it("fixes the engine and model into the voice, dropping pronunciation entries the engine could never apply", () => {
    const d = { voice: null } as unknown as Production;
    const brand: BrandNarration = { engine: "elevenlabs", voiceId: "voice-1", pronunciations: { Lovell: "LUV-ul", "two words": "NEV-er" } };
    expect(voiceToFix(d, brand, "elevenlabs")).toEqual({
      voice: { ...voiceSnapshot(brand)!, engine: "elevenlabs", model: DEFAULT_NARRATION_MODELS.elevenlabs, defaultDirection: { ...voiceSnapshot(brand)!.defaultDirection, pronunciations: { Lovell: "LUV-ul" } } },
      dropped: 1,
    });
    // A voice already fixed, with nothing to drop, is left as it is.
    const fixed = voiceToFix({ voice: null } as unknown as Production, { engine: "elevenlabs", voiceId: "voice-1" }, "elevenlabs")!.voice;
    expect(voiceToFix({ voice: fixed } as unknown as Production, brand, "elevenlabs")).toBeNull();
    expect(voiceToFix({ voice: null } as unknown as Production, undefined, "elevenlabs")).toBeNull();
  });

  it("re-narrates every scene when the voice changes, and keeps research, verification and script", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const scenes = speakingScenes(d);
    const models = (await roles()).length;
    const bought = engine.requests.length;
    await personChange([{ op: "setVoice", voice: voiceWith(d, { voiceId: "voice-2" }) }]);

    const { report } = await pass();
    expect(engine.requests.slice(bought).map((r) => r.voiceId)).toEqual(scenes.map(() => "voice-2"));
    expect(ran(report, "narrate")).toEqual(scenes.map((s) => s.id));
    expect((await roles()).length).toBe(models);
    for (const kind of ["research", "verify-claim", "script", "revise-line"]) expect(ran(report, kind), kind).toEqual([]);
  });

  it("stops at the narration cap before a scene that would pass it, and goes on when the cap is raised", { timeout: 60_000 }, async () => {
    await ws.create();
    const first = await (async () => {
      await pass({ cap: 1 });
      const d = await doc();
      const s = speakingScenes(d)[0];
      return expectedCharacters(said(d, s), sectionDirection({ ...voiceSnapshot(NARRATION)!, model: DEFAULT_NARRATION_MODELS.elevenlabs! }, d, s, narratableClaimIds(d)), "elevenlabs", DEFAULT_NARRATION_MODELS.elevenlabs);
    })();
    expect(engine.requests).toHaveLength(0);
    expect((await ledger().readRun())!.state).toBe("budget_exhausted");
    // Room for the first scene only.
    await ledger().updateRun((r) => ({ ...r!, state: "running", budget: { ...r!.budget, narrationCapCharacters: first + 5 } }));

    const stopped = await pass();
    expect(stopped.run.state).toBe("budget_exhausted");
    expect(stopped.run.reason).toMatch(/narration budget/);
    expect(engine.requests).toHaveLength(1);
    expect(stopped.run.budget.narrationCharacters).toBe(first);
    expect(track(await doc(), STUDIO_TRACKS.narration)).toBeUndefined();

    await ledger().updateRun((r) => ({ ...r!, state: "running", budget: { ...r!.budget, narrationCapCharacters: 100_000 } }));
    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    expect(engine.requests).toHaveLength(speakingScenes(await doc()).length);
    expect(steps(report, "narrate")[0].outcome).toBe("reused");
  });

  it("makes the silent version a person chose by setting no narration budget, and lets it reach review", { timeout: 60_000 }, async () => {
    await ws.create();
    const { report } = await pass({ cap: null });
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "narration_budget_not_set", severity: "info" }));
    expect(report.findings.filter((f) => f.severity === "material")).toEqual([]);
    expect(engine.requests).toHaveLength(0);
    // The step says what happened in words; the finding carries the code.
    expect(report.steps).toContainEqual(expect.objectContaining({ kind: "narrate", outcome: "skipped", why: "the silent version is made" }));
    const d = await doc();
    expect(d.voice).toBeNull();
    expect(track(d, STUDIO_TRACKS.narration)).toBeUndefined();
    expect(d.stage).toBe("review");
    // The silent version captions what each scene would say, with estimated timings.
    for (const s of speakingScenes(d)) expect(cuesOf(captionClip(d, s)).map((c) => c.text).join(" ")).toBe(said(d, s));
  });

  it("holds the video from review, and says why, when narration was asked for and has no voice or engine", { timeout: 60_000 }, async () => {
    await ws.create();
    const noVoice = await pass({ brand: null });
    // It sends the person to the screen that sets the voice (#366), not an API.
    expect(noVoice.report.findings).toContainEqual(expect.objectContaining({ code: "narration_no_voice", severity: "material", message: expect.stringContaining("on the Brands screen (Edit brand, then Narration voice), then press Resume") }));
    expect(noVoice.report.findings.find((f) => f.code === "narration_no_voice")!.message).not.toMatch(/api\/brands|PUT/);
    expect((await doc()).stage).not.toBe("review");
    const noEngine = await pass({ narration: null });
    expect(noEngine.report.findings).toContainEqual(expect.objectContaining({ code: "narration_engine_not_set_up", severity: "material" }));
    expect((await doc()).stage).not.toBe("review");
    expect(engine.requests).toHaveLength(0);
    // Once it is set up, the same run narrates and reaches review.
    const { run } = await pass();
    expect(run.state).toBe("idle");
    expect((await doc()).stage).toBe("review");
  });

  it("brings takes an undo removed back from the registry without buying them again", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const scenes = speakingScenes(await doc());
    const bought = engine.requests.length;
    let n = 0;
    while ((await doc()).media.some((m) => m.role === "narration")) {
      expect((await ws.store.undo(ID, { changeSetId: `u${++n}`, at: AT })).status).toBe("applied");
    }
    await pressContinue();
    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    expect(engine.requests).toHaveLength(bought);
    expect(steps(report, "narrate").map((s) => s.outcome)).toEqual(scenes.map(() => "reused"));
    const d = await doc();
    for (const s of scenes) expect(voiceClip(d, s), s.id).toBeDefined();
  });

  it("never speaks or captions a line held from narration, even before a pass has run", { timeout: 60_000 }, async () => {
    await ws.create();
    await targetTheNarrationMeets();
    await pass();
    // The person keeps their own wording, so the line is never revised and only its claim's verdict changes.
    const cited = lines(await doc()).find((l) => l.claimIds.length > 0)!;
    await personChange([{ op: "editScriptLine", lineId: cited.id, text: "My own words about the morning light study." }]);
    await pass();
    const d = await doc();
    const scene = d.storyboard!.scenes.find((s) => s.scriptLineIds.includes(cited.id))!;
    const take = voiceClip(d, scene)!.source.mediaId;
    expect(said(d, scene)).toContain("My own words");
    // The claim changes and loses its verdict with no pass in between: the compiler alone keeps the line out of what is heard and shown.
    await writeFile(path.join(ws.fakeDir, "output-verifier.json"), JSON.stringify({ verdict: "contradicted", reason: "The source says the opposite." }));
    await personChange([{ op: "upsertClaim", claim: sent(claimByText(d, "People who saw"), { text: "People who saw morning light fell asleep later that night." }) }]);
    const unverified = await doc();
    expect(said(unverified, scene)).not.toContain("My own words");
    const before = await compiledCaptions(unverified, scene);
    expect(before.plan.audio.some((a) => a.mediaId === take)).toBe(false);
    expect(before.text).not.toContain("My own words");
    expect(before.text).toBe(said(unverified, scene));

    const { report } = await pass();
    expect(report.findings.map((f) => f.code)).toContain("lines_held_from_narration");
    const after = await doc();
    const line = lines(after).find((l) => l.id === cited.id)!;
    expect(said(after, scene)).not.toContain(line.text);
    // The scene still says its other lines, so it has a take: one without the held line.
    const placed = voiceClip(after, scene)!;
    // The take it had, played without the held line (#556): nothing of it is heard, and nothing was narrated again.
    const words = (await transcriptOf(take)).words;
    const heard = (track(after, STUDIO_TRACKS.narration)!.clips as AudioClip[]).filter((k) => k.sceneId === scene.id).flatMap((k) => words.filter((w) => w.startUs >= k.source.inUs && w.startUs < k.source.outUs).map((w) => w.text));
    expect(placed.source.mediaId).toBe(take);
    expect(heard.join(" ")).toBe(said(after, scene));
    expect(cuesOf(captionClip(after, scene)).map((c) => c.text).join(" ")).toBe(said(after, scene));
    expect((await compiledCaptions(after, scene)).text).toBe(said(after, scene));
  });

  it("captions only the words a person's trim of the take still plays", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const scene = speakingScenes(d).find((s) => said(d, s).split(" ").length > 4)!;
    const clip = voiceClip(d, scene)!;
    const words = (await transcriptOf(clip.source.mediaId)).words;
    // Trim the take to end just before its third word starts.
    const keep = Math.floor((words[2].startUs * d.format.fps) / 1_000_000);
    await personChange([{ op: "trimClip", clipId: clip.id, edge: "out", toFrame: clip.start + keep }]);
    const trimmed = await doc();
    const shown = (await compiledCaptions(trimmed, scene)).text;
    expect(shown.split(" ").length).toBeLessThan(said(d, scene).split(" ").length);
    expect(said(d, scene).startsWith(shown)).toBe(true);
  });

  it("makes the silent version with the engine's own words when its plan refuses the production, and holds it from review", { timeout: 60_000 }, async () => {
    await ws.create();
    engine = new StandInNarrationEngine({ refuse: new NarrationError("user-correctable", "free_plan_commercial", "A free ElevenLabs plan cannot narrate a commercial video") });
    const { run, report } = await pass();
    expect(run.state).toBe("idle");
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "narration_free_plan_commercial", severity: "material", message: "A free ElevenLabs plan cannot narrate a commercial video, so the video is silent" }));
    expect(run.budget.narrationCharacters).toBe(0);
    expect((await doc()).stage).not.toBe("review");
  });

  it("never narrates a scene the person holds: a voice change leaves its take as it is", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const scenes = speakingScenes(await doc());
    const kept = scenes[0];
    await personChange([{ op: "setSceneStatus", sceneId: kept.id, status: "final" }]);
    const before = await doc();
    const clips = before.timeline.tracks.flatMap((t): Clip[] => [...t.clips]).filter((c) => c.sceneId === kept.id);
    const bought = engine.requests.length;
    await personChange([{ op: "setVoice", voice: voiceWith(before, { voiceId: "voice-2" }) }]);

    const { report } = await pass();
    expect(engine.requests.slice(bought).map((r) => r.text)).toEqual(scenes.slice(1).map((s) => said(before, s)));
    expect(ran(report, "narrate")).toEqual(scenes.slice(1).map((s) => s.id));
    const after = await doc();
    expect(after.timeline.tracks.flatMap((t): Clip[] => [...t.clips]).filter((c) => c.sceneId === kept.id)).toEqual(clips);
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "person_decision_kept", sceneId: kept.id }));
  });

  it("names a held scene left silent when narration starts after the person took it, without holding review", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass({ cap: null });
    const scenes = speakingScenes(await doc());
    await personChange([{ op: "setSceneStatus", sceneId: scenes[0].id, status: "final" }]);
    await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, narrationCapCharacters: 100_000 } }));

    const { report } = await pass();
    expect(engine.requests).toHaveLength(scenes.length - 1);
    expect(engine.requests.map((r) => r.text)).not.toContain(said(await doc(), scenes[0]));
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "held_scene_not_narrated", severity: "material", sceneId: scenes[0].id }));
    const d = await doc();
    expect(voiceClip(d, scenes[0])).toBeUndefined();
    for (const s of scenes.slice(1)) expect(voiceClip(d, s), s.id).toBeDefined();
  });

  it("narrates the whole video over a finding about a line that has to stay, in a run that finishes its video by itself (#584)", { timeout: 60_000 }, async () => {
    await ws.create();
    await targetTheNarrationMeets();
    const answer = (role: string, value: unknown, nth: number) => writeFile(path.join(ws.fakeDir, `output-${role}.${nth}.json`), JSON.stringify(value));
    // L1 is the only line of its section, so it cannot be taken out.
    const finding = { findings: [{ line: "L1", rubric: "repetition", severity: "material", problem: "The line restates the hook.", fix: "Say what changes in the evening instead." }] };
    for (const nth of [1, 2, 3]) await answer("critic", finding, nth);
    await answer("repairer", { lines: [{ line: "L1", text: "Most of us blame a bad night on the night itself, and on nothing before it.", claims: [] }] }, 1);
    await answer("repairer", { lines: [{ line: "L1", text: "Most of us blame the night for a bad night, and nothing that came before.", claims: [] }] }, 2);
    const { report } = await pass({ watches: true });
    const d = await doc();
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "editorial_open", severity: "material" }));
    expect(report.findings.map((f) => f.code)).not.toContain("narration_waits_for_editorial");
    for (const s of speakingScenes(d)) expect(voiceClip(d, s), s.id).toBeDefined();
  });

  it("narrates no chapter an editorial finding holds and places nothing until it is settled, while the person may still preview", { timeout: 60_000 }, async () => {
    await ws.create();
    await targetTheNarrationMeets();
    // Chapter 1 keeps a material finding through both repair rounds; chapter 2 is clean.
    const answer = (role: string, value: unknown, nth: number) => writeFile(path.join(ws.fakeDir, `output-${role}.${nth}.json`), JSON.stringify(value));
    const finding = { findings: [{ line: "L2", rubric: "repetition", severity: "material", problem: "The line restates the hook.", fix: "Say what changes in the evening instead." }] };
    for (const nth of [1, 2, 3]) await answer("critic", finding, nth);
    await answer("repairer", { lines: [{ line: "L2", text: "Most of us blame a bad night on the night itself, and on nothing before it.", claims: [] }] }, 1);
    await answer("repairer", { lines: [{ line: "L2", text: "Most of us blame the night for a bad night, and nothing that came before.", claims: [] }] }, 2);

    const held = await pass();
    const d = await doc();
    const chapterScenes = (c: number) => {
      const ids = new Set(d.script!.chapters![c].sectionIds.flatMap((id) => d.script!.sections.find((s) => s.id === id)!.lines.map((l) => l.id)));
      return speakingScenes(d).filter((s) => s.scriptLineIds.some((id) => ids.has(id)));
    };
    expect(held.report.findings).toContainEqual(expect.objectContaining({ code: "editorial_open", severity: "material" }));
    expect(held.report.findings).toContainEqual(expect.objectContaining({ code: "narration_waits_for_editorial", severity: "info" }));
    // Only the clean chapter was bought, and nothing is placed: the run does not go on to review.
    expect(engine.requests.map((r) => r.text)).toEqual(chapterScenes(1).map((s) => said(d, s)));
    expect(track(d, STUDIO_TRACKS.narration)).toBeUndefined();
    expect(d.stage).not.toBe("review");
    // The compiler reads no editorial finding: the person may preview and render, captions and all.
    for (const s of chapterScenes(0)) expect((await compiledCaptions(d, s)).text).toBe(said(d, s));

    // The person rewrites the line; the chapter is reviewed again, clean, and the whole video is narrated.
    const line = d.script!.sections.find((s) => s.id === d.script!.chapters![0].sectionIds[1])!.lines[0];
    await personChange([{ op: "editScriptLine", lineId: line.id, text: "The evening decides more of the night than we think." }]);
    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    const after = await doc();
    expect(engine.requests).toHaveLength(speakingScenes(after).length);
    for (const s of chapterScenes(1)) expect(steps(report, "narrate").find((x) => x.unit === s.id)?.outcome, s.id).toBe("reused");
    for (const s of speakingScenes(after)) expect(voiceClip(after, s), s.id).toBeDefined();
    expect(after.stage).toBe("review");
  });

  it("keeps the take of every scene whose words an editorial repair left as they were, and narrates only the one it gave another line", { timeout: 120_000 }, async () => {
    await ws.create();
    await targetTheNarrationMeets();
    expect((await pass()).run.state).toBe("idle");
    const before = await doc();
    const takes = new Map(speakingScenes(before).map((s) => [s.id, (voiceClip(before, s) as AudioClip).source.mediaId]));
    const bought = engine.requests.length;
    expect(bought).toBe(takes.size);
    // A corrected claim has chapter 2 revised and reviewed again; its review asks for a line, which the repair adds to the summary (#386).
    const answer = (role: string, value: unknown, nth: number) => writeFile(path.join(ws.fakeDir, `output-${role}.${nth}.json`), JSON.stringify(value));
    const keep = (line: string) => ({ line, text: null, claims: [] });
    await answer("critic", { findings: [{ line: "L3", rubric: "structure", severity: "material", problem: "The chapter stops without a close.", fix: "Add a closing line." }] }, 3);
    await answer("repairer", { sections: [{ section: "S1", lines: [keep("L1"), keep("L2")] }, { section: "S2", lines: [keep("L3"), { line: null, text: "The morning will show you.", claims: [] }] }] }, 1);
    await personChange([{ op: "upsertClaim", claim: sent(claimByText(before, "People who saw"), { text: "In one study of 40 adults, people who saw morning light fell asleep earlier that night." }) }]);
    const { report, run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    const after = await doc();
    const changed = speakingScenes(after).filter((s) => said(after, s) !== said(before, before.storyboard!.scenes.find((x) => x.id === s.id)!));
    // The revised line's scene and the summary's; the first chapter's scenes are as they were.
    expect(changed.map((s) => s.id)).toEqual(["scene-3", "scene-4"]);
    expect(said(after, changed[1])).toMatch(/The morning will show you\.$/);
    expect(ran(report, "narrate")).toEqual(["scene-3", "scene-4"]);
    expect(engine.requests).toHaveLength(bought + 2);
    for (const s of speakingScenes(after)) {
      const now = (voiceClip(after, s) as AudioClip).source.mediaId;
      if (changed.some((c) => c.id === s.id)) expect(now, s.id).not.toBe(takes.get(s.id));
      else expect(now, s.id).toBe(takes.get(s.id));
    }
  });

  it("registers a take paid for before the pass stopped, without paying for it again", { timeout: 60_000 }, async () => {
    await ws.create();
    // The first registration of a take fails as a crash would; the background registered before it.
    const original = service.registerGenerated.bind(service);
    let crashed = false;
    vi.spyOn(service, "registerGenerated").mockImplementation(async (file, origin) => {
      if (!crashed && origin.generator === "creatorbrio.narration") {
        crashed = true;
        throw new Error("the server stopped");
      }
      return original(file, origin);
    });
    const failed = await pass();
    expect(failed.run.state).toBe("failed");
    expect(engine.requests).toHaveLength(1);
    expect((await ledger().readRun())!.budget.narrationCharacters).toBeGreaterThan(0);

    await ledger().updateRun((r) => ({ ...r!, state: "running" }));
    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    const d = await doc();
    const scenes = speakingScenes(d);
    // One request per scene in all: the first scene's take came from what was kept.
    expect(engine.requests).toHaveLength(scenes.length);
    expect(steps(report, "narrate")[0]).toMatchObject({ outcome: "ran", why: expect.stringContaining("bought before the pass stopped") });
    expect(run.budget.narrationCharacters).toBe(charactersFor(d, scenes));
    for (const s of scenes) expect(voiceClip(d, s), s.id).toBeDefined();
  });

  it("meters what a failed take was charged, never retries it in the pass, and stops with CreatorBrio's own words", { timeout: 60_000 }, async () => {
    await ws.create();
    class ChargedFailure extends StandInNarrationEngine {
      override async narrate(request: NarrationRequest): Promise<NarrationTake> {
        this.requests.push(request);
        throw new NarrationError("permanent", "audio_invalid", "the narration engine's audio could not be read", 37, { requestId: "req_bad" });
      }
    }
    engine = new ChargedFailure();
    const logged: Array<[string, Record<string, unknown>]> = [];
    const { run, report } = await pass({ log: (event, fields) => void logged.push([event, fields as Record<string, unknown>]) });
    expect(run.state).toBe("failed");
    expect(engine.requests).toHaveLength(1);
    expect(run.budget.narrationCharacters).toBe(37);
    expect(run.budget.narrationReservations).toBeUndefined();
    expect(run.reason).toContain("the narration engine's audio could not be read");
    expect(run.reason).toContain("charged 37 characters");
    expect(steps(report, "narrate").at(-1)).toMatchObject({ outcome: "failed" });
    // Diagnosable without the source (#348): a structured event with no text and no key, and the failure kept against the take's fingerprint.
    const scene = speakingScenes(await doc())[0];
    expect(logged.filter(([e]) => e === "narration_failed")).toEqual([["narration_failed", { productionId: ID, sceneId: scene.id, code: "audio_invalid", failure: "permanent", charactersCharged: 37, possiblyCharged: false, requestId: "req_bad" }]]);
    expect((await ledger().listSteps()).find((r) => r.kind === "narrate" && r.unit === scene.id)).toMatchObject({ status: "failed", outputs: { code: "audio_invalid", failure: "permanent", charged: "37", requestId: "req_bad" } });
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "narration_take_failed", severity: "material", sceneId: scene.id }));
  });

  it("never buys a take the engine charged for and could not deliver again until what it depends on changes (#348)", { timeout: 60_000 }, async () => {
    await ws.create();
    engine = new (class extends StandInNarrationEngine {
      override async narrate(request: NarrationRequest): Promise<NarrationTake> {
        this.requests.push(request);
        throw new NarrationError("permanent", "audio_invalid", "the narration engine's audio could not be read", 37);
      }
    })();
    await pass();
    engine = new StandInNarrationEngine({ plan: "creator" });
    await ledger().updateRun((r) => ({ ...r!, state: "running" }));
    const held = await pass();
    expect(engine.requests).toHaveLength(0);
    expect(held.run.budget.narrationCharacters).toBe(37);
    const finding = held.report.findings.find((f) => f.code === "narration_take_failed");
    // Only what changes the request ElevenLabs is sent: never a pitch, pause or emphasis, which would leave it blocked.
    expect(finding).toMatchObject({ severity: "material", message: expect.stringContaining("even when only the download broke. Change the scene's lines, its rate (within 0.7 to 1.2) or energy, or the voice, then press Resume") });
    expect(finding!.message).not.toMatch(/delivery|pitch|pause|emphasis/);
    const d = await doc();
    expect(track(d, STUDIO_TRACKS.narration)).toBeUndefined();
    expect(d.stage).not.toBe("review");

    // The person rewrites the scene's line: its take is bought again, once, and the video is narrated.
    const scene = speakingScenes(d)[0];
    await personChange([{ op: "editScriptLine", lineId: scene.scriptLineIds[0], text: "Most of us blame the night itself for a bad night." }]);
    const { run } = await pass();
    expect(run.state).toBe("idle");
    expect(engine.requests[0].text).toContain("Most of us blame the night itself");
    expect(engine.requests).toHaveLength(speakingScenes(await doc()).length);
  });

  it("checks the sound only where a narration take plays, expecting it quieter by its gain, and checks again when it could not be read (#366)", { timeout: 60_000 }, async () => {
    await ws.create();
    const seen: RenderEvidence[] = [];
    let answer: Finding[] = [];
    const checkRender = async (evidence: RenderEvidence) => {
      seen.push(evidence);
      return answer;
    };
    await pass({ checkRender });
    const d = await doc();
    const speaking = speakingScenes(d);
    const where = (now: Production, s: Scene, gainDb = 0) => ({ sceneId: s.id, startFrame: voiceClip(now, s)!.start, durationFrames: voiceClip(now, s)!.duration, gainDb });
    expect(seen.at(-1)!.narration).toEqual(speaking.map((s) => where(d, s)));

    // The person turns one take down to -35 dB and another to -20 dB, and lays a copy of a take on the music lane.
    const [quiet, lower] = speaking;
    await personChange([
      { op: "setClipKeyframes", clipId: voiceClip(d, quiet)!.id, property: "gainDb", keyframes: [{ frame: 0, value: -35 }] },
      { op: "setClipKeyframes", clipId: voiceClip(d, lower)!.id, property: "gainDb", keyframes: [{ frame: 0, value: -20 }] },
      { op: "insertClip", trackId: STUDIO_TRACKS.music, clip: { kind: "audio", id: "music-copy", start: 0, duration: 30, source: { mediaId: voiceClip(d, quiet)!.source.mediaId, inUs: 0, outUs: 1_000_000 }, gainDb: [], sceneId: lower.id } },
    ]);
    // Its sound cannot be read this time.
    answer = [{ code: "narration_unmeasured", severity: "material", sceneId: lower.id, message: "the sound where this scene's narration is placed could not be read from the video" }];
    const unread = await pass({ checkRender });
    const now = await doc();
    // A take turned down past -30 dB is hardly heard, so it is not checked; one turned down less is expected that much quieter; another lane is not narration.
    expect(seen.at(-1)!.narration).toEqual(speaking.filter((s) => s !== quiet).map((s) => where(now, s, s === lower ? -20 : 0)));
    // Unread is not evidence about the video: the next pass checks it again.
    expect(steps(unread.report, "check-render")).toMatchObject([{ outcome: "failed" }]);
    answer = [];
    const checks = seen.length;
    const again = await pass({ checkRender });
    expect(seen).toHaveLength(checks + 1);
    expect(ran(again.report, "check-render")).toEqual([ID]);
  });

  describe("Try once more, for a take charged and not delivered (#366)", () => {
    /** Fails every take with a charge while `failing`, and narrates as the stand-in does otherwise. */
    class ChargedThenFine extends StandInNarrationEngine {
      failing = true;
      override async narrate(request: NarrationRequest): Promise<NarrationTake> {
        if (!this.failing) return super.narrate(request);
        this.requests.push(request);
        throw new NarrationError("permanent", "audio_invalid", "the narration engine's audio could not be read", 37);
      }
    }
    const failedRecord = async (sceneId: string) => (await ledger().listSteps()).find((r) => r.kind === "narrate" && r.unit === sceneId && r.status === "failed")!;
    /** What the controller records when the person presses Try once more, and its Resume. */
    const pressTryOnceMore = async (sceneId: string) => {
      const { fingerprint } = await failedRecord(sceneId);
      await ledger().updateRun((r) => ({ ...r!, state: "running", reason: null, narrationRetries: { ...r!.narrationRetries, [sceneId]: fingerprint } }));
    };

    it("offers it, sends nothing without it, and sends the request exactly once when pressed, then narrates", { timeout: 60_000 }, async () => {
      await ws.create();
      const failing = new ChargedThenFine();
      engine = failing;
      const first = await pass();
      const scene = speakingScenes(await doc())[0];
      const expected = expectedCharacters(said(await doc(), scene), sectionDirection((await doc()).voice!, await doc(), scene, narratableClaimIds(await doc())), "elevenlabs", DEFAULT_NARRATION_MODELS.elevenlabs);
      expect(first.run.state).toBe("failed");
      expect(first.report.findings).toContainEqual(expect.objectContaining({ code: "narration_take_failed", sceneId: scene.id, retryCharacters: expected, message: expect.stringContaining(`press Try once more and resume to send the same request once more (about ${expected} characters, charged again)`) }));
      // The scene is named once: the Studio puts it before a finding about it, and the run's reason names it by its place.
      expect(first.report.findings.find((f) => f.code === "narration_take_failed")!.message).toMatch(/^this scene could not be narrated: /);
      expect(first.run.reason).toMatch(/^scene \d+ could not be narrated: /);

      // Resume alone never sends it: the offer stands, the video is silent.
      await ledger().updateRun((r) => ({ ...r!, state: "running" }));
      const resumed = await pass();
      expect(failing.requests).toHaveLength(1);
      expect(resumed.report.findings).toContainEqual(expect.objectContaining({ code: "narration_take_failed", sceneId: scene.id, retryCharacters: expected }));
      expect(resumed.report.findings.find((f) => f.code === "narration_take_failed")!.message).toMatch(/^this scene's narration failed \(audio_invalid\) after the narration engine charged 37 characters for it/);

      // Pressed with too little narration budget left: the budget stops it first, and the press still stands.
      await pressTryOnceMore(scene.id);
      await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, narrationCapCharacters: 37 + expected - 1 } }));
      const short = await pass();
      expect(short.run.state).toBe("budget_exhausted");
      expect(failing.requests).toHaveLength(1);
      expect((await ledger().readRun())!.narrationRetries).toEqual({ [scene.id]: (await failedRecord(scene.id)).fingerprint });

      // With the budget raised and Resume, the request is sent once more, and the press is used up before it is.
      await ledger().updateRun((r) => ({ ...r!, state: "running", budget: { ...r!.budget, narrationCapCharacters: 100_000 } }));
      failing.failing = false;
      const sent: string[] = [];
      const { run, report } = await pass({ log: (event) => void sent.push(event) });
      expect(failing.requests.filter((r) => r.text === failing.requests[0].text)).toHaveLength(2);
      expect(failing.requests).toHaveLength(1 + speakingScenes(await doc()).length);
      expect(sent.filter((e) => e === "narration_retry_sent")).toHaveLength(1);
      expect(steps(report, "narrate").find((s) => s.unit === scene.id)).toMatchObject({ outcome: "ran", why: "tried once more, as you asked" });
      expect(run.state).toBe("idle");
      expect((await ledger().readRun())!.narrationRetries).toBeUndefined();
      expect(voiceClip(await doc(), scene)).toBeDefined();
    });

    it("is offered once per request: a take that fails again after it is never sent again, pressed or not", { timeout: 60_000 }, async () => {
      await ws.create();
      const failing = new ChargedThenFine();
      engine = failing;
      await pass();
      const scene = speakingScenes(await doc())[0];
      await pressTryOnceMore(scene.id);
      const again = await pass();
      expect(failing.requests).toHaveLength(2);
      expect(again.run.state).toBe("failed");
      expect(again.run.budget.narrationCharacters).toBe(74);
      expect(await failedRecord(scene.id)).toMatchObject({ outputs: { charged: "37", retried: "true" } });
      const finding = again.report.findings.find((f) => f.code === "narration_take_failed")!;
      expect(finding.retryCharacters).toBeUndefined();
      expect(finding.message).not.toContain("Try once more");

      // A press recorded anyway (a stale page) sends nothing: the request was already tried once more.
      await pressTryOnceMore(scene.id);
      const refused = await pass();
      expect(failing.requests).toHaveLength(2);
      const held = refused.report.findings.find((f) => f.code === "narration_take_failed")!;
      expect(held).toMatchObject({ sceneId: scene.id, message: expect.stringContaining("tried once more, as you asked, and it failed again (audio_invalid) after the narration engine charged 37 characters for it. The same request is not sent again: change the scene's lines") });
      expect(held.retryCharacters).toBeUndefined();
    });

    /**
     * Fails the first take with a charge, then holds the second: never
     * answered (the server stops while it is out), or until the run is
     * stopped, when it may have been charged. Any later take is delivered.
     */
    class ChargedThenHeld extends StandInNarrationEngine {
      hold: "forever" | "until-stopped" = "forever";
      private calls = 0;
      override async narrate(request: NarrationRequest): Promise<NarrationTake> {
        if (++this.calls > 2) return super.narrate(request);
        this.requests.push(request);
        if (this.calls === 1) throw new NarrationError("permanent", "audio_invalid", "the narration engine's audio could not be read", 37);
        if (this.hold === "forever") return new Promise<NarrationTake>(() => undefined);
        return new Promise<NarrationTake>((_, reject) => request.signal?.addEventListener("abort", () => reject(new NarrationError("cancelled", "cancelled", "the narration was stopped", 0, { possiblyCharged: true }))));
      }
    }
    const waitFor = async (done: () => boolean) => {
      for (let i = 0; i < 1000 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
      expect(done()).toBe(true);
    };
    /** The first take fails after a charge, the person presses Try once more, and its pass is left with the request out. */
    const retryOut = async (held: ChargedThenHeld, signal?: AbortSignal) => {
      await ws.create();
      engine = held;
      await pass();
      const scene = speakingScenes(await doc())[0];
      await pressTryOnceMore(scene.id);
      const running = pass({ signal });
      await waitFor(() => held.requests.length === 2);
      return { scene, running };
    };

    it("is never offered again once sent, even when the server stopped before its answer came", { timeout: 60_000 }, async () => {
      const held = new ChargedThenHeld();
      const { scene } = await retryOut(held);
      const expected = expectedCharacters(said(await doc(), scene), sectionDirection((await doc()).voice!, await doc(), scene, narratableClaimIds(await doc())), "elevenlabs", DEFAULT_NARRATION_MODELS.elevenlabs);
      // Marked and the press used up before it was sent.
      expect(await failedRecord(scene.id)).toMatchObject({ outputs: { retried: "true", retryOutcome: "unknown" } });
      expect((await ledger().readRun())!.narrationRetries).toBeUndefined();
      // The server stopped with the request out; restarted, the person presses Resume.
      await ledger().updateRun((r) => ({ ...r!, state: "running" }));
      const after = await pass();
      expect(held.requests).toHaveLength(2);
      const finding = after.report.findings.find((f) => f.code === "narration_take_failed")!;
      expect(finding).toMatchObject({ sceneId: scene.id, message: expect.stringContaining("whether it was charged again is not known") });
      expect(finding.retryCharacters).toBeUndefined();
      expect(after.report.findings).toContainEqual(expect.objectContaining({ code: "narration_outcome_unknown" }));
      expect(after.run.budget.narrationUncertainCharacters).toBe(expected);
      // Its record says it was tried once more, so the controller refuses another press.
      expect(await failedRecord(scene.id)).toMatchObject({ outputs: { retried: "true" } });
    });

    it("never sends a request a third time, even when pressed again while it was out and the server stopped then", { timeout: 60_000 }, async () => {
      const held = new ChargedThenHeld();
      const { scene } = await retryOut(held);
      // A second press recorded while the request is out (another tab, or a press racing the pass).
      await pressTryOnceMore(scene.id);
      await ledger().updateRun((r) => ({ ...r!, state: "running" }));
      const after = await pass();
      expect(held.requests).toHaveLength(2);
      expect(after.report.findings.find((f) => f.code === "narration_take_failed")!.retryCharacters).toBeUndefined();
      expect((await ledger().readRun())!.narrationRetries).toBeUndefined();
    });

    it("never sends a request again once sent, when the person stopped the run while it was out and it may have been charged", { timeout: 60_000 }, async () => {
      const held = new ChargedThenHeld();
      held.hold = "until-stopped";
      const stop = new AbortController();
      const { scene, running } = await retryOut(held, stop.signal);
      stop.abort();
      const stopped = await running;
      expect(stopped.run.state).toBe("stopped");
      expect(await failedRecord(scene.id)).toMatchObject({ outputs: { possiblyCharged: "true", retried: "true" } });
      await ledger().updateRun((r) => ({ ...r!, state: "running" }));
      const resumed = await pass();
      expect(held.requests).toHaveLength(2);
      expect(stopped.run.reason).toContain("it was tried once more, so it is not sent again");
      const finding = resumed.report.findings.find((f) => f.code === "narration_take_failed")!;
      expect(finding).toMatchObject({ sceneId: scene.id, message: expect.stringContaining("without an answer: it may have been charged again") });
      expect(finding.retryCharacters).toBeUndefined();
    });

    it("clears a press the next narrating pass did not use, so that request is never sent on it later", { timeout: 60_000 }, async () => {
      await ws.create();
      const failing = new ChargedThenFine();
      engine = failing;
      await pass();
      const d = await doc();
      const scene = speakingScenes(d)[0];
      const lineId = scene.scriptLineIds[0];
      const original = lines(d).find((l) => l.id === lineId)!.text;
      await pressTryOnceMore(scene.id);
      // Before the press is acted on, the person rewrites the line: the pass narrates the new words, not that request.
      failing.failing = false;
      await personChange([{ op: "editScriptLine", lineId, text: "Most of us blame the night itself for a bad night." }]);
      expect((await pass()).run.state).toBe("idle");
      expect((await ledger().readRun())!.narrationRetries).toBeUndefined();
      const sent = failing.requests.length;
      // The person puts the line back: that request is offered again, and not sent on the old press.
      await personChange([{ op: "editScriptLine", lineId, text: original }]);
      const back = await pass();
      expect(failing.requests).toHaveLength(sent);
      expect(back.report.findings).toContainEqual(expect.objectContaining({ code: "narration_take_failed", sceneId: scene.id, retryCharacters: expect.any(Number) }));
    });

    it("keeps a press for a later scene when the narration cap stops the pass at an earlier one, and sends it once on the Resume after the cap is raised", { timeout: 60_000 }, async () => {
      await ws.create();
      // Only the second take requested fails, after a charge.
      const failing = new (class extends StandInNarrationEngine {
        private calls = 0;
        override async narrate(request: NarrationRequest): Promise<NarrationTake> {
          if (++this.calls !== 2) return super.narrate(request);
          this.requests.push(request);
          throw new NarrationError("permanent", "audio_invalid", "the narration engine's audio could not be read", 37);
        }
      })();
      engine = failing;
      expect((await pass()).run.state).toBe("failed");
      const d = await doc();
      const [first, second] = speakingScenes(d);
      const secondSays = said(d, second);
      // The person rewrites the first scene's line, presses Try once more for the second, and leaves too little budget for the first.
      await personChange([{ op: "editScriptLine", lineId: first.scriptLineIds[0], text: "Most of us blame the night itself for a bad night." }]);
      await pressTryOnceMore(second.id);
      const pressed = (await ledger().readRun())!.narrationRetries;
      await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, narrationCapCharacters: r!.budget.narrationCharacters + 1 } }));
      const short = await pass();
      expect(short.run).toMatchObject({ state: "budget_exhausted", reason: expect.stringMatching(new RegExp(`^narrating scene ${d.storyboard!.scenes.indexOf(first) + 1} `)) });
      expect((await ledger().readRun())!.narrationRetries).toEqual(pressed);

      // Raised, and Resume: the first scene is narrated, and the second's request is sent once more, as pressed.
      await ledger().updateRun((r) => ({ ...r!, state: "running", budget: { ...r!.budget, narrationCapCharacters: 100_000 } }));
      const resumed = await pass();
      expect(failing.requests.filter((r) => r.text === secondSays)).toHaveLength(2);
      expect(steps(resumed.report, "narrate").find((s) => s.unit === second.id)).toMatchObject({ outcome: "ran", why: "tried once more, as you asked" });
      expect(resumed.run.state).toBe("idle");
      expect((await ledger().readRun())!.narrationRetries).toBeUndefined();
    });
  });

  it("keeps the record of a take charged and not delivered when the person stops the run during its download, and says it was charged", { timeout: 60_000 }, async () => {
    await ws.create();
    const stop = new AbortController();
    engine = new (class extends StandInNarrationEngine {
      override async narrate(request: NarrationRequest): Promise<NarrationTake> {
        this.requests.push(request);
        stop.abort();
        throw new NarrationError("transient", "interrupted", "The connection to ElevenLabs broke while it was answering", 37, { requestId: "req_cut" });
      }
    })();
    const { run } = await pass({ signal: stop.signal });
    expect(run).toMatchObject({ state: "stopped", reason: expect.stringContaining("charged 37 characters for it") });
    expect(run.reason).toContain("not sent again until you change");
    expect(run.budget.narrationCharacters).toBe(37);
    const scene = speakingScenes(await doc())[0];
    expect((await ledger().listSteps()).find((r) => r.kind === "narrate" && r.unit === scene.id)).toMatchObject({ status: "failed", outputs: { charged: "37", requestId: "req_cut" } });
  });

  it("tries a take that failed without a charge again when the person presses Resume", { timeout: 60_000 }, async () => {
    await ws.create();
    engine = new (class extends StandInNarrationEngine {
      override async narrate(): Promise<never> {
        throw new NarrationError("user-correctable", "out_of_credits", "ElevenLabs has no credits left on this account: add credits, then press Resume");
      }
    })();
    const refused = await pass();
    expect(refused.run.state).toBe("failed");
    expect(refused.run.reason).toContain("ElevenLabs has no credits left");
    expect(refused.run.budget.narrationCharacters).toBe(0);
    engine = new StandInNarrationEngine({ plan: "creator" });
    await ledger().updateRun((r) => ({ ...r!, state: "running" }));
    const { run } = await pass();
    expect(run.state).toBe("idle");
    expect(engine.requests).toHaveLength(speakingScenes(await doc()).length);
  });

  it("reports the narration as not checked when whisper.cpp cannot run here, never as passed", { timeout: 60_000 }, async () => {
    await ws.create();
    const { report } = await pass({ narration: { transcriber: { ready: async () => ({ ok: false, reason: "no whisper.cpp model is set up" }), transcribe: async () => "" } } });
    expect(steps(report, "check-narration").length).toBeGreaterThan(0);
    expect(steps(report, "check-narration").every((s) => s.outcome === "skipped" && s.why.startsWith("not run"))).toBe(true);
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "narration_not_checked", severity: "info" }));
    expect((await ledger().listSteps()).filter((r) => r.kind === "check-narration")).toEqual([]);
  });

  it("holds a take that does not say what its scene says from review", { timeout: 60_000 }, async () => {
    await ws.create();
    const { report } = await pass({ narration: { transcriber: { ready: async () => ({ ok: true, identity: "deaf" }), transcribe: async () => "something else entirely" } } });
    expect(report.findings.filter((f) => f.code === "narration_mismatch").length).toBe(speakingScenes(await doc()).length);
    expect((await doc()).stage).not.toBe("review");
  });
});

describe("narration within the format, the money and the person's edits (#348)", () => {
  /** A stand-in that speaks far slower than the script's estimate of 150 words a minute. */
  class Slow extends StandInNarrationEngine {
    override narrate(request: NarrationRequest): Promise<NarrationTake> {
      return super.narrate({ ...request, direction: { ...request.direction, rate: 0.15 } });
    }
  }
  const createReel = async () => expect((await ws.store.create(newAutopilotProduction({ id: ID, name: "Sleep", at: AT, format: "instagram-reel", instruction: "Explain three habits for better sleep" }))).status).toBe("applied");

  it("places nothing longer than the format exports, says by how much and what to shorten, and stops buying once it cannot fit", { timeout: 60_000 }, async () => {
    await createReel();
    engine = new Slow({ plan: "creator" });
    const { report, run } = await pass();
    const d = await doc();
    const scenes = speakingScenes(d);
    const finding = report.findings.find((f) => f.code === "narration_too_long");
    expect(finding).toMatchObject({ severity: "material", message: expect.stringMatching(/seconds long, [\d.]+ more than the 90 seconds this format exports; the brief asks for [\d.]+ to [\d.]+ seconds/) });
    expect(finding!.message).toMatch(/longest scenes in the Outline: scene \d+ \([\d.]+ s\)/);
    // Buying stopped once the takes made already could not fit; every one bought was charged and is kept.
    expect(engine.requests.length).toBeGreaterThan(0);
    expect(engine.requests.length).toBeLessThan(scenes.length);
    expect(run.budget.narrationCharacters).toBe(charactersFor(d, scenes.slice(0, engine.requests.length)));
    // Nothing that cannot export was placed: the silent version, held from review.
    expect(track(d, STUDIO_TRACKS.narration)).toBeUndefined();
    expect(d.stage).not.toBe("review");
    const compiled = await service.preview(d);
    expect(compiled.ok).toBe(true);

    // Unchanged, the next pass buys nothing more and says the same.
    const bought = engine.requests.length;
    const again = await pass();
    expect(engine.requests).toHaveLength(bought);
    expect(again.report.findings).toContainEqual(expect.objectContaining({ code: "narration_too_long", severity: "material" }));
    expect(again.report.committedChangeSets).toBe(0);
  });

  it("measures a narrated video by its takes, and says when it fits the format but not the brief's target", { timeout: 60_000 }, async () => {
    await ws.create();
    const { report } = await pass();
    const d = await doc();
    const target = d.brief.targetDurationMs!;
    const end = Math.max(...d.timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => c.start + c.duration)));
    const ms = (end * 1000) / d.format.fps;
    const off = report.findings.find((f) => f.code === "narration_off_target");
    if (ms < target.min || ms > target.max) expect(off).toMatchObject({ severity: "info", message: expect.stringContaining(`${Math.round(ms / 100) / 10} seconds long`) });
    else expect(off).toBeUndefined();
  });

  it("keeps a person's re-timing of a narrated caption, in the production and in what is previewed and rendered", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const scene = speakingScenes(d).find((s) => cuesOf(captionClip(d, s)).length >= 2)!;
    const clip = captionClip(d, scene)!;
    const retimed = cuesOf(clip).map((c, i, all) => ({ ...c, start: i === 0 ? 0 : c.start + 2, end: i === all.length - 1 ? c.end : c.end + 2 }));
    await personChange([{ op: "setGraphicParams", clipId: clip.id, params: { ...(clip.capability.params as object), cues: retimed } }]);
    const shownAt = async () => (await compiledCaptions(await doc(), scene)).plan.captions.filter((c) => c.clipId === clip.id).map((c) => [c.startFrame - clip.start, c.endFrame - clip.start]);
    expect(await shownAt()).toEqual(retimed.map((c) => [c.start, c.end]));

    const { report } = await pass();
    expect(cuesOf(captionClip(await doc(), scene))).toEqual(retimed);
    expect(await shownAt()).toEqual(retimed.map((c) => [c.start, c.end]));
    // A held scene that changed in nothing else has nothing to decide.
    expect(report.findings.filter((f) => f.sceneId === scene.id && f.severity === "material")).toEqual([]);
    const again = await pass();
    expect(again.report.findings.filter((f) => f.sceneId === scene.id && f.severity === "material")).toEqual([]);
    expect(again.report.committedChangeSets).toBe(0);
  });

  it("times a narrated caption from where its take is said after the person moves the take", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const scene = speakingScenes(d).find((s) => cuesOf(captionClip(d, s)).length >= 2 && captionClip(d, s)!.start > 0)!;
    const [clip, voice] = [captionClip(d, scene)!, voiceClip(d, scene)!];
    await personChange([{ op: "moveClip", clipId: voice.id, start: voice.start + 6 }]);
    const shown = (await compiledCaptions(await doc(), scene)).plan.captions.filter((c) => c.clipId === clip.id).map((c) => [c.startFrame - clip.start, c.endFrame - clip.start]);
    expect(shown).toEqual(cuesOf(clip).map((c, i, all) => [i === 0 ? 0 : c.start + 6, i === all.length - 1 ? c.end : c.end + 6]));
    // Nudged before its caption, its first word is still shown.
    await personChange([{ op: "moveClip", clipId: voice.id, start: voice.start - 1 }]);
    expect((await compiledCaptions(await doc(), scene)).text).toBe(cuesOf(clip).map((c) => c.text).join(" "));
  });

  it("times a narrated caption from where its take is said after a removal with ripple moves the take (#366)", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const index = speakingScenes(d).findIndex((s, i) => i > 0 && cuesOf(captionClip(d, s)).length >= 2 && cuesOf(captionClip(d, s))[1].start > 6);
    const [before, scene] = [speakingScenes(d)[index - 1], speakingScenes(d)[index]];
    const [clip, previous] = [captionClip(d, scene)!, voiceClip(d, before)!];
    const end = previous.start + previous.duration;
    // Through the API: the earlier take's last six frames are cut off and removed with ripple, so every later take moves six frames earlier.
    await personChange([{ op: "splitClip", clipId: previous.id, atFrame: end - 6, newClipId: `${previous.id}-tail` }]);
    await personChange([{ op: "removeClip", clipId: `${previous.id}-tail`, ripple: true }]);
    expect(voiceClip(await doc(), scene)!.start).toBe(voiceClip(d, scene)!.start - 6);
    const shown = (await compiledCaptions(await doc(), scene)).plan.captions.filter((c) => c.clipId === clip.id).map((c) => [c.startFrame - clip.start, c.endFrame - clip.start]);
    expect(shown).toEqual(cuesOf(clip).map((c, i, all) => [i === 0 ? 0 : c.start - 6, i === all.length - 1 ? c.end : c.end - 6]));
  });

  it("keeps every word of a caption split exactly at a cue boundary, each half following its take when it moves (#366)", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const scene = speakingScenes(d).find((s) => cuesOf(captionClip(d, s)).length >= 3)!;
    const clip = captionClip(d, scene)!;
    const cues = cuesOf(clip);
    const words = cues.map((c) => c.text).join(" ");
    // The Studio's own split at the playhead, placed exactly where the second cue begins: each half holds whole cues.
    const boundary = cues[1].start;
    await personChange(planSplit(d, clip.id, clip.start + boundary)!.ops);
    const halves = (now: Production) => (track(now, STUDIO_TRACKS.captions)!.clips as GraphicsClip[]).filter((c) => c.sceneId === scene.id).sort((x, y) => x.start - y.start);
    expect(halves(await doc()).map((h) => cuesOf(h).map((c) => c.text))).toEqual([[cues[0].text], cues.slice(1).map((c) => c.text)]);
    const voice = voiceClip(d, scene)!;
    for (const by of [6, -3]) {
      await personChange([{ op: "moveClip", clipId: voice.id, start: voice.start + by }]);
      const now = await doc();
      const compiled = await service.preview(now);
      if (!compiled.ok) throw new Error(compiled.issues.map((i) => i.code).join(", "));
      const shown = (h: GraphicsClip) => compiled.plan.captions.filter((c) => c.clipId === h.id).map((c) => [c.startFrame - clip.start, c.endFrame - clip.start, c.text]);
      const [left, right] = halves(now);
      // No word is lost between the halves, and each half's cues are where its words are now said: a half's first cue begins with the half.
      expect([...shown(left), ...shown(right)].map((c) => c[2]).join(" "), `the take moved by ${by} frames`).toBe(words);
      expect(shown(left), `the take moved by ${by} frames`).toEqual([[0, boundary, cues[0].text]]);
      expect(shown(right), `the take moved by ${by} frames`).toEqual(cues.slice(1).map((c, i, all) => [i === 0 ? boundary : c.start + by, i === all.length - 1 ? c.end : all[i + 1].start + by, c.text]));
      await personChange([{ op: "moveClip", clipId: voice.id, start: voice.start }]);
    }
  });

  it("keeps both scenes' captions with their takes when two takes swap places with Move clip earlier or later (#366)", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const speaking = speakingScenes(d);
    const at = speaking.findIndex((s, i) => i + 1 < speaking.length && voiceClip(d, s)!.start + voiceClip(d, s)!.duration <= voiceClip(d, speaking[i + 1])!.start);
    const [first, second] = [speaking[at], speaking[at + 1]];
    const shown = async (now: Production, scene: Scene) => {
      const compiled = await service.preview(now);
      if (!compiled.ok) throw new Error(compiled.issues.map((i) => i.code).join(", "));
      return compiled.plan.captions.filter((c) => c.clipId === captionClip(now, scene)!.id).map((c) => [c.startFrame - voiceClip(now, scene)!.start, c.endFrame - voiceClip(now, scene)!.start, c.text]);
    };
    const before = [await shown(d, first), await shown(d, second)];
    expect(before.every((cues) => cues.length > 0)).toBe(true);
    // The Studio's own command, on the later take, then back again.
    await personChange(planReorder(d, voiceClip(d, second)!.id, "earlier")!.ops);
    const now = await doc();
    expect(voiceClip(now, second)!.start).toBe(voiceClip(d, first)!.start);
    expect(voiceClip(now, first)!.start).toBeGreaterThan(voiceClip(now, second)!.start);
    // Each scene's caption goes with its take: every cue still shows its own words, from where its take says them.
    expect([await shown(now, first), await shown(now, second)]).toEqual(before);
    await personChange(planReorder(now, voiceClip(now, second)!.id, "later")!.ops);
    expect([await shown(await doc(), first), await shown(await doc(), second)]).toEqual(before);
  });

  it("says nothing about a narrated scene the person holds while nothing it depends on changed", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const scene = speakingScenes(await doc())[0];
    await personChange([{ op: "setSceneStatus", sceneId: scene.id, status: "final" }]);
    const { report } = await pass();
    expect(report.findings.filter((f) => f.sceneId === scene.id)).toEqual([]);
    expect((await doc()).stage).toBe("review");
  });

  it("buys nothing again for direction the engine never sends", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const bought = engine.requests.length;
    // ElevenLabs is sent no pitch shift, and an energy of neutral is what it is sent when none is set.
    await personChange([{ op: "setVoice", voice: { ...d.voice!, defaultDirection: { ...d.voice!.defaultDirection, pitchShift: 2, energy: "neutral" } } }]);
    const { report } = await pass();
    expect(engine.requests).toHaveLength(bought);
    expect(steps(report, "narrate").map((s) => s.outcome)).toEqual(speakingScenes(d).map(() => "reused"));
  });

  it("re-narrates every scene when the narration engine changes, and keeps research, verification and script", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const scenes = speakingScenes(d);
    const models = (await roles()).length;
    const bought = engine.requests.length;
    await personChange([{ op: "setVoice", voice: { ...d.voice!, engine: "local" } }]);
    const { report } = await pass({ narration: { installation: { elevenlabs: { configured: true }, local: { configured: true } } } });
    expect(engine.requests.length - bought).toBe(scenes.length);
    expect(ran(report, "narrate")).toEqual(scenes.map((s) => s.id));
    expect((await roles()).length).toBe(models);
    for (const kind of ["research", "verify-claim", "script", "revise-line"]) expect(ran(report, kind), kind).toEqual([]);
  });

  it("keeps what a take whose outcome is unknown reserved, says it may have been charged, and lets Resume try again", { timeout: 60_000 }, async () => {
    await ws.create();
    engine = new (class extends StandInNarrationEngine {
      override async narrate(request: NarrationRequest): Promise<NarrationTake> {
        this.requests.push(request);
        throw new NarrationError("transient", "no_answer", "ElevenLabs did not answer this narration in time", 0, { possiblyCharged: true });
      }
    })();
    const { run } = await pass();
    const d = await doc();
    const first = speakingScenes(d)[0];
    expect(run.state).toBe("failed");
    // Possibly charged, apart from what was charged, and counted against the cap all the same (#366).
    expect(run.budget.narrationCharacters).toBe(0);
    expect(run.budget.narrationUncertainCharacters).toBe(charactersFor(d, [first]));
    expect(remainingNarrationCharacters(run.budget)).toBe(100_000 - charactersFor(d, [first]));
    expect(run.budget.narrationReservations).toBeUndefined();
    expect(run.reason).toContain("it may have been charged");
    expect(run.reason).toContain("Resume tries again");
    engine = new StandInNarrationEngine({ plan: "creator" });
    await ledger().updateRun((r) => ({ ...r!, state: "running" }));
    const again = await pass();
    expect(again.run.state).toBe("idle");
    expect(engine.requests).toHaveLength(speakingScenes(await doc()).length);
  });

  it("settles a take kept before the server stopped from what was kept, and never buys it again", { timeout: 60_000 }, async () => {
    await ws.create();
    // The take is kept, and the server stops before its reservation is settled.
    const keep = Ledger.prototype.writeTake;
    const spy = vi.spyOn(Ledger.prototype, "writeTake").mockImplementationOnce(async function (this: Ledger, fp, take) {
      await keep.call(this, fp, take);
      throw new Error("the server stopped");
    });
    const failed = await pass();
    spy.mockRestore();
    expect(failed.run.state).toBe("failed");
    expect(engine.requests).toHaveLength(1);
    expect(Object.keys((await ledger().readRun())!.budget.narrationReservations ?? {})).toHaveLength(1);

    await ledger().updateRun((r) => ({ ...r!, state: "running" }));
    const { run, report } = await pass();
    const d = await doc();
    expect(run.state).toBe("idle");
    expect(engine.requests).toHaveLength(speakingScenes(d).length);
    expect(run.budget.narrationReservations).toBeUndefined();
    expect(run.budget.narrationCharacters).toBe(charactersFor(d, speakingScenes(d)));
    expect(report.findings.map((f) => f.code)).not.toContain("narration_outcome_unknown");
  });

  it("keeps a reservation whose take was never kept as charged, and says the outcome is not known", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass({ cap: null });
    await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, narrationCapCharacters: 100_000, narrationCharacters: 50, narrationReservations: { ["f".repeat(64)]: 50 } } }));
    const { run, report } = await pass();
    const d = await doc();
    expect(run.budget.narrationReservations).toBeUndefined();
    // The reservation whose take was never kept is possibly charged, never folded into what was charged (#366).
    expect(run.budget.narrationCharacters).toBe(charactersFor(d, speakingScenes(d)));
    expect(run.budget.narrationUncertainCharacters).toBe(50);
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "narration_outcome_unknown", severity: "info", message: expect.stringContaining("counted as possibly charged") }));
  });

  it("names the production in a kept take's file, so two productions never share one", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const names = (await readdir(service.generatedDir)).filter((n) => n.startsWith("narration-"));
    expect(names.length).toBe(speakingScenes(await doc()).length);
    for (const name of names) expect(name).toMatch(new RegExp(`^narration-${ID}-[0-9a-f]{24}\\.wav$`));
  });

  it("narrates nothing while a scene's title cannot be shown, and every scene once it can", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass({ cap: null });
    const scenes = speakingScenes(await doc());
    await personChange([{ op: "editScene", sceneId: scenes[0].id, patch: { title: "A title\twith a tab" } }]);
    await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, narrationCapCharacters: 100_000 } }));
    const { report } = await pass();
    expect(engine.requests).toHaveLength(0);
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "narration_waits_for_text", severity: "info" }));
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "unusable_text", severity: "material", sceneId: scenes[0].id }));
    expect(track(await doc(), STUDIO_TRACKS.narration)).toBeUndefined();
    await personChange([{ op: "editScene", sceneId: scenes[0].id, patch: { title: "A title" } }]);
    await pass();
    expect(engine.requests).toHaveLength(scenes.length);
  });

  it("keeps the other scenes narrated while one scene's title cannot be shown, and lays out nothing again once it can (#366)", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const scenes = speakingScenes(await doc());
    const bought = engine.requests.length;
    const placed = () => doc().then((now) => (track(now, STUDIO_TRACKS.narration)?.clips ?? []).map((c) => [c.sceneId, (c as AudioClip).source.mediaId, c.start]));
    const before = await placed();
    await personChange([{ op: "editScene", sceneId: scenes[0].id, patch: { title: "A title\twith a tab" } }]);
    const held = await pass();
    expect(engine.requests).toHaveLength(bought);
    // No other scene is laid out again, silent or otherwise, and every take stays where it was.
    expect(steps(held.report, "realize").filter((s) => s.outcome === "ran").map((s) => s.unit)).toEqual([]);
    expect(await placed()).toEqual(before);
    expect(held.report.findings).toContainEqual(expect.objectContaining({ code: "narration_waits_for_text", severity: "info", message: expect.stringContaining("the scenes already narrated keep their narration") }));
    expect(held.report.findings).toContainEqual(expect.objectContaining({ code: "unusable_text", severity: "material", sceneId: scenes[0].id }));
    await personChange([{ op: "editScene", sceneId: scenes[0].id, patch: { title: "A title" } }]);
    const fixed = await pass();
    expect(engine.requests).toHaveLength(bought);
    expect(steps(fixed.report, "realize").filter((s) => s.outcome === "ran").map((s) => s.unit)).toEqual([scenes[0].id]);
    expect(await placed()).toEqual(before);
  });

  it("fixes the voice again when an undo took it out, before placing takes on it", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const voice = (await doc()).voice;
    const bought = engine.requests.length;
    let n = 0;
    while ((await doc()).voice !== null) expect((await ws.store.undo(ID, { changeSetId: `u${++n}`, at: AT })).status).toBe("applied");
    await pressContinue();
    const { run } = await pass();
    expect(run.state).toBe("idle");
    expect(engine.requests).toHaveLength(bought);
    const d = await doc();
    expect(d.voice).toEqual(voice);
    for (const s of speakingScenes(d)) expect(voiceClip(d, s), s.id).toBeDefined();
  });

  it("narrates a chapter whose only open editorial finding is about a title, which is never narrated", { timeout: 60_000 }, async () => {
    await ws.create();
    const finding = { findings: [{ line: "T1", rubric: "factual-accuracy", severity: "material", problem: "The title states a fact.", fix: "Name the habit instead." }] };
    for (const nth of [1, 2, 3]) await writeFile(path.join(ws.fakeDir, `output-critic.${nth}.json`), JSON.stringify(finding));
    const { report } = await pass();
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "editorial_open", severity: "material" }));
    expect(report.findings.map((f) => f.code)).not.toContain("narration_waits_for_editorial");
    const d = await doc();
    expect(engine.requests).toHaveLength(speakingScenes(d).length);
    for (const s of speakingScenes(d)) expect(voiceClip(d, s), s.id).toBeDefined();
    expect(d.stage).not.toBe("review");
  });

  it("keeps the narration of the chapters not held when an editorial finding opens in a narrated production", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const chapterScenes = (doc: Production, c: number) => {
      const ids = new Set(doc.script!.chapters![c].sectionIds.flatMap((id) => doc.script!.sections.find((s) => s.id === id)!.lines.map((l) => l.id)));
      return speakingScenes(doc).filter((s) => s.scriptLineIds.some((id) => ids.has(id)));
    };
    // A claim correction rewrites a line of one chapter, whose review now keeps a finding open; the other chapter is clean.
    const cited = lines(d).find((l) => l.claimIds.includes(claimByText(d, "People who saw").id))!;
    const held = d.script!.chapters!.findIndex((c) => c.sectionIds.some((id) => d.script!.sections.find((s) => s.id === id)!.lines.some((l) => l.id === cited.id)));
    const clean = new Map(chapterScenes(d, 1 - held).map((s) => [s.id, voiceClip(d, s)!.source.mediaId]));
    expect(clean.size).toBeGreaterThan(0);
    await writeFile(path.join(ws.fakeDir, "output-critic.json"), JSON.stringify({ findings: [{ line: "L1", rubric: "repetition", severity: "material", problem: "The line restates the hook.", fix: "Say what changes in the evening instead." }] }));
    await writeFile(path.join(ws.fakeDir, "output-repairer.json"), JSON.stringify({ lines: [] }));
    await personChange([{ op: "upsertClaim", claim: sent(claimByText(d, "People who saw"), { text: "In one study of 40 adults, people who saw morning light soon after waking fell asleep earlier that night." }) }]);
    const bought = engine.requests.length;
    const { report } = await pass();
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "editorial_open", severity: "material" }));
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "narration_waits_for_editorial", severity: "info", message: expect.stringContaining("keep their narration") }));
    expect(engine.requests).toHaveLength(bought);
    const after = await doc();
    for (const [sceneId, mediaId] of clean) expect(voiceClip(after, after.storyboard!.scenes.find((s) => s.id === sceneId)!)?.source.mediaId, sceneId).toBe(mediaId);
    for (const s of chapterScenes(after, held)) expect(voiceClip(after, s), s.id).toBeUndefined();
  });

  it("checks a take against what it was asked to say, respellings and all", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass({ cap: null });
    const d = await doc();
    const scene = speakingScenes(d)[0];
    const word = said(d, scene).split(/\s+/).map((w) => w.replace(/^\p{P}+|\p{P}+$/gu, "")).find((w) => w.length > 3)!;
    const respelled = "ex-am-pul-la-ti-ra-do";
    await personChange([{ op: "setVoice", voice: { ...voiceSnapshot(NARRATION)!, engine: "elevenlabs", model: DEFAULT_NARRATION_MODELS.elevenlabs, defaultDirection: { rate: 1, pronunciations: { [word]: respelled } } } }]);
    await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, narrationCapCharacters: 100_000 } }));
    // The transcriber hears the respelling where the word was written.
    const respells: Transcriber = {
      ready: async () => ({ ok: true, identity: "respelling-transcriber" }),
      transcribe: async (file) => (await readTranscript(ws.store.root, ID, path.basename(path.dirname(file))))!.words.map((w) => (w.text.replace(/^\p{P}+|\p{P}+$/gu, "") === word ? respelled : w.text)).join(" "),
    };
    const { report } = await pass({ narration: { transcriber: respells } });
    const take = voiceClip(await doc(), scene)!.source.mediaId;
    const text = (await transcriptOf(take)).words.map((w) => (w.text.replace(/^\p{P}+|\p{P}+$/gu, "") === word ? respelled : w.text)).join(" ");
    // Against the words as written the take would count as a mismatch; against what was sent it is exact.
    expect(wordDifference(said(d, scene), text)).toBeGreaterThan(MAX_WORD_DIFFERENCE);
    expect(report.findings.filter((f) => f.code === "narration_mismatch" && f.sceneId === scene.id)).toEqual([]);
  });
});

const E2E_MISSING = FFMPEG_MISSING ?? (chromiumPath() ? null : "Chromium is not installed for Puppeteer");

describe.skipIf(E2E_MISSING)(`a real narrated render${E2E_MISSING ? ` (skipped: ${E2E_MISSING})` : ""}`, () => {
  it("mixes every take into a video that passes its export profile and the render check, audibly, and reaches review", { timeout: 300_000 }, async () => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { symlink } = await import("node:fs/promises");
    const { createRenderPipeline } = await import("@/lib/video/render/pipeline");
    const { RenderJobs } = await import("@/lib/video/render/jobs");
    const { toolPath } = await import("@/lib/video/media/tools");
    // The bundled fonts are read from the app's node_modules, relative to the working folder.
    const cwd = process.cwd();
    await symlink(path.join(cwd, "node_modules"), path.join(ws.workdir, "node_modules"));
    process.chdir(ws.workdir);
    // As the app does, the pipeline reads the takes' transcripts from the store: without them no take is heard.
    const renders = new RenderJobs({ root: path.join(ws.workdir, "video-renders-real"), pipeline: createRenderPipeline({ media: ws.media, storeRoot: ws.store.root }), backoff: () => 0 });
    await renders.start();
    try {
      service = new ProductionService(ws.store, ws.media, renders);
      await ws.create();
      const { report, run } = await pass({ realRenderCheck: true });
      expect(run.state).toBe("idle");
      expect(report.findings.filter((f) => f.severity === "material")).toEqual([]);
      expect(ran(report, "check-render")).toEqual([ID]);
      const d = await doc();
      expect(d.stage).toBe("review");
      expect(speakingScenes(d).every((s) => voiceClip(d, s))).toBe(true);

      // The takes are in the exported sound: the stand-in speaks a tone at about -29 dBFS, normalised to the profile's loudness; silence reads near -91.
      const videos = (await readdir(path.join(ws.workdir, "video-renders-real"), { recursive: true })).filter((f) => String(f).endsWith("video.mp4"));
      expect(videos).toHaveLength(1);
      const { stderr } = await promisify(execFile)(toolPath("ffmpeg")!, ["-hide_banner", "-i", path.join(ws.workdir, "video-renders-real", String(videos[0])), "-af", "volumedetect", "-vn", "-f", "null", "-"]);
      const max = Number(/max_volume: (-?[\d.]+) dB/.exec(stderr)?.[1]);
      expect(max).toBeGreaterThan(-40);
    } finally {
      process.chdir(cwd);
      renders.stop();
      await renders.idle();
    }
  });

  it("fails the render check where a placed take is not heard in the export (#366)", { timeout: 300_000 }, async () => {
    const { symlink } = await import("node:fs/promises");
    const { createRenderPipeline } = await import("@/lib/video/render/pipeline");
    const { RenderJobs } = await import("@/lib/video/render/jobs");
    const cwd = process.cwd();
    await symlink(path.join(cwd, "node_modules"), path.join(ws.workdir, "node_modules"));
    process.chdir(ws.workdir);
    // A pipeline built without the store folder reads no transcripts, so it leaves every take out of the mix: the export is silent.
    const renders = new RenderJobs({ root: path.join(ws.workdir, "video-renders-real"), pipeline: createRenderPipeline({ media: ws.media }), backoff: () => 0 });
    await renders.start();
    try {
      service = new ProductionService(ws.store, ws.media, renders);
      await ws.create();
      const { report } = await pass({ realRenderCheck: true });
      expect(ran(report, "check-render")).toEqual([ID]);
      const d = await doc();
      const silent = report.findings.filter((f) => f.code === "narration_silent");
      expect(silent.map((f) => [f.sceneId, f.severity])).toEqual(speakingScenes(d).map((s) => [s.id, "material"]));
      expect(d.stage).not.toBe("review");
    } finally {
      process.chdir(cwd);
      renders.stop();
      await renders.idle();
    }
  });
});

describe("narration with the local engine (#349)", () => {
  it("narrates every scene through a loopback speech server, times its words by alignment, and reuses each take without recording it twice", { timeout: 60_000 }, async () => {
    // A stand-in speech server on 127.0.0.1: 300 ms of tone a word, its pitch drawn from the text, so no two scenes share audio.
    const inputs: string[] = [];
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const input = (JSON.parse(body) as { input: string }).input;
      inputs.push(input);
      const pitch = 180 + (createHash("sha256").update(input).digest().readUInt16BE(0) % 200);
      const samples = new Int16Array(input.split(" ").length * 300 * 24);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.round(800 * Math.sin((2 * Math.PI * pitch * i) / 24_000));
      res.writeHead(200, { "content-type": "audio/wav" }).end(writeWav(samples, 24_000));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      // whisper.cpp stood in for: it hears the last text sent in lowercase without punctuation, misses every seventh word and runs the third and fourth together.
      const timing: WordTranscriber = {
        readiness: () => ({ ok: true, identity: "stand-in-whisper" }),
        words: async () => {
          const heard = inputs.at(-1)!.split(" ").map((w, i) => ({ text: w.toLowerCase().replace(/[.,!?;:]/gu, ""), startMs: i * 300, endMs: i * 300 + 280 }));
          if (heard.length > 4) heard.splice(2, 2, { text: `${heard[2].text}${heard[3].text}`, startMs: heard[2].startMs, endMs: heard[3].endMs });
          return heard.filter((_, i) => i % 7 !== 6);
        },
      };
      const env = { CREATORBRIO_LOCAL_NARRATION_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
      const local = { installation: narrationInstallation(env, timing), engine: (name: "elevenlabs" | "local") => engineFor(name, env, { transcriber: timing }) };
      expect(local.installation.local).toEqual({ configured: true });
      await ws.create("Explain why morning light helps you sleep");
      const { run, report } = await pass({ brand: { engine: "local", voiceId: "af_heart" }, narration: local });
      expect(run.state).toBe("idle");
      const d = await doc();
      expect(d.voice).toMatchObject({ engine: "local", model: DEFAULT_NARRATION_MODELS.local, voiceId: "af_heart" });
      const scenes = speakingScenes(d);
      expect(scenes.length).toBeGreaterThan(1);
      expect(inputs).toEqual(scenes.map((s) => said(d, s)));
      for (const scene of scenes) {
        const clip = voiceClip(d, scene)!;
        expect(clip, scene.id).toBeDefined();
        // The alignment named exactly the scene's words, which the captions show.
        expect((await transcriptOf(clip.source.mediaId)).words.map((w) => w.text)).toEqual(said(d, scene).split(" "));
        expect(cuesOf(captionClip(d, scene)).map((c) => c.text).join(" ")).toBe(said(d, scene));
      }
      // A local engine charges nothing, and each take was checked against its words.
      expect(run.budget.narrationCharacters).toBe(0);
      expect(steps(report, "check-narration").map((s) => s.outcome)).toEqual(scenes.map(() => "ran"));
      expect(report.findings.filter((f) => f.severity === "material")).toEqual([]);
      expect(d.stage).toBe("review");

      // Unchanged, the next pass asks the server for nothing, records nothing again and commits nothing.
      const again = await pass({ brand: { engine: "local", voiceId: "af_heart" }, narration: local });
      expect(inputs).toHaveLength(scenes.length);
      expect(steps(again.report, "narrate").map((s) => s.outcome)).toEqual(scenes.map(() => "reused"));
      expect(again.report.committedChangeSets).toBe(0);
      const records = (await ledger().listSteps()).filter((r) => r.kind === "narrate");
      expect(records.map((r) => r.unit).sort()).toEqual(scenes.map((s) => s.id).sort());
      expect(records.every((r) => r.status === "succeeded" && r.model === `local:${DEFAULT_NARRATION_MODELS.local}`)).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("never stops a local take at the narration cap, which bounds only what an engine may charge, and still stops ElevenLabs at it (#349)", { timeout: 60_000 }, async () => {
    await ws.create();
    // Charges nothing, as the local engine does.
    engine = new (class extends StandInNarrationEngine {
      override async narrate(request: NarrationRequest): Promise<NarrationTake> {
        const take = await super.narrate(request);
        return { ...take, provenance: { ...take.provenance, characters: 0 } };
      }
    })({ plan: "creator" });
    const installation = { elevenlabs: { configured: true }, local: { configured: true } };
    const local = { cap: 5, brand: { engine: "local" as const, voiceId: "af_heart" }, narration: { installation } };
    // A cap far below one scene's characters.
    const first = await pass(local);
    const scenes = speakingScenes(await doc());
    expect(first.run.state).toBe("idle");
    expect(engine.requests).toHaveLength(scenes.length);
    expect(first.run.budget.narrationCharacters).toBe(0);
    // The whole cap already charged (by ElevenLabs, say): another local voice is narrated all the same.
    await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, narrationCharacters: 5 } }));
    await personChange([{ op: "setVoice", voice: { ...(await doc()).voice!, voiceId: "af_bella" } }]);
    const again = await pass(local);
    expect(again.run.state).toBe("idle");
    expect(engine.requests).toHaveLength(scenes.length * 2);
    // An ElevenLabs voice is held to the same cap, as before: nothing is sent.
    await personChange([{ op: "setVoice", voice: { ...(await doc()).voice!, engine: "elevenlabs", voiceId: "voice-1", model: DEFAULT_NARRATION_MODELS.elevenlabs! } }]);
    const paid = await pass(local);
    expect(paid.run).toMatchObject({ state: "budget_exhausted", reason: expect.stringMatching(/^narrating scene \d+ takes about \d+ characters, more than the 0 left of the narration budget/) });
    expect(engine.requests).toHaveLength(scenes.length * 2);
  });

  it("holds nothing of the cap for a local take and never counts one the server stopped during as possibly charged, since the engine charges nothing (#366)", { timeout: 60_000 }, async () => {
    await ws.create();
    // The speech server never answers the first take, and CreatorBrio stops with it out.
    const held = new (class extends StandInNarrationEngine {
      override async narrate(request: NarrationRequest): Promise<NarrationTake> {
        this.requests.push(request);
        return new Promise<NarrationTake>(() => undefined);
      }
    })();
    engine = held;
    const local = { brand: { engine: "local" as const, voiceId: "af_heart" }, narration: { installation: { elevenlabs: { configured: true }, local: { configured: true } } } };
    void pass(local);
    for (let i = 0; i < 1000 && held.requests.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(held.requests).toHaveLength(1);
    const out = (await ledger().readRun())!.budget;
    expect(Object.values(out.narrationReservations ?? {})).toEqual([0]);
    expect(remainingNarrationCharacters(out)).toBe(100_000);
    // Restarted, the person presses Resume: the take is narrated again, and nothing says it may have been charged.
    engine = new StandInNarrationEngine({ plan: "creator" });
    await ledger().updateRun((r) => ({ ...r!, state: "running" }));
    const { run, report } = await pass(local);
    expect(run.state).toBe("idle");
    expect((await doc()).voice).toMatchObject({ engine: "local" });
    expect(run.budget.narrationReservations).toBeUndefined();
    expect(run.budget.narrationUncertainCharacters ?? 0).toBe(0);
    expect(report.findings.map((f) => f.code)).not.toContain("narration_outcome_unknown");
    expect(JSON.stringify(report.findings)).not.toMatch(/possibly charged|Try once more/i);
  });
});

describe.skipIf(FFMPEG_MISSING)(`the WAV probe stand-in${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  it("reports exactly what ffprobe reports for the stand-in engine's takes", async () => {
    const { probeFile } = await vi.importActual<typeof import("@/lib/video/media/facts")>("@/lib/video/media/facts");
    const { probeWav } = await import("./helpers/probe-stand-in");
    const take = await new StandInNarrationEngine().narrate({ text: "Most of us blame a bad night on the night itself.", voiceId: "v", direction: { rate: 1 }, usage: "personal", previousText: null, nextText: null });
    const file = path.join(ws.workdir, "take.wav");
    await writeFile(file, take.wav);
    expect(await probeWav(file)).toEqual(await probeFile(file));
    expect((await readdir(ws.workdir)).includes("take.wav")).toBe(true);
  });
});

it("keeps every pause of a video started before #600, also where its voice left no silence", { timeout: 60_000 }, async () => {
  await ws.create("Explain why morning light helps you sleep");
  await targetTheNarrationMeets();
  // A voice that never stops between two words.
  const spoken = engine;
  engine = { name: spoken.name, capabilities: spoken.capabilities, preflight: () => spoken.preflight(), narrate: async (request: NarrationRequest) => {
    const take = await spoken.narrate(request);
    return { ...take, wav: writeWav(Int16Array.from({ length: Math.round((take.durationMs / 1000) * take.sampleRate) }, (_, i) => Math.round(Math.sin(i / 9) * 8_000)), take.sampleRate) };
  } } as unknown as typeof engine;
  await pass();
  const scene = speakingScenes(await doc()).find((s) => s.scriptLineIds.length > 1)!;
  const voices = async () => ownedClips(await doc(), scene.id).map((o) => o.clip as Clip).filter((c) => c.kind === "audio").sort((a, b) => a.start - b.start);
  expect(await voices()).toHaveLength(1);
  await personChange([{ op: "editScene", sceneId: scene.id, patch: { cut: { ...scene.cut, pauses: [{ lineId: scene.scriptLineIds[0], ms: 2_000 }] } } }]);
  await pass();
  const [first, second, ...more] = await voices();
  expect(more).toHaveLength(0);
  expect(second.start - first.start - first.duration).toBe(2 * (await doc()).format.fps);
});

describe("a run narrated by Eleven v4 (#510)", () => {
  const V4: BrandNarration = { ...NARRATION, model: "eleven_v4" };
  const spanMs = (d: Production, scene: Scene) => {
    const owned = ownedClips(d, scene.id).map((o) => o.clip as Clip);
    return Math.max(...owned.map((c) => c.start + c.duration)) - Math.min(...owned.map((c) => c.start));
  };
  const takeUs = async (d: Production, scene: Scene) => (await ws.media.get(voiceClip(d, scene)!.source.mediaId))!.facts.durationUs!;

  it("pauses between scenes by what follows, sends a line's tone without captioning it, and buys only the scene it changed", { timeout: 60_000 }, async () => {
    await ws.create("Explain why morning light helps you sleep");
    await targetTheNarrationMeets();
    await pass({ brand: V4 });
    let d = await doc();
    expect(d.voice).toMatchObject({ engine: "elevenlabs", model: "eleven_v4" });
    const scenes = speakingScenes(d);
    const tails = scenes.map((s) => joinTailMs(d, s.id));
    expect(tails.at(-1)).toBe(JOIN_TAIL_MS.end);
    expect(new Set(tails).size).toBeGreaterThan(1);
    for (const [i, scene] of scenes.entries()) expect(spanMs(d, scene), scene.id).toBe(framesFor(d, Math.ceil((await takeUs(d, scene)) / 1000) + tails[i]));
    const bought = engine.requests.length;
    expect(bought).toBe(scenes.length);

    const line = lines(d).find((l) => scenes[1].scriptLineIds.includes(l.id))!;
    await personChange([{ op: "editScriptLine", lineId: line.id, delivery: { rate: 1, tone: "dry" } }]);
    await pass({ brand: V4 });
    d = await doc();
    expect(engine.requests).toHaveLength(bought + 1);
    expect(engine.requests.at(-1)!.direction.tones).toEqual([{ atWordIndex: 0, tone: "dry" }]);
    expect(cuesOf(captionClip(d, scenes[1])).map((c) => c.text).join(" ")).toBe(said(d, scenes[1]));
    expect((await compiledCaptions(d, scenes[1])).text).not.toMatch(/dry|\[/);
    await pass({ brand: V4 });
    expect(engine.requests).toHaveLength(bought + 1);
  });

  it("holds the cues' characters against the cap before a scene is sent (#512)", { timeout: 60_000 }, async () => {
    await ws.create("Explain why morning light helps you sleep");
    await targetTheNarrationMeets();
    await pass({ cap: null, brand: V4 });
    const scene = speakingScenes(await doc())[0];
    const line = lines(await doc()).find((l) => scene.scriptLineIds.includes(l.id))!;
    await personChange([{ op: "editScriptLine", lineId: line.id, delivery: { rate: 1, tone: "dry" } }]);
    const d = await doc();
    const words = [...narrationText(d, scene, narratableClaimIds(d))].length;
    // Room for the words and not for the tone's cue: nothing may be sent.
    await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, narrationCapCharacters: words } }));
    const { run } = await pass({ brand: V4 });
    expect(run).toMatchObject({ state: "budget_exhausted", reason: expect.stringContaining("more than the") });
    expect(engine.requests).toHaveLength(0);
  });

  it("pauses by what comes next: a line running on, a quoted scene, a new chapter, the end (#512)", () => {
    const scene = (id: string, line: string) => ({ id, scriptLineIds: [line] });
    const section = (id: string, line: string, anchor?: object) => ({ id, lines: [{ id: line, text: "Words.", speaker: "narrator", ...(anchor ? { spoken: anchor } : {}) }] });
    const document = {
      script: { sections: [section("s1", "l1"), section("s2", "l2", { mediaId: "m", fromWordId: "a", toWordId: "b" }), section("s3", "l3"), section("s4", "l4"), section("s5", "l5")], chapters: [{ id: "c1", sectionIds: ["s1", "s2", "s3", "s4"] }, { id: "c2", sectionIds: ["s5"] }] },
      storyboard: { scenes: [scene("a", "l1"), scene("b", "l2"), scene("c", "l3"), scene("d", "l4"), scene("e", "l5")] },
    } as unknown as Production;
    expect(["a", "b", "c", "d", "e"].map((id) => joinTailMs(document, id))).toEqual([JOIN_TAIL_MS.dialogue, JOIN_TAIL_MS.runsOn, JOIN_TAIL_MS.runsOn, JOIN_TAIL_MS.chapter, JOIN_TAIL_MS.end]);
  });

  it("does not send a charged request again because its tone's cue has new words (#601)", { timeout: 60_000 }, async () => {
    await ws.create("Explain why morning light helps you sleep");
    await targetTheNarrationMeets();
    await pass({ brand: V4 });
    const [scene] = speakingScenes(await doc());
    const line = lines(await doc()).find((l) => scene.scriptLineIds.includes(l.id))!;
    await personChange([{ op: "editScriptLine", lineId: line.id, delivery: { rate: 1, tone: "dry" } }]);
    const d = await doc();
    const l = ledger();
    const [made] = (await l.listSteps()).filter((r) => r.kind === "narrate" && r.unit === scene.id);
    const earlier = fingerprint({ kind: "narrate", unit: scene.id, inputs: earlierNarrateInputs("elevenlabs", d.voice!, sectionDirection(d.voice!, d, scene, narratableClaimIds(d)), said(d, scene))! });
    await l.writeStep({ ...made, ...earlier, status: "failed", proposal: undefined, outputs: { code: "audio_invalid", failure: "permanent", charged: "37" } });
    const bought = engine.requests.length;
    const { report } = await pass({ brand: V4 });
    expect(engine.requests).toHaveLength(bought);
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "narration_take_failed", sceneId: scene.id, message: expect.stringContaining("charged 37 characters") }));
  });

  it("keeps every take a v4 voice was bought before, and the pauses it was laid out with, and buys nothing again", { timeout: 60_000 }, async () => {
    await ws.create("Explain why morning light helps you sleep");
    await targetTheNarrationMeets();
    await pass({ brand: V4 });
    const before = await doc();
    const scenes = speakingScenes(before);
    // The records as they were written before #510: the same takes, named by text to speech's request.
    const l = ledger();
    for (const record of (await l.listSteps()).filter((r) => r.kind === "narrate")) {
      const scene = scenes.find((s) => s.id === record.unit)!;
      const earlier = earlierNarrateInputs("elevenlabs", before.voice!, sectionDirection(before.voice!, before, scene, narratableClaimIds(before)), said(before, scene))!;
      await l.writeStep({ ...record, ...fingerprint({ kind: "narrate", unit: scene.id, inputs: earlier }) });
      await rm(path.join(ws.workdir, "video", ID, "autopilot", "steps", `${record.fingerprint}.json`));
    }
    const bought = engine.requests.length;
    const { report } = await pass({ brand: V4 });
    expect(engine.requests).toHaveLength(bought);
    expect(steps(report, "narrate").map((s) => s.outcome)).toEqual(scenes.map(() => "reused"));
    const d = await doc();
    for (const scene of scenes) {
      expect(voiceClip(d, scene)!.source.mediaId).toBe(voiceClip(before, scene)!.source.mediaId);
      expect(spanMs(d, scene)).toBe(framesFor(d, Math.ceil((await takeUs(d, scene)) / 1000) + NARRATION_TAIL_MS));
    }
  });
});
