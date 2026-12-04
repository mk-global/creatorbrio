import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// Editorial review (#346, under #274): the critic reviews each chapter in a
// fresh call, material findings are repaired by line proposals for at most two
// rounds, what is still open holds readiness, a chapter that did not change
// keeps its review, a new rubric reviews every chapter again, and a person's
// line is never rewritten. The model is the stand-in CLI: no network.
const cli = vi.hoisted(() => ({ path: "" }));
const rubric = vi.hoisted(() => ({ version: 1 }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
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
import { chapterViews, parseFindings, parseRepair } from "@/lib/video/autopilot/editorial";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { ReconcileReport, RunRecord } from "@/lib/video/autopilot/types";
import type { Production } from "@/types/production";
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

async function personChange(ops: unknown[]) {
  const d = await doc();
  const result = await ws.store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: d.revision, at: AT, by: "user", summary: "Edit", ops } as never);
  expect(result.status).toBe("applied");
}

const roles = async () => (await readFile(path.join(ws.fakeDir, "roles"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const answer = (role: string, value: unknown, nth?: number) => writeFile(path.join(ws.fakeDir, `output-${role}${nth ? `.${nth}` : ""}.json`), JSON.stringify(value));
const steps = (report: ReconcileReport, kind: string) => report.steps.filter((s) => s.kind === kind);
const chapterLines = (d: Production, chapter: number) => chapterViews(d)[chapter].lines;

const material = (line: string | null, problem = "The line restates the hook instead of moving the story on.") => ({
  findings: [{ line, rubric: "repetition", severity: "material", problem, fix: "Say what changes in the evening instead." }],
});
const repaired = (text: string) => ({ lines: [{ line: "L2", text, claims: [] }] });

describe("editorial review in a narrated run", () => {
  it("repairs a material finding in one round and reviews the chapter again", { timeout: 60_000 }, async () => {
    await ws.create();
    // Call 1 reviews chapter 1 and finds a problem; call 2 reviews the repaired chapter; call 3 reviews chapter 2.
    await answer("critic", material("L2"), 1);
    await answer("repairer", repaired("Most of us blame a bad night on the night, not on the evening that came before it."));
    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    expect((await roles()).slice(-4)).toEqual(["critic", "repairer", "critic", "critic"]);
    const d = await doc();
    expect(chapterLines(d, 0)[1].text).toBe("Most of us blame a bad night on the night, not on the evening that came before it.");
    expect(steps(report, "repair-chapter")).toEqual([expect.objectContaining({ unit: "ch-1", outcome: "ran" })]);
    expect(report.findings.filter((f) => f.code.startsWith("editorial_"))).toEqual([]);
    expect(d.stage).toBe("review");

    // The repaired chapter's review and the other chapter's are kept: nothing is called again.
    const calls = await ws.modelCalls();
    const second = await pass();
    expect(await ws.modelCalls()).toBe(calls);
    expect(steps(second.report, "review-chapter").map((s) => s.outcome)).toEqual(["reused", "reused"]);
  });

  it("blocks with its findings after two repair rounds and never starts a third", { timeout: 60_000 }, async () => {
    await ws.create();
    for (const nth of [1, 2, 3]) await answer("critic", material("L2"), nth);
    await answer("repairer", repaired("Most of us blame a bad night on the night itself, and on nothing before it."), 1);
    await answer("repairer", repaired("Most of us blame the night for a bad night, and nothing that came before."), 2);
    const { report } = await pass();
    expect((await roles()).slice(-6)).toEqual(["critic", "repairer", "critic", "repairer", "critic", "critic"]);
    const open = report.findings.filter((f) => f.code === "editorial_open");
    expect(open).toEqual([expect.objectContaining({ severity: "material", sceneId: expect.any(String) })]);
    expect(open[0].message).toContain("still open after 2 repair rounds");
    expect(open[0].message).toContain("suggested: Say what changes in the evening instead.");
    // Readiness is held: the production does not advance to review.
    expect((await doc()).stage).not.toBe("review");

    // The next pass reuses the last review and spends nothing: the rounds are spent until the chapter changes.
    const calls = await ws.modelCalls();
    const again = await pass();
    expect(await ws.modelCalls()).toBe(calls);
    expect(again.report.findings.filter((f) => f.code === "editorial_open")).toHaveLength(1);
    expect(steps(again.report, "repair-chapter")).toEqual([]);
  });

  it("re-reviews only the chapter that changed, even when the change is its boundary line", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const before = (await roles()).length;
    // The last line of chapter 1 is the line before chapter 2: chapter 2 reads it but does not depend on it.
    const last = chapterLines(await doc(), 0).at(-1)!;
    await personChange([{ op: "editScriptLine", lineId: last.id, text: "But the hours before bed set the stage, and light sets it most." }]);
    const { report } = await pass();
    expect((await roles()).slice(before)).toEqual(["critic"]);
    expect(steps(report, "review-chapter").map((s) => [s.unit, s.outcome])).toEqual([
      ["ch-1", "ran"],
      ["ch-2", "reused"],
    ]);
  });

  it("reviews every chapter again when the rubric changes, and nothing else", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const before = (await roles()).length;
    rubric.version = 2;
    const { report } = await pass();
    expect((await roles()).slice(before)).toEqual(["critic", "critic"]);
    expect(steps(report, "review-chapter").map((s) => s.why)).toEqual(["its rubric changed", "its rubric changed"]);
  });

  it("never rewrites a person's line: the finding names it and does not hold readiness", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const mine = chapterLines(await doc(), 0)[1];
    await personChange([{ op: "editScriptLine", lineId: mine.id, text: "Most of us blame the night." }]);
    await answer("critic", material("L2", "The line is too short to carry the turn."));
    const before = (await roles()).length;
    const { report } = await pass();
    expect((await roles()).slice(before)).toEqual(["critic"]);
    expect(chapterLines(await doc(), 0)[1].text).toBe("Most of us blame the night.");
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "editorial_on_your_line", severity: "material" }));
    expect(report.findings.find((f) => f.code === "editorial_on_your_line")!.message).toContain("a line you edited, never rewritten");
    expect(report.findings.filter((f) => f.code === "editorial_open")).toEqual([]);
  });

  it("repairs only the generated lines of a chapter-wide finding, never the person's", { timeout: 60_000 }, async () => {
    await ws.create();
    await pass();
    const [, mine] = chapterLines(await doc(), 0);
    await personChange([{ op: "editScriptLine", lineId: mine.id, text: "Most of us blame the night." }]);
    await answer("critic", material(null, "The chapter never says why the evening matters."), 1 + (await roles()).filter((r) => r === "critic").length);
    await answer("repairer", { lines: [{ line: "L2", text: "Trying to change a line that is not mine to change.", claims: [] }] });
    const { report, run } = await pass();
    // A repair that names the person's line is refused whole.
    expect(run.state).toBe("failed");
    expect(steps(report, "repair-chapter")).toEqual([expect.objectContaining({ outcome: "failed", why: "the repair changes a line it may not change, or one line twice" })]);
    expect(chapterLines(await doc(), 0)[1].text).toBe("Most of us blame the night.");
  });
});

