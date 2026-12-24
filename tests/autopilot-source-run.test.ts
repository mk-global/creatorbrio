import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";

// A run made from a source collection, through the run controller (#471, A4 of #398): the run keeps its collection, and
// before each of its passes the controller reads that collection from the library as the media registry holds it then,
// with the real store, media registry and collection store on the shared setup (helpers/autopilot-fixtures.ts). The model
// is the subprocess standing in for the Claude CLI; the collection's one media carries the synthetic fixture's transcript
// and shots, published as the analysers publish them, so no FFmpeg, network or model is needed.

const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { createHash } from "node:crypto";
import { AutopilotController } from "@/lib/video/autopilot/controller";
import { DEFAULT_ROUTES } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { analyserKey, SHOTS, SHOTS_FILE, SPEECH, SPEECH_LATER_TRACK, SUBTITLES, TRANSCRIPT_FILE } from "@/lib/video/library/analysers";
import { SCENES_EFFORT, SCENES_FILE, SCENES_MODEL, SCENES_PROMPT_VERSION, scenesIdentity, silentScenes, type ScenesOutput } from "@/lib/video/library/scenes";
import { findablesOf, MomentIndex } from "@/lib/video/library/understanding/moment-index";
import { CollectionStore } from "@/lib/video/media/collections";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { SourceLibrary } from "@/types/source-library";
import type { MediaUnderstanding } from "@/types/understanding";
import { AT, BRAND, PRODUCTION_ID as ID, asSourceScript, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { fixtureSnapshot } from "./helpers/source-library-fixture";
import { STORY, storedMoment } from "./helpers/understanding-fixtures";

let ws: AutopilotWorkspace;
const controllers: AutopilotController[] = [];

const COLLECTION = "signal-shorts";
const mediaId = (n: number) => createHash("sha256").update(`synthetic source media ${n}`).digest("hex");
const FIRST = mediaId(1);
const SECOND = mediaId(2);
// The fixture transcript's first line, which only a researcher given the collection's transcripts can read.
const DAWN = "The signal came back at dawn.";

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  // The researcher's answer has no claims: the research step is all these tests look at.
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify({ claims: [] }));
  await registerMedia(ws.workdir, [
    { mediaId: FIRST, kind: "video", durationUs: 24_000_000 },
    { mediaId: SECOND, kind: "video", durationUs: 24_000_000 },
  ]);
  const collections = new CollectionStore(ws.media, { now: () => AT });
  await collections.create({ id: COLLECTION, title: "Signal shorts", rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Synthetic clips, no real film"], use: "internal-only", note: null } });
  await collections.addMedia(COLLECTION, FIRST);
});

afterEach(async () => {
  for (const c of controllers.splice(0)) await c.shutdown();
  vi.restoreAllMocks();
  await ws.dispose();
});

/** Publishes the fixture's analysis for a media the way the analysers do, so the library reads its transcript and shots. */
async function publishAnalysis(id: string, home = path.join(ws.workdir, "video-media")): Promise<void> {
  const analysis = fixtureSnapshot(id).analyses[0];
  const place = (identity: { id: string; version: string }) => path.join(home, "objects", id, "analysis", encodeURIComponent(analyserKey(identity)));
  await mkdir(place(SUBTITLES), { recursive: true });
  await mkdir(place(SHOTS), { recursive: true });
  await writeFile(path.join(place(SUBTITLES), TRANSCRIPT_FILE), JSON.stringify({ stream: null, transcript: analysis.transcript, none: null }));
  await writeFile(path.join(place(SHOTS), SHOTS_FILE), JSON.stringify({ threshold: 0.3, shots: analysis.shots }));
}

/** Publishes one scene over every shot of a media, as the summaries' worker writes it. */
async function publishSummary(id: string, writtenAt: string, summary: string): Promise<void> {
  const { shots } = fixtureSnapshot(id).analyses[0];
  const dir = path.join(ws.workdir, "video-media", "objects", id, "analysis", encodeURIComponent(analyserKey(scenesIdentity(SUBTITLES, SHOTS))));
  await mkdir(dir, { recursive: true });
  const scenes = [{ ...silentScenes(shots)[0], summary }];
  const output: ScenesOutput = { promptVersion: SCENES_PROMPT_VERSION, model: SCENES_MODEL, effort: SCENES_EFFORT, inputs: { transcript: SUBTITLES, shots: SHOTS }, writtenAt, costUsd: 0, droppedCharacters: 0, scenes };
  await writeFile(path.join(dir, SCENES_FILE), JSON.stringify(output));
}

