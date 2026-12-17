import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Line authorship (#380): a line a person or an agent made theirs is never
// revised by automatic production, however much history has been collected,
// and a line automatic production wrote that a person brings back with undo or
// a label restore is still automatic production's. The pass runs against the
// real store and engine with the stand-in CLI: no network.

const cli = vi.hoisted(() => ({ path: "" }));
const rubric = vi.hoisted(() => ({ version: 1 }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

// Where FFmpeg is missing (CI, #142), ffprobe is stood in for on the generated PNG stills only, as in the other pass tests.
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
    get EDITORIAL_RUBRIC_VERSION() {
      return rubric.version;
    },
  };
});

import { Pass } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { ReconcileReport, RunRecord } from "@/lib/video/autopilot/types";
import type { Claim, Production, ScriptLine } from "@/types/production";
import { AT, BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

let ws: AutopilotWorkspace;
let service: ProductionService;

beforeEach(async () => {
  rubric.version = 1;
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const retrieve = async (urls: string[]): Promise<SourceOutcome[]> =>
  urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false }));

async function pass() {
  const l = new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
  let run: RunRecord | null = await l.readRun();
  if (!run) {
    run = l.newRun(5, AT);
    run.pipeline = "narrated";
  }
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
    search: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: [NARRATED_PAGE.url] }) }],
    retrieve,
  };
  return new Pass(deps, run, ID, "test").execute();
}

async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}

async function change(by: "user", ops: unknown[]) {
  const d = await doc();
  const result = await ws.store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: d.revision, at: AT, by, summary: "Edit", ops } as never);
  expect(result.status).toBe("applied");
}
const personChange = (ops: unknown[]) => change("user", ops);

