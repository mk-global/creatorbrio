import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";

// The source script (#477, A4 of #398): in a run made from a source collection, the story director writes narrator
// sections and dialogue sections, and each quoted line is a quotation the server resolves to the transcript's own words
// inside a passage its observation cites. The library is the synthetic fixture (helpers/source-library-fixture.ts), the
// model the stand-in CLI and the narration engine the stand-in: no network, no model, no real film.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { desiredClips } from "@/lib/video/autopilot/materialize";
import { DIALOGUE_MIXED, DIALOGUE_MOVED } from "@/lib/video/autopilot/narration";
import { durationMatchesSourceSpan } from "@/lib/video/production/time";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { digest } from "@/lib/video/autopilot/fingerprint";
import { chapterViews, takenOn, type EditorialFinding } from "@/lib/video/autopilot/editorial";
import { DEFAULT_ROOM, withRoom } from "@/lib/video/autopilot/scene-cut";
import { dialogueSceneMs, narratorSceneMs } from "@/lib/video/autopilot/scene-length";
import { dialogueBoundsBroken, lineDigest, scriptBudget, type NarratableClaim } from "@/lib/video/autopilot/script";
import { parseSourceScript, quotationIn, quotedSpan, resolveEvidence, sourceOffer, sourceScriptInput, sourceScriptInputs, SOURCE_SCRIPT_SCHEMA, SOURCE_SCRIPT_SYSTEM_PROMPT, type SourceOffer } from "@/lib/video/autopilot/source-script";
import { chunksByBlob } from "@/lib/video/autopilot/verification";
import { SPEECH_LATER_TRACK } from "@/lib/video/library/analysers";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { snapRange } from "@/lib/video/library/composition";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { textHash } from "@/lib/research/synthesis";
import type { RunRecord } from "@/lib/video/autopilot/types";
import type { BrandNarration } from "@/types/brand";
import type { Production, ScriptLine, VideoClip } from "@/types/production";
import type { LibrarySnapshot, SourceLibrary, WordSpan } from "@/types/source-library";
import { registerMedia } from "./helpers/media-fixtures";
import { AT, BRAND, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const CLIP = FIXTURE_MEDIA.clip;
const DAWN = "The signal came back at dawn.";
const ALONE = "We didn’t build this to listen alone.";
const DOOR = "Open the door, Theo.";
const AGAIN = "If we open it, we can’t close it again.";
const LAST = "Then we don’t close it.";
const OURS = "The signal is ours now.";

const library = (snapshot: LibrarySnapshot = fixtureSnapshot()) => createSourceLibrary(snapshot);
/** How long a dialogue section plays its quotations: their whole sentences from the first to the last, with the film kept around them (#554, #555). */
const playsFor = (lib: SourceLibrary, from: WordSpan, to: WordSpan, fps: number) => dialogueSceneMs([{ range: withRoom(lib.analysis(from.mediaId)!, snapRange(lib, { ...from.range, outUs: to.range.outUs }), DEFAULT_ROOM) }], fps);
/** The snapshot with one media's word rewritten. */
function reworded(snapshot: LibrarySnapshot, from: string, to: string): LibrarySnapshot {
  return { ...snapshot, analyses: snapshot.analyses.map((a) => (a.mediaId === CLIP ? { ...a, transcript: { ...a.transcript, words: a.transcript.words.map((w) => (w.text === from ? { ...w, text: to } : w)) } } : a)) };
}
/** The snapshot with the words said from `fromUs` on moved `byUs` later: the same text, said at other times. */
function moved(snapshot: LibrarySnapshot, fromUs: number, toUs: number, byUs: number): LibrarySnapshot {
  const shift = (us: number) => (us >= fromUs && us < toUs ? us + byUs : us);
  return { ...snapshot, analyses: snapshot.analyses.map((a) => (a.mediaId === CLIP ? { ...a, transcript: { ...a.transcript, words: a.transcript.words.map((w) => (w.startUs >= fromUs && w.startUs < toUs ? { ...w, startUs: shift(w.startUs), endUs: w.endUs + byUs } : w)) } } : a)) };
}
/**
 * The snapshot after the footage's sound was heard again on its later track (#544): the same sentences where they were,
 * after three words not heard before, so each word id now names the word three places earlier.
 */
function heardAgain(snapshot: LibrarySnapshot = fixtureSnapshot()): LibrarySnapshot {
  const id = (n: number) => `w${String(n + 1).padStart(4, "0")}`;
  return {
    ...snapshot,
    analyses: snapshot.analyses.map((a) => {
      if (a.mediaId !== CLIP) return a;
      const later = new Map(a.transcript.words.map((w, i) => [w.id, id(i + 3)]));
      const extra = ["Hush,", "please,", "everyone."].map((text, i) => ({ id: id(i), text, startUs: i * 30_000, endUs: (i + 1) * 30_000, kind: "word" as const }));
      const words = [...extra, ...a.transcript.words.map((w) => ({ ...w, id: later.get(w.id)! }))];
      const utterances = [{ id: "s000", wordIds: extra.map((w) => w.id) }, ...a.transcript.utterances.map((u) => ({ ...u, wordIds: u.wordIds.map((w) => later.get(w)!) }))];
      return { ...a, transcript: { ...a.transcript, words, utterances }, analysers: { ...a.analysers, transcript: SPEECH_LATER_TRACK } };
    }),
  };
}
/** The fixture with the internal clip moved into the shorts collection: a second media to quote. */
function twoMedia(snapshot: LibrarySnapshot = fixtureSnapshot()): LibrarySnapshot {
  const shorts = snapshot.collections.find((c) => c.id === COLLECTION)!;
  return { ...snapshot, collections: [{ ...shorts, mediaIds: [CLIP, FIXTURE_MEDIA.internal] }] };
}
/** Where a sentence is said, in the document the collection's first research document is. */
function spanOf(lib: SourceLibrary, quote: string, document = 0): WordSpan {
  return lib.resolveChunkQuote(lib.researchDocuments(COLLECTION)[document].id, quote)!;
}

// --- The answer, checked against what may be quoted -------------------------------------------------------

const CLAIMS: NarratableClaim[] = [
  { ref: "C1", id: "claim-door", text: "Someone asks Theo to open the door.", basis: "assessed" },
  { ref: "C2", id: "claim-again", text: "Someone warns that an opened door cannot be closed again.", basis: "assessed" },
  { ref: "C3", id: "claim-last", text: "Someone decides not to close it.", basis: "assessed" },
  { ref: "C4", id: "claim-dawn", text: "Someone says the signal came back at dawn.", basis: "assessed" },
  { ref: "C5", id: "claim-ours", text: "Someone says the signal is theirs now.", basis: "assessed" },
  { ref: "C6", id: "claim-mine", text: "The person's own note.", basis: "person" },
];
/** Each claim's one passage, where the library says it. */
function offerFor(lib: SourceLibrary, extra: Array<[string, WordSpan]> = []): SourceOffer {
  const passages: Array<[string, WordSpan]> = [["claim-door", spanOf(lib, DOOR)], ["claim-again", spanOf(lib, AGAIN)], ["claim-last", spanOf(lib, LAST)], ["claim-dawn", spanOf(lib, DAWN)], ["claim-alone", spanOf(lib, ALONE)], ...extra];
  return sourceOffer(passages.map(([claimId, span]) => ({ claimId, passages: [{ quote: span.text, span }] })), () => true);
}
const ALONE_CLAIM: NarratableClaim = { ref: "C7", id: "claim-alone", text: "Someone says they did not build it to listen alone.", basis: "assessed" };

const NARRATOR_LINES = [
  "What does it take to open a door you can never close again?",
  "At dawn, a signal that had gone silent comes back, and two people have to decide what it means.",
  "One of them wants to answer it at once.",
  "The other has counted every silent day and is not so sure.",
];
const CLOSING_LINES = [
  "One of them warns that a door, once opened, cannot be closed again.",
  "And still, the choice they make is to leave it open.",
  "Some signals are worth the risk of answering, even when you cannot take the answer back.",
  "Listen closely the next time something you thought was lost comes back.",
];
const HOOK = { text: NARRATOR_LINES[0], technique: "question", rationale: "Opens on the choice the film turns on." };
const narrator = (role: string, lines: string[], claims: Record<number, string[]> = {}) => ({ kind: "narrator", role, lines: lines.map((text, i) => ({ text, claims: claims[i] ?? [] })) });
const dialogue = (...lines: Array<[string, string]>) => ({ kind: "dialogue", role: "point", lines: lines.map(([claim, quotation]) => ({ claim, quotation })) });
/** A source script: a narrator opening, one dialogue section, and a narrator chapter that draws it out. */
const scriptWith = (quoted: ReturnType<typeof dialogue>) => ({
  hooks: [HOOK],
  chapters: [
    { title: "A door left closed", sections: [narrator("hook", NARRATOR_LINES, { 1: ["C4"] }), quoted] },
    { title: "What they choose", sections: [narrator("point", CLOSING_LINES, { 0: ["C2"], 1: ["C3"] })] },
  ],
});
// The quotation differs from the transcript in case and closing punctuation: the line holds the transcript's words.
const SOURCE_SCRIPT = scriptWith(dialogue(["C1", "open the door, Theo"], ["C2", AGAIN]));
const BUDGET = { wpm: 150, targetMs: { min: 30_000, max: 600_000 } };
const FORMAT = { maxDurationMs: 3_600_000, fps: 30 };

function parse(output: unknown, lib = library(), offer = offerFor(lib), claims: NarratableClaim[] = [...CLAIMS, ALONE_CLAIM], budget = BUDGET) {
  return parseSourceScript(output, claims, offer, lib, COLLECTION, budget, FORMAT);
}
function refusal(output: unknown, lib = library(), offer = offerFor(lib), claims?: NarratableClaim[]): string {
  const parsed = parse(output, lib, offer, claims);
  expect(parsed.ok, JSON.stringify(parsed)).toBe(false);
  return (parsed as { message: string }).message;
}

describe("a source script's answer", () => {
  it("resolves each quotation to the transcript's words and anchor inside its passage, citing the claim it quotes", () => {
    const lib = library();
    const parsed = parse(SOURCE_SCRIPT, lib);
    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    const section = (parsed as Extract<typeof parsed, { ok: true }>).proposal.chapters[0].sections[1];
    const door = spanOf(lib, DOOR);
    const again = spanOf(lib, AGAIN);
    expect(section).toEqual({
      role: "point",
      kind: "dialogue",
      playsMs: playsFor(lib, door, again, FORMAT.fps),
      lines: [
        { text: DOOR, claimIds: ["claim-door"], quote: { quotation: "open the door, Theo", spoken: door.anchor, range: door.range } },
        { text: AGAIN, claimIds: ["claim-again"], quote: { quotation: AGAIN, spoken: again.anchor, range: again.range } },
      ],
    });
    // Narrator sections are what a generated script's are: no kind, no quote.
    expect((parsed as Extract<typeof parsed, { ok: true }>).proposal.chapters[1].sections[0]).toEqual({ role: "point", lines: CLOSING_LINES.map((text, i) => ({ text, claimIds: i === 0 ? ["claim-again"] : i === 1 ? ["claim-last"] : [] })) });
  });

  it("is unusable when a quotation is outside its claim's passages, not whole words, or shorter than four words", () => {
    expect(refusal(scriptWith(dialogue(["C1", DAWN])))).toContain("is not whole words of any passage it may quote for it");
    expect(refusal(scriptWith(dialogue(["C1", "pen the door, Theo."])))).toContain("is not whole words");
    expect(refusal(scriptWith(dialogue(["C1", "Open the door"])))).toContain("fewer than 4 words");
    // A claim with no passage it may quote (the person's own note), and a label it was not given.
    expect(refusal(scriptWith(dialogue(["C6", DOOR])))).toContain("which has no passage it may quote");
    expect(refusal(scriptWith(dialogue(["C9", DOOR])))).toContain("not a claim it may cite");
  });

  it("is unusable when a dialogue section's lines are out of order, overlap, come from two media or are too far apart", () => {
    expect(refusal(scriptWith(dialogue(["C2", AGAIN], ["C1", DOOR])))).toContain("not in the order they are said, or overlap");
    expect(refusal(scriptWith(dialogue(["C1", DOOR], ["C1", "Open the door, Theo."])))).toContain("overlap");
    expect(refusal(scriptWith(dialogue(["C7", ALONE], ["C1", DOOR])))).toContain("more than 5 seconds apart");
    const lib = library(twoMedia());
    const ours = lib.resolveChunkQuote(lib.researchDocuments(COLLECTION)[1].id, OURS)!;
    expect(refusal(scriptWith(dialogue(["C1", DOOR], ["C5", OURS])), lib, offerFor(lib, [["claim-ours", ours]]))).toContain("two different footage files");
    // The longest stretch is checked as well: three lines, each gap short, more than twenty seconds in all.
    const range = (inS: number, outS: number) => ({ range: { mediaId: CLIP, inUs: inS * 1_000_000, outUs: outS * 1_000_000 } });
    expect(dialogueBoundsBroken([range(0, 6), range(9, 15), range(19, 21)])).toBe("it plays more than 20 seconds of the footage");
    expect(dialogueBoundsBroken([range(0, 6), range(9, 15), range(19, 20)])).toBeNull();
  });

  it("resolves a quotation said twice to the place its evidence cites, not the first place it is said", () => {
    // "we can't close it" is said at 16.4 s, then again in the last line at 20.3 s, which is the passage cited.
    const lib = library(reworded(fixtureSnapshot(), "don’t", "can’t"));
    const last = spanOf(lib, "Then we can’t close it.");
    const first = lib.searchText("we can’t close it", { collectionId: COLLECTION })[0];
    expect(first.range.inUs).toBeLessThan(last.range.inUs);
    const offer = sourceOffer([{ claimId: "claim-last", passages: [{ quote: last.text, span: last }] }], () => true);
    const parsed = parse(scriptWith(dialogue(["C3", "we can’t close it"])), lib, offer);
    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    const quote = (parsed as Extract<typeof parsed, { ok: true }>).proposal.chapters[0].sections[1].lines[0].quote!;
    expect(quote.range.inUs).toBeGreaterThanOrEqual(last.range.inUs);
    expect(quote.range.outUs).toBe(last.range.outUs);
    expect(quote.spoken.toWordId).toBe(last.anchor.toWordId);
    expect(quotationIn(lib, COLLECTION, "we can’t close it again", last)).toBeNull();
  });

  it("counts a dialogue section at its stretch of footage, without the three-second minimum, in the script's length", () => {
    const lib = library();
    const door = spanOf(lib, DOOR);
    // A single short quotation plays for its own length: under a second here, never stretched to three.
    expect(dialogueSceneMs([{ range: door.range }], 30)).toBe(Math.round((Math.round(((door.range.outUs - door.range.inUs) * 30) / 1_000_000) * 1000) / 30));
    expect(dialogueSceneMs([{ range: door.range }], 30)).toBeLessThan(3_000);
    const quoted = dialogue(["C1", DOOR], ["C2", AGAIN]);
    const stretch = playsFor(lib, door, spanOf(lib, AGAIN), 30);
    expect(stretch).toBeGreaterThan(dialogueSceneMs([{ range: door.range }, { range: spanOf(lib, AGAIN).range }], 30));
    const narrated = narratorSceneMs(NARRATOR_LINES.map((text) => ({ text })), 150) + narratorSceneMs(CLOSING_LINES.map((text) => ({ text })), 150);
    // A target only the quoted footage reaches: accepted, and refused once it starts past the script's whole length
    // and all the room its writer left for the quotation, 1.6 seconds here, however little of it the film gives (#555).
    expect(parse(scriptWith(quoted), lib, undefined, undefined, { wpm: 150, targetMs: { min: narrated + stretch - 100, max: 600_000 } }).ok).toBe(true);
    const short = parse(scriptWith(quoted), lib, undefined, undefined, { wpm: 150, targetMs: { min: narrated + stretch + 1_700, max: 600_000 } });
    expect(short.ok).toBe(false);
    expect((short as { message: string }).message).toContain("seconds of quoted footage");
  });
});

describe("a quotation of part of a sentence", () => {
  it("is counted at the whole sentence its scene plays (#555)", () => {
    const parsed = parse(scriptWith(dialogue(["C2", "we can’t close it again."])));
    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    const section = (parsed as Extract<typeof parsed, { ok: true }>).proposal.chapters[0].sections[1];
    const again = spanOf(library(), AGAIN);
    expect(section.lines[0].quote!.range.inUs).toBeGreaterThan(again.range.inUs);
    expect(section.playsMs).toBe(playsFor(library(), again, again, FORMAT.fps));
  });
});

describe("what a source script is bought for", () => {
  /** The research a run made from the collection keeps: one transcript source and a claim per sentence. */
  function researched(lib: SourceLibrary): { doc: Production; claims: NarratableClaim[] } {
    const blob = textHash(lib.researchDocuments(COLLECTION)[0].text);
    const quotes = [DOOR, AGAIN, DAWN];
    const doc = {
      research: {
        sources: [{ id: "src-1", kind: "document", retrievedBy: "source-retrieval", blob }],
        claims: quotes.map((quote, i) => ({ id: `claim-${i}`, evidence: [{ sourceId: "src-1", quote }] })),
      },
    } as unknown as Production;
    return { doc, claims: quotes.map((quote, i) => ({ ref: `C${i + 1}`, id: `claim-${i}`, text: quote, basis: "assessed" })) };
  }
  const inputsOf = (lib: SourceLibrary) => {
    const { doc, claims } = researched(library());
    return digest(sourceScriptInputs(sourceOffer(resolveEvidence(doc, claims, lib, chunksByBlob(lib, COLLECTION), COLLECTION), () => true)));
  };

  it("is the same after a collection change that leaves its passages where they were, and new after one that moves or rewrites one", () => {
    const snapshot = fixtureSnapshot();
    const recredited: LibrarySnapshot = { ...snapshot, collections: snapshot.collections.map((c) => (c.id === COLLECTION ? { ...c, rights: { ...c.rights, credits: ["Credited again"] } } : c)) };
    expect(library(recredited).collectionVersion(COLLECTION)).not.toBe(library().collectionVersion(COLLECTION));
    expect(inputsOf(library(recredited))).toBe(inputsOf(library()));
    // The words of "Open the door, Theo." said a tenth of a second later, and "dawn." reworded.
    expect(inputsOf(library(moved(snapshot, 12_000_000, 14_000_000, 100_000)))).not.toBe(inputsOf(library()));
    expect(inputsOf(library(reworded(snapshot, "dawn.", "dusk.")))).not.toBe(inputsOf(library()));
  });

  it("offers only passages that resolve, in footage the production may anchor a line to", () => {
    const lib = library(reworded(fixtureSnapshot(), "dawn.", "dusk."));
    const { doc, claims } = researched(library());
    const evidence = resolveEvidence(doc, claims, lib, chunksByBlob(lib, COLLECTION), COLLECTION);
    expect(evidence.map((e) => e.passages[0].span?.text ?? null)).toEqual([DOOR, AGAIN, null]);
    expect([...sourceOffer(evidence, () => true).quotable.keys()]).toEqual(["claim-0", "claim-1"]);
    expect(sourceOffer(evidence, () => false).quotable.size).toBe(0);
  });

  it("never offers a passage shorter than a quotation may be, and still lets the narrator cite its claim (#574)", () => {
    const lib = library();
    const span = (words: string) => lib.searchText(words, { collectionId: COLLECTION })[0];
    const passage = (words: string) => ({ quote: words, span: span(words) });
    // Three words, then four: quoting the first whole, as the prompt asks, would refuse the script.
    const offer = sourceOffer([
      { claimId: "claim-door", passages: [passage("Open the door"), passage(DOOR)] },
      { claimId: "claim-again", passages: [passage("close it again")] },
    ], () => true);
    expect(offer.quotable.get("claim-door")!.map((p) => p.span.text)).toEqual([DOOR]);
    expect(offer.quotable.has("claim-again")).toBe(false);
    const production = newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "A door that cannot be closed", fromCollection: true });
    const input = sourceScriptInput(production, BRAND.name, CLAIMS, offer, scriptBudget(production, { wpm: 150, takes: 0 }));
    expect(input).toContain("Passages you may quote for C1 (1):");
    expect(input).toContain("Passages you may quote for C2: none");
    // The narrator cites C2, whose only passage is too short to quote.
    expect(parse(scriptWith(dialogue(["C1", DOOR])), lib, offer).ok).toBe(true);
  });
});

