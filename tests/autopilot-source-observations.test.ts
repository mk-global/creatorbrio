import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// What a source-driven run's models read of the observations (#482): the repairer and the reviser, like the critic
// (autopilot-editorial-interpretation.test.ts), read each observation's quotes in the transcript windows the verifier read
// them in, under prompts and versions of their own; a generated run's calls are pinned unchanged in
// autopilot-editorial-repair.test.ts. The library is the synthetic fixture and the model the stand-in CLI: no network.
const cli = vi.hoisted(() => ({ path: "" }));
const versions = vi.hoisted(() => ({ sourcePrompt: 2 }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

vi.mock("@/lib/video/autopilot/editorial", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/autopilot/editorial")>();
  return {
    ...actual,
    get SOURCE_EDITORIAL_PROMPT_VERSION() {
      return versions.sourcePrompt;
    },
  };
});

import { Pass } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { digest } from "@/lib/video/autopilot/fingerprint";
import { EDITORIAL_PROMPT_VERSION, editorialPromptVersion, previousEditorialPromptVersions } from "@/lib/video/autopilot/editorial";
import { REPAIR_SYSTEM_PROMPT, SOURCE_REPAIR_SYSTEM_PROMPT } from "@/lib/video/autopilot/editorial-repair";
import { REVISE_SYSTEM_PROMPT, SOURCE_REVISE_SYSTEM_PROMPT } from "@/lib/video/autopilot/revise";
import { SOURCE_SCRIPT_PROMPT_VERSION, SOURCE_SCRIPT_SYSTEM_PROMPT } from "@/lib/video/autopilot/source-script";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import type { ReconcileReport, RunRecord, StepRecord } from "@/lib/video/autopilot/types";
import type { Claim, Production } from "@/types/production";
import type { LibrarySnapshot, SourceLibrary } from "@/types/source-library";
import { AT, BRAND, NARRATED_PAGE, PRODUCTION_ID as ID, asSourceScript, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const DAWN = "The signal came back at dawn.";
const READING = "The dawn signal means they were never really alone.";
const OBSERVATION = "Someone says the signal came back at dawn.";

/** A script whose first chapter's second line reads the footage, citing the observation C1 (as in the interpretation tests). */
const SCRIPT = {
  hooks: [{ text: "What does a returning signal mean to someone waiting?", technique: "question", rationale: "Opens on the wait." }],
  chapters: [
    {
      title: "The signal",
      sections: [
        { role: "hook", lines: [{ text: "What does a returning signal mean to someone waiting?", claims: [] }] },
        { role: "context", lines: [{ text: READING, claims: ["C1"] }, { text: "That is where the waiting turns, and where the long silence in the room finally starts to mean something to both of them.", claims: [] }] },
      ],
    },
    {
      title: "The door",
      sections: [
        {
          role: "point",
          lines: [
            { text: "Then there is a door, and a choice about it that neither of them wants to make alone in the dark.", claims: [] },
            { text: "Some doors are meant to stay open, and some choices are only made once, with no way back to the room they left.", claims: [] },
            { text: "What they decide next is the whole story of the night, and the reason we keep watching until the very end.", claims: [] },
          ],
        },
      ],
    },
  ],
};

let ws: AutopilotWorkspace;
let service: ProductionService;
let calls: ModelCall[];

beforeEach(async () => {
  versions.sourcePrompt = 2;
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  calls = [];
  await answer("researcher", { claims: [{ text: OBSERVATION, sensitive: false, evidence: [{ document: "D1", quote: DAWN }] }] });
  await answer("director", asSourceScript(SCRIPT));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const answer = (role: string, value: unknown, nth?: number) => writeFile(path.join(ws.fakeDir, `output-${role}${nth ? `.${nth}` : ""}.json`), JSON.stringify(value));
const inputsOf = async (role: string) => {
  const names = (await readdir(ws.fakeDir)).filter((n) => new RegExp(`^stdin-${role}-\\d+$`).test(n)).sort((a, b) => Number(a.split("-")[2]) - Number(b.split("-")[2]));
  return Promise.all(names.map((n) => readFile(path.join(ws.fakeDir, n), "utf8")));
};
const outcomes = (report: ReconcileReport, kind: string) => report.steps.filter((s) => s.kind === kind).map((s) => s.outcome);
const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
const recordsOf = async (kind: string) => (await ledger().listSteps()).filter((r) => r.kind === kind);
const material = (line: string) => ({ findings: [{ line, rubric: "interpretation", severity: "material", problem: "The observation says the signal came back, not that anyone was never alone.", fix: "Say only what the returning signal shows." }] });

/** The stand-in CLI behind a runtime that keeps every call it is sent. */
function recordingRuntime(): ModelRuntime {
  const real = new ModelRuntime(DEFAULT_ROUTES);
  return Object.assign(Object.create(null), {
    route: real.route.bind(real),
    call: (call: ModelCall) => {
      calls.push(call);
      return real.call(call);
    },
  }) as ModelRuntime;
}

/** One pass of the source run, over the fixture library or the one given; `null` is no library at all. */
async function pass(library: SourceLibrary | null = createSourceLibrary(fixtureSnapshot())) {
  const l = ledger();
  let run: RunRecord | null = await l.readRun();
  if (!run) {
    run = l.newRun(5, AT);
    run.pipeline = "narrated";
    run.source = { collectionId: FIXTURE_COLLECTIONS.shorts };
  }
  const deps = {
    service,
    ledger: l,
    runtime: recordingRuntime(),
    brand: BRAND,
    signal: new AbortController().signal,
    now: () => new Date().toISOString(),
    log: () => undefined,
    pollMs: 10,
    checkRender: async () => [],
    search: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: [NARRATED_PAGE.url] }) }],
    retrieve: async (urls: string[]) => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true as const, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false })),
    ...(library ? { library } : {}),
  };
  return new Pass(deps, run, ID, "test").execute();
}

