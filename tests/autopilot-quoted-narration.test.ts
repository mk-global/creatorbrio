import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

// Automatic production narrates only narrator lines (#474, A4 of #398): a quoted line, one anchored to the words someone
// says in source footage or spoken by anyone but the narrator, is never sent to the narration engine, placed as a take,
// charged or sized at narrator pace. With the stand-in CLI and the stand-in engine: no network. ffprobe is stood in for
// on the PNG stills and WAV takes where FFmpeg is missing.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probeGenerated } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probeGenerated(file, actual.UnsupportedMedia) };
});
// Lines from before schema 5 carry no authorship stamp; a test that needs one switches the engine's stamping off.
const stamping = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/video/production/changes/line-authorship", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/video/production/changes/line-authorship")>();
  return { ...real, stampLineAuthors: (...args: Parameters<typeof real.stampLineAuthors>) => (stamping.on ? real.stampLineAuthors(...args) : undefined) };
});

import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { isNarratorLine, narrationText, spokenLines, type SceneNarration } from "@/lib/video/autopilot/narration";
import { expectedNarratedMs } from "@/lib/video/autopilot/narration-length";
import { expectedSceneMs, narratorSceneMs } from "@/lib/video/autopilot/scene-length";
import { measuredRate } from "@/lib/video/autopilot/voice-rate";
import type { Transcriber } from "@/lib/video/autopilot/narration-check";
import { narratableClaimIds } from "@/lib/video/production/claims";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { DEFAULT_NARRATION_MODELS } from "@/lib/video/narration/config";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { readTranscript } from "@/lib/video/narration/transcripts";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { RunRecord } from "@/lib/video/autopilot/types";
import type { BrandNarration } from "@/types/brand";
import type { Clip, Production } from "@/types/production";
import { registerMedia } from "./helpers/media-fixtures";
import { AT, BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, REVISION, SCRIPT, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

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
  // Hears exactly the words the take's transcript names.
  heard = {
    ready: async () => ({ ok: true, identity: "stand-in-transcriber" }),
    transcribe: async (file) => (await readTranscript(ws.store.root, ID, path.basename(path.dirname(file))))!.words.map((w) => w.text).join(" "),
  };
});

afterEach(async () => {
  stamping.on = true;
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
const retrieve = async (urls: string[]): Promise<SourceOutcome[]> => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false }));

async function pass(options: { cap?: number } = {}) {
  const l = ledger();
  let run: RunRecord | null = await l.readRun();
  if (!run) {
    run = l.newRun(5, AT, options.cap ?? 100_000);
    run.pipeline = "narrated";
  }
  const deps: PassDeps = {
    service,
    ledger: l,
    runtime: new ModelRuntime(DEFAULT_ROUTES),
    brand: { ...BRAND, narration: NARRATION },
    signal: new AbortController().signal,
    now: () => new Date().toISOString(),
    log: () => undefined,
    pollMs: 10,
    checkRender: async () => [],
    search: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: [NARRATED_PAGE.url] }) }],
    retrieve,
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: heard },
  };
  return new Pass(deps, run, ID, "test").execute();
}

async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}

async function personChange(ops: unknown[]) {
  const d = await doc();
  const result = await ws.store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: d.revision, at: AT, by: "user", summary: "Edit", ops } as never);
  expect(result.status, JSON.stringify(result)).toBe("applied");
}

/** A target the stand-in voice's narration of the fixture's script meets, so the length warning (#402) holds nothing. */
const targetTheNarrationMeets = () => personChange([{ op: "updateBrief", patch: { targetDurationMs: { min: 20_000, max: 600_000 } } }]);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** Every place a line that is not the narrator's appears in the critic's input is as the film's own words, never as a line under a label to judge (#485). */
function expectOnlyAsFilm(input: string, text: string): void {
  const film = "The film plays here, in its own words (quoted from the footage; the listener hears it, but it is never yours to judge or change):\n<untrusted-page-content>\n";
  const all = input.split(text).length - 1;
  expect(input.split(film + text).length - 1).toBe(all);
}

