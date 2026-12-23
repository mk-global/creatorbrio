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
const versions = vi.hoisted(() => ({ interpretation: 1 }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

// Where FFmpeg is missing, ffprobe is stood in for on the generated PNG stills only.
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

async function pass(fromCollection = true) {
  const l = new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
  let run: RunRecord | null = await l.readRun();
  if (!run) {
    run = l.newRun(5, AT);
    run.pipeline = "narrated";
    if (fromCollection) run.source = { collectionId: FIXTURE_COLLECTIONS.shorts };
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
