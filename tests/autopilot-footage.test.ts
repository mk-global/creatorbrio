import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// Whole passes that choose the footage under narration for what it means (#536): once for a script, again only for a
// scene whose lines changed, never at the cost of the run, and not at all for a run started before it existed. The
// library is the synthetic fixture and its understanding is authored; the models are the stand-in CLI.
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
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall, type ModelRole } from "@/lib/video/autopilot/runtime";
import { ProductionService } from "@/lib/video/autopilot/service";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { findablesOf, MomentIndex } from "@/lib/video/library/understanding/moment-index";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import type { LibraryGraphic } from "@/lib/video/motion/library-types";
import { STARTERS } from "@/lib/video/motion/starters";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { AudioClip, Clip, Production, StillClip, VideoClip } from "@/types/production";
import type { Finding } from "@/lib/video/autopilot/types";
import type { LibrarySnapshot } from "@/types/source-library";
import type { VideoPlaybook } from "@/types/playbook";
import type { MediaUnderstanding } from "@/types/understanding";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";
import { STORY, storedMoment } from "./helpers/understanding-fixtures";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const CLIP = FIXTURE_MEDIA.clip;
const S = 1_000_000;
/** The fixture's film with more shots of 4 s, inside the stretch where anyone speaks: by default ten, enough to show under a minute of narration. */
const library = createSourceLibrary(longer(fixtureSnapshot()));
function longer(snapshot: LibrarySnapshot, shots = 16): LibrarySnapshot {
  const film = snapshot.analyses.find((a) => a.mediaId === CLIP)!;
  const endS = shots * 4;
  for (let i = film.shots.length; i < shots; i++) film.shots.push({ id: `shot${String(i + 1).padStart(3, "0")}`, startUs: i * 4 * S, endUs: (i + 1) * 4 * S });
  film.scenes.push({ id: "scene004", startUs: 24 * S, endUs: endS * S, shotIds: film.shots.slice(6).map((s) => s.id), characters: [], summary: "They wait on the quay." });
  film.durationUs = endS * S;
  film.transcript.words.push({ id: "w-last", text: "Goodbye.", startUs: (endS - 2) * S, endUs: (endS - 1) * S, kind: "word" });
  film.transcript.utterances.push({ id: "s-last", wordIds: ["w-last"] });
  return snapshot;
}
const SHOTS = library.analysis(CLIP)!.shots;
/** A shot the scenes show when they are made by nearness. */
const TITLED = 6;

/** What the library holds when these are all the moments it has seen in the film. */
const seeing = (moments: MediaUnderstanding["moments"], shots = SHOTS): { moments: PassDeps["moments"] } => {
  const seen = { ...SEEN, moments, shots };
  return { moments: { holds: async () => ({ watched: [seen], index: new MomentIndex(findablesOf(seen, "Signal", false)), nameOf: () => "Signal" }) } };
};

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
const watchedNone: PassDeps["moments"] = { holds: async () => ({ watched: [], index: new MomentIndex([]), nameOf: () => "" }) };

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

async function fresh(playbook?: VideoPlaybook) {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  calls = [];
  await answer("researcher", RESEARCH);
  await answer("director", SCRIPT);
  await answer("footage-search", SEARCH);
  await answer("footage-editor", CHOICE);
  await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: 64 * S }]);
  // The preview file film is measured on; what is in it is each test's to say.
  await writeFile(path.join(ws.media.objectDir(CLIP), "proxy.mp4"), "a preview");
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "Why they open the door", fromCollection: true, playbook }));
  if (created.status !== "applied") throw new Error(created.status);
}
beforeEach(() => fresh());
afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
const notChosen = (report: { findings: Finding[] }) => report.findings.find((f) => f.code === "footage_not_chosen");
/** Measures the film as having a picture throughout, unless a test says otherwise (#581). */
const clear = async () => [];
async function pass({ moments = watchedAll, chooses = true, craft = false, capUsd = 8, graphics, measureFilm = clear, from = library }: { moments?: PassDeps["moments"]; chooses?: boolean; craft?: boolean; capUsd?: number; graphics?: PassDeps["graphics"]; measureFilm?: PassDeps["measureFilm"]; from?: PassDeps["library"] } = {}) {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(capUsd, AT, 100_000);
    run.pipeline = "narrated";
    run.source = { collectionId: COLLECTION, ...(chooses ? { choosesFootage: true as const } : {}), ...(craft ? { craft: true as const } : {}) };
  }
  const real = new ModelRuntime(DEFAULT_ROUTES);
  const engine = new StandInNarrationEngine({ plan: "creator" });
  const deps: PassDeps = {
    service, ledger: l, library: from, moments, ...(graphics ? { graphics } : {}),
    runtime: Object.assign(Object.create(null), { route: real.route.bind(real), call: (call: ModelCall) => (calls.push(call), real.call(call)) }) as ModelRuntime,
    brand: { ...BRAND, narration: { engine: "elevenlabs", voiceId: "voice-1" } },
    signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [], measureFrames: async (_, at) => at.map(() => null), measureFilm,
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: true, identity: "stand-in" }), transcribe: async () => "" } },
  };
  return new Pass(deps, run, ID, "test").execute();
}
async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}
const film = (d: Production, sceneId: string) => (d.timeline.tracks.find((t) => t.id === "t-images")!.clips as Clip[]).filter((c): c is VideoClip => c.sceneId === sceneId && c.kind === "video").sort((a, b) => a.start - b.start);
/** Whether the two narrator scenes show any of the same film. */
const repeated = (d: Production) => film(d, "scene-2").some(({ source: a }) => film(d, "scene-3").some(({ source: b }) => a.inUs < b.outUs && b.inUs < a.outUs));
/** The clips that show film an earlier one shows. */
const twice = (clips: VideoClip[]) => clips.filter(({ source: a }, i) => clips.slice(0, i).some(({ source: b }) => a.mediaId === b.mediaId && a.inUs < b.outUs && b.inUs < a.outUs)).map((c) => [c.id, c.source.inUs / S, c.source.outUs / S]);
const shows = (clip: VideoClip, momentAt: number) => clip.source.inUs <= momentAt * S && momentAt * S < clip.source.outUs;
const bought = (role: ModelRole) => calls.filter((c) => c.role === role).length;
const codes = (report: { findings: Array<{ code: string }> }) => report.findings.map((f) => f.code);
async function edit(ops: unknown[]) {
  const d = await doc();
  const applied = await ws.store.apply(ID, { id: `cs-person-${d.revision}`, baseRevision: d.revision, at: AT, by: "user", summary: "An edit", ops } as never);
  expect(applied.status, JSON.stringify(applied)).toBe("applied");
}