async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}

/** The fixture with one word of the clip's transcript rewritten. */
function reworded(from: string, to: string): SourceLibrary {
  const snapshot = fixtureSnapshot();
  const words = (a: LibrarySnapshot["analyses"][number]) => a.transcript.words.map((w) => (w.text === from ? { ...w, text: to } : w));
  return createSourceLibrary({ ...snapshot, analyses: snapshot.analyses.map((a) => (a.mediaId === FIXTURE_MEDIA.clip ? { ...a, transcript: { ...a.transcript, words: words(a) } } : a)) });
}

/** The verifier's passage for DAWN in its last input: the quote and the transcript around it, as every model now reads it. */
async function verifiedPassage(): Promise<string> {
  const verified = (await inputsOf("verifier")).at(-1)!;
  const from = verified.indexOf(`Cited passage: "${DAWN}"`);
  return verified.slice(from, verified.indexOf("</untrusted-page-content>", from));
}
const shown = (passage: string) => `Quotes from the source (1), each with the transcript around it:\n\nQuote 1: in the transcript as it is now\n<untrusted-page-content>\n${passage}</untrusted-page-content>`;

describe("the repairer of a run made from a source collection", () => {
  it("is told how a reading is settled and cited, and reads every observation it may cite in the transcript around its quotes", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await answer("critic", material("L2"), 1);
    await answer("repairer", { sections: [{ section: "S1", lines: [{ line: "L1", text: null, claims: [] }] }, { section: "S2", lines: [{ line: "L2", text: "The signal came back at dawn, and the waiting changed.", claims: ["C1"] }, { line: "L3", text: null, claims: [] }] }] }, 1);
    const { run, report } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(outcomes(report, "repair-chapter")).toEqual(["ran"]);
    const repairs = calls.filter((c) => c.systemPrompt.includes("repairing lines of one chapter"));
    expect(repairs.map((c) => c.systemPrompt)).toEqual([SOURCE_REPAIR_SYSTEM_PROMPT]);
    expect(SOURCE_REPAIR_SYSTEM_PROMPT.startsWith(REPAIR_SYSTEM_PROMPT)).toBe(true);
    expect(SOURCE_REPAIR_SYSTEM_PROMPT).toContain("A line that reads the footage (what a moment means, why someone acts, what a scene shows beyond what is said in it) cites every observation its reading rests on");
    expect(SOURCE_REPAIR_SYSTEM_PROMPT).toContain("When a finding says a reading of the footage is not supported, the reading comes out");
    const [input] = await inputsOf("repairer");
    expect(input).toContain(`Claims you may cite (1), each under its label:\n\nLabel: C1\n<untrusted-page-content>\n${OBSERVATION}\n</untrusted-page-content>\n${shown(await verifiedPassage())}`);
    // Its record names the windows it read, under the source prompt version.
    const [record] = await recordsOf("repair-chapter");
    expect(record.inputs.prompt).toBe(digest(`${EDITORIAL_PROMPT_VERSION}+source.2`));
    expect(record.inputs.transcripts).toEqual(expect.any(String));
  });
});

