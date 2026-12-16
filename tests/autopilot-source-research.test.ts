import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// Research over a source collection (#407, A3 of #398): a narrated run made
// from a person's own footage reads the collection's transcripts through the
// source library (C1, #403) instead of the web, and commits `document`
// sources whose stored texts are the transcript chunks, with claims whose
// every quote resolves to exact transcript words. The library is the
// synthetic fixture; the model is the stand-in CLI.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

// Where FFmpeg is missing, ffprobe is stood in for on the generated PNG stills only.
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { Pass } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { fingerprint } from "@/lib/video/autopilot/fingerprint";
import { claimIdFor, RESEARCH_PROMPT_VERSION } from "@/lib/video/autopilot/research";
import { MAX_SOURCE_RESEARCH_CHARS, SOURCE_RESEARCH_SCHEMA } from "@/lib/video/autopilot/source-research";
import { readSourceText } from "@/lib/video/autopilot/source-files";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { textHash } from "@/lib/research/synthesis";
import type { SearchProvider } from "@/lib/research/search";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { ReconcileReport, RunRecord } from "@/lib/video/autopilot/types";
import type { Production } from "@/types/production";
import type { LibrarySnapshot, SourceLibrary, TranscriptChunk } from "@/types/source-library";
import { AT, BRAND, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const INSTRUCTION = "Make a short film essay about waiting for a signal";

// Lines the fixture's transcript says, quoted as the researcher would.
const DAWN = "The signal came back at dawn.";
const STILL_THERE = "Then someone is still out there.";
const DOOR = "If we open it, we can’t close it again.";
const INVENTED = "nobody in the fixture ever says these words aloud";

const RESEARCH = {
  claims: [
    { text: "In the first scene, someone says the signal came back at dawn.", sensitive: false, evidence: [{ document: "D1", quote: DAWN }, { document: "D1", quote: STILL_THERE }] },
    { text: "Late in the clip, someone warns that an opened door cannot be closed again.", sensitive: false, evidence: [{ document: "D1", quote: DOOR }, { document: "D1", quote: INVENTED }] },
    { text: "Someone says they hear music.", sensitive: false, evidence: [{ document: "D1", quote: INVENTED }] },
  ],
};

let ws: AutopilotWorkspace;
let service: ProductionService;
let searches: string[];
let reads: string[][];

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  searches = [];
  reads = [];
  await researcherSays(RESEARCH);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const researcherSays = (output: unknown) => writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(output));