describe("the critic's and the repairer's answers", () => {
  it("are checked strictly", async () => {
    await ws.create();
    await pass();
    const view = chapterViews(await doc())[1];
    expect(parseFindings(material("L3"), view)).toMatchObject({ ok: true, findings: [{ lineId: view.lines[2].id, rubric: "repetition" }] });
    expect(parseFindings(material("L4"), view)).toMatchObject({ ok: false });
    expect(parseFindings({ findings: [{ line: null, rubric: "vibes", severity: "material", problem: "x", fix: "y" }] }, view)).toMatchObject({ ok: false });
    expect(parseFindings({ findings: [{ line: null, rubric: "clarity", severity: "material", problem: "a‮b", fix: "y" }] }, view)).toMatchObject({ ok: false });

    const changeable = new Set([view.lines[1].id]);
    const claims = [{ ref: "C1", id: "claim-1", text: "A claim.", basis: "assessed" as const }];
    expect(parseRepair({ lines: [{ line: "L2", text: "New words.", claims: ["C1"] }] }, view, changeable, claims)).toEqual({ ok: true, lines: [{ lineId: view.lines[1].id, text: "New words.", claimIds: ["claim-1"] }] });
    expect(parseRepair({ lines: [{ line: "L1", text: "New words.", claims: [] }] }, view, changeable, claims)).toMatchObject({ ok: false });
    expect(parseRepair({ lines: [{ line: "L2", text: "New words.", claims: ["C9"] }] }, view, changeable, claims)).toMatchObject({ ok: false });
    expect(parseRepair({ lines: [{ line: "L2", text: "One.", claims: [] }, { line: "L2", text: "Two.", claims: [] }] }, view, changeable, claims)).toMatchObject({ ok: false });
  });
});
