import { STORY_EDITOR_SYSTEM_PROMPT } from "@/lib/video/autopilot/story-review";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// The interpretation item (#409): in a run made from a source collection, the
// critic also judges whether a narrator line's reading of the footage follows
// from the observations it cites, shown with their quotes. Its findings are
// always material and get the chapter's two repair rounds. A generated run's
// review is unchanged (autopilot-editorial-repair.test.ts pins it). The library
// is the synthetic fixture; the model is the stand-in CLI.
const cli = vi.hoisted(() => ({ path: "" }));
const versions = vi.hoisted(() => ({ interpretation: 1, verify: 0 }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

// Where FFmpeg is missing, ffprobe is stood in for on the generated PNG stills only.
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

vi.mock("@/lib/video/autopilot/verification", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/autopilot/verification")>();
  return {
    ...actual,
    get VERIFY_PROMPT_VERSION() {
      return actual.VERIFY_PROMPT_VERSION + versions.verify;
    },
  };
});

vi.mock("@/lib/video/autopilot/editorial", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/autopilot/editorial")>();
  return {
    ...actual,
    get INTERPRETATION_RUBRIC_VERSION() {
      return versions.interpretation;
    },
  };
});

import { Pass } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { chapterViews, CRITIC_SYSTEM_PROMPT, criticInput, parseFindings, RUBRIC_ITEMS, SOURCE_CRITIC_SCHEMA, SOURCE_CRITIC_SYSTEM_PROMPT, SOURCE_RUBRIC_ITEMS, takenOn } from "@/lib/video/autopilot/editorial";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import type { ReconcileReport, RunRecord } from "@/lib/video/autopilot/types";
import type { Production } from "@/types/production";
import { claimBasis } from "@/lib/video/production/claims";
import { AT, BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, SCRIPT as GENERATED_SCRIPT, asSourceScript, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { FIXTURE_COLLECTIONS, fixtureSnapshot } from "./helpers/source-library-fixture";

const DAWN = "The signal came back at dawn.";
const READING = "The dawn signal means they were never really alone.";
const OBSERVATION = "Someone says the signal came back at dawn.";

/** A script whose first chapter's second line reads the footage, citing the observation C1. */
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
let critic: Array<{ systemPrompt: string; schema: unknown }>;

beforeEach(async () => {
  versions.interpretation = 1;
  versions.verify = 0;
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  critic = [];
  await answer("researcher", { claims: [{ text: OBSERVATION, sensitive: false, evidence: [{ document: "D1", quote: DAWN }] }] });
  await answer("director", asSourceScript(SCRIPT));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const answer = (role: string, value: unknown, nth?: number) => writeFile(path.join(ws.fakeDir, `output-${role}${nth ? `.${nth}` : ""}.json`), JSON.stringify(value));
const roles = async () => (await readFile(path.join(ws.fakeDir, "roles"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const inputsOf = async (role: string) => {
  const names = (await readdir(ws.fakeDir)).filter((n) => new RegExp(`^stdin-${role}-\\d+$`).test(n)).sort((a, b) => Number(a.split("-")[2]) - Number(b.split("-")[2]));
  return Promise.all(names.map((n) => readFile(path.join(ws.fakeDir, n), "utf8")));
};
const reviews = (report: ReconcileReport) => report.steps.filter((s) => s.kind === "review-chapter").map((s) => s.outcome);
const interpretation = (line: string, severity = "minor") => ({ findings: [{ line, rubric: "interpretation", severity, problem: "The observation says the signal came back, not that anyone was never alone.", fix: "Say only what the returning signal shows." }] });

/** The stand-in CLI behind a runtime that notes what each critic call is given. */
function recordingRuntime(): ModelRuntime {
  const real = new ModelRuntime(DEFAULT_ROUTES);
  return Object.assign(Object.create(null), {
    route: real.route.bind(real),
    call: (call: ModelCall) => {
      if (call.role === "critic.editorial") critic.push({ systemPrompt: call.systemPrompt, schema: call.schema });
      return real.call(call);
    },
  }) as ModelRuntime;
}

async function pass(fromCollection = true, watches = false, correctsOnly = false) {
  const l = new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
  let run: RunRecord | null = await l.readRun();
  if (!run) {
    run = l.newRun(5, AT);
    run.pipeline = "narrated";
    if (fromCollection) run.source = { collectionId: FIXTURE_COLLECTIONS.shorts, ...(correctsOnly ? { correctsOnly: true as const } : {}) };
    if (watches) run.watches = true;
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
    library: createSourceLibrary(fixtureSnapshot()),
  };
  return new Pass(deps, run, ID, "test").execute();
}

async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}
const lineTexts = async () => (await doc()).script!.sections.flatMap((s) => s.lines.map((l) => l.text));

describe("the critic of a run made from a source collection", () => {
  it("is given the interpretation item and each cited observation's quotes in the transcript the verifier read them in (#482)", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    const { run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(critic.length).toBe(3);
    // The whole story is read first (#515), then each chapter.
    expect(critic.shift()!.systemPrompt).toBe(STORY_EDITOR_SYSTEM_PROMPT);
    for (const c of critic) {
      expect(c.systemPrompt).toBe(SOURCE_CRITIC_SYSTEM_PROMPT);
      expect(c.schema).toEqual(SOURCE_CRITIC_SCHEMA);
    }
    expect(SOURCE_CRITIC_SYSTEM_PROMPT).toContain("- interpretation: a line that interprets the footage");
    expect(SOURCE_CRITIC_SYSTEM_PROMPT).toContain("An interpretation finding is always material.");
    const [first] = await inputsOf("critic");
    // The passage exactly as the observation's verifier read it: the quote, the scene's summary and the sentences around it, in the verifier's layout.
    const [verified] = await inputsOf("verifier");
    const passage = verified.slice(verified.indexOf(`Cited passage: "${DAWN}"`), verified.indexOf("</untrusted-page-content>", verified.indexOf("Cited passage:")));
    expect(passage).toContain("Scene summary: At dawn Mara tells Theo the signal has returned");
    expect(passage).toContain("Then someone is still out there.");
    expect(first).toContain(`Claims the lines cite (1), each under its label:\n\nLabel: C1\n<untrusted-page-content>\n${OBSERVATION}\n</untrusted-page-content>\nQuotes from the source (1), each with the transcript around it:\n\nQuote 1: in the transcript as it is now\n<untrusted-page-content>\n${passage}</untrusted-page-content>`);
  });

  it("holds an interpretation the critic calls minor as material, and the chapter repair fixes it", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await answer("critic", interpretation("L2"), 1);
    await answer("repairer", { lines: [{ line: "L2", text: "The signal came back at dawn, and the waiting changed.", claims: ["C1"] }] }, 1);
    const { report } = await pass();
    expect((await roles()).filter((r) => r === "critic" || r === "repairer").slice(0, 3)).toEqual(["critic", "repairer", "critic"]);
    expect(report.steps.filter((s) => s.kind === "repair-chapter").map((s) => s.outcome)).toEqual(["ran"]);
    expect(await lineTexts()).toContain("The signal came back at dawn, and the waiting changed.");
    expect(await lineTexts()).not.toContain(READING);
    expect(report.findings.filter((f) => f.code === "editorial_open")).toEqual([]);
  });

  it("holds readiness with an interpretation still open after two repair rounds", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    for (const nth of [1, 2, 3]) await answer("critic", interpretation("L2"), nth);
    await answer("repairer", { lines: [{ line: "L2", text: "The dawn signal means they were not alone after all.", claims: ["C1"] }] }, 1);
    await answer("repairer", { lines: [{ line: "L2", text: "The dawn signal shows they had never been alone.", claims: ["C1"] }] }, 2);
    const { report } = await pass();
    const open = report.findings.filter((f) => f.code === "editorial_open");
    expect(open).toEqual([expect.objectContaining({ severity: "material" })]);
    expect(open[0].message).toContain("still open after 2 repair rounds");
    expect((await doc()).stage).not.toBe("review");
  });

  it("takes out a line two repairs did not settle in a run that finishes its video by itself, says so, and reviews nothing again (#584)", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    for (const nth of [1, 2, 3]) await answer("critic", interpretation("L2"), nth);
    await answer("repairer", { lines: [{ line: "L2", text: "The dawn signal means they were not alone after all.", claims: ["C1"] }] }, 1);
    await answer("repairer", { lines: [{ line: "L2", text: "The dawn signal shows they had never been alone.", claims: ["C1"] }] }, 2);
    const { run, report } = await pass(true, true);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(report.findings.filter((f) => f.code === "editorial_open")).toEqual([]);
    const said = [expect.objectContaining({ severity: "info", message: expect.stringMatching(/^The signal, interpretation: .*"The dawn signal shows they had never been alone\.", taken out of the script because it was still open after the last correction\)$/) })];
    const cuts = (r: ReconcileReport) => r.findings.filter((f) => f.message.includes("taken out of the script"));
    expect(cuts(report)).toEqual(said);
    const left = await lineTexts();
    expect(left.join("\n")).not.toContain("alone.");
    expect(left).toContain("That is where the waiting turns, and where the long silence in the room finally starts to mean something to both of them.");
    const [asked, before] = [await roles(), await doc()];
    // The first chapter is reviewed three times and not after the cut; the second once.
    expect([asked.filter((r) => r === "repairer").length, asked.filter((r) => r === "critic").length]).toEqual([2, 4]);
    const again = await pass(true, true);
    expect(await roles()).toEqual(asked);
    expect([await doc(), cuts(again.report)]).toEqual([before, said]);
  });

  describe("a line taken out (#584)", () => {
    const LAST = "The dawn signal shows they had never been alone.";
    const FIRST = "The dawn signal means they were not alone after all.";
    const taken = (r: ReconcileReport) => r.findings.filter((f) => f.message.includes("taken out of the script"));
    async function takenOut() {
      await ws.create("Make a short film essay about waiting for a signal");
      for (const nth of [1, 2, 3]) await answer("critic", interpretation("L2"), nth);
      await answer("repairer", { lines: [{ line: "L2", text: FIRST, claims: ["C1"] }] }, 1);
      await answer("repairer", { lines: [{ line: "L2", text: LAST, claims: ["C1"] }] }, 2);
      await pass(true, true);
      expect(await lineTexts()).not.toContain(LAST);
    }
    /** Undoes until the line says this again, and goes on with the run. */
    async function backTo(text: string) {
      for (let n = 1; n <= 20 && !(await lineTexts()).includes(text); n++) expect((await ws.store.undo(ID, { changeSetId: `u${n}`, at: AT })).status).toBe("applied");
      expect(await lineTexts()).toContain(text);
    }
    /** A look at the draft rewrites a line, as automatic production. */
    async function lookWrites(lineId: string, text: string) {
      const scene = (await doc()).storyboard!.scenes.find((x) => x.scriptLineIds.includes(lineId))!;
      const [runId, { state }] = [service.newRunId(), (await ws.store.load(ID)) as Extract<Awaited<ReturnType<typeof ws.store.load>>, { status: "ok" }>];
      const begun = await service.beginRun(ID, runId, null, state.generation);
      const opened = await service.apply(ID, { runId, changeSetId: `look-scenes-${runId}`, baseRevision: (begun as { production: Production }).production.revision, summary: "Look", ops: [{ op: "editScene", sceneId: scene.id, patch: { title: scene.title } }], scope: { sceneIds: [scene.id] } } as never);
      expect(await service.apply(ID, { runId, changeSetId: `look-${runId}`, baseRevision: (opened as { production: Production }).production.revision, summary: "Look", ops: [{ op: "editScriptLine", lineId, text }] } as never)).toMatchObject({ status: "applied" });
      await service.keepRun(ID, runId, false);
    }
    async function goOn() {
      const l = new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
      const { state } = (await ws.store.load(ID)) as Extract<Awaited<ReturnType<typeof ws.store.load>>, { status: "ok" }>;
      await l.updateRun((r) => ({ ...r!, state: "running", reason: null, continuedAtGeneration: state.generation, historyHold: null }) as RunRecord);
    }

    it("stays when the person brings it back", { timeout: 120_000 }, async () => {
      await takenOut();
      await backTo(LAST);
      await goOn();
      const { report } = await pass(true, true);
      expect(await lineTexts()).toContain(LAST);
      expect(report.findings.filter((f) => f.code === "editorial_open")).toHaveLength(1);
      expect(taken(report)).toEqual([]);
    });

    it("stays when the person also changed another line of its chapter", { timeout: 120_000 }, async () => {
      await takenOut();
      await backTo(LAST);
      const at = await doc();
      const line = at.script!.sections[0].lines[0];
      expect((await ws.store.apply(ID, { id: "mine", baseRevision: at.revision, by: "user", at: AT, summary: "Mine", ops: [{ op: "editScriptLine", lineId: line.id, text: "What does it mean when a signal returns to someone waiting?" }] } as never)).status).toBe("applied");
      await goOn();
      const { report } = await pass(true, true);
      expect(await lineTexts()).toContain(LAST);
      expect(taken(report)).toEqual([]);
    });

    it("stays when it was brought back as it was worded before its last correction", { timeout: 120_000 }, async () => {
      await takenOut();
      await backTo(FIRST);
      await goOn();
      const { report } = await pass(true, true);
      expect(await lineTexts()).toContain(FIRST);
      expect(taken(report)).toEqual([]);
    });

    it("is corrected first when nobody corrected it as it is worded now, and says again what a review passed when that does not settle it", { timeout: 120_000 }, async () => {
      await ws.create("Make a short film essay about waiting for a signal");
      for (const nth of [1, 2]) await answer("critic", interpretation("L2"), nth);
      for (const nth of [3, 4]) await answer("critic", { findings: [] }, nth);
      await answer("repairer", { lines: [{ line: "L2", text: FIRST, claims: ["C1"] }] }, 1);
      await answer("repairer", { lines: [{ line: "L2", text: "The signal came back at dawn.", claims: ["C1"] }] }, 2);
      await pass(true, true);
      // Both rounds are spent. A look at the draft rewrites another line, as automatic production.
      const line = (await doc()).script!.sections[1].lines[1];
      const [all, passed] = [await lineTexts(), line.text];
      const written = "Somebody was out there all along, and both of them knew it before the night was over and the room went quiet again.";
      await lookWrites(line.id, written);
      const before = await roles();
      const nth = before.filter((r) => r === "critic").length;
      for (const n of [1, 2]) await answer("critic", interpretation("L3"), nth + n);
      const corrected = "The room is quiet again, and both of them heard the signal come back before the night was over.";
      await answer("repairer", { lines: [{ line: "L3", text: corrected, claims: ["C1"] }] }, 3);
      const { run, report } = await pass(true, true);
      expect((await roles()).slice(before.length)).toEqual(["critic", "repairer", "critic"]);
      expect(run.state, run.reason ?? "").toBe("idle");
      const left = await lineTexts();
      // Its neighbours may lean on it, so it is not taken out: it reads as it did when the review passed it, with its claims.
      expect(left).toEqual(all);
      expect((await doc()).script!.sections[1].lines[1]).toMatchObject({ id: line.id, text: passed, claimIds: line.claimIds });
      expect(taken(report)).toEqual([]);
      const back = (r: ReconcileReport) => r.findings.filter((f) => f.message.includes("put back as it was before"));
      expect(back(report)).toEqual([expect.objectContaining({ severity: "info", lineIds: [line.id], message: expect.stringContaining("The room is quiet again") })]);
      const [asked, made] = [await roles(), await doc()];
      expect(back((await pass(true, true)).report)).toHaveLength(1);
      expect([await roles(), await doc()]).toEqual([asked, made]);

      // The person who wants the other words back keeps them.
      await backTo(corrected);
      await goOn();
      const kept = await pass(true, true);
      expect(await lineTexts()).toContain(corrected);
      expect([back(kept.report), taken(kept.report)]).toEqual([[], []]);
      expect(kept.report.findings.filter((f) => f.code === "editorial_open")).toHaveLength(1);

      // So they do when they go back further, to what the look wrote, which was corrected before it was put back.
      await backTo(written);
      await goOn();
      const further = await pass(true, true);
      expect(await lineTexts()).toContain(written);
      expect([back(further.report), taken(further.report)]).toEqual([[], []]);
    });

    it.each([["the first", 0], ["the second", 1]])("is not changed again when the person undoes a correction that settled it, back to %s wording (#594)", { timeout: 120_000 }, async (_, to) => {
      await ws.create("Make a short film essay about waiting for a signal");
      for (const nth of [1, 2]) await answer("critic", interpretation("L2"), nth);
      for (const nth of [3, 4]) await answer("critic", { findings: [] }, nth);
      const settled = "The signal came back at dawn.";
      await answer("repairer", { lines: [{ line: "L2", text: FIRST, claims: ["C1"] }] }, 1);
      await answer("repairer", { lines: [{ line: "L2", text: settled, claims: ["C1"] }] }, 2);
      await pass(true, true);
      expect(await lineTexts()).toContain(settled);
      const wanted = [READING, FIRST][to];
      await backTo(wanted);
      await goOn();
      const asked = await roles();
      const { run, report } = await pass(true, true);
      expect(run.state, run.reason ?? "").toBe("idle");
      expect(await lineTexts()).toContain(wanted);
      expect(await lineTexts()).not.toContain(settled);
      expect([taken(report), (await roles()).slice(asked.length).filter((r) => r === "repairer")]).toEqual([[], []]);
    });

    it("is not changed again when one correction settled it, nor when its neighbour is corrected after (#594)", { timeout: 120_000 }, async () => {
      await ws.create("Make a short film essay about waiting for a signal");
      await answer("critic", interpretation("L2", "material"), 1);
      for (const nth of [2, 3]) await answer("critic", { findings: [] }, nth);
      await answer("corrector", { corrections: [{ line: "L2", text: FIRST, claims: ["C1"] }] }, 1);
      await pass(true, true, true);
      expect(await lineTexts()).toContain(FIRST);
      await backTo(READING);
      await goOn();
      const asked = await roles();
      await pass(true, true, true);
      expect(await lineTexts()).toContain(READING);
      expect((await roles()).slice(asked.length)).not.toContain("corrector");

      // A look at the draft rewrites the line after it, and the review of the chapter names both.
      const line = (await doc()).script!.sections[1].lines[1];
      await lookWrites(line.id, "Somebody was out there all along, and both of them knew it.");
      const critics = (await roles()).filter((r) => r === "critic").length;
      await answer("critic", { findings: [...interpretation("L2", "material").findings, ...interpretation("L3", "material").findings] }, critics + 1);
      await answer("critic", interpretation("L2", "material"), critics + 2);
      // The correction answers for both, though only one is its to change.
      const corrected = "The room is quiet, and both of them heard the signal.";
      await answer("corrector", { corrections: [{ line: "L2", text: FIRST, claims: ["C1"] }, { line: "L3", text: corrected, claims: ["C1"] }] }, 2);
      const { report } = await pass(true, true, true);
      expect(await lineTexts()).toEqual(expect.arrayContaining([READING, corrected]));
      expect(await lineTexts()).not.toContain(FIRST);
      expect(taken(report)).toEqual([]);
    });

    it.each(["a look at the draft", "the script, stored again"])("is corrected again when %s wrote it again in the same words (#594)", { timeout: 120_000 }, async (writer) => {
      await ws.create("Make a short film essay about waiting for a signal");
      await answer("critic", interpretation("L2", "material"), 1);
      await answer("critic", { findings: [] });
      const settled = "The signal came back at dawn.";
      await answer("corrector", { corrections: [{ line: "L2", text: FIRST, claims: ["C1"] }] }, 1);
      await answer("corrector", { corrections: [{ line: "L2", text: settled, claims: ["C1"] }] }, 2);
      await pass(true, true, true);
      expect(await lineTexts()).toContain(FIRST);
      if (writer === "a look at the draft") await lookWrites((await doc()).script!.sections.flatMap((s) => s.lines).find((l) => l.text === FIRST)!.id, READING);
      else {
        for (let n = 1; n <= 20 && (await doc()).script; n++) expect((await ws.store.undo(ID, { changeSetId: `u${n}`, at: AT })).status).toBe("applied");
        await goOn();
      }
      const { run } = await pass(true, true, true);
      expect(run.state, run.reason ?? "").toBe("idle");
      const said = await lineTexts();
      expect(said).not.toContain(READING);
      expect(said.some((t) => t === FIRST || t === settled)).toBe(true);
    });

    it("is not changed again when the person goes back past a later revision of it (#594)", { timeout: 120_000 }, async () => {
      await ws.create("Make a short film essay about waiting for a signal");
      await answer("critic", interpretation("L2", "material"), 1);
      await answer("critic", { findings: [] });
      await answer("corrector", { corrections: [{ line: "L2", text: FIRST, claims: ["C1"] }] });
      await pass(true, true, true);
      expect(await lineTexts()).toContain(FIRST);
      // A claim it cites is corrected, so the line is revised.
      const at = await doc();
      const { verification: _verdict, ...claim } = at.research!.claims.find((c) => c.text === OBSERVATION)!;
      void _verdict;
      expect((await ws.store.apply(ID, { id: "mine", baseRevision: at.revision, by: "user", at: AT, summary: "Mine", ops: [{ op: "upsertClaim", claim: { ...claim, text: "The signal came back at dawn, as somebody says." } }] } as never)).status).toBe("applied");
      const revised = "At dawn somebody says that the signal came back.";
      await answer("reviser", { text: revised, claims: ["C1"] });
      await pass(true, true, true);
      expect(await lineTexts()).toContain(revised);
      await backTo(READING);
      await goOn();
      const asked = await roles();
      const { run } = await pass(true, true, true);
      expect(run.state, run.reason ?? "").toBe("idle");
      expect(await lineTexts()).toContain(READING);
      expect((await roles()).slice(asked.length)).not.toContain("corrector");
    });

    it("is known whatever the clock said when it was corrected (#594)", { timeout: 120_000 }, async () => {
      await ws.create("Make a short film essay about waiting for a signal");
      for (const nth of [1, 2]) await answer("critic", interpretation("L2"), nth);
      for (const nth of [3, 4]) await answer("critic", { findings: [] }, nth);
      const settled = "The signal came back at dawn.";
      await answer("repairer", { lines: [{ line: "L2", text: FIRST, claims: ["C1"] }] }, 1);
      await answer("repairer", { lines: [{ line: "L2", text: settled, claims: ["C1"] }] }, 2);
      await pass(true, true);
      const l = new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
      const repairs = (await l.listSteps()).filter((r) => r.kind === "repair-chapter");
      expect(repairs.map((r) => r.outputs.round).sort()).toEqual(["1", "2"]);
      for (const r of repairs) await l.writeStep({ ...r, at: `2020-01-0${3 - Number(r.outputs.round)}T00:00:00.000Z` });
      await backTo(FIRST);
      await goOn();
      const asked = await roles();
      await pass(true, true);
      expect(await lineTexts()).toContain(FIRST);
      expect((await roles()).slice(asked.length)).not.toContain("repairer");
    });

    it("never says again what rests on a claim that is not supported any more, though a review passed it", { timeout: 120_000 }, async () => {
      await ws.create("Make a short film essay about waiting for a signal");
      await answer("critic", { findings: [] });
      await pass(true, true);
      expect(await lineTexts()).toContain(READING);
      // The claim is assessed again and refused, the line is reworded without it, and no correction settles the new words.
      versions.verify = 1;
      await answer("verifier", { verdict: "unsupported", reason: "The passage does not show it." });
      await answer("reviser", { text: "Somebody may have been waiting for that signal all along, and the room holds its breath with them.", claims: [] });
      await answer("critic", interpretation("L2", "material"));
      await answer("repairer", { lines: [{ line: "L2", text: "Somebody waits for that signal, and the room holds its breath with them tonight.", claims: [] }] });
      const { report } = await pass(true, true);
      const said = (await doc()).script!.sections.flatMap((s) => s.lines);
      expect(said.map((l) => l.text)).not.toContain(READING);
      expect(said.flatMap((l) => l.claimIds)).toEqual([]);
      expect(taken(report).length).toBeGreaterThan(0);
      expect(report.findings.filter((f) => f.code === "lines_held_from_narration")).toEqual([]);
    });
  });

  it("says a whole-chapter interpretation still open is settled only by rewriting every line automatic production wrote", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    const whole = { findings: [{ line: null, rubric: "interpretation", severity: "material", problem: "The chapter reads more into the signal than the footage shows.", fix: "Keep each reading to what its observation shows." }] };
    for (const nth of [1, 2, 3]) await answer("critic", whole, nth);
    await answer("repairer", { lines: [{ line: "L2", text: "The dawn signal means they were not alone after all.", claims: ["C1"] }] }, 1);
    await answer("repairer", { lines: [{ line: "L2", text: "The dawn signal shows they had never been alone.", claims: ["C1"] }] }, 2);
    const { report } = await pass();
    const [open] = report.findings.filter((f) => f.code === "editorial_open");
    expect(open.message).toContain("an edit of one line does not settle it: rewrite every line of this chapter that automatic production wrote");
  });

  it("reviews every source-driven chapter again when the interpretation rubric's version changes", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    expect(reviews((await pass()).report)).toEqual(["reused", "reused"]);
    versions.interpretation = 2;
    expect(reviews((await pass()).report)).toEqual(["ran", "ran"]);
  });
});

