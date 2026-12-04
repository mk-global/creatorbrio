import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// The narrated script (#345, under #274): the story director writes chapters
// from the claims that may be narrated, a corrected claim revises only the
// lines that cite it, a person's line is never rewritten, and a line citing a
// claim that is not supported is held from narration. The model is the
// stand-in CLI: no network.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({
  isClaudeAvailable: () => true,
  getClaudePath: () => cli.path,
}));

import { Pass } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { captionCues, PHRASE_CHARS } from "@/lib/video/autopilot/materialize";
import {
  estimateMs,
  lineNarratable,
  narratableClaims,
  parseScript,
  scriptOps,
  wordRange,
  type NarratableClaim,
} from "@/lib/video/autopilot/script";
import { parseRevision } from "@/lib/video/autopilot/revise";
import { applyChangeSet } from "@/lib/video/production/changes";
import { CAPTION_LIMITS } from "@/lib/video/capabilities/captions";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { ReconcileReport, RunRecord } from "@/lib/video/autopilot/types";
import type { Claim, Production } from "@/types/production";
import {
  AT,
  BRAND,
  NARRATED_PAGE,
  NARRATED_RESEARCH,
  SCRIPT,
  PRODUCTION_ID as ID,
  autopilotWorkspace,
  type AutopilotWorkspace,
} from "./helpers/autopilot-fixtures";

const PAGE = NARRATED_PAGE;
const RESEARCH = NARRATED_RESEARCH;

let ws: AutopilotWorkspace;
let service: ProductionService;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  await writeFile(
    path.join(ws.fakeDir, "output-researcher.json"),
    JSON.stringify(RESEARCH),
  );
});

afterEach(async () => {
  await ws.dispose();
});

const retrieve = async (urls: string[]): Promise<SourceOutcome[]> =>
  urls.map((url) => ({
    url,
    host: PAGE.host,
    ok: true,
    title: PAGE.title,
    text: PAGE.text,
    truncated: false,
  }));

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
    search: () => [
      {
        name: "brave" as const,
        search: async () => ({ ok: true as const, urls: [PAGE.url] }),
      },
    ],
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
  const result = await ws.store.apply(ID, {
    id: `cs-${Math.random().toString(36).slice(2)}`,
    baseRevision: d.revision,
    at: AT,
    by: "user",
    summary: "Edit",
    ops,
  } as never);
  expect(result.status).toBe("applied");
}