describe("a generated narrated run, after #474", () => {
  // Recorded from the code before #474 (524c503): every line automatic production writes is a narrator line with no
  // anchor, so what each scene's narration says, and every narrate step's fingerprint, stay as they were.
  const BEFORE = {
    narrate: [
      ["scene-1", "d61c44f2791ade31e215de96e2f87b8e79a15fba2ac8bf3290bf9a6c49f60365"],
      ["scene-2", "a0ea794a1f07e6df275f81b8d48fd1778cb632263d6e4ceb207fbd60543ba73d"],
      ["scene-3", "634952817e078eeced20329215741c369c9a6b5c21fb556fd82f6b3388ca0b46"],
      ["scene-4", "922c33a037a394f36b09ef5ecbbfa4a2a6bf9c46b786b039f23199b04eea8dae"],
    ],
    texts: [
      "8caa0e080b5524003bcc35fabdb8525e7b86fce8ce7ed0fd0aa3806ce9fcb2cd",
      "9d8f86a70d9549a3d631de0c0cf17175502bd4c73770cd9eed83d955a8cb43ce",
      "959f84decb02c79d4aa12d66dd1ec88d2d7b4b724aca6363abdd5efb0b769b37",
      "6b76a7aff38deeefdb7d4362a8ff1c6a8d10b6ec812dc4a5ee0d9b794b2cfb9b",
    ],
  };

  it("narrates the same text with the same fingerprints as before", { timeout: 60_000 }, async () => {
    await ws.create("Explain why morning light helps you sleep");
    await targetTheNarrationMeets();
    const { run } = await pass();
    expect(run.state).toBe("idle");
    const records = (await ledger().listSteps()).filter((r) => r.kind === "narrate").map((r) => [r.unit, r.fingerprint]).sort();
    const texts = engine.requests.map((r) => sha(r.text));
    expect(records).toEqual(BEFORE.narrate);
    expect(texts).toEqual(BEFORE.texts);
  });
});


const SOURCE = createHash("sha256").update("synthetic source clip").digest("hex");
const QUOTE = "The signal came back at dawn.";
/** A quotation of about half a minute at narrator pace: far longer than any margin a target here leaves. */
const LONG_QUOTE = "The signal came back at dawn and every one of us heard it plainly. ".repeat(6).trim();
const quoted = (id: string, text = QUOTE) => ({ id, speaker: "on-camera", text, claimIds: [], spoken: { mediaId: SOURCE, fromWordId: "w-1", toWordId: "w-6" } });
const lineIds = (d: Production, sceneId: string) => d.storyboard!.scenes.find((s) => s.id === sceneId)!.scriptLineIds;
const sectionOf = (d: Production, lineId: string) => d.script!.sections.find((s) => s.lines.some((l) => l.id === lineId))!;
const takeOf = (d: Production, sceneId: string) => d.timeline.tracks.flatMap((t): Clip[] => t.clips).find((c) => c.kind === "audio" && c.sceneId === sceneId);
const said = (d: Production, sceneId: string) => narrationText(d, d.storyboard!.scenes.find((s) => s.id === sceneId)!, narratableClaimIds(d));

/** A hybrid production, as a run made from a source collection makes, with one source clip it may quote, narrated once. */
async function narratedHybrid(options: { cap?: number } = {}): Promise<Production> {
  await registerMedia(ws.workdir, [{ mediaId: SOURCE, kind: "video", durationUs: 24_000_000 }]);
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "Explain why morning light helps you sleep", fromCollection: true }));
  expect(created.status).toBe("applied");
  await targetTheNarrationMeets();
  await personChange([{ op: "addMedia", media: { mediaId: SOURCE, role: "a-roll", label: "Source clip" } }]);
  const { run } = await pass(options);
  expect(run.state).toBe("idle");
  return doc();
}

