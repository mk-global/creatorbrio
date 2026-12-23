import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, readFile, rename, utimes, writeFile } from "node:fs/promises";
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
import { analyserKey, SHOTS, SHOTS_FILE, SUBTITLES, TRANSCRIPT_FILE } from "@/lib/video/library/analysers";
import { SCENES_EFFORT, SCENES_FILE, SCENES_MODEL, SCENES_PROMPT_VERSION, scenesIdentity, silentScenes, type ScenesOutput } from "@/lib/video/library/scenes";
import { CollectionStore } from "@/lib/video/media/collections";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { SourceLibrary } from "@/types/source-library";
import { AT, BRAND, PRODUCTION_ID as ID, asSourceScript, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { fixtureSnapshot } from "./helpers/source-library-fixture";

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