function controller(overrides: Partial<ConstructorParameters<typeof AutopilotController>[0]> = {}): AutopilotController {
  const c = new AutopilotController({
    dataDir: ws.workdir,
    store: ws.store,
    media: ws.media,
    renders: ws.renders,
    now: () => new Date().toISOString(),
    brand: async () => BRAND,
    routes: async () => ({ ok: true, routes: DEFAULT_ROUTES }),
    debounceMs: 10,
    pollMs: 10,
    checkRender: async () => [],
    ...overrides,
  });
  controllers.push(c);
  return c;
}

/** The production a run made from the collection starts from: a hybrid production at its first stage. */
async function createFromCollection(format: "youtube" | "instagram-reel" = "youtube"): Promise<void> {
  const result = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format, instruction: "Make a short film essay about waiting for a signal", fromCollection: true }));
  if (result.status !== "applied") throw new Error(`the production was not created: ${result.status}`);
}

async function settled(c: AutopilotController) {
  await c.idle(ID);
  await new Promise((r) => setTimeout(r, 50));
  await c.idle(ID);
  return (await c.status(ID))!;
}

const researcherCalls = async () => (await readFile(path.join(ws.fakeDir, "roles"), "utf8").catch(() => "")).split("\n").filter((r) => r === "researcher").length;
const researcherInput = () => readFile(path.join(ws.fakeDir, "stdin-researcher"), "utf8");
const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");