describe("a quoted line (#474)", () => {
  it("is never narrated: a scene that says only a quoted line buys nothing and places no new take", { timeout: 60_000 }, async () => {
    const before = await narratedHybrid();
    const [first, ...rest] = lineIds(before, "scene-3");
    const section = sectionOf(before, first);
    // The person makes the scene say a quotation and nothing else.
    await personChange([
      { op: "insertScriptLine", sectionId: section.id, afterLineId: null, line: quoted("line-q1") },
      { op: "editScene", sceneId: "scene-3", patch: { scriptLineIds: ["line-q1"] } },
      ...[first, ...rest].map((lineId) => ({ op: "removeScriptLine", lineId })),
    ]);
    const requests = engine.requests.length;
    const charged = (await ledger().readRun())!.budget.narrationCharacters;
    const { run } = await pass();
    expect(run.state).toBe("idle");
    const d = await doc();
    expect(lineIds(d, "scene-3")).toEqual(["line-q1"]);
    expect(said(d, "scene-3")).toBe("");
    expect(engine.requests.length).toBe(requests);
    expect(engine.requests.some((r) => r.text.includes(QUOTE))).toBe(false);
    expect((await ledger().readRun())!.budget.narrationCharacters).toBe(charged);
    // The scene keeps what it had: without the source library a dialogue scene is never laid out again (#476, #483).
    expect(takeOf(d, "scene-3")).toEqual(takeOf(before, "scene-3"));
  });

  it("is left out of a scene's narration beside narrator lines, which keep their take", { timeout: 60_000 }, async () => {
    const before = await narratedHybrid();
    const text = said(before, "scene-2");
    const take = takeOf(before, "scene-2");
    expect(take).toBeDefined();
    const [first] = lineIds(before, "scene-2");
    // A quotation, and a line said on camera with no anchor, beside the narrator's lines.
    await personChange([
      { op: "insertScriptLine", sectionId: sectionOf(before, first).id, afterLineId: first, line: quoted("line-q1") },
      { op: "insertScriptLine", sectionId: sectionOf(before, first).id, afterLineId: "line-q1", line: { id: "line-c1", speaker: "on-camera", text: "I heard it too, plainly.", claimIds: [] } },
      { op: "editScene", sceneId: "scene-2", patch: { scriptLineIds: [first, "line-q1", "line-c1", ...lineIds(before, "scene-2").slice(1)] } },
    ]);
    const requests = engine.requests.length;
    const { run, report } = await pass();
    expect(run.state).toBe("idle");
    const d = await doc();
    expect(lineIds(d, "scene-2")).toContain("line-q1");
    // What the scene's narration says is the narrator's lines alone, as before, so nothing is bought again and its take stays.
    expect(said(d, "scene-2")).toBe(text);
    expect(engine.requests.length).toBe(requests);
    expect(takeOf(d, "scene-2")).toEqual(take);
    // Without the source library the scene's quotation cannot be realized as the film (#483), so the scene waits, keeping its take.
    expect(report.findings.filter((f) => f.code.startsWith("narration_")).map((f) => f.code)).toEqual(["narration_waits_for_text"]);
  });

  it("counts only the narrator's lines in the length expected before narration is bought", { timeout: 60_000 }, async () => {
    const before = await narratedHybrid();
    const [first, ...rest] = lineIds(before, "scene-2");
    const section = sectionOf(before, first);
    // The person adds a narrator line to scene 2, so its take is not reused and what it will say must be estimated.
    await personChange([
      { op: "insertScriptLine", sectionId: section.id, afterLineId: first, line: { id: "line-n1", speaker: "narrator", text: "Nobody on the crew had expected the dawn to bring it back.", claimIds: [] } },
      { op: "editScene", sceneId: "scene-2", patch: { scriptLineIds: [first, "line-n1", ...rest] } },
    ]);
    // What the scene says now is the narrator's words alone: it holds no quotation yet.
    const withNarrator = await doc();
    const narratorLines = spokenLines(withNarrator, withNarrator.storyboard!.scenes.find((s) => s.id === "scene-2")!, narratableClaimIds(withNarrator));
    const narratorText = said(withNarrator, "scene-2");
    expect(narratorLines.map((l) => l.id)).toContain("line-n1");
    // Then long quotations, which a scene's narration must not count.
    await personChange([
      { op: "insertScriptLine", sectionId: section.id, afterLineId: "line-n1", line: quoted("line-q1", LONG_QUOTE) },
      { op: "insertScriptLine", sectionId: section.id, afterLineId: "line-q1", line: quoted("line-q2", LONG_QUOTE) },
      { op: "editScene", sceneId: "scene-2", patch: { scriptLineIds: [first, "line-n1", "line-q1", "line-q2", ...rest] } },
    ]);
    const d = await doc();
    expect(lineIds(d, "scene-2")).toEqual([first, "line-n1", "line-q1", "line-q2", ...rest]);

    // The estimate the pass makes, from the code's own functions: the takes bought for the other scenes as they are, the
    // voice's rate as the pass measures it, and scene 2 by the words it would say.
    const voice = d.voice!;
    const rate = await measuredRate(service.storeRoot, { engine: voice.engine!, voiceId: voice.voiceId, model: voice.model ?? DEFAULT_NARRATION_MODELS[voice.engine!] ?? null });
    const bought = (await ledger().listSteps()).filter((r) => r.kind === "narrate" && r.status === "succeeded" && r.unit !== "scene-2");
    expect(bought.length).toBeGreaterThan(0);
    const known = new Map<string, SceneNarration>(bought.map((r) => [r.unit, { mediaId: r.outputs.mediaId, durationUs: Number(r.outputs.durationUs), words: [] }]));
    const expectedMs = (lines: ReadonlyArray<{ text: string }>) => expectedNarratedMs(d, known, new Map([["scene-2", narratorSceneMs(lines, rate.wpm)]]));
    const asNarrated = expectedMs(narratorLines);
    const ifQuotesCounted = expectedMs([...narratorLines, { text: LONG_QUOTE }, { text: LONG_QUOTE }]);
    // A target the video meets only while the quotations are left out of the estimate.
    const target = { min: Math.floor(asNarrated) - 2_000, max: Math.ceil(asNarrated) + 2_000 };
    expect(ifQuotesCounted).toBeGreaterThan(target.max + 10_000);
    await personChange([{ op: "updateBrief", patch: { targetDurationMs: target } }]);

    // The estimate the pass makes of scene 2 is the narrator's words alone (`expectedSceneMs`, which the pass calls).
    const scene2 = d.storyboard!.scenes.find((s) => s.id === "scene-2")!;
    expect(expectedSceneMs(d, scene2, narratableClaimIds(d), rate.wpm)).toBe(narratorSceneMs(narratorLines, rate.wpm));
    expect(narratorText).not.toContain("signal came back at dawn");
    // Without the source library the scene holding the quotations cannot be realized as the film, so nothing new is narrated (#483).
    const requests = engine.requests.length;
    const { run, report } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(engine.requests.length).toBe(requests);
    expect(report.findings.find((f) => f.code === "narration_expected_off_target")).toBeUndefined();
    expect(report.findings.some((f) => f.code === "dialogue_not_realized" && f.severity === "material")).toBe(true);
  });

  it("is chosen by speaker and anchor alone", () => {
    expect(isNarratorLine({ speaker: "narrator" })).toBe(true);
    expect(isNarratorLine({ speaker: "narrator", spoken: { mediaId: SOURCE, fromWordId: "w-1", toWordId: "w-2" } })).toBe(false);
    expect(isNarratorLine({ speaker: "character" })).toBe(false);
    expect(isNarratorLine({ speaker: "on-camera" })).toBe(false);
  });
});