const roles = async () =>
  (await readFile(path.join(ws.fakeDir, "roles"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean);
const inputsOf = async (role: string) => {
  const names = (await readdir(ws.fakeDir))
    .filter((n) => new RegExp(`^stdin-${role}-\\d+$`).test(n))
    .sort((a, b) => Number(a.split("-")[2]) - Number(b.split("-")[2]));
  return Promise.all(
    names.map((n) => readFile(path.join(ws.fakeDir, n), "utf8")),
  );
};
const steps = (report: ReconcileReport, kind: string) =>
  report.steps.filter((s) => s.kind === kind);
const claimByText = (d: Production, prefix: string) =>
  d.research!.claims.find((c) => c.text.startsWith(prefix))!;
const lines = (d: Production) => d.script!.sections.flatMap((s) => s.lines);
const sent = (claim: Claim, change: Partial<Claim>): Claim => {
  const out = { ...claim, ...change };
  delete out.verification;
  return out;
};

// ---------------------------------------------------------------------------

describe("the story director's answer", () => {
  const claims: NarratableClaim[] = [
    { ref: "C1", id: "claim-a", text: "A.", basis: "assessed" },
    { ref: "C2", id: "claim-b", text: "B.", basis: "person" },
  ];
  const words = { min: 38, max: 225 };

  it("maps claim labels to claim ids and keeps the chapters, sections and lines in order", () => {
    const parsed = parseScript(SCRIPT, [claims[0]], words);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.proposal.chapters.map((c) => c.title)).toEqual([
      "Why evenings matter",
      "What the research found",
    ]);
    expect(parsed.proposal.chapters[1].sections[0].lines[0].claimIds).toEqual([
      "claim-a",
    ]);
    expect(parsed.proposal.hooks[0].technique).toBe("question");
  });

  it("refuses a script citing a label it was not given, which is how an unsupported claim is kept out", () => {
    const cited = structuredClone(SCRIPT);
    cited.chapters[1].sections[0].lines[0].claims = ["C3"];
    expect(parseScript(cited, claims, words)).toMatchObject({
      ok: false,
      message: expect.stringContaining('"C3"'),
    });
  });

  it("refuses a script outside the target length at the narration rate", () => {
    expect(
      parseScript(SCRIPT, [claims[0]], { min: 400, max: 600 }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("outside the target"),
    });
    expect(parseScript(SCRIPT, [claims[0]], { min: 5, max: 20 })).toMatchObject(
      { ok: false },
    );
  });

  it("refuses control characters, empty lines and an unknown section role", () => {
    for (const mutate of [
      (s: typeof SCRIPT) =>
        (s.chapters[0].sections[0].lines[0].text = "Line one‮evil"),
      (s: typeof SCRIPT) => (s.chapters[0].sections[0].lines[0].text = "   "),
      (s: typeof SCRIPT) =>
        ((s.chapters[0].sections[0] as { role: string }).role = "monologue"),
    ]) {
      const bad = structuredClone(SCRIPT);
      mutate(bad);
      expect(parseScript(bad, [claims[0]], words).ok).toBe(false);
    }
  });

  it("checks a revised line the same way", () => {
    expect(
      parseRevision({ text: "A new line.", claims: ["C2"] }, claims),
    ).toEqual({
      ok: true,
      line: { text: "A new line.", claimIds: ["claim-b"] },
    });
    expect(
      parseRevision({ text: "A new line.", claims: ["C9"] }, claims).ok,
    ).toBe(false);
    expect(parseRevision({ text: "", claims: [] }, claims).ok).toBe(false);
  });
});

describe("captions for a narrated scene", () => {
  it("keep a caption that fits one cue exactly as before: one cue for the whole scene", () => {
    expect(captionCues("A short caption.", 90)).toEqual([
      { start: 0, end: 90, text: "A short caption." },
    ]);
  });

  it("split a longer caption into phrases that never cross a sentence and cover the scene without gaps", () => {
    const text =
      "Most of us blame a bad night on the night itself. But the hours before bed set the stage, and light is the loudest signal of all, louder than any habit we keep.";
    const cues = captionCues(text, 300);
    expect(cues.length).toBeGreaterThan(1);
    expect(cues[0].start).toBe(0);
    expect(cues.at(-1)!.end).toBe(300);
    for (let i = 0; i < cues.length; i++) {
      expect(cues[i].text.length).toBeLessThanOrEqual(
        Math.min(PHRASE_CHARS, CAPTION_LIMITS.text),
      );
      expect(cues[i].end).toBeGreaterThan(cues[i].start);
      if (i > 0) expect(cues[i].start).toBe(cues[i - 1].end);
    }
    expect(cues.map((c) => c.text).join(" ")).toBe(text);
    expect(cues.some((c) => c.text.includes("itself. But"))).toBe(false);
  });
});

describe("a narrated run", () => {
  it(
    "writes a chaptered script from supported claims only, one scene per section, and renders it",
    { timeout: 60_000 },
    async () => {
      await ws.create("Explain why morning light helps you sleep");
      const { report, run } = await pass();
      expect(run.state).toBe("idle");
      expect(await roles()).toEqual([
        "researcher",
        "verifier",
        "verifier",
        "director",
      ]);

      // The director saw the supported claims and never the unsupported one.
      const [input] = await inputsOf("director");
      expect(input).toContain("People who saw morning light");
      expect(input).toContain("Evening screens delay");
      expect(input).not.toContain("cures insomnia");
      expect(JSON.parse(input).targetWords).toEqual({ min: 75, max: 1500 });

      const d = await doc();
      expect(d.script!.chapters!.map((c) => c.title)).toEqual([
        "Why evenings matter",
        "What the research found",
      ]);
      expect(d.script!.sections).toHaveLength(4);
      expect(d.storyboard!.scenes.map((s) => s.title)).toEqual([
        "Why evenings matter",
        "Why evenings matter",
        "What the research found",
        "What the research found",
      ]);
      const cited = lines(d).find((l) => l.claimIds.length > 0)!;
      expect(cited.claimIds).toEqual([claimByText(d, "People who saw").id]);
      expect(cited.estimatedMs).toBe(estimateMs(cited.text));
      for (const line of lines(d))
        expect(lineNarratable(d, line.claimIds)).toBe(true);
      expect(steps(report, "script").map((s) => s.outcome)).toEqual(["ran"]);
      expect(report.findings.filter((f) => f.severity === "material")).toEqual(
        [],
      );
    },
  );

  it(
    "reuses the script with no model call while nothing under it changed",
    { timeout: 60_000 },
    async () => {
      await ws.create();
      await pass();
      const before = (await roles()).length;
      const { report } = await pass();
      expect((await roles()).length).toBe(before);
      expect(steps(report, "script").map((s) => s.outcome)).toEqual(["reused"]);
    },
  );

  it(
    "after a claim is corrected, re-verifies that claim and revises only the line citing it, re-realizing only its scene",
    { timeout: 60_000 },
    async () => {
      await ws.create();
      await pass();
      const d = await doc();
      const cited = lines(d).find((l) => l.claimIds.length > 0)!;
      const untouched = lines(d).filter((l) => l.id !== cited.id);
      const claim = claimByText(d, "People who saw");
      await personChange([
        {
          op: "upsertClaim",
          claim: sent(claim, {
            text: "In one study of 40 adults, people who saw morning light soon after waking fell asleep earlier that night.",
          }),
        },
      ]);
      const before = (await roles()).length;

      const { report, run } = await pass();
      expect(run.state).toBe("idle");
      // One verification and one line revision: no research, no new script.
      expect((await roles()).slice(before)).toEqual(["verifier", "reviser"]);
      const [revisionInput] = await inputsOf("reviser");
      expect(JSON.parse(revisionInput).line).toBe(cited.text);

      const after = await doc();
      const revised = lines(after).find((l) => l.id === cited.id)!;
      expect(revised.text).toBe(
        "One study found that morning light soon after waking was followed by an earlier bedtime.",
      );
      for (const line of untouched)
        expect(lines(after).find((l) => l.id === line.id)).toEqual(line);
      expect(
        steps(report, "revise-line").map((s) => [s.unit, s.outcome]),
      ).toEqual([[cited.id, "ran"]]);
      const scene = after.storyboard!.scenes.find((s) =>
        s.scriptLineIds.includes(cited.id),
      )!;
      expect(
        steps(report, "realize")
          .filter((s) => s.outcome === "ran")
          .map((s) => s.unit),
      ).toEqual([scene.id]);

      // And it is settled: the next pass calls nothing.
      const settled = (await roles()).length;
      await pass();
      expect((await roles()).length).toBe(settled);
    },
  );

  it(
    "never rewrites a line a person edited, and names it when a claim under it changes",
    { timeout: 60_000 },
    async () => {
      await ws.create();
      await pass();
      const d = await doc();
      const cited = lines(d).find((l) => l.claimIds.length > 0)!;
      await personChange([
        {
          op: "editScriptLine",
          lineId: cited.id,
          text: "My own words about the morning light study.",
        },
      ]);
      await pass();
      const claim = claimByText(await doc(), "People who saw");
      await personChange([
        {
          op: "upsertClaim",
          claim: sent(claim, {
            text: "People who saw bright morning light fell asleep earlier that night.",
          }),
        },
      ]);
      const before = (await roles()).length;
      const { report } = await pass();
      expect((await roles()).slice(before)).toEqual(["verifier"]);
      expect(lines(await doc()).find((l) => l.id === cited.id)!.text).toBe(
        "My own words about the morning light study.",
      );
      expect(steps(report, "revise-line").map((s) => s.outcome)).toEqual([
        "skipped",
      ]);
      expect(report.findings).toContainEqual(
        expect.objectContaining({
          code: "claim_changed_under_edited_line",
          severity: "material",
        }),
      );
    },
  );

  it(
    "never revises a line in a scene a person locked, and names it instead",
    { timeout: 60_000 },
    async () => {
      await ws.create();
      await pass();
      const d = await doc();
      const cited = lines(d).find((l) => l.claimIds.length > 0)!;
      const scene = d.storyboard!.scenes.find((s) =>
        s.scriptLineIds.includes(cited.id),
      )!;
      expect(scene.status).toBe("realized");
      await personChange([
        { op: "setSceneStatus", sceneId: scene.id, status: "final" },
        { op: "setSceneStatus", sceneId: scene.id, status: "locked" },
      ]);
      const claim = claimByText(await doc(), "People who saw");
      await personChange([
        {
          op: "upsertClaim",
          claim: sent(claim, {
            text: "People who saw bright morning light fell asleep earlier that night.",
          }),
        },
      ]);
      const before = (await roles()).length;
      const { report } = await pass();
      expect((await roles()).slice(before)).toEqual(["verifier"]);
      expect(lines(await doc()).find((l) => l.id === cited.id)!.text).toBe(
        cited.text,
      );
      expect(report.findings).toContainEqual(
        expect.objectContaining({
          code: "claim_changed_in_locked_scene",
          severity: "material",
          sceneId: scene.id,
        }),
      );
    },
  );

  it(
    "holds a line from narration when a claim it cites is no longer supported",
    { timeout: 60_000 },
    async () => {
      await ws.create();
      await pass();
      const d = await doc();
      const cited = lines(d).find((l) => l.claimIds.length > 0)!;
      await personChange([
        {
          op: "editScriptLine",
          lineId: cited.id,
          text: "My own words about the study.",
        },
      ]);
      await pass();
      // The corrected claim is now judged contradicted.
      await writeFile(
        path.join(ws.fakeDir, "output-verifier.json"),
        JSON.stringify({
          verdict: "contradicted",
          reason: "The source says the opposite.",
        }),
      );
      const claim = claimByText(await doc(), "People who saw");
      await personChange([
        {
          op: "upsertClaim",
          claim: sent(claim, {
            text: "People who saw morning light fell asleep later that night.",
          }),
        },
      ]);
      const { report } = await pass();
      const after = await doc();
      expect(
        lineNarratable(
          after,
          lines(after).find((l) => l.id === cited.id)!.claimIds,
        ),
      ).toBe(false);
      expect(report.findings).toContainEqual(
        expect.objectContaining({
          code: "lines_held_from_narration",
          severity: "material",
        }),
      );
    },
  );
});

describe("the script's plan content", () => {
  it("is one admissible change set: script, chapters, scenes and structure", async () => {
    await ws.create();
    const d = await doc();
    const parsed = parseScript(
      SCRIPT,
      [{ ref: "C1", id: "claim-x", text: "X.", basis: "person" }],
      wordRange(d),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const withClaim = applyChangeSet(d, {
      id: "cs-claim",
      baseRevision: d.revision,
      at: AT,
      by: "user",
      summary: "Claim",
      ops: [
        {
          op: "addSource",
          source: {
            id: "note-1",
            kind: "user-note",
            title: "Notes",
            retrievedAt: AT,
            blob: "a".repeat(64),
            reliability: "unverified",
            retrievedBy: "user",
          },
        },
        {
          op: "upsertClaim",
          claim: {
            id: "claim-x",
            text: "X.",
            sourceIds: ["note-1"],
            status: "user-asserted",
            sensitive: false,
          },
        },
      ],
    } as never);
    expect(withClaim.status).toBe("applied");
    if (withClaim.status !== "applied") return;
    const result = applyChangeSet(withClaim.production, {
      id: "cs-script",
      baseRevision: withClaim.production.revision,
      at: AT,
      by: "user",
      summary: "Script",
      ops: scriptOps(parsed.proposal),
    } as never);
    expect(result.status).toBe("applied");
    if (result.status !== "applied") return;
    expect(narratableClaims(result.production).map((c) => c.basis)).toEqual([
      "person",
    ]);
    expect(result.production.storyboard!.structure!.targetDurationMs).toBe(
      result.production.storyboard!.scenes.reduce(
        (sum, s) => sum + s.durationTargetMs.min,
        0,
      ),
    );
  });
});