describe("the reviser of a run made from a source collection", () => {
  it("is told what the observations are and reads them, cited and citable, in the transcript around their quotes", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    const d = await doc();
    const observation = d.research!.claims.find((c) => c.text === OBSERVATION)!;
    const corrected: Claim = { ...observation, text: "Someone says the signal returned at dawn." };
    delete corrected.verification;
    const result = await ws.store.apply(ID, { id: "cs-correct", baseRevision: d.revision, at: AT, by: "user", summary: "Correct a claim", ops: [{ op: "upsertClaim", claim: corrected }] } as never);
    expect(result.status).toBe("applied");
    await answer("reviser", { text: "At dawn, the signal returned.", claims: ["C1"] });
    const { report } = await pass();
    expect(outcomes(report, "revise-line")).toContain("ran");
    const revisions = calls.filter((c) => c.systemPrompt.includes("revising one line"));
    expect(revisions.map((c) => c.systemPrompt)).toEqual([SOURCE_REVISE_SYSTEM_PROMPT]);
    expect(SOURCE_REVISE_SYSTEM_PROMPT.startsWith(REVISE_SYSTEM_PROMPT)).toBe(true);
    expect(SOURCE_REVISE_SYSTEM_PROMPT).toContain("cites every observation its reading rests on");
    const [input] = await inputsOf("reviser");
    const passage = await verifiedPassage();
    // Still citable, so shown with its quotes once, under its label.
    expect(input).toContain(`Still citable: yes\n<untrusted-page-content>\nSomeone says the signal returned at dawn.\n</untrusted-page-content>\n\nClaims you may cite`);
    expect(input).toContain(`Label: C1\n<untrusted-page-content>\nSomeone says the signal returned at dawn.\n</untrusted-page-content>\n${shown(passage)}`);
    const [record] = await recordsOf("revise-line");
    expect(record.inputs.prompt).toBe(digest("2+source.1"));
    expect(record.inputs.transcripts).toEqual(expect.any(String));
  });
});

describe("the reviser of a line citing an observation the collection no longer says", () => {
  it("is shown the observation among the claims the line cited, its quote marked as no longer in the transcript", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    await answer("reviser", { text: "Something changed in the room that morning.", claims: [] });
    // The quoted words are no longer said: the observation is unsupported without a call, and the line citing it is revised.
    const { report } = await pass(reworded("dawn.", "noon."));
    expect(outcomes(report, "revise-line")).toContain("ran");
    const [input] = await inputsOf("reviser");
    expect(input).toContain(`Still citable: no\n<untrusted-page-content>\n${OBSERVATION}\n</untrusted-page-content>\nQuotes from the source (1), each with the transcript around it:\n\nQuote 1: no longer in the collection's transcript; only the quote is shown\n<untrusted-page-content>\nCited passage: "${DAWN}"\n</untrusted-page-content>`);
    expect(input).toContain("Claims you may cite (0), each under its label:");
  });
});

describe("the source script's instructions", () => {
  it("say a reading cites its observations and call the collection source footage, and a raised version buys no new script for one committed", { timeout: 120_000 }, async () => {
    expect(SOURCE_SCRIPT_SYSTEM_PROMPT).toContain("A narrator line that reads the footage (what a moment means, why someone acts, what a scene shows beyond what is said in it) cites every observation its reading rests on");
    expect(SOURCE_SCRIPT_SYSTEM_PROMPT).toContain("This video is made from source footage:");
    expect(SOURCE_SCRIPT_SYSTEM_PROMPT).not.toContain("person's own");
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    // The committed script's record as the version before this one made it.
    for (const record of await recordsOf("script")) {
      expect(record.inputs.source).toBe(digest(SOURCE_SCRIPT_PROMPT_VERSION));
      await ledger().writeStep({ ...record, inputs: { ...record.inputs, source: digest(SOURCE_SCRIPT_PROMPT_VERSION - 1) } });
    }
    const directed = calls.filter((c) => c.role === "director.script" && c.systemPrompt === SOURCE_SCRIPT_SYSTEM_PROMPT).length;
    const { report } = await pass();
    expect(outcomes(report, "script")).toEqual(["reused"]);
    expect(calls.filter((c) => c.role === "director.script" && c.systemPrompt === SOURCE_SCRIPT_SYSTEM_PROMPT)).toHaveLength(directed);
  });
});