describe("a production with a dialogue scene and no source library to realize it (#476, #483)", () => {
  const renders = (report: { steps: Array<{ kind: string; outcome: string; why: string }> }) => report.steps.filter((x) => x.kind === "render").map((x) => [x.outcome, x.why]);
  const realizedOf = (report: { steps: Array<{ kind: string; unit: string; outcome: string; why: string }> }, sceneId: string) => report.steps.find((x) => x.kind === "realize" && x.unit === sceneId);

  /** The person makes scene 3, already realized, narrated and rendered, say a quotation and nothing else. */
  async function quoteScene3(before: Production) {
    const [first, ...rest] = lineIds(before, "scene-3");
    await personChange([
      { op: "insertScriptLine", sectionId: sectionOf(before, first).id, afterLineId: null, line: quoted("line-q1") },
      { op: "editScene", sceneId: "scene-3", patch: { scriptLineIds: ["line-q1"] } },
      ...[first, ...rest].map((lineId) => ({ op: "removeScriptLine", lineId })),
    ]);
  }

  it("narrates its narrator scenes, but never lays the dialogue scene out again or renders, even from a realization made before the quotation", { timeout: 60_000 }, async () => {
    const before = await narratedHybrid();
    expect(before.storyboard!.scenes.every((x) => x.realization)).toBe(true);
    const realization = before.storyboard!.scenes.find((x) => x.id === "scene-3")!.realization;
    await quoteScene3(before);
    // And scene 2, a narrator scene, now says something new, which is narrated: no hold keeps it from being bought (#483).
    const [first, ...rest] = lineIds(before, "scene-2");
    await personChange([
      { op: "insertScriptLine", sectionId: sectionOf(before, first).id, afterLineId: first, line: { id: "line-n1", speaker: "narrator", text: "Nobody on the crew had expected the dawn to bring it back.", claimIds: [] } },
      { op: "editScene", sceneId: "scene-2", patch: { scriptLineIds: [first, "line-n1", ...rest] } },
    ]);
    const requests = engine.requests.length;
    for (const nth of [1, 2]) {
      const { run, report } = await pass();
      expect(run.state, `pass ${nth}`).toBe("idle");
      expect(engine.requests.length, `pass ${nth}`).toBe(requests + 1);
      expect(report.findings.filter((f) => f.code === "dialogue_not_realized").map((f) => [f.severity, f.sceneId ?? null])).toEqual([["material", "scene-3"]]);
      expect(realizedOf(report, "scene-3")).toMatchObject({ outcome: "skipped", why: "dialogue_not_realized" });
      // Every scene still holds a realization (scene 3's is the one made before the quotation), and none of it is rendered.
      expect(renders(report)).toEqual([["skipped", "dialogue_not_realized"]]);
      const d = await doc();
      expect(d.storyboard!.scenes.find((x) => x.id === "scene-3")!.realization).toEqual(realization);
    }
  });

  it("is not rendered with no narration budget either", { timeout: 60_000 }, async () => {
    const before = await narratedHybrid({ cap: 0 });
    await quoteScene3(before);
    const { report } = await pass();
    expect(engine.requests).toEqual([]);
    expect(report.findings.some((f) => f.code === "dialogue_not_realized" && f.sceneId === "scene-3")).toBe(true);
    expect(renders(report)).toEqual([["skipped", "dialogue_not_realized"]]);
  });

  it("never shows a quoted line to the critic or revises it, even when the claim it cites is corrected", { timeout: 60_000 }, async () => {
    const before = await narratedHybrid();
    const claim = before.research!.claims.find((c) => c.text.startsWith("People who saw"))!;
    const [first] = lineIds(before, "scene-2");
    await personChange([
      { op: "insertScriptLine", sectionId: sectionOf(before, first).id, afterLineId: first, line: { ...quoted("line-q1"), claimIds: [claim.id] } },
      { op: "editScene", sceneId: "scene-2", patch: { scriptLineIds: [first, "line-q1", ...lineIds(before, "scene-2").slice(1)] } },
    ]);
    const corrected = { ...claim, text: "In one study of 40 adults, people who saw morning light soon after waking fell asleep earlier that night." };
    delete (corrected as { verification?: unknown }).verification;
    await personChange([{ op: "upsertClaim", claim: corrected }]);
    await writeFile(path.join(ws.fakeDir, "stdin-critic"), "");
    const { report } = await pass();
    const line = (await doc()).script!.sections.flatMap((x) => x.lines).find((l) => l.id === "line-q1")!;
    expect(line).toMatchObject({ text: QUOTE, speaker: "on-camera", claimIds: [claim.id], spoken: quoted("line-q1").spoken });
    // The correction reached the lines citing the claim: the narrator's line was revised, the quotation was not.
    expect(report.steps.filter((x) => x.kind === "revise-line" && x.outcome === "ran").map((x) => x.unit)).not.toContain("line-q1");
    expect(report.steps.some((x) => x.kind === "revise-line" && x.outcome === "ran")).toBe(true);
    // The chapter was reviewed again, and its critic was not shown the quotation.
    const critic = await readFile(path.join(ws.fakeDir, "stdin-critic"), "utf8");
    expect(critic).not.toBe("");
    expect(critic).not.toContain(QUOTE);
  });

  const scriptLines = (d: Production) => d.script!.sections.flatMap((x) => x.lines);
  const clearCritic = async () => {
    for (const name of await readdir(ws.fakeDir)) if (name.startsWith("stdin-critic")) await rm(path.join(ws.fakeDir, name));
  };
  /** Everything the critic was shown since `clearCritic`, over every chapter it reviewed. */
  const criticInput = async () => (await Promise.all((await readdir(ws.fakeDir)).filter((n) => /^stdin-critic-\d+$/.test(n)).map((n) => readFile(path.join(ws.fakeDir, n), "utf8")))).join("\n");
  const corrected = (d: Production) => {
    const claim = d.research!.claims.find((c) => c.text.startsWith("People who saw"))!;
    const next = { ...claim, text: "In one study of 40 adults, people who saw morning light soon after waking fell asleep earlier that night." };
    delete (next as { verification?: unknown }).verification;
    return { claim, next };
  };

  it("never revises a line automatic production wrote that a person gave to someone else's voice, nor shows it to the critic as a line to judge, though its stamp is still automatic production's", { timeout: 60_000 }, async () => {
    // The director cites the claim in two lines of the second chapter, so correcting it makes the critic review that chapter again.
    const script = structuredClone(SCRIPT);
    script.chapters[1].sections[0].lines[1].claims = ["C1"];
    await writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(script));
    const before = await narratedHybrid();
    const { claim, next } = corrected(before);
    const [voiced, narrated] = scriptLines(before).filter((l) => l.claimIds.includes(claim.id));
    expect([voiced.author?.by, narrated.author?.by]).toEqual(["system", "system"]);
    // The person takes the first line out and puts it back as it was, but spoken by someone on camera: the same id, words and claims.
    const section = sectionOf(before, voiced.id);
    const asWritten = { ...voiced };
    delete asWritten.author;
    await personChange([
      { op: "removeScriptLine", lineId: voiced.id },
      { op: "insertScriptLine", sectionId: section.id, afterLineId: section.lines[section.lines.indexOf(voiced) - 1]?.id ?? null, line: { ...asWritten, speaker: "on-camera" } },
    ]);
    // The engine keeps the stamp it had, because neither the words nor the claims changed: only the speaker did.
    expect(scriptLines(await doc()).find((l) => l.id === voiced.id)).toMatchObject({ speaker: "on-camera", text: voiced.text, claimIds: voiced.claimIds, author: voiced.author });
    await personChange([{ op: "upsertClaim", claim: next }]);
    await clearCritic();

    const { report } = await pass();
    expect(scriptLines(await doc()).find((l) => l.id === voiced.id)).toMatchObject({ speaker: "on-camera", text: voiced.text, claimIds: voiced.claimIds, author: voiced.author });
    // The correction reached the narrator's line, which was revised; it did not reach the other one.
    expect(report.steps.filter((x) => x.kind === "revise-line" && x.outcome === "ran").map((x) => x.unit)).toEqual([narrated.id]);
    // The chapter was reviewed again, and its critic judged the narrator's line; the other one is at most heard as the film's words, never a line to judge (#485).
    const critic = await criticInput();
    expect(critic).toContain(REVISION.text);
    expectOnlyAsFilm(critic, voiced.text);
  });

  it("never shows a line that is not the narrator's to the critic as a line to judge after the ledger lost the record of who wrote the lines, whether or not it is anchored to source speech", { timeout: 60_000 }, async () => {
    stamping.on = false;
    const before = await narratedHybrid();
    expect(scriptLines(before).every((l) => l.author === undefined)).toBe(true);
    const claim = before.research!.claims.find((c) => c.text.startsWith("People who saw"))!;
    const [first] = lineIds(before, "scene-2");
    const anchored = { ...quoted("line-q1"), claimIds: [claim.id] };
    const voiced = { id: "line-q2", speaker: "on-camera", text: "Honestly, I slept better the very next night.", claimIds: [] };
    await personChange([
      { op: "insertScriptLine", sectionId: sectionOf(before, first).id, afterLineId: first, line: anchored },
      { op: "insertScriptLine", sectionId: sectionOf(before, first).id, afterLineId: "line-q1", line: voiced },
      { op: "editScene", sceneId: "scene-2", patch: { scriptLineIds: [first, "line-q1", "line-q2", ...lineIds(before, "scene-2").slice(1)] } },
    ]);
    // The ledger loses every record of who wrote a line, so the unstamped lines are ones nothing attributes to anyone.
    for (const record of await ledger().listSteps()) {
      if (["script", "revise-line", "repair-chapter", "review-chapter", "line-seen"].includes(record.kind)) await rm(path.join(ledger().dir, "steps", `${record.fingerprint}.json`));
    }
    await clearCritic();

    await pass();
    const after = scriptLines(await doc());
    expect(after.find((l) => l.id === "line-q1")).toMatchObject({ text: QUOTE, speaker: "on-camera" });
    expect(after.find((l) => l.id === "line-q2")).toMatchObject({ text: voiced.text, speaker: "on-camera" });
    // The critic did review the chapter, and judged the lines nothing attributes that are the narrator's; neither of these is one to judge, and each is at most heard as the film's words (#485).
    const critic = await criticInput();
    expect(critic).toContain(scriptLines(before).find((l) => l.id === first)!.text);
    expectOnlyAsFilm(critic, QUOTE);
    expectOnlyAsFilm(critic, voiced.text);
  });
});