// --- Through the pass ---------------------------------------------------------------------------------------

const NARRATION: BrandNarration = { engine: "elevenlabs", voiceId: "voice-1" };
const claimAnswer = (text: string, quote: string) => ({ text, sensitive: false, evidence: [{ document: "D1", quote }] });
/** What the stand-in researcher finds in the collection: one observation per sentence a script quotes, in label order. */
const RESEARCH = {
  claims: [
    claimAnswer(CLAIMS[0].text, DOOR),
    claimAnswer(CLAIMS[1].text, AGAIN),
    claimAnswer(CLAIMS[2].text, LAST),
    claimAnswer(CLAIMS[3].text, DAWN),
  ],
};

let ws: AutopilotWorkspace;
let service: ProductionService;
let engine: StandInNarrationEngine;
let directed: ModelCall[];
/** Runs after each call of the story director, so a test can change what it answers next. */
let answered: () => Promise<void>;

beforeEach(async () => {
  directed = [];
  answered = async () => undefined;
  await fresh();
});

async function fresh(): Promise<void> {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  engine = new StandInNarrationEngine({ plan: "creator" });
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(RESEARCH));
  await writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(SOURCE_SCRIPT));
  await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: 24_000_000 }]);
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "Make a short film essay about a door that cannot be closed", fromCollection: true }));
  if (created.status !== "applied") throw new Error(created.status);
}

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");