describe("footage chosen for what the narration means", { timeout: 120_000 }, () => {
  it("shows each line's chosen moment while it is said, says why, and buys nothing again", async () => {
    const { run, report } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    const d = await doc();
    const [, second, third] = d.storyboard!.scenes;
    // The scene opens on the first line's boat, and the lantern comes only when the second line is said.
    expect(shows(film(d, second.id)[0], 46)).toBe(true);
    const lantern = film(d, second.id).find((c) => shows(c, 2))!;
    const said = d.timeline.tracks.find((t) => t.id === "t-images")!.clips.filter((c) => c.sceneId === second.id);
    expect(lantern.start - said[0].start).toBeGreaterThan(5 * d.format.fps);
    expect(shows(film(d, third.id)[0], 34)).toBe(true);
    // The pictures fill each scene exactly, never as loud as the narration, and never show the title from 4 to 8 s.
    for (const scene of [second, third]) {
      const clips = film(d, scene.id);
      for (const [i, c] of clips.entries()) {
        if (i > 0) expect(c.start).toBe(clips[i - 1].start + clips[i - 1].duration);
        expect(c.audio?.gainDb.every((k) => k.value <= -10)).toBe(true);
        expect(c.source.outUs <= 4 * S || c.source.inUs >= 8 * S).toBe(true);
      }
    }
    expect(report.footage!.map((f) => [f.sceneId, f.lines.map((l) => [l.moments.map((m) => m.momentId), l.why])])).toEqual([
      [second.id, [[["m0005"], "Someone leaves, warned."], [["m0001"], "Only the light moves."]]],
      [third.id, [[["m0004"], "What it was about."]]],
    ]);
    // The editor reads the whole script and only what may be shown.
    const read = await readFile(path.join(ws.fakeDir, "stdin-footage-editor"), "utf8");
    expect(read).toContain("If we open it, we can’t close it again.");
    expect(read).toContain("Moments (4)");
    for (const hidden of ["A title card", "Someone warns another"]) expect(read).not.toContain(`${hidden}. `);
    expect(report.steps.find((s) => s.kind === "choose-footage")).toMatchObject({ outcome: "ran", costUsd: 0.08 });

    const before = calls.length;
    const again = await pass();
    expect([calls.length, again.report.committedChangeSets]).toEqual([before, 0]);
    expect(again.report.footage).toEqual(report.footage);
  });

  it("brings each shot in on its words in a run made since #602, asks for no number of them, and leaves other runs' request as it was", async () => {
    const input = () => readFile(path.join(ws.fakeDir, "stdin-footage-editor"), "utf8");
    await answer("footage-editor", { lines: [{ line: "L1", shots: [{ ...shot(BOAT), from: null }, { ...shot(4), from: "which is to make" }], why: "Someone leaves, warned." }, ...CHOICE.lines.slice(1)] });
    const { run } = await pass({ craft: true });
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(await input()).toMatch(/L1 \[find\] narrator, \d+\.\d s:/);
    expect(await input()).toContain("picture 1 (plays 4.0 s)");
    const d = await doc();
    const [, second] = d.storyboard!.scenes;
    const text = d.script!.sections.flatMap((s) => s.lines).find((l) => l.id === second.scriptLineIds[0])!.text;
    const take = (d.timeline.tracks.find((t) => t.id === "t-narration")!.clips as Clip[]).find((c) => c.sceneId === second.id)!;
    const words = (await service.readTranscript(ID, (take as AudioClip).source.mediaId))!.words.filter((w) => w.kind === "word");
    const word = words[text.split(" ").indexOf("which", 20)];
    // The door is on screen from the very frame its words are said, or a second sooner where the boat has run out.
    const door = (d.timeline.tracks.find((t) => t.id === "t-images")!.clips as Clip[]).filter((c) => c.sceneId === second.id).find((c) => (c.kind === "video" ? shows(c, 58) : c.kind === "still" && c.frameUs === 58 * S))!;
    const said = Math.round((word.startUs * d.format.fps) / S);
    expect(door.start - take.start).toBeLessThanOrEqual(said);
    expect(door.start - take.start).toBeGreaterThanOrEqual(said - d.format.fps);
    // Nothing is cut or paid for again.
    const before = calls.length;
    expect([(await pass()).report.committedChangeSets, calls.length]).toEqual([0, before]);

    await ws.dispose();
    await fresh();
    await pass();
    expect(await input()).toMatch(/L1 \[find, shots: \d\] narrator, \d+ s:/);
    expect(calls.find((c) => c.role === "footage.editor")!.systemPrompt).toContain("as many shots as its");
  });

  it("tells the editor how much its creator likes held still, once no frame is held by the writer (#585)", async () => {
    const read = () => readFile(path.join(ws.fakeDir, "stdin-footage-editor"), "utf8");
    await ws.dispose();
    await fresh({ mix: { dialogueSeconds: 30, breathingSeconds: 15, pictures: { dialogue: 10, moving: 25, stills: 30, graphics: 20, other: 15 } } });
    await pass();
    expect(await read()).not.toContain("held still:");
    await ledger().updateRun((r) => ({ ...r!, source: { ...r!.source!, treats: true } }));
    await edit([{ op: "editScriptLine", lineId: (await doc()).storyboard!.scenes[2].scriptLineIds[0], text: "So the door was only ever a door, and the letter is what they were all of them talking about, right from the very first word anyone said." }]);
    await pass();
    expect(await read()).toContain("about 30% of a video's pictures to be frames held still:");
  });

  it("names the season and episode once where the video asks for it, keeps it, and takes it away as one step (#587)", async () => {
    await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: 64 * S, originalName: "Harbour - S02E05 - Low Water.mkv" }]);
    const labels = async () => (await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).flatMap((c) => (c.kind === "graphics" && c.capability.id === "graphics.episode-label" ? [[c.sceneId, (c.capability.params as { text: string }).text]] : []));
    await pass();
    // A video that does not ask for it, as every one made before, has none.
    expect(await labels()).toEqual([]);
    const { structure, scenes } = (await doc()).storyboard!;
    await edit([{ op: "setStoryStructure", structure: { ...structure!, direction: { ...structure!.direction!, episodes: true } } }]);
    await pass();
    // The whole film is one episode: it is named once, on the first scene long enough to read it.
    const named = await labels();
    expect(named).toHaveLength(1);
    expect(named[0][1]).toBe("Season 2, Episode 5");
    expect(scenes.map((x) => x.id)).toContain(named[0][0]);
    expect((await pass()).report.committedChangeSets).toBe(0);
    expect(await labels()).toEqual(named);
    await edit([{ op: "setStoryStructure", structure: structure! }]);
    await pass();
    expect(await labels()).toEqual([]);
  });

  it("tells the film's words from the narrator's, and names the episode with its title in the brand's look, in a run made since #602", async () => {
    await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: 64 * S, originalName: "Harbour - S02E05 - Low Water.mkv" }]);
    await pass({ craft: true });
    const structure = (await doc()).storyboard!.structure!;
    await edit([{ op: "setStoryStructure", structure: { ...structure, direction: { ...structure.direction!, episodes: true, dialogueCaptions: true } } }]);
    const { run } = await pass({ craft: true });
    expect(run.state, run.reason ?? "").toBe("idle");
    const graphics = (await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).filter((c) => c.kind === "graphics");
    const voices = new Map(graphics.filter((c) => c.capability.id === "captions.timed").map((c) => [c.sceneId, (c.capability.params as { voice?: string }).voice]));
    expect([...voices.values()]).toEqual(["film", "narrator", "narrator"]);
    const [label, ...more] = graphics.filter((c) => c.capability.id === "graphics.episode-label");
    expect(more).toEqual([]);
    expect(label.capability.params).toMatchObject({ text: "Season 2, Episode 5", title: "Low Water", look: { heading: "sans" } });
    // Made once: the next pass finds everything as it would make it.
    expect((await pass({ craft: true })).report.committedChangeSets).toBe(0);
  });

  /** The scenes with an episode label, and what each says. */
  const labelled = async () => (await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).flatMap((c) => (c.kind === "graphics" && c.capability.id === "graphics.episode-label" ? [[c.sceneId, (c.capability.params as { text: string }).text]] : []));
  const spanOf = (d: Production, sceneId: string) => film(d, sceneId).reduce((span, c) => ({ start: Math.min(span.start, c.start), end: Math.max(span.end, c.start + c.duration) }), { start: Infinity, end: 0 });
  /** A video of one episode, made without labels; `show` turns them on or off as the person's change. */
  async function episode() {
    await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: 64 * S, originalName: "Harbour - S02E05 - Low Water.mkv" }]);
    await pass();
    const structure = (await doc()).storyboard!.structure!;
    return (show: boolean) => edit([{ op: "setStoryStructure", structure: { ...structure, direction: { ...structure.direction!, ...(show ? { episodes: true } : {}) } } }]);
  }
  const mine = (start: number, duration: number) => ({ op: "insertClip", trackId: "t-titles", clip: { kind: "graphics", id: "clip-mine", start, duration, capability: { id: "graphics.lower-third", version: "1.0.0", params: { title: "Low water" } }, layer: "front" } });

  it("gives the label up where the person placed a title, to the next scene of the episode, and never holds the video for it (#587)", async () => {
    const show = await episode();
    await edit([mine(spanOf(await doc(), "scene-2").start + 20, 60)]);
    await show(true);
    const { run, report } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(codes(report)).not.toContain("clip_in_the_way");
    expect(await labelled()).toEqual([["scene-3", "Season 2, Episode 5"]]);
    expect((await pass()).report.committedChangeSets).toBe(0);
    // Taken away again, the label is where it would have been.
    await edit([{ op: "removeClip", clipId: "clip-mine", ripple: false }]);
    await pass();
    expect(await labelled()).toEqual([["scene-2", "Season 2, Episode 5"]]);
  });

  it("gives a label up to a title that lies over its scene once the one before is shorter (#587)", async () => {
    const show = await episode();
    await show(true);
    // The first narrator scene shows nothing of the episode's name while a title is over its start, so the last one does.
    const [second, third] = [spanOf(await doc(), "scene-2"), spanOf(await doc(), "scene-3")];
    await edit([{ ...mine(second.start, 60), clip: { ...mine(second.start, 60).clip, id: "clip-first" } }, mine(third.start - 70, 60)]);
    await pass();
    expect(await labelled()).toEqual([["scene-3", "Season 2, Episode 5"]]);
    await answer("footage-editor", { lines: [{ line: "L1", shots: [shot(1)], why: "Another." }, { line: "L2", shots: [shot(2)], why: "And another." }] });
    await edit([{ op: "editScriptLine", lineId: (await doc()).storyboard!.scenes[1].scriptLineIds[1], text: "And yet nobody in the room moves at all." }]);
    const { run, report } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(codes(report)).not.toContain("clip_in_the_way");
    const now = await doc();
    const title = now.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === "clip-mine")!;
    expect(title.start + title.duration).toBeGreaterThan(spanOf(now, "scene-3").start);
    expect(await labelled()).toEqual([]);
  });

  it("asks the person nothing about the label of a scene they edited, and leaves it there (#587)", async () => {
    const show = await episode();
    await show(true);
    await pass();
    const [[sceneId]] = await labelled();
    const [clip] = film(await doc(), sceneId!);
    await edit([{ op: "trimClip", clipId: clip.id, edge: "out", toFrame: clip.start + 45 }]);
    // What it shows is named, so no other scene names it again.
    expect(codes((await pass()).report)).not.toContain("hand_edit_kept");
    expect(await labelled()).toEqual([[sceneId, "Season 2, Episode 5"]]);
    await show(false);
    expect(codes((await pass()).report)).not.toContain("hand_edit_kept");
    expect(await labelled()).toEqual([[sceneId, "Season 2, Episode 5"]]);
  });

  it("does not name an episode again whose label the person took off (#587)", async () => {
    const show = await episode();
    await show(true);
    await pass();
    const [[sceneId]] = await labelled();
    const label = (await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.kind === "graphics" && c.capability.id === "graphics.episode-label")!;
    expect(label.sceneId).toBe(sceneId);
    // What it said is kept with the scene, so it need not be guessed once it is gone.
    expect((await ledger().listSteps()).find((r) => r.kind === "realize" && r.unit === sceneId && "episode" in r.inputs)!.outputs.episode).toBe("Season 2, Episode 5");
    await edit([{ op: "removeClip", clipId: label.id, ripple: false }]);
    await pass();
    expect(await labelled()).toEqual([]);
  });

  it("chooses again only for the scene whose line changed, and passes over what the others show", async () => {
    await pass();
    const d = await doc();
    const [, second, third] = d.storyboard!.scenes;
    await answer("footage-editor", { lines: [{ line: "L3", shots: [shot(1)], why: "The door." }] });
    await edit([{ op: "editScriptLine", lineId: third.scriptLineIds[0], text: "So the door was only ever a door, and the letter is what they were all of them talking about from the very start." }]);
    const { run, report } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect([bought("footage.search"), bought("footage.editor")]).toEqual([2, 2]);
    const after = await doc();
    expect(film(after, second.id).map((c) => c.source)).toEqual(film(d, second.id).map((c) => c.source));
    // The boat and the lantern are shown by the scene that stands, so the letter is the first of what is left.
    expect(report.footage!.find((f) => f.sceneId === third.id)!.lines[0].moments[0].momentId).toBe("m0004");
    expect(await readFile(path.join(ws.fakeDir, "stdin-footage-editor"), "utf8")).toContain("Moments (2)");
  });

  it("shows a picture placed on a line although another scene shows it, held or moving, and leaves that scene alone (#584)", async () => {
    await pass();
    const d = await doc();
    const [, second, third] = d.storyboard!.scenes;
    const at = 46 * S;
    const shows = (doc: Production, sceneId: string) => doc.timeline.tracks.flatMap((t) => t.clips as Clip[]).some((c) => c.sceneId === sceneId && ((c.kind === "video" && c.source.inUs <= at && at < c.source.outUs) || (c.kind === "still" && c.frameUs === at)));
    expect([shows(d, second.id), shows(d, third.id)]).toEqual([true, false]);
    for (const hold of [false, true]) {
      await edit([{ op: "editScene", sceneId: third.id, patch: { cut: { footage: [{ lineId: third.scriptLineIds[0], source: { mediaId: CLIP, inUs: 44 * S, outUs: 48 * S }, atUs: at, ...(hold ? { hold } : {}) }] } } }]);
      await pass();
      const after = await doc();
      expect(shows(after, third.id)).toBe(true);
      expect(film(after, second.id).map((c) => c.source)).toEqual(film(d, second.id).map((c) => c.source));
    }
    expect((await pass()).report.committedChangeSets).toBe(0);
  });

  it("makes the video all the same when the choice fails, says so, and gives up after three tries, for one search", async () => {
    await answer("footage-editor", { nothing: true });
    for (let i = 1; i <= 3; i++) {
      const { run, report } = await pass();
      expect(run.state, run.reason ?? "").toBe("idle");
      // The words it is searched with are kept, so only the editor is asked again.
      expect([bought("footage.search"), bought("footage.editor")]).toEqual([1, i]);
      expect(notChosen(report)).toMatchObject({ severity: "info" });
      expect(report.steps.some((s) => s.outcome === "failed")).toBe(false);
      // Resume is named and offered only while it can help, and the step costs all its calls.
      expect([notChosen(report)!.resumable, notChosen(report)!.message.includes("Resume")]).toEqual(i < 3 ? [true, true] : [undefined, false]);
      expect(report.steps.find((s) => s.kind === "choose-footage")!.costUsd).toBe(i === 1 ? 0.08 : 0.04);
    }
    expect(film(await doc(), "scene-2").length).toBeGreaterThan(0);
    const last = await pass();
    expect(bought("footage.editor")).toBe(3);
    expect(notChosen(last.report)!.message).toContain("3 times");
  });

  it("searches again only when the search failed", async () => {
    await answer("footage-search", { lines: "L1" });
    const { report } = await pass();
    expect([bought("footage.search"), bought("footage.editor"), notChosen(report)!.resumable]).toEqual([1, 0, true]);
    await answer("footage-search", SEARCH);
    expect(notChosen((await pass()).report)).toBeUndefined();
    expect([bought("footage.search"), bought("footage.editor")]).toEqual([2, 1]);
  });

  it("stops offering Resume once the search has been tried three times", async () => {
    await answer("footage-search", { lines: "L1" });
    for (let i = 1; i <= 3; i++) expect(notChosen((await pass()).report)!.resumable).toBe(i < 3 ? true : undefined);
    const { report } = await pass();
    expect([bought("footage.search"), bought("footage.editor"), notChosen(report)!.resumable]).toEqual([3, 0, undefined]);
    expect(notChosen(report)!.message).toContain("3 times");
  });

  it("gives no more tries when the person edits a scene by hand and no line changes", async () => {
    await answer("footage-editor", { nothing: true });
    for (let i = 0; i < 3; i++) await pass();
    const [clip] = film(await doc(), "scene-2");
    await edit([{ op: "trimClip", clipId: clip.id, edge: "out", toFrame: clip.start + 45 }]);
    const { report } = await pass();
    expect([bought("footage.search"), bought("footage.editor"), notChosen(report)!.resumable]).toEqual([1, 3, undefined]);
  });

  it("asks nobody when every watched moment is a title or on screen already, says so, and chooses once there is more footage", async () => {
    const none = { severity: "info", message: expect.stringContaining("no footage left to choose from") };
    // The title, and the shot the dialogue scene plays.
    const { run, report } = await pass(seeing(SEEN.moments.slice(1, 3)));
    expect(run.state, run.reason ?? "").toBe("idle");
    expect([bought("footage.search"), bought("footage.editor")]).toEqual([0, 0]);
    expect(notChosen(report)).toMatchObject(none);
    expect([notChosen(report)!.resumable, notChosen(report)!.message.includes("Resume"), report.footage]).toEqual([undefined, false, undefined]);
    expect(report.steps.find((s) => s.kind === "choose-footage")).toMatchObject({ outcome: "skipped" });
    expect((await ledger().listSteps()).filter((r) => r.kind === "choose-footage")).toEqual([]);
    expect(film(await doc(), "scene-2").length).toBeGreaterThan(0);

    // One the search does not find: the words are kept, and the editor still has nothing to read.
    const unlike = storedMoment(SHOTS, 9, 15, 15, { seen: "Gulls circle", place: "quayside", kinds: ["action"], pictures: [{ atUs: 62 * S, shows: "gulls", use: [], means: "" }] });
    expect(notChosen((await pass(seeing([...SEEN.moments.slice(1, 3), unlike]))).report)).toMatchObject(none);
    expect([bought("footage.search"), bought("footage.editor")]).toEqual([1, 0]);

    const more = await pass();
    expect(notChosen(more.report)).toBeUndefined();
    expect(more.report.footage!.map((f) => f.sceneId)).toEqual(["scene-2", "scene-3"]);
    expect([bought("footage.search"), bought("footage.editor")]).toEqual([1, 1]);
  });

  it("offers no footage of a video whose drive is away, though its notes are still known", async () => {
    const away = { ...SEEN, mediaId: "b".repeat(64), moments: [storedMoment(SHOTS, 1, 9, 9, { seen: "A lantern, a letter, a boat and a door", kinds: ["action"], pictures: [{ atUs: 38 * S, shows: "a boat", use: [], means: "" }] })] };
    expect(library.analysis(away.mediaId)).toBeNull();
    await registerMedia(ws.workdir, [CLIP, away.mediaId].map((mediaId) => ({ mediaId, kind: "video" as const, durationUs: 64 * S })));
    const index = new MomentIndex([...findablesOf(SEEN, "Signal", false), ...findablesOf(away, "Harbour", false)]);
    const { run } = await pass({ moments: { holds: async () => ({ watched: [SEEN, away], index, nameOf: () => "Signal" }) } });
    expect(run.state, run.reason ?? "").toBe("idle");
    const read = await readFile(path.join(ws.fakeDir, "stdin-footage-editor"), "utf8");
    expect(read).toContain("Moments (4)");
    expect(read).not.toContain("Harbour");
    expect((await doc()).media.map((m) => m.mediaId)).not.toContain(away.mediaId);
  });

  it("finds a moment that is left behind any number on screen already that fit the lines better", async () => {
    // Forty notes of the shot the dialogue scene plays, in the words searched with, and one other that shares a word.
    const shown = Array.from({ length: 40 }, (_, i) => storedMoment(SHOTS, 20 + i, 4, 4, { ...SEEN.moments[2], id: `m${String(20 + i).padStart(4, "0")}`, seen: "A lantern, a letter, a boat, a door, a title card and someone who warns another." }));
    await answer("footage-editor", { lines: [{ line: "L1", shots: [shot(1)], why: "Someone leaves." }, { line: "L3", shots: [], why: "Nothing else fits." }] });
    const { report } = await pass(seeing([...shown, SEEN.moments[4]]));
    expect(notChosen(report)).toBeUndefined();
    expect(report.footage![0].lines[0].moments.map((m) => m.momentId)).toEqual(["m0005"]);
  });

  it("chooses again for a scene nothing was left for once a changed line frees what another scene showed", async () => {
    const boat = seeing([SEEN.moments[4]]);
    await answer("footage-editor", { lines: [{ line: "L1", shots: [shot(1)], why: "Someone leaves." }, { line: "L3", shots: [shot(1)], why: "The same again." }] });
    // The second scene is answered only with what the first one shows, which is no choice.
    const { report } = await pass(boat);
    expect(report.footage!.map((f) => f.sceneId)).toEqual(["scene-2"]);
    expect(notChosen(report)).toMatchObject({ resumable: true, message: expect.stringContaining("one scene's narration") });
    const next = await pass(boat);
    expect(notChosen(next.report)!.message).toContain("no footage left to choose from");
    expect([notChosen(next.report)!.resumable, bought("footage.editor")]).toEqual([undefined, 1]);

    await answer("footage-editor", { lines: [{ line: "L1", shots: [], why: "Nothing fits." }, { line: "L3", shots: [shot(1)], why: "They leave." }] });
    await edit([{ op: "editScriptLine", lineId: (await doc()).storyboard!.scenes[1].scriptLineIds[1], text: "Outside, the harbour lights come on one after another, and the last ferry of the evening pulls away from the pier." }]);
    const freed = await pass(boat);
    expect(bought("footage.editor")).toBe(2);
    expect(freed.report.footage!.find((f) => f.sceneId === "scene-3")!.lines[0].moments.map((m) => m.momentId)).toEqual(["m0005"]);
  });

  it("counts what the search cost when the editor's call itself fails", async () => {
    // The stand-in ends without an answer, so the call is made once more (#592), and each is charged its whole cap.
    await writeFile(path.join(ws.fakeDir, "output-footage-editor.json"), "not an answer");
    const { report } = await pass();
    expect(bought("footage.editor")).toBe(2);
    expect(report.steps.find((s) => s.kind === "choose-footage")).toMatchObject({ outcome: "skipped", costUsd: expect.closeTo(0.04 + 2 * DEFAULT_ROUTES["footage.editor"].capUsd, 6) });
    expect(notChosen(report)).toMatchObject({ resumable: true });
  });

  it("does not take an answer that names no line for a choice", async () => {
    await answer("footage-editor", { lines: [] });
    const { report } = await pass();
    expect(report.footage).toBeUndefined();
    expect(notChosen(report)).toMatchObject({ resumable: true });
    await answer("footage-editor", CHOICE);
    const again = await pass();
    expect(notChosen(again.report)).toBeUndefined();
    expect(again.report.footage!.map((f) => f.sceneId)).toEqual(["scene-2", "scene-3"]);
  });

  it("makes a scene the answer left out by nearness, says so, and asks again for it alone, within the same three tries", async () => {
    await answer("footage-editor", { lines: CHOICE.lines.slice(0, 2) });
    const { report } = await pass();
    expect(report.footage!.map((f) => f.sceneId)).toEqual(["scene-2"]);
    expect(notChosen(report)).toMatchObject({ resumable: true, message: expect.stringContaining("one scene's narration") });
    const first = await doc();
    expect(film(first, "scene-3").length).toBeGreaterThan(0);
    for (const tries of [2, 3, 3]) {
      const { report: next } = await pass();
      expect([bought("footage.search"), bought("footage.editor")]).toEqual([1, tries]);
      expect(notChosen(next)!.resumable).toBe(tries < 3 ? true : undefined);
      expect(next.committedChangeSets).toBe(0);
    }
    const read = await readFile(path.join(ws.fakeDir, "stdin-footage-editor"), "utf8");
    expect(read).toContain("L3 [find");
    expect(read).not.toContain("L1 [find");
    expect((await doc()).revision).toBe(first.revision);
  });

  it("chooses for a long script a stretch at a time, each told what the others chose, and keeps what they bought when one fails (#586)", async () => {
    const kinds = ["quiet", "narrow", "broken", "distant", "painted", "crowded", "empty", "sunken", "silver", "wooden", "hollow", "frozen", "crooked", "faded", "heavy", "shallow", "patient", "northern"];
    const things = ["harbour", "ladder", "window", "signal", "engine", "stairway", "garden", "market", "tunnel", "tower", "bridge", "lantern", "kitchen", "island"];
    // As many lines as eight chapters hold after the film's own first section: a video of nearly nine minutes, in short lines.
    const said = kinds.flatMap((kind) => things.map((thing) => `The ${kind} ${thing} still waits.`)).slice(0, 248);
    const sections = [SCRIPT.chapters[0].sections[0], ...Array.from({ length: 31 }, (_, i) => says("context", ...said.slice(i * 8, i * 8 + 8)))];
    await answer("director", { ...SCRIPT, chapters: Array.from({ length: 8 }, (_, i) => ({ title: `Part ${"ABCDEFGH"[i]}`, sections: sections.slice(i * 4, i * 4 + 4) })) });
    const choosing = (at: number, why: string) => ({ lines: said.map((_, i) => ({ line: `L${i + 1}`, shots: i + 1 === at ? [shot(1)] : [], why: i + 1 === at ? why : "" })) });
    await answer("footage-editor.1", choosing(1, "They wait."));
    await answer("footage-editor.2", { nothing: true });
    await answer("footage-editor.3", choosing(248, "The light swings."));
    await answer("footage-editor.4", choosing(124, "It is opened."));
    // A film long enough that no scene shows its end by nearness, where the moments are, well apart.
    const film = createSourceLibrary(longer(fixtureSnapshot(), 250));
    const { shots } = film.analysis(CLIP)!;
    await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: 1_000 * S }]);
    const long = { from: film, ...seeing(["A lantern swings", "Someone lifts a letter", "A boat leaves", "A door stays shut"].map((seen, i) => storedMoment(shots, i + 1, 160 + i * 20, 160 + i * 20, { seen, kinds: ["action"] })), shots) };
    const find = ({ input }: ModelCall) => [...input.matchAll(/L(\d+) \[find/g)].map((m) => Number(m[1]));

    const { run, report } = await pass(long);
    expect(run.state, run.reason ?? "").toBe("idle");
    const editors = calls.filter((c) => c.role === "footage.editor");
    // Three calls of about as many lines, each with the whole script, that may spend and take more than a short script's.
    expect(editors.map(find).flat()).toEqual(said.map((_, i) => i + 1));
    expect(calls.filter((c) => c.role === "footage.search").map(find)).toEqual(editors.map(find));
    expect(editors).toHaveLength(3);
    for (const c of editors) {
      expect(find(c).length).toBeLessThanOrEqual(100);
      expect(said.every((line) => c.input.includes(line))).toBe(true);
      expect(c.capUsd).toBeCloseTo(DEFAULT_ROUTES["footage.editor"].capUsd + (find(c).length - 60) * 0.01);
      expect(c.timeoutMs).toBeGreaterThan(DEFAULT_ROUTES["footage.editor"].timeoutMs);
    }
    // The third knows what the first chose, and is not offered it again; the second's answer was unusable, and costs no other scene.
    expect(editors.map((c) => c.input.match(/Moments \(\d+\)/)![0])).toEqual(["Moments (4)", "Moments (3)", "Moments (3)"]);
    expect(editors[2].input).toContain(`${said[0]} [already shows: They wait.]`);
    const scenes = (await doc()).storyboard!.scenes.filter((s) => s.id !== "scene-1");
    const failed = scenes.filter((s) => !report.footage!.some((f) => f.sceneId === s.id));
    expect(failed.flatMap((s) => s.scriptLineIds)).toHaveLength(find(editors[1]).length);
    expect(notChosen(report)).toMatchObject({ resumable: true, message: expect.stringContaining(`the narration of ${failed.length} scenes`) });

    // Resume buys only what failed.
    const next = await pass(long);
    expect([bought("footage.search"), bought("footage.editor"), notChosen(next.report)]).toEqual([3, 4, undefined]);
    expect(find(calls.at(-1)!)).toEqual(find(editors[1]));
    expect(calls.at(-1)!.input).toContain(`${said[247]} [already shows: The light swings.]`);
    expect(next.report.footage!.map((f) => f.sceneId)).toEqual(scenes.map((s) => s.id));
    expect(next.report.footage!.filter((f) => !failed.some((s) => s.id === f.sceneId))).toEqual(report.footage);
  });

  it("goes on when the budget does not cover the search and the choice together, and buys neither until it does", async () => {
    const route = DEFAULT_ROUTES["footage.editor"];
    const cap = route.capUsd;
    route.capUsd = 7.6;
    try {
      // Enough for the search at any time, and never for both.
      for (let i = 0; i < 4; i++) {
        const { run, report } = await pass();
        expect(run.state, run.reason ?? "").toBe("idle");
        expect(bought("footage.search")).toBe(0);
        expect(notChosen(report)).toMatchObject({ resumable: true, message: expect.stringMatching(/may cost up to \$7\.85 and only \$7\.\d\d .* raise the budget/) });
      }
      await ledger().updateRun((r) => ({ ...r!, budget: { ...r!.budget, capUsd: 20 } }));
      expect(notChosen((await pass()).report)).toBeUndefined();
      expect([bought("footage.search"), bought("footage.editor")]).toEqual([1, 1]);
    } finally {
      route.capUsd = cap;
    }
  });

  it("shows a held picture as that frame, and says when what is shown is not the story here and now", async () => {
    const dreamt = seeing(SEEN.moments.map((m) => (m.id === "m0005" ? { ...m, told: "dreamed" } : m)));
    await answer("footage-editor", { lines: [{ line: "L1", shots: [shot(BOAT, 1, true)], why: "The boat, in her dream." }, ...CHOICE.lines.slice(1)] });
    const { run, report } = await pass(dreamt);
    expect(run.state, run.reason ?? "").toBe("idle");
    const d = await doc();
    const [first, ...rest] = (d.timeline.tracks.find((t) => t.id === "t-images")!.clips as Clip[]).filter((c) => c.sceneId === "scene-2").sort((a, b) => a.start - b.start);
    expect(first).toMatchObject({ kind: "still", mediaId: CLIP, frameUs: 46 * S });
    expect(rest[0].start).toBe(first.start + first.duration);
    expect(report.footage![0].lines[0].moments).toEqual([expect.objectContaining({ momentId: "m0005", picture: 1, hold: true, told: "dreamed" })]);
    expect(await readFile(path.join(ws.fakeDir, "stdin-footage-editor"), "utf8")).toContain("Someone's dream, not happening.");
    const again = await pass(dreamt);
    expect([again.report.committedChangeSets, bought("footage.editor")]).toEqual([0, 1]);
  });

  it("names the moment a line cites beside it, with only the pictures the video does not show yet", async () => {
    // The cited words are said in the shot the dialogue scene plays; the moment goes on into the next one.
    const warned = storedMoment(SHOTS, 3, 4, 5, { ...SEEN.moments[2], endUs: SHOTS[5].endUs, lastShotId: SHOTS[5].id, pictures: [...SEEN.moments[2].pictures, { atUs: 22 * S, shows: "the listener's face", use: ["reaction"], means: "" }] });
    await answer("footage-editor", { lines: [{ line: "L1", shots: [shot(2, 1), shot(2, 2)], why: "How it is heard." }, ...CHOICE.lines.slice(1).map((l) => ({ ...l, shots: [] }))] });
    const { report } = await pass(seeing(SEEN.moments.map((m) => (m.id === "m0003" ? warned : m))));
    const read = await readFile(path.join(ws.fakeDir, "stdin-footage-editor"), "utf8");
    expect(read).toMatch(/L1 \[find, shots: \d, cites moments 2\]/);
    expect(read).toMatch(/\n2\. \[8 s\] .*Someone warns another.* Can be shown: picture 2 \(shot of 4\.0 s\)\./);
    expect(report.footage![0].lines[0].moments.map((m) => [m.momentId, m.picture])).toEqual([["m0003", 2]]);
    expect(shows(film(await doc(), "scene-2")[0], 22)).toBe(true);
  });

  it.each([
    ["a title", (at: number) => storedMoment(SHOTS, 9, at, at, { kinds: ["titles"] })],
    ["a shot with credits printed over it", (at: number) => storedMoment(SHOTS, 9, at - 1, at + 1, { printed: [{ startUs: SHOTS[at].startUs, endUs: SHOTS[at].endUs, words: "credits" }] })],
  ])("never shows %s under narration by nearness either", async (_, over) => {
    await answer("footage-editor", { nothing: true });
    const clips = async () => [...film(await doc(), "scene-2"), ...film(await doc(), "scene-3")];
    const showsTitle = ({ source }: VideoClip) => source.inUs < SHOTS[TITLED].endUs && SHOTS[TITLED].startUs < source.outUs;
    const laidFor = async () => (await ledger().listSteps()).find((r) => r.kind === "realize" && r.unit === "scene-2" && r.status === "succeeded")!.outputs.laidFor;
    const [, , ...untitled] = SEEN.moments;
    await pass(seeing(untitled));
    expect((await clips()).some(showsTitle)).toBe(true);
    const before = await laidFor();
    // The digest scenes made before their words were timed (#531) were kept with: another one would lay all of them out again.
    expect(before).toBe("f4128d93daab340e102099acd82ac42d221fa4a9a01544edaaf705feb229db68");
    // A title the scenes do not show moves nothing, and is remembered with the film they keep.
    expect((await pass()).report.committedChangeSets).toBe(0);
    expect(await laidFor()).not.toBe(before);
    // One they show does.
    await pass(seeing([...untitled, over(TITLED)]));
    expect((await clips()).length).toBeGreaterThan(2);
    expect((await clips()).some(showsTitle)).toBe(false);
  });

  it("moves a scene that cites nothing off a title too, once it is known, though its film comes from a neighbour's evidence", async () => {
    const [warning, ending] = SCRIPT.chapters;
    await answer("director", { ...SCRIPT, chapters: [warning, { ...ending, sections: ending.sections.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, claims: [] })) })) }] });
    await answer("footage-editor", { nothing: true });
    const [, , ...untitled] = SEEN.moments;
    await pass(seeing(untitled));
    const before = await doc();
    const third = before.storyboard!.scenes[2];
    expect(before.script!.sections.flatMap((s) => s.lines).find((l) => l.id === third.scriptLineIds[0])!.claimIds).toEqual([]);
    const showsShot = (clip: VideoClip, i: number) => clip.source.inUs < SHOTS[i].endUs && SHOTS[i].startUs < clip.source.outUs;
    // A shot this scene shows and the other does not, so only its own film can move it.
    const at = SHOTS.findIndex((_, i) => film(before, "scene-3").some((c) => showsShot(c, i)) && !film(before, "scene-2").some((c) => showsShot(c, i)));
    expect(at).toBeGreaterThan(0);
    const titled = seeing([...untitled, storedMoment(SHOTS, 9, at, at, { kinds: ["titles"] })]);
    await pass(titled);
    const after = await doc();
    expect(film(after, "scene-3").length).toBeGreaterThan(0);
    expect(film(after, "scene-3").some((c) => showsShot(c, at))).toBe(false);
    expect((await pass(titled)).report.committedChangeSets).toBe(0);
  });

  it.each([
    ["nothing is chosen", { nothing: true }],
    ["a picture is chosen for each line", CHOICE],
  ])("shows no film twice in a film told as a memory throughout, when %s", async (_, answered) => {
    await answer("footage-editor", answered);
    const remembered = SHOTS.map((s, i) => ({ ...(SEEN.moments.find((m) => m.firstShotId === s.id) ?? storedMoment(SHOTS, 20 + i, i, i)), told: "remembered" as const }));
    await pass(seeing(remembered));
    const made = await doc();
    const shown = made.storyboard!.scenes.flatMap((s) => film(made, s.id));
    expect(shown.length).toBeGreaterThan(4);
    expect(twice(shown)).toEqual([]);
  });

  describe("around a frame the person holds", () => {
    /** Holds a frame for one of the second scene's two lines (after the first its shot plays on, before the second it runs up), and returns the video once it is laid out. */
    const holding = async (line: 0 | 1, frameS: number, options: Parameters<typeof pass>[0]) => {
      const { id: sceneId, visual, scriptLineIds } = (await doc()).storyboard!.scenes[1];
      await edit([{ op: "editScene", sceneId, patch: { visual: { ...visual, pictures: [{ kind: "hold", lineId: scriptLineIds[line], mediaId: CLIP, frameUs: frameS * S, move: "push-in", purpose: "Who is meant." }] } } }]);
      await pass(options);
      const d = await doc();
      expect(d.timeline.tracks.find((t) => t.id === "t-images")!.clips).toContainEqual(expect.objectContaining({ sceneId, kind: "still", frameUs: frameS * S }));
      return d;
    };
    /** The library's shot from 32 to 36 s, which the viewing cut in two, with a name printed over the second. */
    const CUT = SHOTS.flatMap((s, i) => (i === 8 ? [{ ...s, endUs: 34 * S }, { ...s, id: "shot009b", startUs: 34 * S }] : [s]));
    const cut = (moment: MediaUnderstanding["moments"][number]) => seeing([moment], CUT);
    const named = cut(storedMoment(CUT, 1, 8, 9, { printed: [{ startUs: 34 * S, endUs: 36 * S, words: "A name" }] }));
    const over = (clips: VideoClip[], from: number, to: number) => clips.filter(({ source }) => source.inUs < to * S && from * S < source.outUs);

    it("plays no film with words printed over it, and keeps a frame that has them", async () => {
      await answer("footage-editor", { nothing: true });
      await pass(named);
      const beside = film(await holding(0, 33, named), "scene-2");
      expect(beside.length).toBeGreaterThan(0);
      expect(over(beside, 34, 36)).toEqual([]);
      expect(over(film(await holding(1, 35, named), "scene-2"), 34, 36)).toEqual([]);
      expect((await pass(named)).report.committedChangeSets).toBe(0);
    });

    it("plays no film another scene shows", async () => {
      await pass();
      // The dialogue scene plays 16 to 19.3 s, and the third scene shows the letter at 34 s.
      for (const [line, at] of [[1, 19.7], [0, 33]] as const) {
        const d = await holding(line, at, {});
        expect(twice(d.storyboard!.scenes.flatMap((s) => film(d, s.id)))).toEqual([]);
        expect(film(d, "scene-3").some((c) => shows(c, 34))).toBe(true);
      }
    });

    it("leaves a picture just chosen for another scene to it", async () => {
      const face = cut(storedMoment(CUT, 1, 9, 9, { seen: "Someone hears about the letter", pictures: [{ atUs: 35 * S, shows: "a face", use: [], means: "" }] }));
      await answer("footage-editor", { nothing: true });
      await pass(face);
      expect(over(film(await holding(0, 33, face), "scene-2"), 35, 35.1).length).toBe(1);
      await answer("footage-editor", { lines: [{ line: "L3", shots: [shot(1)], why: "Who hears it." }] });
      await pass(face);
      expect([over(film(await doc(), "scene-2"), 35, 35.1).length, over(film(await doc(), "scene-3"), 35, 35.1).length]).toEqual([0, 1]);
      expect((await pass(face)).report.committedChangeSets).toBe(0);
    });

    it("moves nothing in a scene made before its footage was watched, or in a run started before", async () => {
      await pass({ moments: watchedNone });
      const unwatched = await holding(0, 33, { moments: watchedNone });
      expect(over(film(unwatched, "scene-2"), 34, 36).length).toBeGreaterThan(0);
      expect((await pass(named)).report.committedChangeSets).toBe(0);

      await ledger().updateRun((r) => ({ ...r!, source: { collectionId: COLLECTION } }));
      const before = await holding(1, 19.7, {});
      expect(over(film(before, "scene-2"), 16, 19).length).toBeGreaterThan(0);
    });
  });

  it("lays a scene made by nearness out again when its own line or picture changes", async () => {
    await answer("footage-editor", { nothing: true });
    await pass();
    const clips = (d: Production, track: string, sceneId: string) => d.timeline.tracks.find((t) => t.id === track)!.clips.filter((c) => c.sceneId === sceneId);
    const length = (d: Production, track: string) => clips(d, track, "scene-3").reduce((sum, c) => sum + c.duration, 0);
    const before = await doc();
    const [, second, third] = before.storyboard!.scenes;
    await edit([{ op: "editScriptLine", lineId: third.scriptLineIds[0], text: "So this was never really about a door, and once you notice that, the whole of the conversation sounds different to you, right from the first word, and every silence in it, and every look, is about the one thing that none of them will ever say to the others." }]);
    await pass();
    const longer = await doc();
    // The longer line takes one more piece of film, and film fills it to its end.
    expect(film(longer, "scene-3").length).toBe(film(before, "scene-3").length + 1);
    expect(length(longer, "t-images")).toBe(length(longer, "t-captions"));

    await edit([{ op: "editScene", sceneId: second.id, patch: { visual: { ...second.visual, pictures: [{ kind: "card", lineId: second.scriptLineIds[0], text: "Nobody moves" }] } } }]);
    await pass();
    expect(clips(await doc(), "t-titles", second.id)).toMatchObject([{ kind: "graphics", capability: { params: { title: "Nobody moves" } } }]);
  });

  it("keeps the choice in the report of a pass that ends before it, as after an undo", async () => {
    const { report } = await pass();
    expect((await ws.store.undo(ID, { changeSetId: "u1", at: AT })).status).toBe("applied");
    const paused = await pass();
    expect(paused.run.state).toBe("paused_for_history");
    expect(paused.report.footage).toEqual(report.footage);
  });

  it("shows a scene about footage not watched yet near its evidence, and keeps it so once it is watched", async () => {
    const { run, report } = await pass({ moments: watchedNone });
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(codes(report)).toContain("footage_not_watched");
    const made = await doc();
    const later = await pass();
    expect([bought("footage.search"), later.report.committedChangeSets]).toEqual([0, 0]);
    expect((await doc()).revision).toBe(made.revision);
  });

  it("changes only the scene whose line changed, and shows its new picture, when another was made by nearness", async () => {
    await pass({ moments: watchedNone });
    const made = await doc();
    const shown = film(made, "scene-2").map((c) => c.source);
    // The editor is not offered what the scene that stands shows, whether it was chosen or not.
    await answer("footage-editor", { lines: [{ line: "L3", shots: [shot(1)], why: "The first of what is left." }] });
    await edit([{ op: "editScriptLine", lineId: made.storyboard!.scenes[2].scriptLineIds[0], text: "So the door was only ever a door, and the letter is what they were all of them talking about from the very start." }]);
    const { report } = await pass();
    const after = await doc();
    expect(film(after, "scene-2").map((c) => c.source)).toEqual(shown);
    const [picture] = report.footage!.find((f) => f.sceneId === "scene-3")!.lines[0].moments;
    expect(shown.some((s) => s.inUs < picture.outUs && picture.inUs < s.outUs)).toBe(false);
    const own = film(after, "scene-3").map((c) => c.source);
    expect(own.some((s) => s.inUs <= picture.atUs && picture.atUs < s.outUs)).toBe(true);
    expect(repeated(after)).toBe(false);
    expect((await pass()).report.committedChangeSets).toBe(0);
  });

  it("moves film near the evidence out of the way of a picture chosen later for another scene, and settles", async () => {
    await answer("footage-editor", { nothing: true });
    await pass();
    const letter = (sceneId: string, d: Production) => film(d, sceneId).some((c) => shows(c, 34));
    expect(letter("scene-2", await doc())).toBe(true);
    await answer("footage-editor", { lines: CHOICE.lines.slice(2) });
    await pass();
    const after = await doc();
    expect([letter("scene-2", after), letter("scene-3", after)]).toEqual([false, true]);
    expect((await pass()).report.committedChangeSets).toBe(0);
  });

  it("does not say a scene the person edited is out of date when only another scene's footage changed", async () => {
    await pass();
    const d = await doc();
    const [clip] = film(d, "scene-2");
    await edit([{ op: "trimClip", clipId: clip.id, edge: "out", toFrame: clip.start + 45 }]);
    await answer("footage-editor", { lines: [{ line: "L3", shots: [shot(1)], why: "Another." }] });
    await edit([{ op: "editScriptLine", lineId: d.storyboard!.scenes[2].scriptLineIds[0], text: "So the door was only ever a door, and the letter is what they were all of them talking about from the very start." }]);
    const { report } = await pass();
    expect(report.findings.filter((f) => f.code === "hand_edit_kept")).toEqual([]);
    expect(film(await doc(), "scene-2")[0]).toMatchObject({ id: clip.id, duration: 45 });
  });

  it("does not move a later scene when an earlier one's line changes", async () => {
    await pass();
    const before = await doc();
    await answer("footage-editor", { lines: [{ line: "L1", shots: [shot(1)], why: "Another." }, { line: "L2", shots: [shot(2)], why: "And another." }] });
    await edit([{ op: "editScriptLine", lineId: before.storyboard!.scenes[1].scriptLineIds[1], text: "And yet nobody in the room moves at all, and not one of them says what they must be thinking about by now." }]);
    const { report } = await pass();
    expect(report.steps.find((s) => s.kind === "realize" && s.unit === "scene-3")!.outcome).toBe("reused");
    const after = await doc();
    expect(film(after, "scene-3").map((c) => c.source)).toEqual(film(before, "scene-3").map((c) => c.source));
    expect(film(after, "scene-2").map((c) => c.source)).not.toEqual(film(before, "scene-2").map((c) => c.source));
    expect(report.footage!.map((f) => f.sceneId)).toEqual(["scene-2", "scene-3"]);
    expect((await pass()).report.committedChangeSets).toBe(0);
  });

  it.each([
    ["nothing is chosen for", false, []],
    ["a moment beside its film is chosen for", true, [LETTER]],
  ])("keeps an earlier scene %s clear of the film a later one shows", async (_, unwatched, moments) => {
    await pass(unwatched ? { moments: watchedNone } : {});
    const before = await doc();
    await answer("footage-editor", { lines: [{ line: "L1", shots: moments.map((n) => shot(n)), why: "" }, { line: "L2", shots: [], why: "" }] });
    await edit([{ op: "editScriptLine", lineId: before.storyboard!.scenes[1].scriptLineIds[1], text: "And yet nobody in the room moves at all, and not one of them says what they must be thinking about by now." }]);
    await pass();
    const after = await doc();
    expect(film(after, "scene-3").map((c) => c.source)).toEqual(film(before, "scene-3").map((c) => c.source));
    expect(film(after, "scene-2").map((c) => c.source)).not.toEqual(film(before, "scene-2").map((c) => c.source));
    expect(repeated(after)).toBe(false);
  });

  it("waits, and lays nothing out again, while the notes of a film it chose moments from cannot be read", async () => {
    await pass();
    const [made, bills] = [await doc(), calls.length];
    const { run, report } = await pass({ moments: watchedNone });
    expect([run.state, run.reason, report.committedChangeSets]).toEqual(["failed", expect.stringMatching(/rests on what is seen .* cannot be read now/), 0]);
    expect([(await doc()).timeline, calls.length]).toEqual([made.timeline, bills]);
  });

  it("leaves a run started before it, and a scene the person edited, as they are", async () => {
    const earlier = await pass({ chooses: false });
    expect([bought("footage.search"), earlier.report.footage]).toEqual([0, undefined]);
    const nearness = film(await doc(), "scene-2").map((c) => c.id);
    expect(nearness[0]).toBe("scene-2-shot-1");

    const l = ledger();
    await l.updateRun((r) => ({ ...r!, source: { collectionId: COLLECTION, choosesFootage: true } }));
    const d = await doc();
    const [clip] = film(d, "scene-2");
    await edit([{ op: "trimClip", clipId: clip.id, edge: "out", toFrame: clip.start + 45 }]);
    const { report } = await pass();
    expect(report.footage!.map((f) => f.sceneId)).toEqual(["scene-3"]);
    expect(film(await doc(), "scene-2")[0]).toMatchObject({ id: clip.id, duration: 45 });
  });

  describe("what a motion graphic is said to lie over (#531)", () => {
    const PEOPLE: Record<string, string> = { m0004: "Ada", m0005: "Ben", m0006: "Cleo" };
    /** The film as watched, with who is in it, and each note as long as `more` makes it. */
    const named = (more = "") => seeing(SEEN.moments.map((m) => ({ ...m, seen: `${m.seen}${more}`, people: PEOPLE[m.id] ? [{ who: PEOPLE[m.id], basis: "named" as const }] : [] })));
    const { design, category, ...label } = structuredClone(STARTERS.find((s) => s.id === "starter-lower-third")!);
    const graphics = async (): Promise<LibraryGraphic[]> => [{ ...label, category: category as LibraryGraphic["category"], format: 1, collection: null, favourite: false, brandId: null, parentId: null, origin: "starter", revision: 1, content: { design, values: {}, style: {}, speed: 1 }, versions: [], createdAt: AT, updatedAt: AT }];
    const CHECKING = "the last reader before motion graphics";
    const CHOOSING = "where a narrated video gets a motion graphic";
    /** The label's clip after a pass that chooses it, with who the pictures under it show and what its reader was told. */
    async function labelled({ change, more, lands = "" }: { change?: (d: Production) => unknown; more?: string; lands?: string }) {
      await answer("graphics-editor", { graphics: [{ graphic: 1, from: "L1", to: "L1", lands, values: { name: "a warning", role: "" }, why: "It is the point." }] });
      await answer("graphics-check", { checks: [{ graphic: 1, ok: true, problem: "" }] });
      await pass({ ...named(more), graphics });
      expect(calls.filter((c) => c.systemPrompt.includes(CHECKING))).toHaveLength(0);
      if (change) await edit([change(await doc())]);
      await ledger().updateRun((r) => ({ ...r!, choosesGraphics: true }));
      await pass({ ...named(more), graphics });
      const d = await doc();
      const clip = d.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => "plannedAt" in c)!;
      const under = (d.timeline.tracks.find((t) => t.id === "t-images")!.clips as Clip[]).filter((c): c is VideoClip | StillClip => (c.kind === "video" || c.kind === "still") && c.start < clip.start + clip.duration && c.start + c.duration > clip.start);
      const who = under.flatMap((c) => {
        const at = c.kind === "video" ? (c.source.inUs + c.source.outUs) / 2 : c.frameUs!;
        return PEOPLE[SEEN.moments.find((m) => m.startUs <= at && at < m.endUs)?.id ?? ""] ?? [];
      });
      const told = /On screen while it is there: (.*)/.exec(calls.find((c) => c.systemPrompt.includes(CHECKING))!.input)![1];
      return { who: [...new Set(who)], told };
    }

    it("is everyone in the shots chosen for its line, however long each note is", async () => {
      await answer("footage-editor", { lines: [{ ...CHOICE.lines[0], shots: [shot(BOAT), shot(LETTER)] }, CHOICE.lines[1], { ...CHOICE.lines[2], shots: [shot(4)] }] });
      const { who, told } = await labelled({ more: `, ${"slowly ".repeat(120)}`, lands: "make them stop" });
      for (const name of who) expect(told).toContain(`${name}: `);
      expect(told).toMatch(/Ben: .*; then Ada: /);
    });

    it("is also who comes on after its line, while it is still there", async () => {
      await answer("footage-editor", { lines: [CHOICE.lines[0], { ...CHOICE.lines[1], shots: [shot(LETTER)] }, { ...CHOICE.lines[2], shots: [shot(4)] }] });
      const { who, told } = await labelled({ lands: "make them stop" });
      expect(who).toContain("Ada");
      expect(told).toMatch(/^Ben: A boat leaves; .*then Ada: Someone lifts a letter$/);
    });

    it("is the footage pinned to its line, not what was chosen before", async () => {
      const { who, told } = await labelled({ change: (d) => ({ op: "editScene", sceneId: "scene-2", patch: { cut: { footage: [{ lineId: d.storyboard!.scenes[1].scriptLineIds[0], source: { mediaId: CLIP, inUs: 56 * S, outUs: 60 * S }, atUs: 58 * S }] } } }) });
      expect(who).toContain("Cleo");
      expect(told).toMatch(/^Cleo: A door stays shut/);
      expect(told).not.toContain("Ben");
    });

    it("is the picture held under its line", async () => {
      const { who, told } = await labelled({ change: (d) => {
        const { visual, scriptLineIds } = d.storyboard!.scenes[1];
        return { op: "editScene", sceneId: "scene-2", patch: { visual: { ...visual, pictures: [{ kind: "hold", lineId: scriptLineIds[0], mediaId: CLIP, frameUs: 58 * S, move: "push-in", purpose: "Who is meant." }] } } };
      } });
      expect(who).toContain("Cleo");
      expect(told).toContain("Cleo: A door stays shut");
      for (const name of who) expect(told).toContain(`${name}: `);
    });

    it("shows a picture of the person its line names, of the film the library holds, and tells both readers who is in it (#589)", async () => {
      const { design: intro, category: kind, ...rest } = structuredClone(STARTERS.find((s) => s.id === "starter-character-intro")!);
      const introduces = async (): Promise<LibraryGraphic[]> => [{ ...rest, category: kind as LibraryGraphic["category"], format: 1, collection: null, favourite: false, brandId: null, parentId: null, origin: "starter", revision: 1, content: { design: intro, values: {}, style: {}, speed: 1 }, versions: [], createdAt: AT, updatedAt: AT }];
      // Ada is alone in the moment of the letter, and its note names her.
      const seen = seeing(SEEN.moments.map((m) => (m.id === "m0004" ? { ...m, people: [{ who: "Ada", basis: "named" as const }], pictures: [{ ...m.pictures[0], use: ["reaction" as const], shows: "Ada, close, reads a letter" }] } : m)));
      await pass(seen);
      const line = (await doc()).storyboard!.scenes[1].scriptLineIds[0];
      await edit([{ op: "editScriptLine", lineId: line, text: "Ada is the one who says it as clearly as a warning is ever said, and still it does not do what a warning is supposed to do." }]);
      await answer("graphics-editor", { graphics: [{ graphic: 1, from: "L1", to: "L1", lands: "", values: { photo: "P1", name: "Ada" }, why: "It is about her." }] });
      await answer("graphics-check", { checks: [{ graphic: 1, ok: true, problem: "" }] });
      await ledger().updateRun((r) => ({ ...r!, choosesGraphics: true }));
      const { run } = await pass({ ...seen, graphics: introduces });
      expect(run.state, run.reason ?? "").toBe("idle");
      const [entry] = (await doc()).storyboard!.structure!.graphics!;
      expect(entry.graphic.values).toMatchObject({ name: "Ada", photo: { mediaId: CLIP, frameUs: 34 * S } });
      expect((await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).filter((c) => "plannedAt" in c)).toHaveLength(1);
      expect(calls.find((c) => c.systemPrompt.includes(CHOOSING))!.input).toMatch(/P1: Ada, alone\. Ada, close, reads a letter/);
      expect(calls.find((c) => c.systemPrompt.includes(CHECKING))!.input).toMatch(/- a picture \(Photograph\): Ada, alone\. Ada, close, reads a letter/);
    });

    it("goes with the very shot that shows them alone out of a talk of two, and gives a graphic of two events their pictures, in a run made since #602", async () => {
      const both = [{ who: "Ada", basis: "named" as const }, { who: "Ben", basis: "named" as const }];
      const seen = seeing(SEEN.moments.map((m) => {
        if (m.id === "m0004") return { ...m, people: both, pictures: [{ ...m.pictures[0], use: ["reaction" as const], shows: "Close on Ada, reading a letter" }] };
        if (m.id === "m0005") return { ...m, people: both, pictures: [{ ...m.pictures[0], shows: "Ada and Ben in a boat" }] };
        return m.id === "m0003" ? { ...m, people: both, pictures: [{ ...m.pictures[0], shows: "Ben at the shut door" }, { ...m.pictures[0], atUs: 19 * S, shows: "Ben with the key" }] } : m;
      }));
      const [names, events] = ["starter-lower-third", "starter-two-events"].map((id): LibraryGraphic => {
        const { design: own, category: kind, ...rest } = structuredClone(STARTERS.find((s) => s.id === id)!);
        return { ...rest, category: kind as LibraryGraphic["category"], format: 1, collection: null, favourite: false, brandId: null, parentId: null, origin: "starter", revision: 1, content: { design: own, values: {}, style: {}, speed: 1 }, versions: [], createdAt: AT, updatedAt: AT };
      });
      const script = structuredClone(SCRIPT);
      Object.assign(script.chapters[0].sections[1].lines[0], { text: "It is as clear as a warning gets, and still it does not do what it should, because Ada is a reader of letters and has already made up her mind to go." });
      await answer("director", script);
      await answer("footage-editor", { lines: [{ line: "L1", shots: [{ ...shot(BOAT), from: null }, { ...shot(LETTER), from: "Ada is a" }], why: "She has decided." }, CHOICE.lines[1], { ...CHOICE.lines[2], shots: [shot(4)] }] });
      await pass({ ...seen, craft: true });
      const editor = [
        { graphic: 1, from: "L1", to: "L1", lands: "", values: { name: "Ada", role: "A reader of letters" }, why: "A newcomer has not met her." },
        { graphic: 2, from: "L3", to: "L3", lands: "", values: { first: "P2", firstLabel: "About a door", second: "P3", secondLabel: "The conversation" }, why: "It sets the two side by side." },
      ];
      await answer("graphics-editor", { graphics: editor });
      await answer("graphics-check", { checks: [1, 2].map((graphic) => ({ graphic, ok: true, problem: "" })) });
      await ledger().updateRun((r) => ({ ...r!, choosesGraphics: true }));
      const { run } = await pass({ ...seen, graphics: async () => [names, events] });
      expect(run.state, run.reason ?? "").toBe("idle");
      const told = calls.find((c) => c.systemPrompt.includes(CHOOSING))!;
      expect(told.systemPrompt).toContain("goes shot by shot");
      expect(told.input).toMatch(/on screen: \d+\.\d s, who is in the shot is not certain, of Ada and Ben: Ada and Ben in a boat; then \d+\.\d s, who is in the shot is not certain, of Ada and Ben: Ada and Ben in a boat; then \d+\.\d s, Ada, alone in the shot: Close on Ada, reading a letter/);
      expect(told.input).toMatch(/P1: Ada, alone\. Close on Ada/);
      expect(told.input).toMatch(/P2, for L1 and L2 and L3: Ben at the shut door/);
      const d = await doc();
      const clips = d.timeline.tracks.flatMap((t) => t.clips as Clip[]);
      const [label, sides] = clips.filter((c) => "plannedAt" in c).sort((a, b) => a.start - b.start);
      const letter = film(d, "scene-2").find((c) => shows(c, 34))!;
      expect(label.start).toBe(letter.start);
      const until = clips.filter((c) => c.sceneId === "scene-2" && ((c.kind === "still" && c.frameUs! >= 32 * S && c.frameUs! < 36 * S) || c.id === letter.id)).reduce((end, c) => Math.max(end, c.start + c.duration), 0);
      expect(label.start + label.duration).toBeLessThanOrEqual(until);
      expect(calls.find((c) => c.systemPrompt.includes(CHECKING))!.input).toMatch(/On screen while it is there: \d+\.\d s, Ada, alone in the shot: Close on Ada, reading a letter\n/);
      expect((sides as Extract<Clip, { kind: "graphics" }>).capability.params).toMatchObject({ values: { first: { frameUs: 18 * S }, second: { frameUs: 19 * S } } });
    });

    describe("when the film under one that was passed changes (#585)", () => {
      const labels = async () => (await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).filter((c) => "plannedAt" in c);
      const checks = () => calls.filter((c) => c.systemPrompt.includes(CHECKING));
      const left = (report: { findings: Finding[] }) => report.findings.filter((f) => f.code === "graphic_not_shown").map((f) => f.message);
      /** What a look at the draft does: the line keeps its words and gets other footage, or its own back. */
      const otherFilm = async (on: boolean) => {
        const line = (await doc()).storyboard!.scenes[1].scriptLineIds[0];
        await edit([{ op: "editScene", sceneId: "scene-2", patch: { cut: on ? { footage: [{ lineId: line, source: { mediaId: CLIP, inUs: 56 * S, outUs: 60 * S }, atUs: 58 * S }] } : null } }]);
      };
      const verdict = (ok: boolean) => answer("graphics-check", { checks: [{ graphic: 1, ok, problem: ok ? "" : "Somebody else is seen." }] });

      it("leaves it out when it does not fit who is seen now, says so, and shows it again with its own film", async () => {
        await labelled({});
        const [before] = await labels();
        await otherFilm(true);
        await verdict(false);
        const { run, report } = await pass({ ...named(), graphics });
        expect([run.state, await labels()]).toEqual(["idle", []]);
        expect(checks()).toHaveLength(2);
        expect(checks()[1].input).toMatch(/On screen while it is there: Cleo: /);
        expect(left(report)).toEqual([expect.stringContaining("not passed when it was read again (Somebody else is seen)")]);
        const again = await pass({ ...named(), graphics });
        // The reason is kept with the verdict, so a pass that asks nothing says the same.
        expect([again.report.committedChangeSets, checks().length, left(again.report)]).toEqual([0, 2, left(report)]);
        await otherFilm(false);
        expect(left((await pass({ ...named(), graphics })).report)).toEqual([]);
        expect((await labels()).map((c) => c.id)).toEqual([before.id]);
        expect([checks().length, calls.filter((c) => c.systemPrompt.includes(CHOOSING)).length]).toEqual([2, 1]);
      });

      it("keeps it when it still fits, checked once", async () => {
        await labelled({});
        await otherFilm(true);
        await verdict(true);
        await pass({ ...named(), graphics });
        await pass({ ...named(), graphics });
        expect([(await labels()).length, checks().length]).toEqual([1, 2]);
      });

      it("shows none that could not be checked again, and finishes the video", async () => {
        await labelled({});
        await otherFilm(true);
        await writeFile(path.join(ws.fakeDir, "output-graphics-check.json"), "not json");
        const { run, report } = await pass({ ...named(), graphics });
        expect([run.state, await labels(), left(report)]).toEqual(["idle", [], [expect.stringContaining("could not be checked again")]]);
      });

      it("leaves one the person moved where they put it, reads it again only when the film changes, and then tells them", async () => {
        await labelled({});
        const [clip] = await labels();
        await edit([{ op: "moveClip", clipId: clip.id, start: clip.start + 6 }]);
        await verdict(false);
        const changed = (report: { findings: Finding[] }) => report.findings.filter((f) => f.code === "graphic_film_changed").length;
        const moved = await pass({ ...named(), graphics });
        expect([checks().length, changed(moved.report)]).toEqual([1, 0]);
        await otherFilm(true);
        const { report } = await pass({ ...named(), graphics });
        expect([(await labels()).map((c) => c.id), checks().length, changed(report), left(report)]).toEqual([[clip.id], 2, 1, []]);
        expect([changed((await pass({ ...named(), graphics })).report), checks().length]).toEqual([1, 2]);
      });

      it("does not read one again whose line changed and got no other, and shows it once the line is back (#589)", async () => {
        await labelled({});
        const [before] = await labels();
        const line = (await doc()).storyboard!.scenes[1].scriptLineIds[0];
        const said = (await doc()).script!.sections.flatMap((s) => s.lines).find((l) => l.id === line)!.text;
        const say = (text: string) => edit([{ op: "editScriptLine", lineId: line, text }]);
        await say(said.replace("warning", "promise"));
        await otherFilm(true);
        await writeFile(path.join(ws.fakeDir, "output-graphics-editor.json"), "not json");
        await verdict(false);
        await pass({ ...named(), graphics });
        expect([checks().length, await labels()]).toEqual([1, []]);
        await say(said);
        await verdict(true);
        const { report } = await pass({ ...named(), graphics });
        expect([(await labels()).map((c) => c.id), checks().length, left(report)]).toEqual([[before.id], 2, []]);
      });

      it("reads one the person moved again when the film changes where they put it, though not where it was (#589)", async () => {
        await answer("footage-editor", { lines: [{ ...CHOICE.lines[0], shots: [shot(BOAT)] }, { ...CHOICE.lines[1], shots: [shot(LETTER)] }, { ...CHOICE.lines[2], shots: [shot(4)] }] });
        await labelled({});
        const d = await doc();
        const [clip] = await labels();
        const letter = film(d, "scene-2").find((c) => shows(c, 34))!;
        await edit([{ op: "moveClip", clipId: clip.id, start: letter.start + 10 }]);
        await verdict(false);
        await pass({ ...named(), graphics });
        // Moved again, it is still a move.
        await edit([{ op: "moveClip", clipId: clip.id, start: letter.start + 12 }]);
        const moved = await pass({ ...named(), graphics });
        const told = (report: { findings: Finding[] }) => report.findings.filter((f) => f.code === "graphic_film_changed").length;
        expect([checks().length, told(moved.report)]).toEqual([1, 0]);
        const line = d.storyboard!.scenes[1].scriptLineIds[1];
        await edit([{ op: "editScene", sceneId: "scene-2", patch: { cut: { footage: [{ lineId: line, source: { mediaId: CLIP, inUs: 56 * S, outUs: 60 * S }, atUs: 58 * S }] } } }]);
        const { report } = await pass({ ...named(), graphics });
        expect([checks().length, told(report), (await labels()).length]).toEqual([2, 1, 1]);
      });

      it("reads the film where the person had put the one it takes the place of", async () => {
        await answer("footage-editor", { lines: [{ ...CHOICE.lines[0], shots: [shot(BOAT)] }, { ...CHOICE.lines[1], shots: [shot(LETTER)] }, { ...CHOICE.lines[2], shots: [shot(4)] }] });
        await labelled({});
        const d = await doc();
        const [clip] = await labels();
        const letter = film(d, "scene-2").find((c) => shows(c, 34))!;
        // They put it over the letter, which Ada holds, and then its line is said another way.
        await edit([{ op: "moveClip", clipId: clip.id, start: letter.start + 85 }, { op: "trimClip", clipId: clip.id, edge: "out", toFrame: letter.start + 103 }]);
        const line = d.storyboard!.scenes[1].scriptLineIds[0];
        const said = d.script!.sections.flatMap((s) => s.lines).find((l) => l.id === line)!.text;
        await edit([{ op: "editScriptLine", lineId: line, text: `${said.replace(/[.]$/, "")}, a warning all the same.` }]);
        await pass({ ...named(), graphics });
        expect(checks()).toHaveLength(2);
        const told = /On screen while it is there: (.*)/.exec(checks()[1].input)![1];
        expect(told).toContain("Ada: ");
        expect(told).not.toContain("Ben: ");
      });
    });

    it("reads the same after the video is laid out, so a check that failed is made again without choosing again", async () => {
      await answer("graphics-editor", { graphics: [{ graphic: 1, from: "L1", to: "L1", lands: "", values: { name: "a warning", role: "" }, why: "It is the point." }] });
      await pass({ ...named(), graphics });
      await ledger().updateRun((r) => ({ ...r!, choosesGraphics: true }));
      await writeFile(path.join(ws.fakeDir, "output-graphics-check.json"), "not json");
      await pass({ ...named(), graphics });
      await answer("graphics-check", { checks: [{ graphic: 1, ok: true, problem: "" }] });
      await pass({ ...named(), graphics });
      // The check is asked twice in the pass its answer cannot be read in (#592), and once in the next.
      expect([CHOOSING, CHECKING].map((what) => calls.filter((c) => c.systemPrompt.includes(what)).length)).toEqual([1, 3]);
    });
  });

  describe("film without a picture in it (#581)", () => {
    const realized = async (sceneId: string) => (await ledger().listSteps()).filter((r) => r.kind === "realize" && r.unit === sceneId && r.status === "succeeded").at(-1)!;

    it("leaves a video made before film was measured as it is, and measures none of it", async () => {
      await pass();
      const made = await doc();
      // Both as they were made before (4104d19): the film of each scene, and what it is kept by.
      expect(["scene-2", "scene-3"].map((id) => film(made, id).map((c) => [c.source.inUs, c.source.outUs]))).toEqual([
        [[42_900_000, 48_000_000], [48_000_000, 53_100_000], [283_333, 3_716_666], [12_566_667, 16_000_000]],
        [[30_533_333, 36_000_000], [36_000_000, 41_466_667]],
      ]);
      expect([(await realized("scene-2")).outputs.laidFor, (await realized("scene-3")).outputs.laidFor, ...(await ledger().listSteps()).filter((r) => r.kind === "script").map((r) => r.fingerprint)]).toEqual([
        "504308b217f7fa249b5691f53b93f56835600fd2a243627d3929b1f0d7e3b0d7",
        "7b9b2b9c99c2e89074b5a65b06184b0a5f18aa2c605153322d96d2fa1e338081",
        "92ff7e630edc7d452bc6c6282d27373afef98965eb277f6d34d2dca05797ae12",
      ]);
      const records = await ledger().listSteps();
      const [bills, measured] = [calls.length, vi.fn(async () => [{ inUs: 0, outUs: 64 * S }])];
      const { run, report } = await pass({ measureFilm: measured as never });
      expect([run.state, report.committedChangeSets, calls.length, measured.mock.calls.length]).toEqual(["idle", 0, bills, 0]);
      expect(await ledger().listSteps()).toEqual(records);
      expect((await doc()).timeline).toEqual(made.timeline);
    });

    /** Film with nothing to see in these stretches, given in seconds, as it is measured: with what is beside the film asked about. */
    const blankAt = (...stretches: Array<[number, number]>) => vi.fn<NonNullable<PassDeps["measureFilm"]>>(async (_, film) => stretches.map(([from, to]) => ({ inUs: from * S, outUs: to * S })).filter((r) => r.inUs < film.outUs + 3.5 * S && film.inUs - 3.5 * S < r.outUs));
    const touching = (clips: VideoClip[], ...stretches: Array<[number, number]>) => clips.filter(({ source }) => stretches.some(([from, to]) => source.inUs < to * S && from * S < source.outUs)).map((c) => c.id);
    const laidFor = async (sceneId: string) => (await realized(sceneId)).outputs.laidFor;

    it("lays a scene out clear of black and of its fades, wherever they fall, and measures and buys nothing again", async () => {
      // In the boat's own shot after its picture, across the film that filled the rest, and in what would take its place.
      const black: Array<[number, number]> = [[46.5, 48.5], [12, 13], [38, 38.6], [9, 9.5]];
      const measured = blankAt(...black);
      const { run, report } = await pass({ measureFilm: measured });
      expect(run.state, run.reason ?? "").toBe("idle");
      const d = await doc();
      for (const sceneId of ["scene-2", "scene-3"]) {
        const clips = film(d, sceneId);
        expect(touching(clips, ...black)).toEqual([]);
        for (const [i, c] of clips.entries()) if (i > 0) expect(c.start).toBe(clips[i - 1].start + clips[i - 1].duration);
      }
      // The moments chosen are still what is shown, and only what was picked was measured.
      expect([shows(film(d, "scene-2")[0], 46), film(d, "scene-3").some((c) => shows(c, 34))]).toEqual([true, true]);
      expect(codes(report)).not.toContain("film_blank");
      expect(measured.mock.calls.length).toBeLessThan(40);
      const [times, bills] = [measured.mock.calls.length, calls.length];
      const again = await pass({ measureFilm: measured });
      expect([again.report.committedChangeSets, measured.mock.calls.length, calls.length]).toEqual([0, times, bills]);
    });

    it("lets a held frame go in a planned silence only as far as the film has a picture", async () => {
      // A short line, so the frame held for it is still on screen when it ends.
      await answer("director", { ...SCRIPT, chapters: [{ ...SCRIPT.chapters[0], sections: [SCRIPT.chapters[0].sections[0], says("context", "It is a clear warning, and she looks.", "And yet nobody in the room moves, and nobody says what every one of them must be thinking about by now, which is that it was opened long before any of them came here tonight.")] }, SCRIPT.chapters[1]] });
      await answer("footage-editor", { lines: [{ line: "L1", shots: [shot(BOAT, 1, true)], why: "She looks." }, ...CHOICE.lines.slice(1)] });
      const black: Array<[number, number]> = [[47.2, 49.5]];
      const measureFilm = blankAt(...black);
      await pass({ measureFilm });
      const scene = (await doc()).storyboard!.scenes[1];
      await edit([{ op: "editScene", sceneId: "scene-2", patch: { cut: { pauses: [{ lineId: scene.scriptLineIds[0], ms: 2500 }] } } }]);
      const { run, report } = await pass({ measureFilm });
      expect(run.state, run.reason ?? "").toBe("idle");
      const clips = film(await doc(), "scene-2");
      expect(touching(clips, ...black)).toEqual([]);
      // It was let go all the same: film plays on from the very frame that was held.
      expect(clips.some((c) => Math.abs(c.source.inUs - 46 * S) < 40_000)).toBe(true);
      expect(codes(report)).not.toContain("film_blank");
    });

    it("never plays the same moment twice where the film goes on from a held picture and has none soon after", async () => {
      const again: Array<[string, string]> = [];
      for (const [i, [frame, pause, black]] of ([[37, 2500, [39, 41]], [37, 1500, [39.5, 41]], [37, 2500, [40.5, 43]]] as Array<[number, number, [number, number]]>).entries()) {
        const measureFilm = blankAt(black);
        if (i === 0) {
          await answer("director", { ...SCRIPT, chapters: [{ ...SCRIPT.chapters[0], sections: [SCRIPT.chapters[0].sections[0], says("context", "It is a clear warning, and she looks.", "And yet nobody in the room moves, and nobody says what every one of them must be thinking about by now, which is that it was opened long before any of them came here tonight.")] }, SCRIPT.chapters[1]] });
          await pass({ measureFilm });
        }
        const scene = (await doc()).storyboard!.scenes[1];
        const line = scene.scriptLineIds[0];
        await edit([{ op: "editScene", sceneId: "scene-2", patch: { visual: { ...scene.visual, pictures: [{ kind: "hold", lineId: line, mediaId: CLIP, frameUs: frame * S, move: "none", purpose: "Who is meant" }] }, cut: { pauses: [{ lineId: line, ms: pause }] } } }]);
        const { run } = await pass({ measureFilm });
        expect(run.state, run.reason ?? "").toBe("idle");
        const clips = film(await doc(), "scene-2");
        expect(touching(clips, black)).toEqual([]);
        for (const [n, c] of clips.entries()) for (const o of clips.slice(n + 1)) if (c.source.mediaId === o.source.mediaId && c.source.inUs < o.source.outUs - 40_000 && o.source.inUs < c.source.outUs - 40_000) again.push([`${frame} ${pause}`, `${c.id} ${o.id}`]);
      }
      expect(again).toEqual([]);
    });

    it("says that film could not be measured, tries it again on the next pass, and replaces it only if it is black", async () => {
      const failing = vi.fn(async () => Promise.reject(new Error("no FFmpeg")));
      const first = await pass({ measureFilm: failing });
      expect(first.run.state, first.run.reason ?? "").toBe("idle");
      const unsure = (report: { findings: Finding[] }) => report.findings.filter((f) => f.code === "film_unmeasured" && f.sceneId).map((f) => [f.sceneId, f.severity]);
      expect(unsure(first.report)).toEqual([["scene-2", "info"], ["scene-3", "info"]]);
      // Each piece twice, and no more.
      const asked = failing.mock.calls.map((c) => JSON.stringify((c as unknown[])[1]));
      expect(new Set(asked).size * 2).toBe(asked.length);
      expect([await laidFor("scene-2"), await laidFor("scene-3")]).toEqual([undefined, undefined]);
      const made = await doc();
      const second = await pass({ measureFilm: failing });
      expect([unsure(second.report).length, second.report.committedChangeSets]).toEqual([2, 0]);
      // Measured at last: black under the second scene, and nothing wrong with the third.
      const third = await pass({ measureFilm: blankAt([49, 50]) });
      const now = await doc();
      expect(unsure(third.report)).toEqual([]);
      expect([touching(film(made, "scene-2"), [49, 50]).length, touching(film(now, "scene-2"), [49, 50]).length]).toEqual([1, 0]);
      expect(film(now, "scene-3")).toEqual(film(made, "scene-3").map((c, i) => ({ ...c, start: film(now, "scene-3")[i].start })));
      const settled = blankAt();
      expect([(await pass({ measureFilm: settled })).report.committedChangeSets, settled.mock.calls.length]).toEqual([0, 0]);
    });

    it("ends when every film it turns to is black, stops nothing and says so", async () => {
      let measured = 0;
      const { run, report } = await pass({ measureFilm: async (_, f) => (measured++, [{ inUs: f.inUs, outUs: f.inUs + 200_000 }]) });
      expect(run.state, run.reason ?? "").toBe("idle");
      expect(measured).toBeLessThan(60);
      // There is no film left to show, so the scene keeps the brand background.
      expect(film(await doc(), "scene-2")).toEqual([]);
      expect(report.findings.filter((f) => f.code === "film_blank" && f.sceneId === "scene-2")).toEqual([expect.objectContaining({ severity: "info", message: expect.stringContaining("brand background") })]);
    });

    it("says so also in a pass that lays its scenes out twice, for the graphics and then for good", async () => {
      const black: NonNullable<PassDeps["measureFilm"]> = async (_, f) => [{ inUs: f.inUs, outUs: f.inUs + 200_000 }];
      const { design, category, ...label } = structuredClone(STARTERS.find((s) => s.id === "starter-lower-third")!);
      const graphics = async (): Promise<LibraryGraphic[]> => [{ ...label, category: category as LibraryGraphic["category"], format: 1, collection: null, favourite: false, brandId: null, parentId: null, origin: "starter", revision: 1, content: { design, values: {}, style: {}, speed: 1 }, versions: [], createdAt: AT, updatedAt: AT }];
      await answer("graphics-editor", { graphics: [] });
      await pass({ measureFilm: black });
      await ledger().updateRun((r) => ({ ...r!, choosesGraphics: true }));
      const { run, report } = await pass({ measureFilm: black, graphics });
      expect(run.state, run.reason ?? "").toBe("idle");
      expect(report.steps.filter((s) => s.kind === "choose-graphics").map((s) => s.outcome)).toEqual(["ran"]);
      const d = await doc();
      for (const sceneId of ["scene-2", "scene-3"]) {
        expect(film(d, sceneId)).toEqual([]);
        expect(report.findings.filter((f) => f.code === "film_blank" && f.sceneId === sceneId)).toEqual([expect.objectContaining({ message: expect.stringContaining("brand background") })]);
      }
    });

    it("uses up no round on an edge that is found a little further on each time it is measured", async () => {
      // As its edges move with where the measuring begins: 10 ms more every time, up to 80 ms.
      const times = new Map<number, number>();
      const canvases: unknown[] = [];
      const measured: NonNullable<PassDeps["measureFilm"]> = async (_, f, _signal, canvas) => {
        canvases.push(canvas);
        return [[46.5, 48.5], [12, 13]].flatMap(([from, to]) => {
          const more = Math.min(8, times.get(from) ?? 0) * 10_000;
          const r = { inUs: from * S - more, outUs: to * S + more };
          if (r.inUs >= f.outUs || f.inUs >= r.outUs) return [];
          times.set(from, (times.get(from) ?? 0) + 1);
          return [r];
        });
      };
      const { report } = await pass({ measureFilm: measured });
      expect(codes(report)).not.toContain("film_blank");
      expect([await laidFor("scene-2"), await laidFor("scene-3")]).not.toContain(undefined);
      // Found by the pieces that showed it, all measured in one round, and by none after it.
      expect(Math.max(...times.values())).toBeLessThanOrEqual(2);
      // Measured as this video shows it.
      expect(canvases[0]).toMatchObject({ width: 1920, height: 1080 });
    });

    it("leaves a scene the person made final, and lays out clear of black only the one whose line changed", async () => {
      await pass();
      const made = await doc();
      await edit([{ op: "setSceneStatus", sceneId: "scene-2", status: "final" }]);
      await answer("footage-editor", { lines: [{ line: "L3", shots: [shot(1)], why: "The letter." }] });
      await edit([{ op: "editScriptLine", lineId: made.storyboard!.scenes[2].scriptLineIds[0], text: "So the door was only ever a door, and the letter is what they were all of them talking about from the very start." }]);
      const { report } = await pass({ measureFilm: blankAt([44.5, 47], [35, 35.5]) });
      const now = await doc();
      expect(film(now, "scene-2")).toEqual(film(made, "scene-2"));
      expect(film(now, "scene-3").length).toBeGreaterThan(0);
      expect(touching(film(now, "scene-3"), [44.5, 47], [35, 35.5])).toEqual([]);
      expect(codes(report)).not.toContain("person_decision_kept");
    });
  });
});