/** Rewrites the ledger's reviews as `prompt` made them, with the findings given per chapter; `transcripts: false` drops the windows from both places a review records them, as every review made before #482 did. */
async function as(prompt: number | string, findings: Record<string, unknown[]>, transcripts = true) {
  for (const record of await recordsOf("review-chapter")) {
    const inputs: Record<string, string> = { ...record.inputs, prompt: digest(prompt) };
    const outputs: Record<string, string> = { ...record.outputs };
    if (!transcripts) {
      delete inputs.transcripts;
      delete outputs.transcripts;
    }
    await rm(path.join(ws.workdir, "video", ID, "autopilot", "steps", `${record.fingerprint}.json`));
    await ledger().writeStep({ ...record, inputs, outputs, fingerprint: digest({ kind: record.kind, unit: record.unit, inputs }), proposal: findings[record.unit] ?? [] } as StepRecord);
  }
}
const stored = (severity: "material" | "minor") => ({ lineId: null, title: null, rubric: "structure", severity, problem: "A problem.", fix: "A fix." });

describe("a source-driven review under an earlier prompt version", () => {
  it("names the generated prompt version and the source one, and the versions one step back", () => {
    expect(editorialPromptVersion(false, 7, 1)).toBe(7);
    expect(editorialPromptVersion(true, 7, 1)).toBe("7+source.1");
    expect(editorialPromptVersion(true, 7, 0)).toBe(7);
    expect(previousEditorialPromptVersions(false, 7, 1)).toEqual([6]);
    expect(previousEditorialPromptVersions(true, 7, 1)).toEqual(["6+source.1", 7]);
    expect(previousEditorialPromptVersions(true, 8, 2)).toEqual(["7+source.2", "8+source.1"]);
  });

  it("is kept when it found nothing material, and made again when it did, whichever version is one step back", { timeout: 120_000 }, async () => {
    // The source prompt version before #485 raised it, so the plain version is one step back; it is raised to the current one below.
    versions.sourcePrompt = 1;
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    expect(outcomes((await pass()).report, "review-chapter")).toEqual(["reused", "reused"]);
    // Made before #482: under the plain prompt version, naming no transcript.
    await as(EDITORIAL_PROMPT_VERSION, { "ch-2": [stored("minor")] }, false);
    expect(outcomes((await pass()).report, "review-chapter")).toEqual(["reused", "reused"]);
    await as(EDITORIAL_PROMPT_VERSION, { "ch-2": [stored("material")] }, false);
    expect(outcomes((await pass()).report, "review-chapter")).toEqual(["reused", "ran"]);
    // A raised source prompt version keeps the clean chapter and reviews the other again.
    versions.sourcePrompt = 2;
    await as(`${EDITORIAL_PROMPT_VERSION}+source.1`, { "ch-1": [stored("material")] });
    expect(outcomes((await pass()).report, "review-chapter")).toEqual(["ran", "reused"]);
  });
});

describe("a change to the source collection", () => {
  it("reviews a chapter again when it moves the transcript around a quote it cites, and not when it changes only other words", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    const fingerprints = async () => (await recordsOf("review-chapter")).map((r) => r.fingerprint).sort();
    const before = await fingerprints();
    // The last sentence is said in another scene, outside the window: the research document's text changes, the window does not.
    expect(outcomes((await pass(reworded("don’t", "won’t"))).report, "review-chapter")).toEqual(["reused", "reused"]);
    expect(await fingerprints()).toEqual(before);
    // The sentence after the quote is in its window: the chapter citing it is reviewed again, with what the critic now reads.
    const { report } = await pass(reworded("someone", "nobody"));
    expect(outcomes(report, "review-chapter")).toEqual(["ran", "reused"]);
    expect((await inputsOf("critic")).at(-1)).toContain("Then nobody is still out there.");
  });
});

describe("a person's edit in a source-driven chapter", () => {
  it("costs no review when it takes the only line citing an observation out of the chapter's review", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    const d = await doc();
    const reading = d.script!.sections.flatMap((s) => s.lines).find((l) => l.text === READING)!;
    const result = await ws.store.apply(ID, { id: "cs-mine", baseRevision: d.revision, at: AT, by: "user", summary: "My own line", ops: [{ op: "editScriptLine", lineId: reading.id, text: "I still remember that morning.", claimIds: [] }] } as never);
    expect(result.status).toBe("applied");
    const before = calls.length;
    const { report } = await pass();
    expect(outcomes(report, "review-chapter")).toEqual(["reused", "reused"]);
    expect(calls.slice(before).filter((c) => c.role === "critic.editorial")).toEqual([]);
  });
});