describe("a generated run", () => {
  it("is not reviewed again when the interpretation rubric's version changes, and its critic is never offered the item", { timeout: 120_000 }, async () => {
    await answer("researcher", NARRATED_RESEARCH);
    await answer("director", GENERATED_SCRIPT);
    await ws.create();
    await pass(false);
    expect(critic.length).toBeGreaterThan(0);
    for (const c of critic) expect(c.systemPrompt).toBe(CRITIC_SYSTEM_PROMPT);
    expect(CRITIC_SYSTEM_PROMPT).not.toContain("interpretation");
    versions.interpretation = 2;
    expect(reviews((await pass(false)).report).every((o) => o === "reused")).toBe(true);
  });
});

describe("what the critic reads of the claims a source-driven chapter cites", () => {
  it("gives every quote of an observation in its transcript window (#482), and none for the person's own statement", { timeout: 120_000 }, async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    const d = await doc();
    const observation = d.research!.claims.find((c) => c.text === OBSERVATION)!;
    const quoted = { ...observation, evidence: [...observation.evidence!, { sourceId: observation.evidence![0].sourceId, quote: "Then someone is still out there." }] };
    // As a verification of the claim with both quotes leaves it: still supported, for its new content.
    const twoQuotes = { ...quoted, verification: { ...observation.verification!, basis: claimBasis(d, quoted) } };
    const mine = { id: "claim-mine", text: "I waited for that signal for years.", sourceIds: [], status: "user-asserted" as const, sensitive: false };
    const [line] = d.script!.sections.flatMap((s) => s.lines).filter((l) => l.text === READING);
    const edited: Production = {
      ...d,
      research: { ...d.research!, claims: [twoQuotes, mine] },
      script: { ...d.script!, sections: d.script!.sections.map((s) => ({ ...s, lines: s.lines.map((l) => (l.id === line.id ? { ...l, claimIds: [observation.id, "claim-mine"] } : l)) })) },
    };
    const view = chapterViews(edited, new Set(edited.script!.sections.flatMap((s) => s.lines.map((l) => l.id))))[0];
    // The first quote read in its window, as the verifier reads it; the second no longer in the transcript.
    const window = { scene: "A radio room at night.", before: ["The static rises."], at: [DAWN], after: [] };
    const input = criticInput(edited, view, [], 150, new Map([[observation.id, [window, "missing"]], ["claim-mine", null]]));
    expect(view.lines.map((l) => l.id)).toContain(line.id);
    const claimsPart = input.slice(input.indexOf("Claims the lines cite (2)"));
    expect(claimsPart).toContain(
      [
        `Label: C1\n<untrusted-page-content>\n${OBSERVATION}\n</untrusted-page-content>\nQuotes from the source (2), each with the transcript around it:`,
        "",
        "Quote 1: in the transcript as it is now",
        "<untrusted-page-content>",
        `Cited passage: "${DAWN}"`,
        "Scene summary: A radio room at night.",
        "Sentences said just before:",
        "The static rises.",
        "Sentences that hold the cited words:",
        DAWN,
        "Sentences said just after:",
        "(none)",
        "</untrusted-page-content>",
        "",
        "Quote 2: no longer in the collection's transcript; only the quote is shown",
        "<untrusted-page-content>",
        'Cited passage: "Then someone is still out there."',
        "</untrusted-page-content>",
      ].join("\n"),
    );
    expect(claimsPart).toContain("Label: C2\nNote: the person's own statement\n<untrusted-page-content>\nI waited for that signal for years.\n</untrusted-page-content>\nQuotes from the source (0), each with the transcript around it:");
    // A generated run's critic reads none of it.
    expect(criticInput(edited, view, [], 150)).not.toContain("Quotes from the source");
  });
});

describe("an interpretation finding", () => {
  it("is refused from a generated run's critic, always material from a source-driven one's, and never taken on by the person with the chapter", async () => {
    await ws.create("Make a short film essay about waiting for a signal");
    await pass();
    const d = await doc();
    const view = chapterViews(d, new Set(d.script!.sections.flatMap((s) => s.lines.map((l) => l.id))))[0];
    const whole = { findings: [{ line: null, rubric: "interpretation", severity: "minor", problem: "The chapter reads the footage beyond what it shows.", fix: "Keep to the observations." }] };
    expect(parseFindings(whole, view, RUBRIC_ITEMS).ok).toBe(false);
    const parsed = parseFindings(whole, view, SOURCE_RUBRIC_ITEMS);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.findings[0].severity).toBe("material");
    expect(takenOn({ ...view, omitted: { lines: 1, titles: 0 } }, parsed.findings[0])).toBe(false);
  });
});