async function pass(lib: SourceLibrary | null = library(), capUsd = 5) {
  const l = ledger();
  let run: RunRecord | null = await l.readRun();
  if (!run) {
    run = l.newRun(capUsd, AT, 100_000);
    run.pipeline = "narrated";
    run.source = { collectionId: COLLECTION };
  }
  const deps: PassDeps = {
    service,
    ledger: l,
    runtime: recordingRuntime(),
    brand: { ...BRAND, narration: NARRATION },
    signal: new AbortController().signal,
    now: () => new Date().toISOString(),
    log: () => undefined,
    pollMs: 10,
    checkRender: async () => [],
    search: () => [],
    retrieve: async () => [],
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: true, identity: "stand-in" }), transcribe: async () => "" } },
    ...(lib ? { library: lib } : {}),
  };
  return new Pass(deps, run, ID, "test").execute();
}

/** The stand-in CLI behind a runtime that keeps each call the story director is sent. */
function recordingRuntime(): ModelRuntime {
  const real = new ModelRuntime(DEFAULT_ROUTES);
  return Object.assign(Object.create(null), {
    route: real.route.bind(real),
    call: async (call: ModelCall) => {
      if (call.role !== "director.script") return real.call(call);
      directed.push(call);
      const outcome = await real.call(call);
      await answered();
      return outcome;
    },
  }) as ModelRuntime;
}