describe("a run made from a source collection (#471)", () => {
  it("keeps its collection for its life, and its first pass researches the collection's transcripts", { timeout: 60_000 }, async () => {
    await publishAnalysis(FIRST);
    await createFromCollection();
    const c = controller();
    const started = await c.start(ID, 5, { pipeline: "narrated", source: { collectionId: COLLECTION } });
    expect(started.ok).toBe(true);
    await settled(c);
    expect((await ledger().readRun())!.source).toEqual({ collectionId: COLLECTION });
    expect(await researcherCalls()).toBe(1);
    // The researcher read the collection's transcript, labelled as its first document, and no web page.
    const input = await researcherInput();
    expect(input).toContain(DAWN);
    expect(input).toContain("D1");
  });

  it("reads the collection as it is before each pass: a media transcribed after the run started is in the next pass's library", { timeout: 60_000 }, async () => {
    await publishAnalysis(FIRST);
    await new CollectionStore(ws.media, { now: () => AT }).addMedia(COLLECTION, SECOND);
    await createFromCollection();
    const c = controller();
    await c.start(ID, 5, { pipeline: "narrated", source: { collectionId: COLLECTION } });
    const first = await settled(c);
    // Research over part of a collection would be kept for good, so the first pass waits for the second media and buys nothing.
    expect(first.run.state).toBe("failed");
    expect(first.run.reason).toContain("1 of the 2 media");
    expect(await researcherCalls()).toBe(0);

    await publishAnalysis(SECOND);
    await c.resume(ID);
    await settled(c);
    expect(await researcherCalls()).toBe(1);
    // Both media's transcripts reached the researcher, each its own document.
    const input = await researcherInput();
    expect(input).toContain("D1");
    expect(input).toContain("D2");
  });

  it("reads the scene summaries written before the production was made, and none written since", { timeout: 60_000 }, async () => {
    await publishAnalysis(FIRST);
    await publishAnalysis(SECOND);
    await new CollectionStore(ws.media, { now: () => AT }).addMedia(COLLECTION, SECOND);
    await publishSummary(FIRST, "2000-01-01T00:00:00.000Z", "Summarised before the production.");
    await publishSummary(SECOND, "2999-01-01T00:00:00.000Z", "Summarised after the production.");
    await createFromCollection();
    const c = controller();
    await c.start(ID, 5, { pipeline: "narrated", source: { collectionId: COLLECTION } });
    await settled(c);
    const input = await researcherInput();
    expect(input).toContain("Summarised before the production.");
    expect(input).not.toContain("Summarised after the production.");
  });

  it("stops for want of a library, buying nothing, when the library cannot be read", { timeout: 60_000 }, async () => {
    await publishAnalysis(FIRST);
    await createFromCollection();
    const reads: Array<[string, string | undefined]> = [];
    const c = controller({
      library: async (collectionId, startedAt) => {
        reads.push([collectionId, startedAt]);
        throw new Error("the library is unreadable in this test");
      },
    });
    await c.start(ID, 5, { pipeline: "narrated", source: { collectionId: COLLECTION } });
    const status = await settled(c);
    // It is told when the production was made, so that it can leave out the scene summaries written since.
    expect(reads).toEqual([[COLLECTION, AT]]);
    expect(status.run.state).toBe("failed");
    expect(status.run.reason).toMatch(/no source library is available/);
    expect(await researcherCalls()).toBe(0);
    expect(status.run.budget.spentUsd).toBe(0);
  });

  it("waits while footage it draws on is on a drive that is away, changing and buying nothing, and goes on when it is back (#505)", { timeout: 120_000 }, async () => {
    const drive = path.join(ws.workdir, "drive");
    const source = { path: path.join(drive, "Series", "e1.mkv"), workDir: path.join(drive, "Series - CreatorBrio index") };
    /** Makes a media of the collection one referenced on the drive, its analysis in the working folder there. */
    const onDrive = async (id: string) => {
      const file = path.join(ws.workdir, "video-media", "objects", id, "record.json");
      const record = (await ws.media.get(id))!;
      await mkdir(path.dirname(source.path), { recursive: true });
      await writeFile(source.path, "x");
      await writeFile(file, JSON.stringify({ ...record, source }));
      // The registry reads its records again once their folder's time moves, as its own rewrites make it.
      await utimes(path.join(ws.workdir, "video-media", "objects"), new Date(), new Date(Date.now() + 1000));
      await publishAnalysis(id, source.workDir);
    };
    await onDrive(FIRST);
    await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify({ claims: [{ text: "Someone says the signal came back at dawn.", sensitive: false, evidence: [{ document: "D1", quote: DAWN }] }] }));
    const line = (text: string, claims: string[] = []) => ({ text, claims });
    const script = {
      hooks: [{ text: "What does a returning signal mean to someone waiting?", technique: "question", rationale: "Opens on the wait." }],
      chapters: [
        {
          title: "The signal",
          sections: [
            { role: "hook", lines: [line("What does a returning signal mean to someone waiting?")] },
            { role: "context", lines: [line("The dawn signal means they were never really alone.", ["C1"]), line("That is where the waiting turns, and where the long silence in the room finally starts to mean something to both of them.")] },
          ],
        },
        {
          title: "The door",
          sections: [
            {
              role: "point",
              lines: [
                line("Then there is a door, and a choice about it that neither of them wants to make alone in the dark."),
                line("Some doors are meant to stay open, and some choices are only made once, with no way back to the room they left."),
                line("What they decide next is the whole story of the night, and the reason we keep watching until the very end."),
              ],
            },
          ],
        },
      ],
    };
    await writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(asSourceScript(script)));
    await createFromCollection("instagram-reel");
    const calls = () => readFile(path.join(ws.fakeDir, "roles"), "utf8");
    const current = async () => {
      const loaded = await ws.store.load(ID);
      return loaded.status === "ok" ? loaded.state.history.current : null;
    };
    const c = controller();
    await c.start(ID, 5, { pipeline: "narrated", source: { collectionId: COLLECTION, mediaIds: [FIRST] } });
    await settled(c);
    const before = await current();
    const bought = await calls();
    expect(before!.script!.sections.flatMap((s) => s.lines.flatMap((l) => l.claimIds))).toHaveLength(1);

    await rename(drive, `${drive}-away`);
    await c.resume(ID);
    const away = await settled(c);
    expect(away.run).toMatchObject({ state: "waiting", reason: expect.stringMatching(/connect its drive/) });
    expect(await calls()).toBe(bought);
    expect(await current()).toEqual(before);

    await rename(`${drive}-away`, drive);
    await c.resume(ID);
    const back = await settled(c);
    expect(back.run.reason ?? "").not.toMatch(/drive/);
    expect(await calls()).not.toContain("reviser");
    expect((await current())!.script).toEqual(before!.script);
  });

  it("is held by what was seen in a video that is away or heard again, as by a transcript, and by no other (#537)", { timeout: 60_000 }, async () => {
    const seenIn = (id: string, seen: string): MediaUnderstanding => ({ mediaId: id, by: { id: "creatorbrio.understanding", version: "1" }, transcript: SUBTITLES, shots: fixtureSnapshot(id).analyses[0].shots, story: STORY, moments: [storedMoment(fixtureSnapshot(id).analyses[0].shots, 1, 0, 0, { seen })] });
    const LAMP = "The lamp swings over the water.";
    // What was watched stays known while its drive is away, as after a restart it may not.
    const watched = [seenIn(FIRST, LAMP), seenIn(SECOND, "A dog sleeps by the shut door.")];
    const names = (id: string) => (id === FIRST ? "One" : "Two");
    const held = { holds: async () => ({ watched, index: new MomentIndex(watched.flatMap((u) => findablesOf(u, names(u.mediaId), false))), nameOf: names }) };
    await publishAnalysis(FIRST);
    await publishAnalysis(SECOND);
    await new CollectionStore(ws.media, { now: () => AT }).addMedia(COLLECTION, SECOND);
    await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify({ claims: [{ text: "A lamp swings over water.", sensitive: false, evidence: [{ document: "V1", quote: LAMP }] }] }));
    // The script cannot be used, so that what was researched is all the production draws on.
    await writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify({ hooks: [], chapters: [] }));
    await createFromCollection();
    const c = controller({ moments: held });
    await c.start(ID, 5, { pipeline: "narrated", source: { collectionId: COLLECTION, readsSeen: true } });
    await settled(c);
    const loaded = await ws.store.load(ID);
    expect(loaded.status === "ok" && loaded.state.history.current.research!.sources.map((s) => [s.retrievedBy, s.title])).toEqual([["footage-notes", "What is seen in One"]]);

    const recordOf = (id: string) => path.join(ws.workdir, "video-media", "objects", id, "record.json");
    const change = async (id: string, to: (record: { facts: object }) => object) => {
      const record = JSON.parse(await readFile(recordOf(id), "utf8"));
      await writeFile(recordOf(id), JSON.stringify({ ...record, ...to(record) }));
      await utimes(path.join(ws.workdir, "video-media", "objects"), new Date(), new Date(Date.now() + 1000 * ++moves));
      await c.resume(ID);
      return (await settled(c)).run;
    };
    // Left out of the file when undefined, as for a video that is not referenced on a drive.
    const move = (id: string, away: boolean) => change(id, () => ({ source: away ? { path: "/nonexistent/drive/e.mkv", workDir: "/nonexistent/drive/index" } : undefined }));
    let moves = 0;
    expect((await move(SECOND, true)).reason ?? "").not.toMatch(/drive/);
    await move(SECOND, false);
    expect(await move(FIRST, true)).toMatchObject({ state: "waiting", reason: expect.stringMatching(/connect its drive/) });
    // Nor by the sound of the other, but by that of the one it was seen in (#544).
    await move(FIRST, false);
    const hearAgain = async (id: string) => {
      await rm(path.join(path.dirname(recordOf(id)), "analysis"), { recursive: true });
      return change(id, ({ facts }) => ({ facts: { ...facts, audio: { track: 1, codec: "ac3", sampleRate: 48_000, channels: 6 } } }));
    };
    expect((await hearAgain(SECOND)).reason ?? "").not.toMatch(/transcribing/);
    expect(await hearAgain(FIRST)).toMatchObject({ state: "waiting", reason: expect.stringMatching(/still transcribing/) });
  });

  it("is not held by media of its collection it does not draw on, away on another drive (#505)", { timeout: 60_000 }, async () => {
    await publishAnalysis(FIRST);
    await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify({ claims: [{ text: "Someone says the signal came back at dawn.", sensitive: false, evidence: [{ document: "D1", quote: DAWN }] }] }));
    await createFromCollection();
    const c = controller();
    await c.start(ID, 5, { pipeline: "narrated", source: { collectionId: COLLECTION } });
    await settled(c);
    const record = (await ws.media.get(SECOND))!;
    await writeFile(path.join(ws.workdir, "video-media", "objects", SECOND, "record.json"), JSON.stringify({ ...record, source: { path: "/nonexistent/drive/e2.mkv", workDir: "/nonexistent/drive/index" } }));
    await new CollectionStore(ws.media, { now: () => AT }).addMedia(COLLECTION, SECOND);
    await c.resume(ID);
    expect((await settled(c)).run.reason ?? "").not.toMatch(/drive/);
  });

  describe("while the film's own sound is not known or not heard yet (#544)", () => {
    const FIRST_TRACK = { codec: "aac", sampleRate: 48_000, channels: 2 };
    const LATER_TRACK = { track: 1, codec: "ac3", sampleRate: 48_000, channels: 6 };
    const NIGHT = "We shot this in one night.";
    const objectDir = (id: string) => path.join(ws.workdir, "video-media", "objects", id);
    let clock = 1000;
    /** Rewrites a media's sound facts in its record; the registry reads its records again once their folder's time moves. */
    async function setAudio(id: string, audio: object): Promise<void> {
      const file = path.join(objectDir(id), "record.json");
      const record = JSON.parse(await readFile(file, "utf8"));
      await writeFile(file, JSON.stringify({ ...record, facts: { ...record.facts, audio } }));
      await utimes(path.join(ws.workdir, "video-media", "objects"), new Date(), new Date(Date.now() + (clock += 1000)));
    }
    /** Publishes a transcript heard in one of the media's tracks, with its first line as `first` says it, and its shots. */
    async function publishSpeech(id: string, by: { id: string; version: string }, first = DAWN): Promise<void> {
      const analysis = fixtureSnapshot(id).analyses[0];
      const said = first.split(" ");
      const words = analysis.transcript.words.map((w, i) => (i < 6 ? { ...w, text: said[i] } : w));
      const place = (identity: { id: string; version: string }) => path.join(objectDir(id), "analysis", encodeURIComponent(analyserKey(identity)));
      for (const identity of [by, SHOTS]) await mkdir(place(identity), { recursive: true });
      await writeFile(path.join(place(SHOTS), SHOTS_FILE), JSON.stringify({ threshold: 0.3, shots: analysis.shots }));
      await writeFile(path.join(place(by), TRANSCRIPT_FILE), JSON.stringify({ source: null, transcript: { ...analysis.transcript, engine: by.id, words }, none: null }));
    }
    async function setJob(id: string, state: "queued" | "failed" | "succeeded"): Promise<void> {
      const key = analyserKey(SPEECH_LATER_TRACK);
      await mkdir(path.join(objectDir(id), "analysis-jobs"), { recursive: true });
      await writeFile(path.join(objectDir(id), "analysis-jobs", `${encodeURIComponent(key)}.json`), JSON.stringify({ version: 1, mediaId: id, kind: key, state, attempts: 1, updatedAt: AT, history: [] }));
    }
    const calls = () => readFile(path.join(ws.fakeDir, "roles"), "utf8").catch(() => "");
    const start = async (c: AutopilotController, mediaIds?: string[]) => {
      await createFromCollection();
      expect((await c.start(ID, 5, { pipeline: "narrated", source: { collectionId: COLLECTION, ...(mediaIds ? { mediaIds } : {}) } })).ok).toBe(true);
      return settled(c);
    };
    const waitsFor = (reason: RegExp) => ({ state: "waiting", reason: expect.stringMatching(reason) });

    it("chooses the sound first, buys nothing on a commentary's words, and goes on by itself with the film's", { timeout: 60_000 }, async () => {
      await setAudio(FIRST, FIRST_TRACK);
      await publishSpeech(FIRST, SPEECH, NIGHT);
      vi.spyOn(ws.media, "chooseSound").mockImplementation(async (record) => {
        if (record.facts.audio?.track === undefined) await setAudio(FIRST, LATER_TRACK);
        return (await ws.media.get(FIRST))!;
      });
      const c = controller({ soundPollMs: 20 });
      const { run } = await start(c);
      expect(run).toMatchObject(waitsFor(/still transcribing the film's own sound/));
      expect([await calls(), run.budget.spentUsd]).toEqual(["", 0]);

      await publishSpeech(FIRST, SPEECH_LATER_TRACK);
      await setJob(FIRST, "succeeded");
      await vi.waitFor(async () => expect(await researcherCalls()).toBe(1), { timeout: 20_000, interval: 50 });
      await settled(c);
      expect(await researcherInput()).toContain(DAWN);
      expect(await researcherInput()).not.toContain(NIGHT);
    });

    it("leaves a video it already researched as it is until its film is heard again, and then judges its claims", { timeout: 60_000 }, async () => {
      await setAudio(FIRST, { track: 0, ...FIRST_TRACK });
      await publishSpeech(FIRST, SPEECH);
      await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify({ claims: [{ text: "Someone says the signal came back at dawn.", sensitive: false, evidence: [{ document: "D1", quote: DAWN }] }] }));
      const c = controller({ soundPollMs: 20 });
      await start(c);
      const current = async () => {
        const loaded = await ws.store.load(ID);
        return loaded.status === "ok" ? loaded.state.history.current : null;
      };
      const before = await current();
      const verdicts = (doc: typeof before) => doc!.research!.claims.map((claim) => claim.verification?.verdict);
      expect(verdicts(before)).toEqual(["supported"]);
      const bought = await calls();

      await setAudio(FIRST, LATER_TRACK);
      await setJob(FIRST, "queued");
      await c.resume(ID);
      expect((await settled(c)).run).toMatchObject(waitsFor(/still transcribing/));
      expect(await calls()).toBe(bought);
      expect(await current()).toEqual(before);

      await publishSpeech(FIRST, SPEECH_LATER_TRACK);
      await setJob(FIRST, "succeeded");
      await vi.waitFor(async () => expect((await c.status(ID))!.run.reason ?? "").not.toMatch(/transcribing/), { timeout: 20_000, interval: 50 });
      await settled(c);
      expect(verdicts(await current())).toEqual(["supported"]);
    });

    it("says what a person can do when the speech could not be transcribed, and goes on once it was after all", { timeout: 60_000 }, async () => {
      await setAudio(FIRST, LATER_TRACK);
      await setJob(FIRST, "queued");
      const c = controller({ soundPollMs: 20 });
      expect((await start(c)).run).toMatchObject(waitsFor(/still transcribing/));
      // It fails while the run waits: the run says so without being asked.
      await setJob(FIRST, "failed");
      await vi.waitFor(async () => expect((await c.status(ID))!.run).toMatchObject(waitsFor(/could not be transcribed; press Try again on its card/)), { timeout: 20_000, interval: 50 });
      expect(await calls()).toBe("");
      await publishSpeech(FIRST, SPEECH_LATER_TRACK);
      await setJob(FIRST, "succeeded");
      await vi.waitFor(async () => expect(await researcherCalls()).toBe(1), { timeout: 20_000, interval: 50 });
    });

    it("says what a person can do when the file's sound can never be read", { timeout: 60_000 }, async () => {
      // The registered media has no file, so nothing can tell its tracks.
      await setAudio(FIRST, FIRST_TRACK);
      await publishSpeech(FIRST, SPEECH, NIGHT);
      const { run } = await start(controller());
      expect(run).toMatchObject(waitsFor(/the sound of "video-fixture.bin" cannot be read; check that the file plays/));
      expect(await calls()).toBe("");
    });

    it("is not held by media of its collection it does not draw on, and stays stopped when the person stops it", { timeout: 60_000 }, async () => {
      await new CollectionStore(ws.media, { now: () => AT }).addMedia(COLLECTION, SECOND);
      await setAudio(SECOND, LATER_TRACK);
      await setJob(SECOND, "queued");
      await publishAnalysis(FIRST);
      const c = controller({ soundPollMs: 20 });
      expect((await start(c, [FIRST])).run.reason ?? "").not.toMatch(/transcribing/);
      expect(await researcherCalls()).toBe(1);

      await setAudio(FIRST, LATER_TRACK);
      await rm(path.join(objectDir(FIRST), "analysis"), { recursive: true });
      await c.resume(ID);
      expect((await settled(c)).run).toMatchObject(waitsFor(/still transcribing/));
      await c.stop(ID);
      const bought = await calls();
      await publishSpeech(FIRST, SPEECH_LATER_TRACK);
      await new Promise((r) => setTimeout(r, 200));
      expect((await settled(c)).run.state).toBe("stopped");
      expect(await calls()).toBe(bought);
    });
  });

  it("is never given a library when it was started without a collection, and researches the web as before", { timeout: 60_000 }, async () => {
    await ws.create();
    const reads: string[] = [];
    const c = controller({
      library: async (collectionId): Promise<SourceLibrary | null> => {
        reads.push(collectionId);
        return null;
      },
      search: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: [] }) }],
    });
    await c.start(ID, 5, { pipeline: "narrated" });
    await settled(c);
    expect(reads).toEqual([]);
    expect((await ledger().readRun())!.source).toBeUndefined();
    const loaded = await ws.store.load(ID);
    expect(loaded.status === "ok" && loaded.state.history.current.workflow).toBe("script");
  });
});
