import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
import { CollectionStore } from "@/lib/video/media/collections";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { SourceLibrary } from "@/types/source-library";
import { AT, BRAND, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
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
async function publishAnalysis(id: string): Promise<void> {
  const analysis = fixtureSnapshot(id).analyses[0];
  const place = (identity: { id: string; version: string }) => path.join(ws.workdir, "video-media", "objects", id, "analysis", encodeURIComponent(analyserKey(identity)));
  await mkdir(place(SUBTITLES), { recursive: true });
  await mkdir(place(SHOTS), { recursive: true });
  await writeFile(path.join(place(SUBTITLES), TRANSCRIPT_FILE), JSON.stringify({ stream: null, transcript: analysis.transcript, none: null }));
  await writeFile(path.join(place(SHOTS), SHOTS_FILE), JSON.stringify({ threshold: 0.3, shots: analysis.shots }));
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
async function createFromCollection(): Promise<void> {
  const result = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "Make a short film essay about waiting for a signal", fromCollection: true }));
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

  it("stops for want of a library, buying nothing, when the library cannot be read", { timeout: 60_000 }, async () => {
    await publishAnalysis(FIRST);
    await createFromCollection();
    const reads: string[] = [];
    const c = controller({
      library: async (collectionId) => {
        reads.push(collectionId);
        throw new Error("the library is unreadable in this test");
      },
    });
    await c.start(ID, 5, { pipeline: "narrated", source: { collectionId: COLLECTION } });
    const status = await settled(c);
    expect(reads).toEqual([COLLECTION]);
    expect(status.run.state).toBe("failed");
    expect(status.run.reason).toMatch(/no source library is available/);
    expect(await researcherCalls()).toBe(0);
    expect(status.run.budget.spentUsd).toBe(0);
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
