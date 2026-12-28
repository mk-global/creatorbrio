import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

// The pictures automatic production chooses for a video made from footage (#513): a frame held while the narrator reads
// a reaction, with motion before and after it, and a few original words on a card. The library is the synthetic fixture,
// the model the stand-in CLI, the narration engine the stand-in; only the last test needs FFmpeg.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { clearestMoment, measureBlur, momentsOf, stretchAround, type FrameMeasurer } from "@/lib/video/autopilot/held-frames";
import { digest } from "@/lib/video/autopilot/fingerprint";
import type { RunRecord } from "@/lib/video/autopilot/types";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { layoutPictures, lineTimes, type PictureLayout, type SceneShot, type ShownPicture } from "@/lib/video/autopilot/picture-layout";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { isScriptProposal, type NarratableClaim, type ScriptProposal } from "@/lib/video/autopilot/script";
import { ProductionService } from "@/lib/video/autopilot/service";
import { parseSourceScript, sourceOffer, SOURCE_SCRIPT_SCHEMA, SOURCE_SCRIPT_SYSTEM_PROMPT } from "@/lib/video/autopilot/source-script";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { toolPath } from "@/lib/video/media/tools";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import type { NarrationRequest } from "@/lib/video/narration/types";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import { DEFAULT_FOCUS, framingFor } from "@/lib/video/still-motion";
import type { Clip, Production, SourceRange, StillClip, VideoClip } from "@/types/production";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { FFMPEG_MISSING, registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const CLIP = FIXTURE_MEDIA.clip;
const DAWN = "The signal came back at dawn.";
const DOOR = "Open the door, Theo.";
const AGAIN = "If we open it, we can’t close it again.";
const LAST = "Then we don’t close it.";
/** "dawn." ends at 1.92 s, in the shot from 0 to 4 s; the frame held by default is a fifth of a second later. */
const DAWN_ENDS = 1_920_000;
const DAWN_FRAME = DAWN_ENDS + 200_000;

const library = createSourceLibrary(fixtureSnapshot());
const analysis = library.analysis(CLIP)!;

// --- The answer ------------------------------------------------------------------------------------------------

const CLAIMS: NarratableClaim[] = [
  { ref: "C1", id: "claim-dawn", text: "Someone says the signal came back at dawn.", basis: "assessed" },
  { ref: "C2", id: "claim-mine", text: "The person's own note.", basis: "person" },
];
const DAWN_SPAN = library.resolveChunkQuote(library.researchDocuments(COLLECTION)[0].id, DAWN)!;
const OFFER = sourceOffer([{ claimId: "claim-dawn", passages: [{ quote: DAWN, span: DAWN_SPAN }] }], () => true);
const SPOKEN = "At dawn a signal that had gone silent for weeks comes back, and nobody in the room says what they think of it.";
const HOLD = { kind: "hold", claim: "C1", words: "came back at dawn", move: "push-in", purpose: "Whether this is good news to them." };

function parsedWith(picture: unknown) {
  const line = (p: unknown) => ({ text: SPOKEN, claims: ["C1"], tone: null, picture: p });
  const answer = {
    hooks: [{ text: SPOKEN, technique: "story", rationale: "Opens on the return." }],
    chapters: [
      { title: "The return", sections: [{ kind: "narrator", role: "hook", lines: [line(picture), line(null)] }] },
      { title: "The answer", sections: [{ kind: "narrator", role: "summary", lines: [line(null)] }] },
    ],
  };
  const parsed = parseSourceScript(answer, CLAIMS, OFFER, library, COLLECTION, { wpm: 150, targetMs: { min: 1_000, max: 600_000 } }, { maxDurationMs: 3_600_000, fps: 30 });
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.proposal;
}
const pictureOf = (p: ScriptProposal) => p.chapters[0].sections[0].lines[0].picture;

describe("a line's picture in the writer's answer", () => {
  it("keeps a hold as the words' own place in the footage and the moment just after them", () => {
    const words = library.searchText("came back at dawn", { collectionId: COLLECTION })[0].range;
    expect(pictureOf(parsedWith(HOLD))).toEqual({ kind: "hold", source: words, frameUs: DAWN_FRAME, move: "push-in", purpose: HOLD.purpose });
    // A line without one holds nothing at all, as a line written before pictures existed.
    expect(parsedWith(null).chapters[0].sections[0].lines[0]).toEqual({ text: SPOKEN, claimIds: ["claim-dawn"] });
  });

  it("takes the claim's passage when the words are not in it, or none are given", () => {
    for (const words of [null, "", "open the door", 7]) expect(pictureOf(parsedWith({ ...HOLD, words }))).toMatchObject({ source: DAWN_SPAN.range, frameUs: DAWN_FRAME });
  });

  it("keeps a card's words", () => {
    expect(pictureOf(parsedWith({ kind: "card", text: "  Good news, or a warning? " }))).toEqual({ kind: "card", text: "Good news, or a warning?" });
  });

  it.each([
    ["an unknown claim", { ...HOLD, claim: "C9" }],
    ["a claim with no passage", { ...HOLD, claim: "C2" }],
    ["an unknown move", { ...HOLD, move: "spin" }],
    ["no purpose", { ...HOLD, purpose: " " }],
    ["a purpose too long", { ...HOLD, purpose: "x".repeat(201) }],
    ["a card too long", { kind: "card", text: "x".repeat(61) }],
    ["a card with a number, which reads as a fact", { kind: "card", text: "After 21 days" }],
    ["a card a title cannot show", { kind: "card", text: "Two\nlines" }],
    ["an empty card", { kind: "card", text: "" }],
    ["another kind", { kind: "drawing", text: "A door" }],
    ["something that is not a picture", "hold"],
  ])("leaves out %s and keeps the script", (_, picture) => {
    expect(parsedWith(picture)).toEqual(parsedWith(null));
  });

  it("is checked again when the script is read back, and is never on a quoted line", () => {
    const known = new Set(CLAIMS.map((c) => c.id));
    const kept = parsedWith(HOLD);
    expect(isScriptProposal(JSON.parse(JSON.stringify(kept)), known)).toBe(true);
    const withPicture = (picture: unknown) => {
      const copy = structuredClone(kept);
      (copy.chapters[0].sections[0].lines[0] as { picture?: unknown }).picture = picture;
      return copy;
    };
    const hold = pictureOf(kept)!;
    for (const bad of [null, {}, { ...hold, frameUs: -1 }, { ...hold, frameUs: 1.5 }, { ...hold, move: "spin" }, { ...hold, extra: 1 }, { kind: "card", text: "x".repeat(61) }]) expect(isScriptProposal(withPicture(bad), known)).toBe(false);
    expect(isScriptProposal(withPicture({ kind: "card", text: "Which one is it?" }), known)).toBe(true);
    const quoted = structuredClone(kept);
    quoted.chapters[0].sections[0] = { role: "hook", kind: "dialogue", lines: [{ text: DAWN_SPAN.text, claimIds: ["claim-dawn"], quote: { quotation: DAWN, spoken: DAWN_SPAN.anchor, range: DAWN_SPAN.range } }] };
    expect(isScriptProposal(quoted, known)).toBe(true);
    quoted.chapters[0].sections[0].lines[0].picture = hold;
    expect(isScriptProposal(quoted, known)).toBe(false);
  });

  it("is asked for on every narrator line, and the writer is told it has seen no picture", () => {
    const [narrator, dialogue] = SOURCE_SCRIPT_SCHEMA.properties.chapters.items.properties.sections.items.anyOf;
    expect(narrator.properties.lines.items.required).toContain("picture");
    expect(dialogue.properties.lines.items.required).not.toContain("picture");
    expect(SOURCE_SCRIPT_SYSTEM_PROMPT).toContain("You have read words, not seen pictures");
  });
});

// --- The frame ---------------------------------------------------------------------------------------------------

describe("the frame a hold shows", () => {
  const range = (inS: number, outS: number) => ({ inUs: inS * 1_000_000, outUs: outS * 1_000_000 });

  it("is just after the words, in the shot they end in and away from its cuts", () => {
    expect(momentsOf(analysis, range(1, 2))).toEqual([2_200_000, 2_000_000, 2_400_000, 2_600_000, 2_800_000]);
    // Words that run up to the cut at 4 s: the frame stays in their shot, clear of the cut.
    expect(momentsOf(analysis, range(3, 4))).toEqual([3_700_000]);
    expect(momentsOf(analysis, range(3.5, 4.1))).toEqual([4_300_000, 4_500_000, 4_700_000, 4_900_000]);
    // A shot too short for the margin is held in its middle.
    expect(momentsOf({ ...analysis, shots: [{ id: "s", startUs: 1_000_000, endUs: 1_400_000 }] }, range(1, 1.2))).toEqual([1_200_000]);
  });

  it("plays beside film of its own shot only, and never the film's silent ends", () => {
    expect(stretchAround(analysis, 5_000_000)).toEqual(range(4, 8));
    const words = analysis.transcript.words;
    expect(stretchAround(analysis, 2_000_000)).toEqual({ inUs: words[0].startUs, outUs: 4_000_000 });
    expect(stretchAround(analysis, 23_000_000)).toEqual({ inUs: 20_000_000, outUs: 23_000_000 });
  });

  it("is the clearest measured, and the default when nothing can be measured", async () => {
    const { signal } = new AbortController();
    const pick = (measure: FrameMeasurer, file: string | null = "/preview.mp4") => clearestMoment([10, 20, 30], file, measure, signal);
    expect(await pick(async () => [5, 4, 3])).toBe(30);
    expect(await pick(async () => [3, 3, 3])).toBe(10);
    expect(await pick(async () => [null, 9, null])).toBe(20);
    expect(await pick(async () => [null, null, null])).toBe(10);
    expect(await pick(async () => { throw new Error("FFmpeg is not installed"); })).toBe(10);
    const never = vi.fn<FrameMeasurer>();
    expect(await pick(never, null)).toBe(10);
    expect(never).not.toHaveBeenCalled();
  });

  it.skipIf(FFMPEG_MISSING !== null)("is measured by FFmpeg: a sharp picture over a blurred one, and a black one says nothing", { timeout: 60_000 }, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-blur-test-"));
    try {
      const file = path.join(dir, "it's a clip.mp4");
      const source = (s: string) => ["-f", "lavfi", "-i", s];
      await promisify(execFile)(toolPath("ffmpeg")!, ["-nostdin", "-v", "error", ...source("testsrc2=s=640x360:r=24:d=1"), ...source("testsrc2=s=640x360:r=24:d=1"), ...source("color=black:s=640x360:r=24:d=1"), "-filter_complex", "[0:v]gblur=sigma=8[b];[b][1:v][2:v]concat=n=3:v=1:a=0", "-pix_fmt", "yuv420p", file]);
      const [blurred, sharp, black] = await measureBlur(file, [500_000, 1_500_000, 2_500_000], new AbortController().signal);
      expect(sharp).toBeLessThan(blurred!);
      expect(black).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// --- The layout ----------------------------------------------------------------------------------------------------

const FPS = 30;
const hold = (frameUs: number, stretch: [number, number], mediaId = CLIP): ShownPicture => ({ kind: "hold", mediaId, frameUs, stretch: { inUs: stretch[0] * 1_000_000, outUs: stretch[1] * 1_000_000 }, framing: () => [] });
const card: ShownPicture = { kind: "card", text: "Which one is it?" };
const OTHER = "f".repeat(64);
/** Other footage is always there, each piece from a place of its own. */
function layout(seconds: number, pictures: Array<[from: number, to: number, shows: ShownPicture]>, film?: PictureLayout["film"], avoid: SourceRange[] = []) {
  let next = 0;
  return layoutPictures({
    fps: FPS,
    frames: Math.round(seconds * FPS),
    pictures: pictures.map(([from, to, shows]) => ({ from: Math.round(from * FPS), to: Math.round(to * FPS), shows })),
    longest: 180,
    pieces: (frames) => {
      const count = Math.ceil(frames / 180);
      return Array.from({ length: count }, (_, i) => Math.floor((frames * (i + 1)) / count) - Math.floor((frames * i) / count));
    },
    avoid: () => avoid,
    film: film ?? ((frames) => ({ kind: "film", frames, source: { mediaId: OTHER, inUs: next, outUs: (next += framesToSourceSpanUs(frames, FPS)) } })),
  });
}
/** Each shot as its kind and seconds: "up" and "on" are the held shot's own footage, "film" any other. */
const shape = (shots: SceneShot[] | null) =>
  shots?.map((s, i) => {
    const beside = (o?: SceneShot) => (o?.kind === "hold" ? o.frameUs : null);
    const kind = s.kind !== "film" || s.source.mediaId === OTHER ? s.kind : s.source.outUs === beside(shots[i + 1]) ? "up" : s.source.inUs === beside(shots[i - 1]) ? "on" : "stray";
    return `${kind} ${Number((s.frames / FPS).toFixed(2))}`;
  }) ?? null;

describe("a scene laid out around its pictures", () => {
  const roomy = hold(20_000_000, [10, 30]);
  it.each<[string, number, Parameters<typeof layout>[1], string[]]>([
    ["a hold in the middle: its shot runs up to it and on from it", 12, [[4, 8, roomy]], ["up 4", "hold 4", "on 4"]],
    ["a hold at the start", 10, [[0, 4, roomy]], ["hold 4", "on 6"]],
    ["a hold at the end, to the scene's last frame", 10, [[6, 10, roomy]], ["up 6", "hold 4"]],
    ["a short last line: the hold starts early enough to be seen", 10, [[8.5, 10, roomy]], ["film 1", "up 6", "hold 3"]],
    ["a long line: motion comes back while it is still said", 12, [[1, 11, roomy]], ["up 1", "hold 6", "on 5"]],
    ["a scene shorter than a hold", 2, [[0, 2, roomy]], ["hold 2"]],
    ["a shot with little room: other footage fills the rest", 14, [[5, 9, hold(20_000_000, [18, 21.5])]], ["film 3", "up 2", "hold 4", "on 1.5", "film 3.5"]],
    ["a shot too short to move: it is only held", 12, [[4, 8, hold(20_000_000, [19.5, 20.5])]], ["film 4", "hold 4", "film 4"]],
    ["a sliver left before: the held shot gives way", 12, [[3, 6, hold(20_000_000, [17.5, 40])]], ["film 0.8", "up 2.2", "hold 3", "on 6"]],
    ["slivers nothing can give way to: the hold lasts longer", 9, [[1.5, 5.5, hold(20_000_000, [19, 21])]], ["up 1", "hold 4.5", "on 1", "film 2.5"]],
    ["gaps too short to see: the hold covers them", 5, [[0.5, 4.5, roomy]], ["hold 5"]],
    ["two holds with motion between", 20, [[2, 6, roomy], [12, 16, hold(50_000_000, [40, 60])]], ["up 2", "hold 4", "on 3", "up 3", "hold 4", "on 4"]],
    ["two holds side by side, to compare", 10, [[1, 5, roomy], [5, 9, hold(50_000_000, [40, 60])]], ["up 1", "hold 4", "hold 4", "on 1"]],
    ["two crowded holds: the first is kept", 12, [[2, 4, roomy], [4, 8, hold(50_000_000, [40, 60])]], ["up 2", "hold 3", "on 6", "film 1"]],
    ["two holds of one shot: it plays on from the first, never twice", 20, [[2, 6, hold(20_000_000, [18, 26])], [12, 16, hold(22_000_000, [18, 26])]], ["up 2", "hold 4", "on 2", "film 4", "hold 4", "on 4"]],
    ["a card, between other footage", 12, [[4, 7, card]], ["film 4", "card 3", "film 5"]],
    ["a card's own limits", 12, [[4, 12, card]], ["film 4", "card 5", "film 3"]],
    ["a card on a line too short to read it", 12, [[4, 5, card]], ["film 4", "card 2.5", "film 5.5"]],
  ])("%s", (_, seconds, pictures, expected) => {
    const shots = layout(seconds, pictures)!;
    expect(shape(shots)).toEqual(expected);
    expect(shots.reduce((sum, s) => sum + s.frames, 0)).toBe(seconds * FPS);
    for (const s of shots) if (s.kind === "film") expect(s.frames).toBeGreaterThanOrEqual(0.8 * FPS);
    // Nothing of the film is on screen twice.
    const film = shots.flatMap((s) => (s.kind === "film" ? [s.source] : []));
    for (const [i, a] of film.entries()) for (const b of film.slice(i + 1)) expect(a.mediaId !== b.mediaId || a.outUs <= b.inUs || b.outUs <= a.inUs).toBe(true);
  });

  it("is nothing without a picture to show, or when the rest of the scene has no footage", () => {
    expect(layout(10, [])).toBeNull();
    expect(layout(12, [[4, 7, card]], () => null)).toBeNull();
    // A hold that needs no other footage needs none to be found.
    expect(shape(layout(12, [[4, 8, roomy]], () => null))).toEqual(["up 4", "hold 4", "on 4"]);
  });

  it("stops a held shot's own footage at what must not be shown, and keeps the frame", () => {
    const beside = (from: number, to: number) => shape(layout(12, [[4, 8, roomy]], undefined, [{ mediaId: CLIP, inUs: from * 1_000_000, outUs: to * 1_000_000 }]));
    expect(beside(22, 24)).toEqual(["up 4", "hold 4", "on 2", "film 2"]);
    expect(beside(10, 18)).toEqual(["film 2", "up 2", "hold 4", "on 4"]);
    // The frame itself lies in it: it is held, and none of the film around it plays.
    expect(beside(19, 22)).toEqual(["film 4", "hold 4", "film 4"]);
  });

  it("times each line by its own words in the take, and by its share of the words without them", () => {
    const words = "one two three four five six".split(" ").map((text, i) => ({ text, startUs: i * 1_000_000 + 100_000, endUs: i * 1_000_000 + 900_000 }));
    expect(lineTimes(["one two", "three", "four five six"], words, 200, FPS)).toEqual([{ from: 3, to: 63 }, { from: 63, to: 93 }, { from: 93, to: 200 }]);
    for (const none of [null, words.slice(1)]) expect(lineTimes(["one two", "three", "four five six"], none, 180, FPS)).toEqual([{ from: 0, to: 60 }, { from: 60, to: 90 }, { from: 90, to: 180 }]);
  });
});

// --- A whole run -----------------------------------------------------------------------------------------------------

const observation = (text: string, quote: string) => ({ text, sensitive: false, evidence: [{ document: "D1", quote }] });
const RESEARCH = { claims: [observation("Someone asks Theo to open the door.", DOOR), observation("Someone warns that an opened door cannot be closed again.", AGAIN), observation("Someone decides not to close it.", LAST), observation("Someone says the signal came back at dawn.", DAWN)] };
type Line = [text: string, claims?: string[], picture?: unknown];
const says = (role: string, ...lines: Line[]) => ({ kind: "narrator", role, lines: lines.map(([text, claims, picture]) => ({ text, claims: claims ?? [], tone: null, picture: picture ?? null })) });
const plays = (role: string, claim: string, quotation: string) => ({ kind: "dialogue", role, lines: [{ claim, quotation }] });
const HELD = { kind: "hold", claim: "C4", words: "came back at dawn", move: "push-in", purpose: "Whether anyone is glad to hear it." };
const CARD = { kind: "card", text: "A danger, or good news?" };
const script = (held: unknown, shown: unknown) => ({
  hooks: [{ text: "The warning", technique: "contrast", rationale: "It raises the question by itself." }],
  chapters: [
    {
      title: "The warning",
      sections: [
        plays("hook", "C2", AGAIN),
        says("context", ["That is about as clear as a warning gets, and it still does not work."], ["At dawn, somebody says, the signal came back, and it had been quiet for so long that they had stopped listening.", ["C4"], held], ["To see what that does to them, stay in that room for one more moment before anybody answers."]),
      ],
    },
    {
      title: "The answer",
      sections: [
        says("point", ["So this was never really about a door, and once you notice that, the whole conversation sounds different.", [], shown], ["One of them hears a danger, and the other one hears the first good news in weeks, and they are both listening to the very same sentence."]),
        plays("point", "C3", LAST),
        says("summary", ["They did not miss the part about never closing it, that was the part they wanted all along.", ["C3"]]),
      ],
    },
  ],
});

let ws: AutopilotWorkspace;
let service: ProductionService;
let calls: ModelCall[];
/** The takes asked for in the last pass, in order. */
let asked: NarrationRequest[] = [];
/** What a test's run is started with beside its collection. */
let source: Partial<NonNullable<RunRecord["source"]>> = {};

async function open() {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  calls = [];
  source = {};
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(RESEARCH));
  await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: 24_000_000 }]);
  // The film's picture size, which a move is worked out in, and a preview file for the measurer to be given.
  const record = path.join(ws.media.objectDir(CLIP), "record.json");
  const stored = JSON.parse(await readFile(record, "utf8"));
  stored.facts.video = { codec: "h264", width: 640, height: 360, rotation: 0, frameRate: { num: 24, den: 1 }, variableFrameRate: false, pixelFormat: "yuv420p", bitDepth: 8, color: { primaries: null, transfer: null, matrix: null, range: null }, dynamicRange: "sdr" };
  await writeFile(record, JSON.stringify(stored));
  await writeFile(path.join(ws.media.objectDir(CLIP), "proxy.mp4"), "a preview");
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "Why they open the door", fromCollection: true }));
  if (created.status !== "applied") throw new Error(created.status);
}
const write = (value: unknown) => writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(value));
const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
async function pass(measureFrames: FrameMeasurer = async (_, moments) => moments.map(() => null), measureFilm: PassDeps["measureFilm"] = async () => []) {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(8, AT, 100_000);
    run.pipeline = "narrated";
    run.source = { collectionId: COLLECTION, ...source };
  }
  const real = new ModelRuntime(DEFAULT_ROUTES);
  const engine = new StandInNarrationEngine({ plan: "creator" });
  asked = engine.requests;
  const deps: PassDeps = {
    service, ledger: l, measureFrames, measureFilm, library,
    runtime: Object.assign(Object.create(null), { route: real.route.bind(real), call: (call: ModelCall) => (calls.push(call), real.call(call)) }) as ModelRuntime,
    brand: { ...BRAND, narration: { engine: "elevenlabs", voiceId: "voice-1" } },
    signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [],
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: true, identity: "stand-in" }), transcribe: async () => "" } },
  };
  return new Pass(deps, run, ID, "test").execute();
}
async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}
const onTrack = (d: Production, trackId: string, sceneId: string) => (d.timeline.tracks.find((t) => t.id === trackId)!.clips as Clip[]).filter((c) => c.sceneId === sceneId).sort((a, b) => a.start - b.start);
const slice = (clips: Clip[]) => clips.map((c) => ({ ...c, provenance: undefined }));