const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
const roles = async () => (await readFile(path.join(ws.fakeDir, "roles"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const researcherInput = () => readFile(path.join(ws.fakeDir, "stdin-researcher"), "utf8");
const stepOf = (report: ReconcileReport, kind: string) => report.steps.find((s) => s.kind === kind);

const search: SearchProvider = {
  name: "brave",
  search: async (query) => {
    searches.push(query);
    return { ok: true, urls: ["https://pages.example/a"] };
  },
};

async function retrieve(urls: string[]): Promise<SourceOutcome[]> {
  reads.push(urls);
  return urls.map((url) => ({ url, host: "pages.example", ok: true, title: "A page", text: "A page about waiting for a signal says the signal came back at dawn, as the keeper wrote.", truncated: false }));
}

const fixtureLibrary = (snapshot: LibrarySnapshot = fixtureSnapshot()) => createSourceLibrary(snapshot);

async function pass(options: { collectionId?: string | null; library?: SourceLibrary | null; capUsd?: number } = {}) {
  const l = ledger();
  let run: RunRecord | null = await l.readRun();
  if (!run) {
    run = l.newRun(options.capUsd ?? 5, AT);
    run.pipeline = "narrated";
    const collectionId = options.collectionId === undefined ? COLLECTION : options.collectionId;
    if (collectionId !== null) run.source = { collectionId };
  }
  const library = options.library === undefined ? fixtureLibrary() : options.library;
  const deps = {
    service,
    ledger: l,
    runtime: new ModelRuntime(DEFAULT_ROUTES),
    brand: BRAND,
    signal: new AbortController().signal,
    now: () => new Date().toISOString(),
    log: () => undefined,
    pollMs: 10,
    checkRender: async () => [],
    search: () => [search],
    retrieve,
    ...(library ? { library } : {}),
  };
  return new Pass(deps, run, ID, "test").execute();
}

async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}

/** The fixture collection's one research document. */
function onlyChunk(library: SourceLibrary = fixtureLibrary()): TranscriptChunk {
  const chunks = library.researchDocuments(COLLECTION);
  expect(chunks).toHaveLength(1);
  return chunks[0];
}

/** A library that answers as `base` does, with some reads replaced. */
const withReads = (base: SourceLibrary, reads: Partial<Pick<SourceLibrary, "researchDocuments" | "resolveChunkQuote" | "collection">>): SourceLibrary =>
  Object.assign(Object.create(null), { version: base.version, collections: () => base.collections(), collection: (id: string) => base.collection(id), collectionOf: (m: string) => base.collectionOf(m), analysis: (m: string) => base.analysis(m), collectionVersion: (id: string) => base.collectionVersion(id), searchText: base.searchText.bind(base), searchCharacter: base.searchCharacter.bind(base), resolveQuote: base.resolveQuote.bind(base), researchDocuments: (id: string) => base.researchDocuments(id), resolveChunkQuote: (c: string, q: string) => base.resolveChunkQuote(c, q), spanOf: base.spanOf.bind(base), contextOf: base.contextOf.bind(base) }, reads);

describe("research over a source collection", () => {
  it("commits document sources whose stored texts are the transcript chunks, and claims whose every quote resolves to exact words", { timeout: 60_000 }, async () => {
    await ws.create(INSTRUCTION);
    const { report } = await pass();
    expect(stepOf(report, "research")).toMatchObject({ outcome: "ran" });
    // No web search and no page read: the collection is the only thing researched.
    expect(searches).toEqual([]);
    expect(reads).toEqual([]);
    expect((await roles())[0]).toBe("researcher");

    const library = fixtureLibrary();
    const chunk = onlyChunk(library);
    const research = (await doc()).research!;
    expect(research.sources).toHaveLength(1);
    const [source] = research.sources;
    expect(source).toMatchObject({ kind: "document", title: chunk.title, blob: textHash(chunk.text), reliability: "primary", retrievedBy: "source-retrieval" });
    expect(source.url).toBeUndefined();
    // The library's own hash of the chunk names the same text.
    expect(source.blob).toBe(chunk.sha256);
    expect(await readSourceText(path.join(ws.workdir, "video"), ID, source.blob)).toBe(chunk.text);

    const [dawn, door, music] = research.claims;
    expect(dawn).toMatchObject({ id: claimIdFor(RESEARCH.claims[0].text), status: "supported", sourceIds: [source.id] });
    expect(dawn.evidence).toEqual([{ sourceId: source.id, quote: DAWN }, { sourceId: source.id, quote: STILL_THERE }]);
    // The invented quote is left out, and the claim keeps the one that is said.
    expect(door.evidence).toEqual([{ sourceId: source.id, quote: DOOR }]);
    // A claim no quote shows is kept as unsupported, which nothing narrates.
    expect(music).toMatchObject({ status: "unsupported", sourceIds: [source.id] });
    expect(music.evidence).toBeUndefined();
    expect(JSON.stringify(research)).not.toContain(INVENTED);

    // Every kept quote names exact transcript words, at the place this document holds them.
    for (const claim of research.claims) {
      for (const e of claim.evidence ?? []) {
        const span = library.resolveChunkQuote(chunk.id, e.quote);
        expect(span, e.quote).not.toBeNull();
        expect(span!.mediaId).toBe(FIXTURE_MEDIA.clip);
      }
    }
    expect(report.findings.find((f) => f.code === "research_quotes_not_found")!.message).toMatch(/^2 of the 5 passages the researcher quoted are not in its transcripts and were left out; 1 claim is kept as unsupported/);
  });

  it("gives the researcher every document with the summaries and characters of its scenes, inside an untrusted block", async () => {
    await ws.create(INSTRUCTION);
    await pass();
    const input = await researcherInput();
    const chunk = onlyChunk();
    expect(input).toContain(`Instruction: ${INSTRUCTION}`);
    expect(input).toContain("Source collection: Fixture Shorts");
    expect(input).toContain(`[D1] ${chunk.title}`);
    expect(input.split("<untrusted-page-content>").length - 1).toBe(1);
    const block = input.slice(input.indexOf("<untrusted-page-content>"), input.indexOf("</untrusted-page-content>"));
    // The scenes come before the transcript, in order, with the characters each names.
    expect(block).toContain("- Scene 1 (characters: Mara, Theo): At dawn Mara tells Theo the signal has returned, and they agree someone is still out there.");
    expect(block).toContain("- Scene 2 (characters: Theo, Mara): Theo counts twenty-one silent days; Mara asks him to open the door.");
    expect(block).toContain("- Scene 3 (characters: Théo, Mara): Théo warns that an opened door cannot be closed again; Mara decides to leave it open.");
    expect(block.indexOf("Scenes:")).toBeLessThan(block.indexOf("Transcript:"));
    expect(block).toContain(`Transcript:\n${chunk.text}`);
    // The researcher answers by document, never by page.
    expect(SOURCE_RESEARCH_SCHEMA.properties.claims.items.properties.evidence.items.required).toEqual(["document", "quote"]);
  });

  it("drops a quote the quote check finds but that does not resolve to whole words of its document", async () => {
    await ws.create(INSTRUCTION);
    const base = fixtureLibrary();
    const library = withReads(base, { resolveChunkQuote: (chunkId, quote) => (quote === STILL_THERE ? null : base.resolveChunkQuote(chunkId, quote)) });
    await pass({ library });
    const [dawn] = (await doc()).research!.claims;
    expect(dawn.evidence!.map((e) => e.quote)).toEqual([DAWN]);
  });

  it("never quotes a scene summary: a quote from the summaries is not in the stored text and is left out", async () => {
    await ws.create(INSTRUCTION);
    await researcherSays({ claims: [{ text: "Theo counts the silent days.", sensitive: false, evidence: [{ document: "D1", quote: "Theo counts twenty-one silent days" }] }] });
    await pass();
    const [claim] = (await doc()).research!.claims;
    expect(claim).toMatchObject({ status: "unsupported" });
    expect(claim.evidence).toBeUndefined();
  });
});

describe("a collection that cannot be researched", () => {
  const held = async (options: Parameters<typeof pass>[0], reason: string | RegExp) => {
    await ws.create(INSTRUCTION);
    const { run, report } = await pass(options);
    expect(run.state).toBe("failed");
    if (typeof reason === "string") expect(run.reason).toBe(reason);
    else expect(run.reason).toMatch(reason);
    expect(stepOf(report, "research")).toMatchObject({ outcome: "failed" });
    expect(await ws.modelCalls()).toBe(0);
    expect(searches).toEqual([]);
    expect(reads).toEqual([]);
    expect((await doc()).research?.sources ?? []).toEqual([]);
  };

  it("waits for the person with no library: it never falls back to the web", async () => {
    await held({ library: null }, "this run researches a source collection, but no source library is available to read it from; Resume once the library is set up");
  });

  it("waits for the person when the library does not know the collection", async () => {
    await held({ collectionId: "no-such-collection" }, "the source collection this run researches is not in the source library; start a new production from a collection the library holds");
  });

  it("waits for the person when the collection has no transcript yet", async () => {
    const snapshot = fixtureSnapshot();
    const library = fixtureLibrary({ ...snapshot, analyses: snapshot.analyses.filter((a) => a.mediaId !== FIXTURE_MEDIA.clip) });
    await held({ library }, 'the source collection "Fixture Shorts" has no transcript to research yet; Resume once its media are transcribed');
  });

  it("holds a collection too large for one research call, with no model call", async () => {
    const base = fixtureLibrary();
    const chunk = onlyChunk(base);
    const big: TranscriptChunk[] = Array.from({ length: 25 }, (_, i) => ({ ...chunk, id: `${chunk.mediaId}:big${i}`, text: `${chunk.text} `.repeat(25) }));
    const size = big.reduce((n, c) => n + c.text.length, 0);
    expect(size).toBeGreaterThan(MAX_SOURCE_RESEARCH_CHARS);
    await held({ library: withReads(base, { researchDocuments: () => big }) }, /^the source collection "Fixture Shorts" is [\d,]+ characters of transcript and scene summaries, more than the 120,000 one research call reads; researching a collection in parts is not built yet/);
  });
});

describe("what research over a collection reuses", () => {
  it("reuses the research with no model call while what it read is unchanged, and reports a collection that changed after", { timeout: 60_000 }, async () => {
    await ws.create(INSTRUCTION);
    await pass();
    const calls = await ws.modelCalls();
    const again = await pass();
    expect(await ws.modelCalls()).toBe(calls);
    expect(stepOf(again.report, "research")).toMatchObject({ outcome: "reused", why: "unchanged" });

    // The scene summaries were written again: the research is kept, and the change is reported.
    const snapshot = fixtureSnapshot();
    const rewritten: LibrarySnapshot = { ...snapshot, analyses: snapshot.analyses.map((a) => (a.mediaId === FIXTURE_MEDIA.clip ? { ...a, scenes: a.scenes.map((s) => ({ ...s, summary: `${s.summary} (rewritten)` })) } : a)) };
    const before = (await doc()).research;
    const changed = await pass({ library: fixtureLibrary(rewritten) });
    expect(await ws.modelCalls()).toBe(calls);
    expect(stepOf(changed.report, "research")).toMatchObject({ outcome: "reused", why: "research is present; it is never redone" });
    expect(changed.report.findings).toContainEqual(expect.objectContaining({ code: "source_collection_changed", severity: "info" }));
    expect((await doc()).research).toEqual(before);

    // Without the library the research is still kept, and nothing is compared or bought.
    const offline = await pass({ library: null });
    expect(await ws.modelCalls()).toBe(calls);
    expect(stepOf(offline.report, "research")).toMatchObject({ outcome: "reused", why: "research is present; it is never redone" });
  });

  it("reports a changed instruction as the instruction, not as the collection", { timeout: 60_000 }, async () => {
    await ws.create(INSTRUCTION);
    await pass();
    const d = await doc();
    const changed = await ws.store.apply(ID, { id: "cs-instruction", baseRevision: d.revision, at: AT, by: "user", summary: "Edit", ops: [{ op: "updateBrief", patch: { objective: { value: "Something else entirely", source: "explicit", at: AT } } }] } as never);
    expect(changed.status).toBe("applied");
    const { report } = await pass();
    const codes = report.findings.map((f) => f.code);
    expect(codes).toContain("instruction_changed");
    expect(codes).not.toContain("source_collection_changed");
  });
});

const WEB_RESEARCH = { pages: [{ page: "S1", reliability: "primary" }], claims: [{ text: "The signal came back at dawn.", sensitive: false, evidence: [{ page: "S1", quote: "the signal came back at dawn, as the keeper wrote" }] }] };

describe("a run without a collection", () => {
  it("researches the web exactly as before, with or without a library: the same fingerprint and the same researcher input", { timeout: 120_000 }, async () => {
    const webRun = async (library: SourceLibrary | null) => {
      await researcherSays(WEB_RESEARCH);
      await ws.create(INSTRUCTION);
      await pass({ collectionId: null, library });
      const input = await researcherInput();
      const record = (await ledger().listSteps()).find((s) => s.kind === "research");
      return { input, fingerprint: record?.fingerprint, searched: [...searches], read: [...reads] };
    };
    const withLibrary = await webRun(fixtureLibrary());
    expect(withLibrary.searched).toHaveLength(1);
    expect(withLibrary.read).toHaveLength(1);
    expect(withLibrary.input).not.toContain("Source collection");

    // The web research step's fingerprint is what it always was: the instruction, its links, the questions and the prompt version.
    const expected = fingerprint({ kind: "research", unit: ID, inputs: { instruction: INSTRUCTION, links: [], questions: [], prompt: RESEARCH_PROMPT_VERSION } }).fingerprint;
    expect(withLibrary.fingerprint).toBe(expected);
    const source = (await doc()).research!.sources[0];
    expect(source).toMatchObject({ kind: "url", url: "https://pages.example/a" });

    await ws.dispose();
    ws = await autopilotWorkspace();
    cli.path = ws.claudePath;
    service = new ProductionService(ws.store, ws.media, ws.renders);
    searches = [];
    reads = [];
    const withoutLibrary = await webRun(null);
    expect(withoutLibrary.input).toBe(withLibrary.input);
    expect(withoutLibrary.fingerprint).toBe(expected);
  });
});