describe("a source-driven run without the source library", () => {
  const failedAt = (report: ReconcileReport) => report.steps.filter((x) => x.outcome === "failed").map((x) => x.kind);

  it("keeps a review made earlier, and stops before any call when a chapter has none", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    const clean = await pass(null);
    expect(clean.run.state, clean.run.reason ?? "").not.toBe("failed");
    expect(outcomes(clean.report, "review-chapter")).toEqual(["reused", "reused"]);
    // The first chapter's review is gone: one must be made, and no library can show the critic the transcript.
    for (const record of (await recordsOf("review-chapter")).filter((r) => r.unit === "ch-1")) await rm(path.join(ws.workdir, "video", ID, "autopilot", "steps", `${record.fingerprint}.json`));
    const before = calls.length;
    const { run, report } = await pass(null);
    expect(run.state).toBe("failed");
    expect(run.reason).toContain("reviews and revises its script against its source collection's transcript, but no source library is available");
    expect(failedAt(report)).toEqual(["review-chapter"]);
    expect(calls.slice(before)).toEqual([]);
  });

  it("stops before the repair a kept review's material finding needs", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    const [first] = (await recordsOf("review-chapter")).filter((r) => r.unit === "ch-1");
    await ledger().writeStep({ ...first, proposal: [{ lineId: null, title: null, rubric: "structure", severity: "material", problem: "A problem.", fix: "A fix." }] });
    const before = calls.length;
    const { run, report } = await pass(null);
    expect(run.state).toBe("failed");
    expect(run.reason).toContain("no source library is available");
    expect(outcomes(report, "review-chapter")).toEqual(["reused"]);
    expect(failedAt(report)).toEqual(["repair-chapter"]);
    expect(calls.slice(before)).toEqual([]);
  });

  it("stops at the review of a chapter whose review covers a line a repair took out, and reviews it again once the library is back", { timeout: 180_000 }, async () => {
    // A repair takes a line out of the first chapter, and the pass ends before the chapter is reviewed again.
    await ws.create("Make a short film essay about waiting for a signal");
    await answer("critic", material("L2"), 1);
    await answer("repairer", { sections: [{ section: "S1", lines: [{ line: "L1", text: null, claims: [] }] }, { section: "S2", lines: [{ line: "L3", text: null, claims: [] }] }] }, 1);
    await pass();
    const reviews = (await recordsOf("review-chapter")).filter((r) => r.unit === "ch-1").sort((a, b) => a.at.localeCompare(b.at));
    expect(reviews).toHaveLength(2);
    expect((await recordsOf("repair-chapter"))[0]!.outputs.removed?.split(",").filter(Boolean)).toHaveLength(1);
    for (const r of reviews.slice(1)) await rm(path.join(ws.workdir, "video", ID, "autopilot", "steps", `${r.fingerprint}.json`));
    // Without the library, what is left of the first review covers a line that is gone because the chapter was changed, not because a person took it out: it is not kept.
    const before = calls.length;
    const { run, report } = await pass(null);
    expect(run.state).toBe("failed");
    expect(run.reason).toContain("reviews and revises its script against its source collection's transcript, but no source library is available");
    expect(failedAt(report)).toEqual(["review-chapter"]);
    expect(calls.slice(before)).toEqual([]);
    // With the library, the same state reviews the chapter again.
    expect(outcomes((await pass()).report, "review-chapter")).toEqual(["ran", "reused"]);
    expect(calls.slice(before).filter((c) => c.role === "critic.editorial")).toHaveLength(1);
  });

  it("stops at the review a material one made under the previous prompt version needs, and keeps a clean one", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    await as(`${EDITORIAL_PROMPT_VERSION}+source.1`, { "ch-2": [stored("material")] });
    const before = calls.length;
    const { run, report } = await pass(null);
    expect(run.state).toBe("failed");
    expect(run.reason).toContain("no source library is available");
    expect(outcomes(report, "review-chapter")).toEqual(["reused", "failed"]);
    expect(failedAt(report)).toEqual(["review-chapter"]);
    expect(calls.slice(before)).toEqual([]);
  });
});