describe("a video made from footage, with pictures", () => {
  beforeEach(open);
  afterEach(async () => {
    vi.restoreAllMocks();
    await ws.dispose();
  });

  it("moves, holds the moment and moves on from it, shows a card, and changes neither narration nor captions", { timeout: 120_000 }, async () => {
    await write(script(HELD, CARD));
    const { run, report } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    // The stand-in transcriber hears nothing, which is all there is to report.
    expect(report.findings.filter((f) => f.severity === "material" && f.code !== "narration_mismatch")).toEqual([]);
    expect(report.steps.find((s) => s.kind === "script")!.why).toContain("with 1 held frame and 1 text card");
    const d = await doc();
    // Each take hears the narrator's nearest words on both sides, across the quotation that plays between them (#555).
    const quoted = d.script!.sections.flatMap((s) => s.lines).filter((l) => l.spoken).map((l) => l.id);
    expect(d.storyboard!.scenes.map((s) => (s.scriptLineIds.some((id) => quoted.includes(id)) ? "film" : "narrator"))).toEqual(["film", "narrator", "narrator", "film", "narrator"]);
    expect(asked).toHaveLength(3);
    expect(asked.map((r) => [r.previousText, r.nextText])).toEqual([[null, asked[1].text], [asked[0].text, asked[2].text], [asked[1].text, null]]);
    const scene = d.storyboard!.scenes[1];
    const lineId = scene.scriptLineIds[1];
    expect(scene.visual.pictures).toEqual([{ kind: "hold", lineId, mediaId: CLIP, frameUs: DAWN_FRAME, move: "push-in", purpose: HELD.purpose }]);

    const shown = onTrack(d, "t-images", scene.id);
    const at = shown.findIndex((c) => c.kind === "still");
    const still = shown[at] as StillClip;
    const before = shown[at - 1] as VideoClip;
    const after = shown[at + 1] as VideoClip;
    // Motion stops on the frame and goes on from it, in the film itself.
    expect(still).toMatchObject({ mediaId: CLIP, frameUs: DAWN_FRAME });
    expect(before.source).toMatchObject({ mediaId: CLIP, outUs: DAWN_FRAME });
    expect(after.source).toMatchObject({ mediaId: CLIP, inUs: DAWN_FRAME });
    for (const film of [before, after]) expect(film.audio?.gainDb).toEqual([{ frame: 0, value: -96 }]);
    expect(still.framing).toEqual(framingFor({ move: "push-in", closeness: "gentle", focus: DEFAULT_FOCUS }, { width: 640, height: 360 }, d.format, still.duration));
    expect(still.duration).toBeGreaterThanOrEqual(3 * d.format.fps);
    expect(still.duration).toBeLessThan(7 * d.format.fps);
    // The held frame is the film's own media: nothing was made or registered for it.
    expect(d.media.filter((m) => m.role !== "narration").map((m) => m.role).sort()).toEqual(["a-roll", "image"]);

    // The card is its words over the brand background, for its line.
    const second = d.storyboard!.scenes[2];
    const [title] = onTrack(d, "t-titles", second.id);
    expect(title).toMatchObject({ kind: "graphics", capability: { id: "graphics.title-card", params: { title: CARD.text } } });
    expect(onTrack(d, "t-images", second.id).find((c) => c.start === title.start)).toMatchObject({ kind: "still", duration: title.duration, mediaId: d.media.find((m) => m.role === "image")!.mediaId });

    // Every scene is covered from its first frame to its last, with no gap.
    for (const s of d.storyboard!.scenes.filter((x) => x.id === scene.id || x.id === second.id)) {
      const [captions] = onTrack(d, "t-captions", s.id);
      let next = captions.start;
      for (const c of onTrack(d, "t-images", s.id)) {
        expect(c.start).toBe(next);
        next += c.duration;
      }
      expect(next).toBe(captions.start + captions.duration);
    }

    // Again: nothing is bought, measured or committed.
    const bought = calls.length;
    const measure = vi.fn<FrameMeasurer>();
    const again = await pass(measure);
    expect([calls.length, again.report.committedChangeSets, measure.mock.calls.length]).toEqual([bought, 0, 0]);

    // The person makes the hold shorter: it is theirs, and stays as they left it.
    const now = await doc();
    const edited = await ws.store.apply(ID, { id: "cs-person", baseRevision: now.revision, at: AT, by: "user", summary: "Shorter", ops: [{ op: "trimClip", clipId: still.id, edge: "out", toFrame: still.start + 60 }] } as never);
    expect(edited.status, JSON.stringify(edited)).toBe("applied");
    await pass();
    expect(onTrack(await doc(), "t-images", scene.id)[at]).toMatchObject({ kind: "still", duration: 60 });

    // The same script without pictures: footage only, laid out as before pictures existed, under the same words.
    await ws.dispose();
    await open();
    await write(script(null, null));
    await pass();
    const directed = await doc();
    expect(JSON.stringify(directed.storyboard)).not.toContain("pictures");
    for (const s of [scene, second]) for (const track of ["t-captions", "t-narration"]) expect(slice(onTrack(d, track, s.id))).toEqual(slice(onTrack(directed, track, s.id)));
    // And without a direction, as every video made before one had (#554): its film silent, and recorded in the form it always was.
    const { direction, ...structure } = directed.storyboard!.structure!;
    expect(direction).toBeDefined();
    const undirected = await ws.store.apply(ID, { id: "cs-undirected", baseRevision: directed.revision, at: AT, by: "user", summary: "As before", ops: [{ op: "setStoryStructure", structure }] } as never);
    expect(undirected.status, JSON.stringify(undirected)).toBe("applied");
    await pass();
    const plain = await doc();
    const records = await ledger().listSteps();
    for (const s of [scene, second]) {
      // Its evidence names its footage in the same form as before, so no scene realized earlier is made again.
      const pieces = (onTrack(plain, "t-images", s.id) as VideoClip[]).map((c) => c.source);
      expect(records.filter((x) => x.kind === "realize" && x.unit === s.id).map((x) => x.inputs.footage)).toContain(digest({ kind: "footage", pieces }));
      expect(onTrack(plain, "t-images", s.id).map((c) => [c.kind, c.id])).toEqual(onTrack(plain, "t-images", s.id).map((_, i) => ["video", `${s.id}-footage-${i + 1}`]));
      expect(onTrack(plain, "t-titles", s.id)).toEqual([]);
      expect((onTrack(plain, "t-images", s.id) as VideoClip[]).map((c) => c.audio)).toEqual(pieces.map(() => ({ gainDb: [{ frame: 0, value: -96 }] })));
    }
    expect(plain.timeline.tracks.find((t) => t.id === "t-fade")!.clips).toEqual([]);
  });

  it("holds a frame with a picture in it where the first choice is black, and moving film where there is none (#581)", { timeout: 120_000 }, async () => {
    const blackFrom = (inUs: number, outUs: number) => vi.fn<NonNullable<PassDeps["measureFilm"]>>(async () => [{ inUs, outUs }]);
    const heldIn = async () => (await doc()).storyboard!.scenes.flatMap((s) => (s.visual.pictures ?? []).flatMap((p) => (p.kind === "hold" ? [p.frameUs] : [])));
    await write(script(HELD, null));
    const measured = blackFrom(DAWN_FRAME - 50_000, DAWN_FRAME + 50_000);
    const { run, report } = await pass(undefined, measured);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "film_blank_avoided", severity: "info" }));
    expect(await heldIn()).toEqual([DAWN_ENDS]);
    const times = measured.mock.calls.length;
    const again = await pass(undefined, measured);
    expect([again.report.committedChangeSets, measured.mock.calls.length]).toEqual([0, times]);

    await ws.dispose();
    await open();
    await write(script(HELD, null));
    expect((await pass(undefined, blackFrom(DAWN_ENDS - 500_000, DAWN_ENDS + 2_000_000))).run.state).toBe("idle");
    expect(await heldIn()).toEqual([]);
  });

  it("holds the clearest frame, chosen once: a restart before the commit measures nothing again and commits the same one", { timeout: 120_000 }, async () => {
    await write(script(HELD, null));
    const clear = vi.fn<FrameMeasurer>(async (_file, moments) => moments.map((us) => (us === DAWN_ENDS + 400_000 ? 1 : 5)));
    const apply = service.apply.bind(service);
    const stopped = vi.spyOn(service, "apply").mockImplementation(async (id, request) => {
      if (request.ops.some((op) => op.op === "initScript")) throw new Error("the server stopped");
      return apply(id, request);
    });
    await pass(clear);
    expect((await doc()).script).toBeNull();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear.mock.calls[0][0]).toBe(path.join(ws.media.objectDir(CLIP), "proxy.mp4"));
    stopped.mockRestore();
    const later = vi.fn<FrameMeasurer>(async (_file, moments) => moments.map((_, i) => 5 - i));
    expect((await pass(later)).run.state).toBe("idle");
    expect(later).not.toHaveBeenCalled();
    const still = onTrack(await doc(), "t-images", "scene-2").find((c): c is StillClip => c.kind === "still")!;
    expect(still.frameUs).toBe(DAWN_ENDS + 400_000);
  });

  it("ignores a picture whose line is gone, and lays the scene out as footage", { timeout: 120_000 }, async () => {
    await write(script(HELD, null));
    await pass();
    const d = await doc();
    const scene = d.storyboard!.scenes[1];
    const [first, held, last] = scene.scriptLineIds;
    const edited = await ws.store.apply(ID, { id: "cs-person", baseRevision: d.revision, at: AT, by: "user", summary: "Cut a line", ops: [{ op: "editScene", sceneId: scene.id, patch: { scriptLineIds: [first, last] } }, { op: "removeScriptLine", lineId: held }] } as never);
    expect(edited.status, JSON.stringify(edited)).toBe("applied");
    const { run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    const shown = onTrack(await doc(), "t-images", scene.id) as VideoClip[];
    expect(shown.map((c) => c.kind)).toEqual(shown.map(() => "video"));
    expect(shown[0].id).toBe(`${scene.id}-shot-1`);
    expect(shown.every((c) => (c.source as SourceRange).mediaId === CLIP)).toBe(true);
  });

  it("cuts and sounds as its plan says, and buys no narration for it (#554)", { timeout: 120_000 }, async () => {
    await write(script(null, null));
    await pass();
    const made = await doc();
    const [quoted, second, third, , last] = made.storyboard!.scenes;
    const takes = async () => (await ledger().listSteps()).filter((r) => r.kind === "narrate").length;
    const bought = await takes();
    const end = (d: Production, sceneId: string) => Math.max(...d.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === sceneId).map((c) => c.start + c.duration)));

    // The film's own words are captioned word for word while it says them, and the video ends on a hold that fades.
    const cues = (d: Production, sceneId: string) => ((onTrack(d, "t-captions", sceneId)[0] as Extract<Clip, { kind: "graphics" }>).capability.params as { cues: Array<{ start: number; end: number; text: string }> }).cues;
    expect(cues(made, quoted.id).map((c) => c.text).join(" ")).toBe(AGAIN);
    const [fade] = onTrack(made, "t-fade", last.id);
    const [voice] = onTrack(made, "t-narration", last.id);
    expect([fade.duration, fade.start + fade.duration]).toEqual([30, end(made, last.id)]);
    expect(end(made, last.id) - voice.start - voice.duration).toBeGreaterThanOrEqual(1.7 * 30);

    // A pause after a line, a moment of film before the next scene, and more room after the quotation.
    const [first, line] = second.scriptLineIds;
    const moment: SourceRange = { mediaId: CLIP, inUs: 8_000_000, outUs: 11_000_000 };
    const { id: _id, status: _s, approvals: _a, comments: _c, provenance: _p, realization: _r, advance: _v, ...plan } = structuredClone(third);
    const ops = [
      { op: "editScene", sceneId: second.id, patch: { cut: { pauses: [{ lineId: first, ms: 2_000 }], footage: [{ lineId: line, source: { mediaId: CLIP, inUs: 20_000_000, outUs: 24_000_000 }, atUs: 22_000_000 }] } } },
      { op: "addScene", afterSceneId: second.id, scene: { ...plan, id: "beat-1", scriptLineIds: [], cut: { moment } } },
    ];
    const edited = await ws.store.apply(ID, { id: "cs-cut", baseRevision: made.revision, at: AT, by: "user", summary: "Let it land", ops } as never);
    expect(edited.status, JSON.stringify(edited)).toBe("applied");
    await pass();
    const cut = await doc();
    expect(await takes()).toBe(bought);
    const pieces = onTrack(cut, "t-narration", second.id) as Array<Extract<Clip, { kind: "audio" }>>;
    expect(pieces.map((c) => c.id)).toEqual([`${second.id}-voice`, `${second.id}-voice-2`]);
    expect(new Set(pieces.map((c) => c.source.mediaId)).size).toBe(1);
    expect(end(cut, second.id) - end(made, second.id)).toBeGreaterThan(30);
    // No caption stands through the pause, and the pinned footage starts with its line.
    const gap = pieces[1].start - onTrack(cut, "t-captions", second.id)[0].start;
    const before = cues(cut, second.id).filter((c) => c.start < gap - 1).at(-1)!;
    expect(gap - before.end).toBeGreaterThan(20);
    const pinned = (onTrack(cut, "t-images", second.id) as VideoClip[]).find((c) => c.source.inUs <= 22_000_000 && 22_000_000 < c.source.outUs)!;
    expect(Math.abs(pinned.start - pieces[1].start)).toBeLessThanOrEqual(15);
    const [plays] = onTrack(cut, "t-footage", "beat-1") as VideoClip[];
    expect([plays.source, plays.audio?.gainDb]).toEqual([moment, []]);
    expect(cues(cut, "beat-1").map((c) => c.text).join(" ")).toContain("Twenty-one days without");

    // The compiled plan plays every piece, and a later pass changes nothing.
    const compiled = await service.preview(cut);
    expect(compiled.ok && compiled.notices).toBeFalsy();
    if (compiled.ok) for (const c of pieces) expect(compiled.plan.audio.some((a) => a.clipId === c.id)).toBe(true);
    expect((await pass()).report.committedChangeSets).toBe(0);

    // Taken away again, the scene is as it was, with the same take.
    const back = await ws.store.apply(ID, { id: "cs-back", baseRevision: (await doc()).revision, at: AT, by: "user", summary: "As it was", ops: [{ op: "editScene", sceneId: second.id, patch: { cut: null } }] } as never);
    expect(back.status, JSON.stringify(back)).toBe("applied");
    await pass();
    for (const track of ["t-captions", "t-narration", "t-images"]) expect(slice(onTrack(await doc(), track, second.id))).toEqual(slice(onTrack(made, track, second.id)));
    expect(await takes()).toBe(bought);
  });

  it("captions the film's words beside a caption the person put over them, and never stops for it (#554)", { timeout: 120_000 }, async () => {
    await write(script(null, null));
    await pass();
    const made = await doc();
    const quoted = made.storyboard!.scenes[0];
    const [cap] = onTrack(made, "t-captions", quoted.id);
    const theirs = { kind: "graphics", id: "clip-mine", start: cap.start, duration: 20, layer: "front", capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", cues: [{ start: 0, end: 20, text: "My words" }] } } };
    // As a video made before its dialogue was captioned: the person's caption lies where the film's would.
    const structure = made.storyboard!.structure!;
    const apply = async (id: string, ops: unknown[]) => {
      const done = await ws.store.apply(ID, { id, baseRevision: (await doc()).revision, at: AT, by: "user", summary: id, ops } as never);
      expect(done.status, JSON.stringify(done)).toBe("applied");
    };
    await apply("cs-off", [{ op: "setStoryStructure", structure: { ...structure, direction: { ...structure.direction!, dialogueCaptions: false } } }]);
    await pass();
    expect(onTrack(await doc(), "t-captions", quoted.id)).toEqual([]);
    await apply("cs-mine", [{ op: "insertClip", trackId: "t-captions", clip: theirs }]);
    await apply("cs-on", [{ op: "setStoryStructure", structure }]);
    const { run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    const now = await doc();
    const all = now.timeline.tracks.find((t) => t.id === "t-captions")!.clips;
    expect(all.find((c) => c.id === "clip-mine")).toMatchObject({ start: cap.start, duration: 20 });
    const beside = onTrack(now, "t-captions", quoted.id);
    for (const c of beside) expect(c.start).toBeGreaterThanOrEqual(cap.start + 20);
    // Preview and export show them as they are: never the words said under the person's caption as well.
    const compiled = await service.preview(now);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    const shown = compiled.plan.captions.filter((c) => beside.some((b) => b.id === c.clipId));
    expect(shown.map((c) => [c.startFrame, c.endFrame, c.text])).toEqual(beside.flatMap((b) => ((b as Extract<Clip, { kind: "graphics" }>).capability.params as { cues: Array<{ start: number; end: number; text: string }> }).cues.map((c) => [b.start + c.start, b.start + c.end, c.text])));
    expect((await pass()).report.committedChangeSets).toBe(0);
  });

  const change = async (id: string, ops: unknown[]) => {
    const done = await ws.store.apply(ID, { id, baseRevision: (await doc()).revision, at: AT, by: "user", summary: id, ops } as never);
    expect(done.status, JSON.stringify(done)).toBe("applied");
  };

  it("names the episode of a scene that soon shows a card once the card is gone, and never over it (#587)", { timeout: 120_000 }, async () => {
    source = { choosesFootage: true };
    await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: 24_000_000, originalName: "Harbour - S01E02 - Low Water.mkv" }]);
    const written = script(null, null);
    written.chapters[0].sections[1] = says("context", ["But look at what comes next in there."], ["And now listen to what each of them hears in that one sentence, because they do not hear the same thing at all, and neither of them says so, not even once in the whole of that night.", [], CARD], ["So stay in that room for one more moment, and watch what they do with their hands before anybody answers."]);
    await write(written);
    await pass();
    const { structure } = (await doc()).storyboard!;
    const [card] = onTrack(await doc(), "t-titles", "scene-2");
    const at = onTrack(await doc(), "t-images", "scene-2")[0].start;
    // It begins after the scene does, and before a label there would be gone.
    expect(card.start).toBeGreaterThan(at);
    expect(card.start - at).toBeLessThan(105);
    await change("cs-labels", [{ op: "setStoryStructure", structure: { ...structure!, direction: { ...structure!.direction!, episodes: true } } }]);
    const { run, report } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    const now = await doc();
    const labelled = now.timeline.tracks.flatMap((t) => t.clips as Clip[]).filter((c) => c.kind === "graphics" && c.capability.id === "graphics.episode-label");
    expect(labelled.map((c) => c.sceneId)).toEqual(["scene-2"]);
    expect(labelled[0].start).toBeGreaterThanOrEqual(card.start + card.duration);
    expect(onTrack(now, "t-titles", "scene-2").map((c) => c.id)).toEqual([card.id]);
    expect(report.findings.filter((f) => f.code === "clip_in_the_way")).toEqual([]);
    expect((await pass()).report.committedChangeSets).toBe(0);
  });

  const captionsOf = async (sceneId: string) => {
    const now = await doc();
    const ids = new Set(onTrack(now, "t-captions", sceneId).map((c) => c.id));
    const compiled = await service.preview(now);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    return compiled.plan.captions.filter((c) => ids.has(c.clipId)).map((c) => ({ start: c.startFrame, text: c.text }));
  };

  it("keeps a hand edit of a paused scene and of the last one without saying their inputs changed, and their captions follow (#554)", { timeout: 120_000 }, async () => {
    source = { choosesFootage: true };
    await write(script(null, null));
    await pass();
    const [, second, , , last] = (await doc()).storyboard!.scenes;
    await change("cs-pause", [{ op: "editScene", sceneId: second.id, patch: { cut: { pauses: [{ lineId: second.scriptLineIds[0], ms: 2_000 }] } } }]);
    await pass();
    const before = { paused: await captionsOf(second.id), last: await captionsOf(last.id) };
    const made = await doc();
    const [, late] = onTrack(made, "t-narration", second.id);
    const [end] = onTrack(made, "t-narration", last.id);
    await change("cs-move", [{ op: "moveClip", clipId: end.id, start: end.start + 20 }, { op: "moveClip", clipId: late.id, start: late.start + 6 }]);
    // Each phrase of the words that moved is shown when they are said now; the others stay.
    const after = { paused: await captionsOf(second.id), last: await captionsOf(last.id) };
    expect(after.last.slice(1)).toEqual(before.last.slice(1).map((c) => ({ ...c, start: c.start + 20 })));
    expect(after.paused).toEqual(before.paused.map((c) => (c.start >= late.start ? { ...c, start: c.start + 6 } : c)));
    for (let i = 0; i < 2; i++) expect((await pass()).report.findings.filter((f) => f.code === "hand_edit_kept")).toEqual([]);
    expect(onTrack(await doc(), "t-narration", last.id)[0].start).toBe(end.start + 20);
  });

  /** The compiled captions of a scene, with when each is gone. */
  const cuesShown = async (sceneId: string) => {
    const now = await doc();
    const ids = new Set(onTrack(now, "t-captions", sceneId).map((c) => c.id));
    const compiled = await service.preview(now);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    return compiled.plan.captions.filter((c) => ids.has(c.clipId)).map((c) => ({ start: c.startFrame, end: c.endFrame, text: c.text }));
  };
  /** Cues with those from `from` on said `by` frames later, by when they begin. */
  const later = (cues: Array<{ start: number; text: string }>, from: number, by: number) => cues.map((c) => ({ ...c, start: c.start >= from ? c.start + by : c.start }));

  it("cuts a scene with a cut of its own the new way in a video without a direction, and leaves the others as they were (#554)", { timeout: 120_000 }, async () => {
    source = { choosesFootage: true };
    await write(script(null, null));
    await pass();
    const { direction, ...structure } = (await doc()).storyboard!.structure!;
    expect(direction).toBeDefined();
    await change("cs-plain", [{ op: "setStoryStructure", structure }]);
    await pass();
    const made = await doc();
    const [, second, third] = made.storyboard!.scenes;
    // The next scene moves later with the pause, and is otherwise as it was.
    const others = (d: Production) => slice(onTrack(d, "t-captions", third.id)).map((c) => ({ ...c, start: 0 }));

    await change("cs-pause", [{ op: "editScene", sceneId: second.id, patch: { cut: { pauses: [{ lineId: second.scriptLineIds[0], ms: 6_000 }] } } }]);
    await pass();
    const paused = await doc();
    const [, late] = onTrack(paused, "t-narration", second.id);
    expect(others(paused)).toEqual(others(made));
    // No caption stands through the pause.
    const cues = await cuesShown(second.id);
    expect(late.start - cues.filter((c) => c.start < late.start).at(-1)!.end).toBeGreaterThan(4 * 30);
    // The piece moved later takes its captions along.
    await change("cs-move", [{ op: "moveClip", clipId: late.id, start: late.start + 6 }]);
    expect(await cuesShown(second.id)).toEqual(cues.map((c) => (c.start >= late.start ? expect.objectContaining({ start: c.start + 6, text: c.text }) : c)));

  });

  it("shows the film of a new moment no longer in the scenes beside it, in a video without a direction (#554)", { timeout: 120_000 }, async () => {
    source = { choosesFootage: true };
    await write(script(null, null));
    await pass();
    const { direction, ...structure } = (await doc()).storyboard!.structure!;
    expect(direction).toBeDefined();
    await change("cs-plain", [{ op: "setStoryStructure", structure }]);
    await pass();
    // Only the quotation and one line after it are left, so there is other film than the moment's for that line's scene.
    const whole = await doc();
    const [first, second, ...rest] = whole.storyboard!.scenes;
    const gone = new Set(rest.map((x) => x.id));
    await change("cs-fewer", [
      ...whole.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => gone.has(c.sceneId ?? "")).map((c) => ({ op: "removeClip", clipId: c.id, ripple: false }))),
      ...rest.map((x) => ({ op: "removeScene", sceneId: x.id })),
      { op: "editScene", sceneId: second.id, patch: { scriptLineIds: second.scriptLineIds.slice(1, 2) } },
      { op: "updateBrief", patch: { targetDurationMs: { min: 1_000, max: 600_000 } } },
    ]);
    await pass();
    const footage = (d: Production) => (d.timeline.tracks.find((t) => t.id === "t-images")!.clips as Clip[]).filter((c): c is VideoClip => c.kind === "video");
    // A second of the film that the scene after the quotation shows: the moment is put before that scene.
    const [shown] = onTrack(await doc(), "t-images", second.id) as VideoClip[];
    const moment: SourceRange = { mediaId: CLIP, inUs: shown.source.inUs, outUs: shown.source.inUs + 1_000_000 };
    const { id: _id, status: _s, approvals: _a, comments: _c, provenance: _p, realization: _r, advance: _v, ...plan } = structuredClone(second);
    await change("cs-moment", [{ op: "addScene", afterSceneId: first.id, scene: { ...plan, id: "beat-1", scriptLineIds: [], cut: { moment } } }]);
    await pass();
    const now = await doc();
    expect((onTrack(now, "t-footage", "beat-1") as VideoClip[])[0].source).toEqual(moment);
    expect(footage(now).filter((c) => c.source.inUs < moment.outUs && moment.inUs < c.source.outUs).map((c) => c.id)).toEqual([]);
  });

  it("captions follow a take that was also trimmed or split, in pieces or whole (#554)", { timeout: 120_000 }, async () => {
    await write(script(null, null));
    await pass();
    const [, second, , , last] = (await doc()).storyboard!.scenes;
    await change("cs-pause", [{ op: "editScene", sceneId: second.id, patch: { cut: { pauses: [{ lineId: second.scriptLineIds[0], ms: 2_000 }] } } }]);
    await pass();
    const made = await doc();
    const before = { paused: await captionsOf(second.id), last: await captionsOf(last.id) };
    const [end] = onTrack(made, "t-narration", last.id);
    const [, late] = onTrack(made, "t-narration", second.id);

    // The last take, trimmed and then moved.
    await change("cs-trim", [{ op: "trimClip", clipId: end.id, edge: "out", toFrame: end.start + end.duration - 4 }]);
    expect(await captionsOf(last.id)).toEqual(before.last);
    await change("cs-move", [{ op: "moveClip", clipId: end.id, start: end.start + 24 }]);
    expect(await captionsOf(last.id)).toEqual(later(before.last, end.start + 1, 24));
    await change("cs-back", [{ op: "moveClip", clipId: end.id, start: end.start }]);

    // The last take and a later piece of the paused one, each split inside a phrase and its later part moved.
    await change("cs-split", [
      { op: "splitClip", clipId: end.id, atFrame: end.start + 40, newClipId: "end-rest" },
      { op: "splitClip", clipId: late.id, atFrame: late.start + 40, newClipId: "late-rest" },
    ]);
    expect([await captionsOf(second.id), await captionsOf(last.id)]).toEqual([before.paused, before.last]);
    await change("cs-part", [{ op: "moveClip", clipId: "end-rest", start: end.start + 46 }, { op: "moveClip", clipId: "late-rest", start: late.start + 46 }]);
    expect(before.last.some((c) => c.start >= end.start + 40)).toBe(true);
    expect(before.paused.some((c) => c.start >= late.start + 40)).toBe(true);
    expect(await captionsOf(last.id)).toEqual(later(before.last, end.start + 40, 6));
    expect(await captionsOf(second.id)).toEqual(later(before.paused, late.start + 40, 6));
  });

  it("keeps the time a person gave a caption of one phrase after a pause, however its take clip is touched (#554)", { timeout: 120_000 }, async () => {
    const short = script(null, null);
    short.chapters[1].sections[0].lines!.push({ text: "They both heard it.", claims: [], tone: null, picture: null } as never);
    await write(short);
    await pass();
    const third = (await doc()).storyboard!.scenes[2];
    await change("cs-pause", [{ op: "editScene", sceneId: third.id, patch: { cut: { pauses: [{ lineId: third.scriptLineIds[1], ms: 2_000 }] } } }]);
    await pass();
    const made = await doc();
    const [cap] = onTrack(made, "t-captions", third.id) as Array<Extract<Clip, { kind: "graphics" }>>;
    const params = structuredClone(cap.capability.params) as { cues: Array<{ start: number; end: number; text: string }> };
    expect(params.cues.at(-1)!.text).toBe("They both heard it.");
    params.cues.at(-1)!.start += 8;
    await change("cs-later", [{ op: "setGraphicParams", clipId: cap.id, params }]);
    const theirs = await captionsOf(third.id);
    expect(theirs.at(-1)!.start).toBe(cap.start + params.cues.at(-1)!.start);
    const [, late] = onTrack(made, "t-narration", third.id);
    await change("cs-touch", [{ op: "setClipFades", clipId: late.id, fadeInFrames: 2, fadeOutFrames: 0 }]);
    expect(onTrack(await doc(), "t-narration", third.id)[1].provenance.by).toBe("user");
    expect(await captionsOf(third.id)).toEqual(theirs);
    // Moved as well, it is still the time they gave: not what realization wrote, so it stays theirs.
    await change("cs-moved", [{ op: "moveClip", clipId: late.id, start: late.start + 4 }]);
    expect(await captionsOf(third.id)).toEqual(theirs);
  });

  it("holds the last picture for what the film does not give of the ending's hold after its last word, and fades at the end of it (#554)", { timeout: 120_000 }, async () => {
    await write(script(null, null));
    await pass();
    const scenes = (await doc()).storyboard!.scenes;
    const quoted = scenes[3];
    await change("cs-end", [{ op: "reorderScenes", sceneIds: [scenes[0], scenes[1], scenes[2], scenes[4], quoted].map((s) => s.id) }]);
    const structure = (await doc()).storyboard!.structure!;
    const defaults = structure.direction!.ending!;
    expect(defaults).toEqual({ holdMs: 1_800, fadeMs: 1_000 });
    let turn = 0;
    for (const ending of [defaults, { holdMs: 5_000, fadeMs: 1_000 }, { holdMs: 3_000, fadeMs: 0 }, { holdMs: 0, fadeMs: 1_000 }]) {
      if (turn++ > 0) await change(`cs-ending-${turn}`, [{ op: "setStoryStructure", structure: { ...structure, direction: { ...structure.direction!, ending } } }]);
      await pass();
      const now = await doc();
      const [film, still] = onTrack(now, "t-footage", quoted.id) as [VideoClip, StillClip | undefined];
      const [fade] = onTrack(now, "t-fade", quoted.id);
      const spoken = analysis.transcript.words.filter((w) => w.kind === "word" && w.startUs < film.source.outUs && w.endUs > film.source.inUs);
      const lastWord = film.start + Math.round(((Math.max(...spoken.map((w) => w.endUs)) - film.source.inUs) * 30) / 1_000_000);
      const end = still ? still.start + still.duration : film.start + film.duration;
      const label = JSON.stringify(ending);
      // The film goes on for a while after its last word, which counts.
      expect(film.start + film.duration - lastWord, label).toBeGreaterThan(15);
      // Never shorter than its fade, so that nothing said fades away.
      expect(Math.abs(end - lastWord - (Math.max(ending.holdMs, ending.fadeMs) * 30) / 1000), label).toBeLessThanOrEqual(2);
      if (ending.fadeMs === 0) expect(fade, label).toBeUndefined();
      else expect([fade.duration, fade.start + fade.duration], label).toEqual([30, end]);
      // The film's sound goes with the picture: by what the fade takes of the film itself.
      expect(film.audio?.fadeOutFrames, label).toBe(Math.max(5, (ending.fadeMs * 30) / 1000 - (still?.duration ?? 0)));
      expect((await pass()).report.committedChangeSets, label).toBe(0);
    }
  });

  it("says so and waits when a moment of film cannot be shown, rather than showing a card in its place (#554)", { timeout: 120_000 }, async () => {
    await write(script(null, null));
    await pass();
    const third = (await doc()).storyboard!.scenes[2];
    const { id: _id, status: _s, approvals: _a, comments: _c, provenance: _p, realization: _r, advance: _v, ...plan } = structuredClone(third);
    // The film is 24 seconds long.
    await change("cs-past", [{ op: "addScene", afterSceneId: third.id, scene: { ...plan, id: "beat-1", scriptLineIds: [], cut: { moment: { mediaId: CLIP, inUs: 22_000_000, outUs: 30_000_000 } } } }]);
    const { report } = await pass();
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "moment_not_realized", severity: "material", sceneId: "beat-1" }));
    expect(report.steps.filter((s) => s.kind === "render" && s.outcome !== "skipped")).toEqual([]);
    expect((await doc()).timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === "beat-1"))).toEqual([]);
    await change("cs-within", [{ op: "editScene", sceneId: "beat-1", patch: { cut: { moment: { mediaId: CLIP, inUs: 20_000_000, outUs: 23_000_000 } } } }]);
    expect((await pass()).report.findings.map((f) => f.code)).not.toContain("moment_not_realized");
  });

  it("ends on the last picture held and faded when the film stops on its last words, so nothing said fades away (#554)", { timeout: 120_000 }, async () => {
    await write(script(null, null));
    await pass();
    const made = await doc();
    const scenes = made.storyboard!.scenes;
    const quoted = scenes[3];
    // The person ends on the quotation, cut right after its last word.
    await change("cs-end", [
      { op: "reorderScenes", sceneIds: [scenes[0], scenes[1], scenes[2], scenes[4], quoted].map((s) => s.id) },
      { op: "editScene", sceneId: quoted.id, patch: { cut: { room: { beforeMs: 0, afterMs: 0 } } } },
    ]);
    await pass();
    const now = await doc();
    const [film, still] = onTrack(now, "t-footage", quoted.id);
    const [fade] = onTrack(now, "t-fade", quoted.id);
    expect(film).toMatchObject({ kind: "video", audio: { fadeOutFrames: expect.any(Number) } });
    expect((film as VideoClip).audio!.fadeOutFrames).toBeLessThan(10);
    expect(still).toMatchObject({ kind: "still", mediaId: CLIP, start: film.start + film.duration, duration: 54 });
    expect(fade.start).toBeGreaterThanOrEqual(still.start);
    expect(fade.start + fade.duration).toBe(still.start + still.duration);
    expect((await service.preview(now)).ok).toBe(true);
    expect((await pass()).report.committedChangeSets).toBe(0);
  });
});