const roles = async () => (await readFile(path.join(ws.fakeDir, "roles"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const answer = (role: string, value: unknown, nth?: number) => writeFile(path.join(ws.fakeDir, `output-${role}${nth ? `.${nth}` : ""}.json`), JSON.stringify(value));
const sceneOf = (d: Production, lineId: string) => d.storyboard!.scenes.find((x) => x.scriptLineIds.includes(lineId))!.id;
const lines = (d: Production) => d.script!.sections.flatMap((s) => s.lines);
const lineById = async (id: string): Promise<ScriptLine> => lines(await doc()).find((l) => l.id === id)!;
/** The script's line with this text. */
const lineByText = async (text: string): Promise<ScriptLine> => lines(await doc()).find((l) => l.text === text)!;

/** The uncited line of chapter 1 the stand-in director writes, which automatic production wrote with no claims. */
const UNCITED = "Most of us blame a bad night on the night itself.";
/** A critic that flags every line of the chapter it reviews, and a repairer that rewrites every line it may: whatever reaches them is changed. */
async function reviewAndRepairEverything() {
  rubric.version += 1;
  const nth = (await roles()).filter((r) => r === "critic").length + 1;
  const flag = (line: string) => ({ line, rubric: "repetition", severity: "material", problem: "The line says nothing new.", fix: "Say something new." });
  // Chapter 1 has two lines automatic production may revise however many of its lines are the person's, so both labels are always given.
  for (const chapter of [0, 1]) await answer("critic", { findings: ["L1", "L2"].map(flag) }, nth + chapter);
  await answer("repairer", { lines: ["L1", "L2"].map((line) => ({ line, text: `A line the repair wrote in place of ${line}.`, claims: [] })) });
}

describe("a line a person made theirs", () => {
  it("is never changed by a repair when its words are ones automatic production once wrote, after 100 further changes on a stopped run", { timeout: 300_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const target = await lineByText(UNCITED);
    // On a stopped run, the person rewrites the line, then decides on automatic production's words after all: the words and the claims are as automatic production wrote them, and the line is the person's.
    await pressStop();
    await personChange([{ op: "editScriptLine", lineId: target.id, text: "My own words about the night.", claimIds: [] }]);
    await personChange([{ op: "editScriptLine", lineId: target.id, text: UNCITED, claimIds: [] }]);
    await hundredChanges();
    await pressResume();

    await reviewAndRepairEverything();
    await pass();
    expect((await lineById(target.id)).text).toBe(UNCITED);
    expect(await repairedOtherThan(target.id)).toBe(true);
  });
});

/** The run's ledger, as the controller keeps it. */
const runLedger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");

/** The person presses Stop, recorded as the controller's Stop records it. */
async function pressStop() {
  await runLedger().updateRun((r) => ({ ...r!, state: "stopped", reason: null }));
}

/** The person presses Resume, or Continue after a history command: the run goes on from the production as it is now, as the controller records it. */
async function pressResume() {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  await runLedger().updateRun((r) => ({ ...r!, state: "running", reason: null, continuedAtGeneration: Math.max(r!.continuedAtGeneration, loaded.state.generation), historyHold: null }));
}

/** A pass after a history command holds the run until the person presses Continue. */
async function pressContinue() {
  expect((await pass()).run.state).toBe("paused_for_history");
  await pressResume();
}

/** Whether a repair rewrote some line other than `lineId`: proof the review and repair ran, so a line it left alone was protected. */
async function repairedOtherThan(lineId: string): Promise<boolean> {
  return lines(await doc()).some((l) => l.id !== lineId && /^A line the repair wrote in place of L\d\.$/.test(l.text));
}

/** One hundred changes by the person that touch no line: more than the 64 journal records the store guarantees to keep. */
async function hundredChanges() {
  for (let n = 1; n <= 100; n++) await personChange([{ op: "renameProduction", name: `Sleep, take ${n}` }]);
}

/** The cited line of chapter 2 the stand-in director writes. */
const CITED = "In one study, people who saw morning light soon after waking fell asleep earlier that night.";

describe("a line a person made theirs with Make this line mine", () => {
  it("is never changed, after 100 further changes on a stopped run, though its words are automatic production's", { timeout: 300_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const target = await lineByText(CITED);
    expect(target.claimIds.length).toBeGreaterThan(0);
    expect(target.author?.by).toBe("system");
    // On a stopped run, "Make this line mine": the same words, no claims (#357).
    await pressStop();
    await personChange([{ op: "editScriptLine", lineId: target.id, text: CITED, claimIds: [] }]);
    expect((await lineById(target.id)).author?.by).toBe("user");
    await hundredChanges();
    await pressResume();

    await reviewAndRepairEverything();
    await pass();
    const after = await lineById(target.id);
    expect(after.text).toBe(CITED);
    expect(after.author?.by).toBe("user");
    expect(await repairedOtherThan(target.id)).toBe(true);
  });

  it("stays the person's when only its delivery is changed later, by anyone", { timeout: 180_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const target = await lineByText(UNCITED);
    await personChange([{ op: "editScriptLine", lineId: target.id, text: "My own words about the night.", claimIds: [] }]);
    await personChange([{ op: "editScriptLine", lineId: target.id, delivery: { rate: 1.1 }, estimatedMs: 2_000 }]);
    expect((await lineById(target.id)).author?.by).toBe("user");
  });
});

describe("a line automatic production wrote that a person brought back", () => {
  it("is still automatic production's after an undo past the journal's window, so a repair may change it", { timeout: 300_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const target = await lineByText(UNCITED);
    const written = target.author;
    expect(written?.by).toBe("system");
    // Automatic production's write is now more than 100 records back; the person's edit is undone.
    await hundredChanges();
    await personChange([{ op: "editScriptLine", lineId: target.id, text: "My own words about the night.", claimIds: [] }]);
    expect((await ws.store.undo(ID, { changeSetId: "u1", at: AT })).status).toBe("applied");
    expect(await lineById(target.id)).toMatchObject({ text: UNCITED, author: written });
    await pressContinue();

    await reviewAndRepairEverything();
    await pass();
    expect((await lineById(target.id)).text).toMatch(/^A line the repair wrote in place of L\d\.$/);
  });

  it("is still automatic production's after a label restore past the journal's window, so a repair may change it", { timeout: 300_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const target = await lineByText(UNCITED);
    const written = target.author;
    const labelled = await ws.store.label(ID, "as-written");
    expect(labelled.status).toBe("applied");
    await personChange([{ op: "editScriptLine", lineId: target.id, text: "My own words about the night.", claimIds: [] }]);
    await hundredChanges();
    expect((await ws.store.restoreLabel(ID, "as-written", { changeSetId: "r1", at: AT })).status).toBe("applied");
    expect(await lineById(target.id)).toMatchObject({ text: UNCITED, author: written });
    await pressContinue();

    await reviewAndRepairEverything();
    await pass();
    expect((await lineById(target.id)).text).toMatch(/^A line the repair wrote in place of L\d\.$/);
  });
});

describe("a line of an agent's", () => {
  it("is never changed by a repair, even with words automatic production once wrote", { timeout: 180_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const target = await lineByText(UNCITED);
    // An agent rewrites the line in its run and then puts automatic production's words back.
    const begun = await ws.store.beginRun(ID, { runId: "agent-run-1" });
    expect(begun.status).toBe("applied");
    for (const text of ["An agent's words about the night.", UNCITED]) {
      const d = await doc();
      const result = await ws.store.apply(ID, { id: `cs-${text.length}`, baseRevision: d.revision, at: AT, by: "agent", runId: "agent-run-1", summary: "Edit", scope: { sceneIds: [sceneOf(d, target.id)] }, ops: [{ op: "editScriptLine", lineId: target.id, text, claimIds: [] }] } as never);
      expect(result.status).toBe("applied");
    }
    expect((await ws.store.endRun(ID, { runId: "agent-run-1", decision: "keep", changeSetId: "end-1", at: AT })).status).toBe("applied");
    expect((await lineById(target.id)).author?.by).toBe("agent");

    await reviewAndRepairEverything();
    await pass();
    expect((await lineById(target.id)).text).toBe(UNCITED);
    expect(await repairedOtherThan(target.id)).toBe(true);
  });
});

describe("a stamped production whose ledger lost its script", () => {
  it("still repairs the lines automatic production wrote, because the stamp says who wrote them, and never the person's", { timeout: 180_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const target = await lineByText(UNCITED);
    await personChange([{ op: "editScriptLine", lineId: target.id, text: "My own words about the night.", claimIds: [] }]);
    await personChange([{ op: "editScriptLine", lineId: target.id, text: UNCITED, claimIds: [] }]);
    const automatic = lines(await doc()).filter((l) => l.author?.by === "system").map((l) => l.id);
    expect(automatic.length).toBeGreaterThan(0);
    // The ledger loses every record of who wrote a line.
    const ledger = new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
    for (const record of await ledger.listSteps()) {
      if (["script", "revise-line", "repair-chapter", "review-chapter", "line-seen"].includes(record.kind)) await rm(path.join(ledger.dir, "steps", `${record.fingerprint}.json`));
    }

    await reviewAndRepairEverything();
    const { report } = await pass();
    const after = lines(await doc());
    expect(after.find((l) => l.id === target.id)!.text).toBe(UNCITED);
    expect(after.some((l) => automatic.includes(l.id) && /^A line the repair wrote in place of L\d\.$/.test(l.text))).toBe(true);
    expect(report.findings.filter((f) => f.message.includes("lost the record of who wrote this line"))).toEqual([]);
  });
});


/** A person's correction of the cited claim: its content changes, and its verdict is the verifier's to make again. */
async function correctTheCitedClaim(text: string) {
  const claim = (await doc()).research!.claims.find((c) => c.text.startsWith("People who saw"))!;
  const sent: Claim = { ...claim, text };
  delete sent.verification;
  await personChange([{ op: "upsertClaim", claim: sent }]);
}
const steps = (report: ReconcileReport, kind: string) => report.steps.filter((s) => s.kind === kind);
const noticed = (report: ReconcileReport) => report.findings.filter((f) => f.code === "claim_changed_under_edited_line");

describe("a cited line a person made theirs with automatic production's words and claims", () => {
  it("is never revised when a claim it cites changes, though its words and claims match what automatic production wrote, and the change is reported", { timeout: 180_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const target = await lineByText(CITED);
    const claimIds = target.claimIds;
    expect(claimIds.length).toBeGreaterThan(0);
    // The person rewrites the line keeping its claims, then puts automatic production's words back: words and claims are as it wrote them, and the line is the person's.
    await personChange([{ op: "editScriptLine", lineId: target.id, text: "My own words about the morning light study." }]);
    await personChange([{ op: "editScriptLine", lineId: target.id, text: CITED }]);
    expect(await lineById(target.id)).toMatchObject({ text: CITED, claimIds, author: { by: "user" } });
    await pass();

    await correctTheCitedClaim("In one study of 40 adults, people who saw morning light soon after waking fell asleep earlier that night.");
    const { report } = await pass();
    expect(await lineById(target.id)).toMatchObject({ text: CITED, claimIds, author: { by: "user" } });
    expect(steps(report, "revise-line").map((s) => [s.unit, s.outcome])).toEqual([[target.id, "skipped"]]);
    expect(noticed(report)).toEqual([expect.objectContaining({ severity: "material", lineIds: [target.id] })]);
    expect(noticed(report)[0].message).toContain("a line you wrote or edited");
  });
});

describe("a cited line automatic production wrote, after its ledger lost the record of writing it", () => {
  it("is reported, not revised, when a claim it cites changes, and the finding says it is automatic production's line, not the person's", { timeout: 180_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const target = await lineByText(CITED);
    expect(target.author?.by).toBe("system");
    const ledger = runLedger();
    for (const record of await ledger.listSteps()) {
      if (["script", "revise-line", "repair-chapter", "review-chapter", "line-seen"].includes(record.kind)) await rm(path.join(ledger.dir, "steps", `${record.fingerprint}.json`));
    }
    await pass();

    await correctTheCitedClaim("In one study of 40 adults, people who saw morning light soon after waking fell asleep earlier that night.");
    const { report } = await pass();
    expect((await lineById(target.id)).text).toBe(CITED);
    expect(steps(report, "revise-line").find((s) => s.unit === target.id)).toMatchObject({ outcome: "skipped", why: "the record of writing this line was lost; it is not rewritten" });
    const [finding] = noticed(report);
    expect(finding.lineIds).toEqual([target.id]);
    expect(finding.message).toContain("a line automatic production wrote, whose record of writing it was lost,");
    expect(finding.message).not.toContain("you wrote");
  });
});