async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}
const lines = (d: Production): ScriptLine[] => d.script!.sections.flatMap((s) => s.lines);
const roles = async () => (await readFile(path.join(ws.fakeDir, "roles"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const directorCalls = async () => (await roles()).filter((r) => r === "director").length;
const scriptRecord = async () => (await ledger().listSteps()).find((r) => r.kind === "script");
const clipsOf = (d: Production, sceneId: string) => d.timeline.tracks.flatMap((t) => t.clips.filter((c) => c.sceneId === sceneId));
const renders = (report: { steps: Array<{ kind: string; outcome: string; why: string }> }) => report.steps.filter((x) => x.kind === "render").map((x) => [x.outcome, x.why]);
async function personChange(ops: unknown[]) {
  const d = await doc();
  const result = await ws.store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: d.revision, at: AT, by: "user", summary: "Edit", ops } as never);
  expect(result.status, JSON.stringify(result)).toBe("applied");
}
/** The script's own commit fails once, as a crash would: its record is left committing with its proposal. */
function failScriptCommitOnce(): void {
  const apply = service.apply.bind(service);
  vi.spyOn(service, "apply").mockImplementation(async (id, request) => {
    if (request.ops.some((op) => op.op === "initScript")) throw new Error("the server stopped");
    return apply(id, request);
  });
}

describe("a run made from a source collection", () => {
  it("commits a script whose quoted lines are the transcript's words, anchored, on camera, citing their claim, with the footage as a-roll, then realizes the dialogue as the film (#483)", { timeout: 120_000 }, async () => {
    const { report } = await pass();
    const d = await doc();
    const lib = library();
    const door = spanOf(lib, DOOR);
    const again = spanOf(lib, AGAIN);
    const claimId = (text: string) => d.research!.claims.find((c) => c.text === text)!.id;
    const quoted = lines(d).filter((l) => l.speaker !== "narrator");
    expect(quoted).toEqual([
      expect.objectContaining({ speaker: "on-camera", text: DOOR, claimIds: [claimId(CLAIMS[0].text)], spoken: door.anchor }),
      expect.objectContaining({ speaker: "on-camera", text: AGAIN, claimIds: [claimId(CLAIMS[1].text)], spoken: again.anchor }),
    ]);
    expect(d.media).toContainEqual({ mediaId: CLIP, role: "a-roll", label: "Quoted footage 1" });
    // The dialogue scene plays its stretch of the footage, in whole frames.
    const scene = d.storyboard!.scenes.find((s) => s.scriptLineIds.includes(quoted[0].id))!;
    const stretch = playsFor(lib, door, again, d.format.fps);
    expect(scene.durationTargetMs).toEqual({ min: stretch, max: stretch });
    // The director was given the source instructions and the passages it may quote, with their footage and seconds.
    const input = await readFile(path.join(ws.fakeDir, "stdin-director"), "utf8");
    expect(input).toContain("Passages you may quote for C1 (1):\nFootage F1, 12.4 s to 13.7 s:");
    expect(directed).toHaveLength(1);
    expect(directed[0].systemPrompt).toBe(SOURCE_SCRIPT_SYSTEM_PROMPT);
    expect(directed[0].schema).toBe(SOURCE_SCRIPT_SCHEMA);
    // No hold (#483): the narrator's lines are narrated, never the quoted ones (#474).
    expect(engine.requests.length).toBeGreaterThan(0);
    for (const request of engine.requests) expect(request.text).not.toMatch(/Theo|close it again/);
    expect(report.findings.filter((f) => f.code === "dialogue_not_realized")).toEqual([]);
    // The dialogue scene is the film saying its words: one a-roll clip covering both quoted lines, with its own sound and nothing over it but their captions (#554).
    const done = await doc();
    const own = done.timeline.tracks.flatMap((t) => t.clips.filter((c) => c.sceneId === scene.id).map((c) => ({ track: t.id, clip: c })));
    expect(own.map((o) => [o.track, o.clip.kind])).toEqual([["t-footage", "video"], ["t-captions", "graphics"]]);
    const film = own[0].clip as VideoClip;
    expect(film.source.mediaId).toBe(CLIP);
    expect(film.source.inUs).toBeLessThanOrEqual(door.range.inUs);
    expect(film.source.outUs).toBeGreaterThanOrEqual(again.range.outUs);
    expect(film.audio?.gainDb).toEqual([]);
    // A narrator scene shows the film near its evidence on the b-roll track, muted under the narration, and no footage is shown twice.
    const footage = done.timeline.tracks.find((t) => t.id === "t-images")!.clips.filter((c): c is VideoClip => c.kind === "video");
    expect(footage.length).toBeGreaterThan(0);
    for (const f of footage) expect(f.audio?.gainDb.every((k) => k.value <= -10)).toBe(true);
    // Each piece is at most six seconds, and the opening scene cuts between different footage (the 24-second fixture runs out of new footage, so one piece repeats).
    for (const f of footage) expect(f.duration).toBeLessThanOrEqual(done.format.fps * 6);
    // Only from the stretch of the film where anyone speaks: none of its titles or credits before the first word or after the last (#485).
    const spoken = lib.analysis(CLIP)!.transcript.words.filter((w) => w.kind === "word");
    for (const f of footage) {
      expect(f.source.inUs).toBeGreaterThanOrEqual(spoken[0].startUs);
      expect(f.source.outUs).toBeLessThanOrEqual(spoken[spoken.length - 1].endUs);
    }
    // The critic of the chapter that plays the dialogue hears it in place, as the film's own words it never judges (#485).
    const critics = await Promise.all((await readdir(ws.fakeDir)).filter((n) => /^stdin-critic-\d+$/.test(n)).map((n) => readFile(path.join(ws.fakeDir, n), "utf8")));
    const heard = critics.find((input) => input.includes("The film plays here, in its own words"));
    expect(heard).toBeDefined();
    expect(heard).toContain(`The film plays here, in its own words (quoted from the footage; the listener hears it, but it is never yours to judge or change):\n<untrusted-page-content>\n${DOOR}\n</untrusted-page-content>`);
    const opening = footage.filter((f) => f.sceneId === done.storyboard!.scenes[0].id);
    expect(opening.length).toBeGreaterThan(1);
    expect(new Set(opening.map((f) => f.source.inUs)).size).toBeGreaterThan(1);
  });

  it("registers the film as b-roll when no quoted line anchors to it, and shows it under the narrator scenes (#483)", { timeout: 120_000 }, async () => {
    // A script with narrator sections only: no dialogue, so the script step registered no footage.
    const narratorOnly = { hooks: [HOOK], chapters: [{ title: "A door left closed", sections: [narrator("hook", NARRATOR_LINES, { 1: ["C4"] })] }, { title: "What they choose", sections: [narrator("point", CLOSING_LINES, { 0: ["C2"], 1: ["C3"] })] }] };
    await writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(narratorOnly));
    const { run } = await pass();
    expect([run.state, run.reason]).toEqual(["idle", null]);
    const done = await doc();
    expect(lines(done).filter((l) => l.speaker !== "narrator")).toEqual([]);
    expect(done.media).toContainEqual({ mediaId: CLIP, role: "b-roll", label: "Source footage 1" });
    expect(done.media.filter((m) => m.mediaId === CLIP)).toHaveLength(1);
    expect(done.storyboard!.scenes.every((s) => s.realization)).toBe(true);
    const footage = done.timeline.tracks.find((t) => t.id === "t-images")!.clips.filter((c): c is VideoClip => c.kind === "video");
    expect(footage.length).toBeGreaterThan(0);
    for (const f of footage) {
      expect(f.source.mediaId).toBe(CLIP);
      expect(f.audio?.gainDb.every((k) => k.value <= -10)).toBe(true);
    }
    for (const scene of done.storyboard!.scenes) expect(footage.some((f) => f.sceneId === scene.id)).toBe(true);
  });

  it("holds a scene a person gave both a quoted line and narrator lines, keeping its take and captions, and does not render (#489)", { timeout: 120_000 }, async () => {
    await pass();
    const before = await doc();
    const opening = before.storyboard!.scenes[0];
    const kept = clipsOf(before, opening.id);
    expect(kept.map((c) => c.id)).toEqual(expect.arrayContaining([`${opening.id}-voice`, `${opening.id}-cap`]));
    const quote = lines(before).find((l) => l.speaker !== "narrator")!;
    const [first, ...rest] = opening.scriptLineIds;
    const section = before.script!.sections.find((s) => s.lines.some((l) => l.id === first))!;
    await personChange([
      { op: "insertScriptLine", sectionId: section.id, afterLineId: first, line: { id: "line-q9", speaker: quote.speaker, text: quote.text, claimIds: quote.claimIds, spoken: quote.spoken } },
      { op: "editScene", sceneId: opening.id, patch: { scriptLineIds: [first, "line-q9", ...rest] } },
    ]);
    const { report } = await pass();
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "dialogue_not_realized", sceneId: opening.id, message: DIALOGUE_MIXED }));
    // Not realized as the film: the scene keeps the take it paid for and its captions.
    expect(clipsOf(await doc(), opening.id)).toEqual(kept);
    expect(renders(report)).toEqual([["skipped", "dialogue_not_realized"]]);
  });

  it("does not render from a dialogue clip an earlier pass left when this pass cannot realize the scene (#489)", { timeout: 120_000 }, async () => {
    await pass();
    const d0 = await doc();
    const quoted = new Set(lines(d0).filter((l) => l.speaker !== "narrator").map((l) => l.id));
    const scene = d0.storyboard!.scenes.find((s) => s.scriptLineIds.some((id) => quoted.has(id)))!;
    expect(clipsOf(await doc(), scene.id).map((c) => c.id)).toEqual([`${scene.id}-dialogue`, `${scene.id}-cap`]);
    // Without the library the dialogue cannot be realized now, though its clip from the first pass is still there.
    const { report } = await pass(null);
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "dialogue_not_realized", sceneId: scene.id }));
    expect(clipsOf(await doc(), scene.id).map((c) => c.id)).toEqual([`${scene.id}-dialogue`, `${scene.id}-cap`]);
    expect(renders(report)).toEqual([["skipped", "dialogue_not_realized"]]);
  });

  it("never plays other words for a quoted line whose place in the transcript changed: the scene is not realized and nothing is rendered (#544)", { timeout: 120_000 }, async () => {
    await pass();
    const before = await doc();
    const quote = lines(before).find((l) => l.text === DOOR)!;
    const scene = before.storyboard!.scenes.find((s) => s.scriptLineIds.includes(quote.id))!;
    const kept = clipsOf(before, scene.id);
    const again = library(heardAgain());
    // The old anchor still resolves, to words the line does not say.
    expect(again.spanOf(quote.spoken!)!.text).not.toBe(DOOR);
    const { report } = await pass(again);
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "dialogue_not_realized", severity: "material", sceneId: scene.id, message: DIALOGUE_MOVED }));
    expect(clipsOf(await doc(), scene.id)).toEqual(kept);
    expect(renders(report)).toEqual([["skipped", "dialogue_not_realized"]]);
  });

  it("makes its export again when its footage's own sound is a later track, though every word stays the same, and else keeps it (#544)", { timeout: 120_000 }, async () => {
    const objects = path.join(ws.workdir, "video-media", "objects");
    const file = path.join(objects, CLIP, "record.json");
    const picture = { codec: "h264", width: 1920, height: 1080, rotation: 0, frameRate: { num: 30, den: 1 }, variableFrameRate: false, pixelFormat: "yuv420p", bitDepth: 8, color: { primaries: "bt709", transfer: "bt709", matrix: "bt709", range: "tv" }, dynamicRange: "sdr" };
    let clock = 0;
    const withSound = async (audio: object) => {
      const record = JSON.parse(await readFile(file, "utf8"));
      await writeFile(file, JSON.stringify({ ...record, facts: { ...record.facts, video: picture, audio: { codec: "aac", sampleRate: 48_000, channels: 2, ...audio } } }));
      await utimes(objects, new Date(), new Date(Date.now() + (clock += 1000)));
      return renders((await pass()).report).map(([outcome]) => outcome);
    };
    expect(await withSound({})).toEqual(["ran"]);
    // Looked at, and the first track is the film's.
    expect(await withSound({ track: 0 })).toEqual(["reused"]);
    expect(await withSound({ track: 1, channels: 6 })).toEqual(["ran"]);
    expect(await withSound({ track: 1, channels: 6 })).toEqual(["reused"]);
  });

  it("keeps the footage of a quoted line a person reworded while its transcript is the one it was quoted from (#544)", { timeout: 120_000 }, async () => {
    for (const heard of [fixtureSnapshot(), heardAgain()]) {
      const lib = library(heard);
      const door = spanOf(lib, DOOR);
      const passages = [spanOf(lib, AGAIN).range, door.range];
      const reworded = { text: "Theo, open up!", author: { by: "user", changeSetId: "cs-1" }, spoken: door.anchor } as const;
      expect(quotedSpan(lib, reworded, () => passages)).toEqual(door);
      expect(quotedSpan(lib, { ...reworded, text: DOOR }, () => [])).toEqual(door);
    }
    // Quoted from the transcript heard first, it names other words in the one heard since, whoever worded it.
    const old = spanOf(library(), DOOR).anchor;
    const again = library(heardAgain());
    const cited = [spanOf(again, DOOR).range];
    for (const by of ["user", "system"] as const) expect(quotedSpan(again, { text: "Theo, open up!", author: { by, changeSetId: "cs-1" }, spoken: old }, () => cited)).toBeNull();
  });

  it("keeps the film of a quoted line whose caption was put right, and shows the words as they are said (#603)", { timeout: 120_000 }, async () => {
    await pass();
    const quote = lines(await doc()).find((l) => l.text === DOOR)!;
    const scene = (await doc()).storyboard!.scenes.find((s) => s.scriptLineIds.includes(quote.id))!;
    const film = clipsOf(await doc(), scene.id).find((c) => c.id === `${scene.id}-dialogue`);
    const loaded = await ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    const runId = service.newRunId();
    await service.beginRun(ID, runId, null, loaded.state.generation);
    // A look at a draft opens the scenes it changes first.
    const opened = await service.apply(ID, { runId, changeSetId: "cs-open", baseRevision: loaded.state.history.current.revision, summary: "Caption", ops: [{ op: "editScene", sceneId: scene.id, patch: { title: scene.title } }], scope: { sceneIds: [scene.id] } });
    if (opened.status !== "applied") throw new Error(JSON.stringify(opened));
    const change = await service.apply(ID, { runId, changeSetId: "cs-look", baseRevision: opened.production.revision, summary: "Caption", ops: [{ op: "editScriptLine", lineId: quote.id, text: "Open the door, Leo." }] });
    expect(change.status, JSON.stringify(change)).toBe("applied");
    await service.keepRun(ID, runId, false);
    // In a run started before, other words from automatic production are another transcript's.
    expect((await pass()).report.findings).toContainEqual(expect.objectContaining({ code: "dialogue_not_realized", sceneId: scene.id }));
    const run = (await ledger().readRun())!;
    await ledger().writeRun({ ...run, source: { ...run.source!, craft: true } });
    const { report } = await pass();
    expect(report.findings.filter((f) => f.code === "dialogue_not_realized")).toEqual([]);
    const now = clipsOf(await doc(), scene.id);
    expect(now.find((c) => c.id === `${scene.id}-dialogue`)).toMatchObject({ source: { mediaId: CLIP, inUs: (film as VideoClip).source.inUs } });
    const caption = now.find((c) => c.id === `${scene.id}-cap`);
    expect(JSON.stringify(caption?.kind === "graphics" && caption.capability.params)).toContain("Leo.");
  });

  it("cuts a dialogue clip to the snapped span's whole frames, so its source never ends after the range (#489)", { timeout: 120_000 }, async () => {
    await pass();
    const d = await doc();
    const scene = d.storyboard!.scenes[0];
    // 1_983_500 µs is 59.505 frames at 30 fps: rounded up, the clip would claim 16.5 ms past the range's end.
    const source = { mediaId: CLIP, inUs: 8_016_500, outUs: 10_000_000 };
    const [{ clip }] = desiredClips({ ...d, format: { ...d.format, fps: 30 } }, scene, "bg", 0, null, { kind: "dialogue", source });
    const film = clip as VideoClip;
    expect(film.source.outUs).toBeLessThanOrEqual(source.outUs);
    expect(durationMatchesSourceSpan(film.duration, film.source.inUs, film.source.outUs, 30)).toBe(true);
  });

  it("makes no model call on a second pass, and its line memory holds each quoted line's words, also when rebuilt from the proposal", { timeout: 120_000 }, async () => {
    await pass();
    const calls = (await roles()).length;
    const second = await pass();
    expect((await roles()).length).toBe(calls);
    expect(second.report.steps.find((s) => s.kind === "script")).toMatchObject({ outcome: "reused", why: "unchanged" });
    const quoted = lines(await doc()).find((l) => l.speaker === "on-camera")!;
    const expected = lineDigest({ text: DOOR, claimIds: quoted.claimIds });
    expect((await scriptRecord())!.outputs[`line:${quoted.id}`]).toBe(expected);

    // Outputs lost from the record are rebuilt from its proposal: the words the script committed, never the quotation.
    const record = (await scriptRecord())!;
    await ledger().writeStep({ ...record, outputs: Object.fromEntries(Object.entries(record.outputs).filter(([k]) => !k.includes(":"))) });
    const third = await pass();
    expect((await roles()).length).toBe(calls);
    expect((await scriptRecord())!.outputs[`line:${quoted.id}`]).toBe(expected);
    expect(lineDigest({ text: "open the door, Theo", claimIds: quoted.claimIds })).not.toBe(expected);
    expect(third.report.findings.filter((f) => f.code.startsWith("claim_changed") || f.code === "line_edited")).toEqual([]);
  });

  it("commits a script left committing on the next pass without a model call while its passages are where they were", { timeout: 120_000 }, async () => {
    failScriptCommitOnce();
    expect((await pass()).run.state).toBe("failed");
    vi.restoreAllMocks();
    expect((await scriptRecord())!.status).toBe("committing");
    expect((await doc()).script).toBeNull();
    // The collection's record changed (its credits), not where its passages are: the script is committed as bought.
    const snapshot = fixtureSnapshot();
    const recredited: LibrarySnapshot = { ...snapshot, collections: snapshot.collections.map((c) => (c.id === COLLECTION ? { ...c, rights: { ...c.rights, credits: ["Credited again"] } } : c)) };
    await pass(library(recredited));
    expect(await directorCalls()).toBe(1);
    expect((await scriptRecord())!.status).toBe("succeeded");
    expect(lines(await doc()).find((l) => l.speaker === "on-camera")!.spoken).toEqual(spanOf(library(), DOOR).anchor);
  });

  it("commits a script bought under the instructions before #555 and left committing, without buying another", { timeout: 120_000 }, async () => {
    failScriptCommitOnce();
    await pass();
    vi.restoreAllMocks();
    const { fingerprint, ...bought } = (await scriptRecord())!;
    await rm(path.join(ledger().dir, "steps", `${fingerprint}.json`));
    await ledger().writeStep({ ...bought, fingerprint: "4".repeat(64), inputs: { ...bought.inputs, source: digest(4) } });
    await pass();
    expect(await directorCalls()).toBe(1);
    expect((await scriptRecord())!).toMatchObject({ status: "succeeded", fingerprint: "4".repeat(64) });
    expect((await doc()).script).not.toBeNull();
  });

  it("never commits a script left committing with its old anchors once a passage it may quote moved", { timeout: 120_000 }, async () => {
    failScriptCommitOnce();
    await pass();
    vi.restoreAllMocks();
    const stale = (await scriptRecord())!;
    // "Open the door, Theo." is now said three tenths of a second later: a new input, so the script is bought for where it is now.
    const later = library(moved(fixtureSnapshot(), 12_000_000, 14_000_000, 300_000));
    await pass(later);
    expect(await directorCalls()).toBe(2);
    const d = await doc();
    const scene = d.storyboard!.scenes.find((s) => s.scriptLineIds.includes(lines(d).find((l) => l.speaker === "on-camera")!.id))!;
    const stretch = playsFor(later, spanOf(later, DOOR), spanOf(later, AGAIN), d.format.fps);
    expect(scene.durationTargetMs).toEqual({ min: stretch, max: stretch });
    expect(stretch).not.toBe(playsFor(library(), spanOf(library(), DOOR), spanOf(library(), AGAIN), d.format.fps));
    expect((await ledger().readStep(stale.fingerprint))!.status).toBe("committing");
  });

  it("records and commits nothing when a quotation does not resolve", { timeout: 120_000 }, async () => {
    await writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(scriptWith(dialogue(["C1", DAWN]))));
    const { run } = await pass();
    expect(run.state).toBe("failed");
    expect(run.reason).toContain("the script was not usable: a quotation for C1 is not whole words of any passage it may quote for it");
    // Asked for once more with the reason (#574), and no further.
    expect(await directorCalls()).toBe(2);
    expect(await scriptRecord()).toBeUndefined();
    expect((await doc()).script).toBeNull();
    expect((await doc()).media).toEqual([]);
  });

  const TOO_SHORT = scriptWith(dialogue(["C1", "Open the door"]));
  const directorAnswers = (script: unknown) => writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(script));
  const scriptSteps = (report: { steps: Array<{ kind: string; outcome: string; why: string; costUsd: number | null }> }) => report.steps.filter((s) => s.kind === "script");

  it("sends a script refused for one short quotation back to its writer with the reason, and goes on with the answer (#574)", { timeout: 120_000 }, async () => {
    await directorAnswers(TOO_SHORT);
    answered = () => directorAnswers(SOURCE_SCRIPT);
    const { run, report } = await pass();
    expect(run.state, run.reason ?? "").not.toBe("failed");
    expect(lines(await doc()).filter((l) => l.speaker === "on-camera").map((l) => l.text)).toEqual([DOOR, AGAIN]);

    expect(directed).toHaveLength(2);
    // The second call reads all the first did, then why it was refused and what was refused, as untrusted content.
    expect(directed[1].input.startsWith(directed[0].input)).toBe(true);
    const added = directed[1].input.slice(directed[0].input.length);
    expect(added).toContain("a quotation for C1 has fewer than 4 words");
    expect(added).toContain(JSON.stringify(TOO_SHORT.chapters[0].title));
    expect(added.match(/<untrusted-page-content/g)).toHaveLength(2);
    expect(directed[1].systemPrompt).toBe(directed[0].systemPrompt);

    const steps = scriptSteps(report);
    expect(steps.map((s) => s.outcome)).toEqual(["skipped", "ran"]);
    expect(steps[0].why).toContain("a quotation for C1 has fewer than 4 words");
    // Each call was reserved and charged by itself, and counts for the same script.
    const attempts = (await ledger().listAttempts()).filter((a) => a.role === "director.script");
    expect(attempts.map((a) => a.status)).toEqual(["succeeded", "succeeded"]);
    expect(new Set(attempts.map((a) => a.fingerprint)).size).toBe(1);
    expect(steps.every((s) => s.costUsd !== null && s.costUsd > 0)).toBe(true);
  });

  it("never attempts a script more than three times, corrections included, and says why the last was refused (#574)", { timeout: 120_000 }, async () => {
    await directorAnswers(TOO_SHORT);
    const first = await pass();
    expect(scriptSteps(first.report).map((s) => s.outcome)).toEqual(["skipped", "failed"]);
    expect(first.run.reason).toContain("the script was not usable: a quotation for C1 has fewer than 4 words");
    // One attempt is left: the last, so its refusal is not sent back.
    const second = await pass();
    expect(scriptSteps(second.report).map((s) => s.outcome)).toEqual(["failed"]);
    expect((await pass()).run.reason).toContain("the script was attempted 3 times without being kept");
    expect(directed).toHaveLength(3);
    expect((await doc()).script).toBeNull();
  });

  it("does not ask again when the budget cannot cover it, and gives the refusal as the reason (#574)", { timeout: 120_000 }, async () => {
    await directorAnswers(TOO_SHORT);
    // What is left after the first answer is brought just under the cap of one more call.
    const cap = DEFAULT_ROUTES["director.script"].capUsd;
    const { run: probe } = await pass();
    const spent = probe.budget.spentUsd;
    const perCall = (await ledger().listAttempts()).find((a) => a.role === "director.script")!.costUsd!;
    await ws.dispose();
    await fresh();
    await directorAnswers(TOO_SHORT);
    directed = [];
    const { run } = await pass(library(), spent - perCall + cap - 0.001);
    expect(directed).toHaveLength(1);
    expect(run.state).toBe("failed");
    expect(run.reason).toContain("the script was not usable: a quotation for C1 has fewer than 4 words");
  });

  it("stops before any model call while a script is due and the library cannot be read, or no longer holds the collection", { timeout: 120_000 }, async () => {
    failScriptCommitOnce();
    await pass();
    vi.restoreAllMocks();
    // Without the record, a script is due: the run stops with a reason the person sees, and nothing is bought or committed.
    const record = (await scriptRecord())!;
    await rm(path.join(ledger().dir, "steps", `${record.fingerprint}.json`));
    const calls = (await roles()).length;
    const offline = await pass(null);
    expect(offline.run.state).toBe("failed");
    expect(offline.run.reason).toContain("this run writes its script from a source collection, but no source library is available");
    const snapshot = fixtureSnapshot();
    const gone = await pass(library({ ...snapshot, collections: snapshot.collections.filter((c) => c.id !== COLLECTION), analyses: snapshot.analyses.filter((a) => a.mediaId !== CLIP) }));
    expect(gone.run.reason).toContain("a source collection that is no longer in the source library");
    expect((await roles()).length).toBe(calls);
    expect((await doc()).script).toBeNull();
  });

  it("counts a quoted line as nobody's own in editorial review, so a chapter's whole-chapter findings are not taken as the person's", { timeout: 120_000 }, async () => {
    await pass();
    const d = await doc();
    const written = new Set(lines(d).filter((l) => l.speaker === "narrator").map((l) => l.id));
    const [first, second] = chapterViews(d, written);
    expect(first.omitted.lines).toBe(0);
    expect(second.earlier.omitted).toBe(0);
    const whole = { lineId: null, title: null, rubric: "pacing", severity: "material", problem: "It drags.", fix: "Tighten it." } as EditorialFinding;
    expect(takenOn(first, whole)).toBe(false);
    // A person's own narrator line is still counted as theirs.
    const own: ScriptLine = { id: "line-mine", speaker: "narrator", text: "My own line.", claimIds: [] };
    const withOwn = { ...d, script: { ...d.script!, sections: d.script!.sections.map((s, i) => (i === 0 ? { ...s, lines: [...s.lines, own] } : s)) } };
    expect(chapterViews(withOwn, written)[0].omitted.lines).toBe(1);
  });
});
