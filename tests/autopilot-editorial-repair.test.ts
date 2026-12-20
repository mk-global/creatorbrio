import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

// The editorial repair loop (#386): a repair returns the chapter as it should
// read, so it can add, split, move and remove lines; the critic and the
// repairer read what the listener has already heard and what earlier rounds
// found and changed; and a review that found nothing under the previous prompt
// version is kept. The script is shaped like the recorded chapter whose loop
// did not converge. The model is the stand-in CLI: no network.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

// Where FFmpeg is missing (CI, #142), ffprobe is stood in for on the generated PNG stills only, as in the other pass tests.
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
import { digest } from "@/lib/video/autopilot/fingerprint";
import { chapterViews, CRITIC_SCHEMA, CRITIC_SYSTEM_PROMPT, criticInput, EDITORIAL_PROMPT_VERSION, repairChanges, stayingLines, type ChapterRepair } from "@/lib/video/autopilot/editorial";
import { canCommit, parseRepair, REPAIR_SCHEMA, REPAIR_SYSTEM_PROMPT, repairOps, sectionsOf, tooLong } from "@/lib/video/autopilot/editorial-repair";
import { DEFAULT_WPM, sectionMs } from "@/lib/video/autopilot/scene-length";
import { REVISE_SCHEMA, REVISE_SYSTEM_PROMPT } from "@/lib/video/autopilot/revise";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { ReconcileReport, RunRecord, StepRecord } from "@/lib/video/autopilot/types";
import type { Claim, Production } from "@/types/production";
import { AT, BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, REVISION, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

const HOOK = "What if one small change tonight could give you a calmer morning?";
const SHAPED = {
  hooks: [{ text: HOOK, technique: "question", rationale: "Opens on the viewer's own evening." }],
  chapters: [
    {
      title: "Why evenings matter",
      sections: [
        { role: "hook", lines: [{ text: HOOK, claims: [] }] },
        { role: "context", lines: [{ text: "Evening screens delay melatonin release in most adults.", claims: ["C2"] }, { text: "So the hours before bed set the stage.", claims: [] }] },
      ],
    },
    {
      title: "Who sets the clock",
      sections: [
        { role: "point", lines: [{ text: "In one study, people who saw morning light soon after waking fell asleep earlier that night.", claims: ["C1"] }, { text: "That is a habit you can start tomorrow.", claims: [] }] },
        {
          role: "summary",
          lines: [
            { text: "So, back to that calmer morning. Why did it matter so much?", claims: [] },
            { text: "Because the light you wake to sets the night you get.", claims: [] },
            { text: "The evening was never the whole story.", claims: [] },
            { text: "And a good night starts the day before.", claims: [] },
          ],
        },
        { role: "cta", lines: [{ text: "If this helps you sleep, follow along for more.", claims: [] }] },
      ],
    },
  ],
};

let ws: AutopilotWorkspace;
let service: ProductionService;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
  await writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(SHAPED));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
const retrieve = async (urls: string[]): Promise<SourceOutcome[]> => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false }));

async function pass() {
  const l = ledger();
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
const calls = async (role: string) => (await roles()).filter((r) => r === role).length;
const answer = (role: string, value: unknown, nth?: number) => writeFile(path.join(ws.fakeDir, `output-${role}${nth ? `.${nth}` : ""}.json`), JSON.stringify(value));
const inputsOf = async (role: string) => {
  const names = (await readdir(ws.fakeDir)).filter((n) => new RegExp(`^stdin-${role}-\\d+$`).test(n)).sort((a, b) => Number(a.split("-")[2]) - Number(b.split("-")[2]));
  return Promise.all(names.map((n) => readFile(path.join(ws.fakeDir, n), "utf8")));
};
const steps = (report: ReconcileReport, kind: string) => report.steps.filter((s) => s.kind === kind);
const outcomes = (report: ReconcileReport, kind: string) => steps(report, kind).map((s) => [s.unit, s.outcome]);
const lines = (d: Production) => d.script!.sections.flatMap((s) => s.lines);
const viewOf = (d: Production, chapter: number, theirs: string[] = []) => chapterViews(d, new Set(lines(d).map((l) => l.id).filter((id) => !theirs.includes(id))))[chapter];
const textsOf = (d: Production, chapter: number) => d.script!.chapters![chapter].sectionIds.map((id) => d.script!.sections.find((s) => s.id === id)!.lines.map((l) => l.text));
const sceneOfSection = (d: Production, sectionId: string) => {
  const ids = d.script!.sections.find((s) => s.id === sectionId)!.lines.map((l) => l.id);
  return d.storyboard!.scenes.find((x) => x.scriptLineIds.some((id) => ids.includes(id)))!;
};
const recordsOf = async (kind: string) => (await ledger().listSteps()).filter((r) => r.kind === kind);
const claimByText = (d: Production, prefix: string) => d.research!.claims.find((c) => c.text.startsWith(prefix))!;
const corrected = (claim: Claim, text: string) => {
  const out = { ...claim, text };
  delete out.verification;
  return { op: "upsertClaim", claim: out };
};
const outsideBlocks = (input: string) => input.replace(/<untrusted-page-content>\n[\s\S]*?\n<\/untrusted-page-content>/g, "");
const blocksOf = (input: string) => [...input.matchAll(/<untrusted-page-content>\n([\s\S]*?)\n<\/untrusted-page-content>/g)].map((m) => m[1]);

const keep = (line: string) => ({ line, text: null, claims: [] });
const fresh = (text: string, claims: string[] = []) => ({ line: null, text, claims });
const finding = (line: string | null, problem: string, fix: string, rubric = "structure") => ({ line, rubric, severity: "material", problem, fix });
const found = (...findings: unknown[]) => ({ findings });

const BRIDGE = finding("L3", "The study is dropped and the script jumps back to the morning.", "Close the habit first, and give the return its own line.");
const STRAY = finding("L5", "This line interrupts the answer.", "Move it out of the answer.");
/** The repair the recorded findings needed: a line split and reworded, one added, one moved to another section, one taken out. */
const RESTRUCTURED = {
  sections: [
    { section: "S1", lines: [keep("L1"), keep("L2"), keep("L5"), fresh("The mornings count as well.")] },
    { section: "S2", lines: [{ line: "L3", text: "So, back to that calmer morning.", claims: [] }, fresh("Why did it matter so much?"), keep("L4")] },
    { section: "S3", lines: [keep("L7")] },
  ],
};

/** The first pass, with the second chapter's first review finding what the recorded one found. Chapter 1 is clean. */
async function restructured(expected = "idle") {
  await ws.create();
  await answer("critic", found(BRIDGE, STRAY), 2);
  await answer("repairer", RESTRUCTURED, 1);
  const result = await pass();
  expect(result.run.state, result.run.reason ?? "").toBe(expected);
  return result;
}

describe("a generated run's editorial review, after #409", () => {
  // Recorded from the code before #409 (12ba5f6): a run made from the web keeps its critic's and repairer's instructions,
  // inputs and fingerprints, so no chapter of a generated production is reviewed or repaired again.
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const BEFORE = {
    records: [
      ["repair-chapter", "ch-2", "d7cd9c53b75dd545405038eeaa7f6392ae5950b299e275360d78ad6d398151a1"],
      ["review-chapter", "ch-1", "78f2d06a85722cba6046cf79888f81b1d83895d8cd9933aa83dbd53d7b4e6846"],
      ["review-chapter", "ch-2", "26a9be25fff6fe91311836a76d39af32a18f275ef35ee03a367b18ba3545e383"],
      ["review-chapter", "ch-2", "bde4ae8acae7fcf15287644f9fb0aa1548d0e8b2bb0ecf0fa281dad6f1131ae8"],
    ],
    critic: ["23791d0a4b9d4c814b7e0f7ab6b6166f3577286f5fb0af77effefd9920b8ba77", "2f77ba8021964fb34e38a6dcf4e9283c0712c3141d17abba76829941254e30a3", "7c9b8cfafe747f282e063c4f779b68a663a87068a98951ca79cfd1981c13b017"],
    repairer: ["d097826af431e720e4d2e1dcdfffb02033930537763adaeafeda2091a66fa8b6"],
    criticPrompt: "4b933b51526624541e9e5142de605c2c1e67907c6f4bf086f9477bd3a2e8275c",
    criticSchema: "56bc9bdc633a4e0dbb6576fc01166448a8fc77f6b3b5b34f7550e6017ce1d831",
    repairPrompt: "4ad8fb4d9d602c3da279a538ce693ff305b5e1df6d5cdeef1dfc6d413e36b1a5",
    repairSchema: "8ca047a172a331c902fc61f9fffeca9a6993ce07a49229a169bbb1646990120e",
    // Recorded from the code before #460 (d065244): a production without a beat scene realizes every scene as before.
    realize: [
      ["scene-1", "ea3c3df503b1d36dadb966f9f81d90b26762fe067cc48907f06982450a77dcb9"],
      ["scene-2", "abbf74575be621cc655419f213793687c8cb0a4d251d92227519d23d410a1ab8"],
      ["scene-3", "8040c0c864253f7f49c0010fbd93237c64f785b0a281d1cea26f32407dd90875"],
      ["scene-4", "ca91065672ff659febfc8470964583a63ea4691dea7e96269c46f8c03e90d5eb"],
      ["scene-5", "b86a1ee3c97e4edb4d0f1059938d5dfa4d8961dd97a6735e13cf5a3248683ccc"],
    ],
  };

  it("has the same instructions, inputs and fingerprints as before", { timeout: 120_000 }, async () => {
    await restructured();
    const records = (await ledger().listSteps()).filter((r) => r.kind === "review-chapter" || r.kind === "repair-chapter").map((r) => [r.kind, r.unit, r.fingerprint]).sort();
    expect(records).toEqual(BEFORE.records);
    expect((await ledger().listSteps()).filter((r) => r.kind === "realize").map((r) => [r.unit, r.fingerprint]).sort()).toEqual(BEFORE.realize);
    expect((await inputsOf("critic")).map(sha).sort()).toEqual(BEFORE.critic);
    expect((await inputsOf("repairer")).map(sha).sort()).toEqual(BEFORE.repairer);
    expect([sha(CRITIC_SYSTEM_PROMPT), sha(JSON.stringify(CRITIC_SCHEMA)), sha(REPAIR_SYSTEM_PROMPT), sha(JSON.stringify(REPAIR_SCHEMA))]).toEqual([BEFORE.criticPrompt, BEFORE.criticSchema, BEFORE.repairPrompt, BEFORE.repairSchema]);
  });
});

describe("a generated run's line revision, after #482", () => {
  // Recorded from main (701cb77) before #482: a run made from the web revises a line after a corrected claim with the
  // instructions, schema, input and fingerprint it always had, so no generated line is revised again for #482.
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const BEFORE = {
    records: [["line-4", "23845b6918553bd36c8c88812247ca341ea24df4baa48763e8629d495c882046"]],
    reviser: ["541e2da807fe2e4667cc6b543df9fe3244470ca1fa0d4e7b1d963b625403d3a7"],
    prompt: "b54bce17139814cdede325b5d52b5e2f743b512a6981b23ff4ee5a2756d8b2be",
    schema: "0c6982eff1f05626b95188961b9e8ad0589eb765d9b35affdac58e575e5dc6c5",
  };

  it("has the same instructions, input and fingerprint as before", { timeout: 120_000 }, async () => {
    await restructured();
    await personChange([corrected(claimByText(await doc(), "People who saw"), "In one study of 40 adults, people who saw morning light fell asleep earlier that night.")]);
    const { report } = await pass();
    expect(steps(report, "revise-line").some((s) => s.outcome === "ran")).toBe(true);
    const records = (await recordsOf("revise-line")).map((r) => [r.unit, r.fingerprint]).sort();
    expect(records).toEqual(BEFORE.records);
    expect((await inputsOf("reviser")).map(sha).sort()).toEqual(BEFORE.reviser);
    expect([sha(REVISE_SYSTEM_PROMPT), sha(JSON.stringify(REVISE_SCHEMA))]).toEqual([BEFORE.prompt, BEFORE.schema]);
  });
});

describe("a repair that changes which lines a chapter has", () => {
  it("adds, splits, moves and removes lines in one change, keeps the id of every line kept, and gives each scene its lines", { timeout: 120_000 }, async () => {
    const { report } = await restructured();
    const d = await doc();
    expect(textsOf(d, 1)).toEqual([
      ["In one study, people who saw morning light soon after waking fell asleep earlier that night.", "That is a habit you can start tomorrow.", "The evening was never the whole story.", "The mornings count as well."],
      ["So, back to that calmer morning.", "Why did it matter so much?", "Because the light you wake to sets the night you get."],
      ["If this helps you sleep, follow along for more."],
    ]);
    // The script's lines are line-1 to line-10, chapter 2's from line-4: a kept, moved or reworded line is still itself; line-9 is gone.
    const ids = lines(d).map((l) => l.id);
    const added = ids.filter((id) => id.startsWith("line-r-"));
    expect(added).toHaveLength(2);
    expect(ids).toEqual(["line-1", "line-2", "line-3", "line-4", "line-5", "line-8", added[0], "line-6", added[1], "line-7", "line-10"]);
    for (const section of d.script!.sections) {
      const scene = sceneOfSection(d, section.id);
      expect(scene.scriptLineIds).toEqual(section.lines.map((l) => l.id));
      expect(scene.provenance?.by).toBe("system");
      expect(scene.status).toBe("realized");
      expect(scene.durationTargetMs.max).toBe(sectionMs(section.lines, DEFAULT_WPM));
    }
    // One round, one change, a second review of what it made, and the run goes on to review.
    expect(outcomes(report, "repair-chapter")).toEqual([["ch-2", "ran"]]);
    expect(await calls("critic")).toBe(3);
    expect(report.findings.filter((f) => f.code.startsWith("editorial_"))).toEqual([]);
    expect(d.stage).toBe("review");
    const [record] = await recordsOf("repair-chapter");
    expect(Object.keys(record.outputs).filter((k) => k.startsWith("line:")).sort()).toEqual([...added, "line-6"].map((id) => `line:${id}`).sort());

    // Nothing is bought again, and no line is taken for the person's.
    const before = await ws.modelCalls();
    const second = await pass();
    expect(await ws.modelCalls()).toBe(before);
    expect(outcomes(second.report, "review-chapter")).toEqual([["ch-1", "reused"], ["ch-2", "reused"]]);
    expect(await recordsOf("line-seen")).toEqual([]);
  });

  it("writes a new line into the line memory, so a corrected claim revises it like any generated line", { timeout: 120_000 }, async () => {
    await ws.create();
    await answer("critic", found(BRIDGE), 2);
    await answer("repairer", { sections: [{ section: "S1", lines: [keep("L1"), keep("L2"), fresh("One study tied morning light to an earlier night.", ["C1"])] }, { section: "S2", lines: [keep("L3"), keep("L4"), keep("L5"), keep("L6")] }, { section: "S3", lines: [keep("L7")] }] }, 1);
    expect((await pass()).run.state).toBe("idle");
    const added = lines(await doc()).find((l) => l.id.startsWith("line-r-"))!;
    await personChange([corrected(claimByText(await doc(), "People who saw"), "In one study of 40 adults, people who saw morning light fell asleep earlier that night.")]);
    const { report } = await pass();
    expect(report.findings.filter((f) => f.code === "claim_changed_under_edited_line")).toEqual([]);
    expect(outcomes(report, "revise-line")).toContainEqual([added.id, "ran"]);
    expect(lines(await doc()).find((l) => l.id === added.id)!.text).toBe(REVISION.text);
  });

  it("is reviewed again when it only took a line out, and a line the person then removes still costs nothing", { timeout: 120_000 }, async () => {
    await ws.create();
    await answer("critic", found(STRAY), 2);
    await answer("repairer", { sections: [{ section: "S1", lines: [keep("L1"), keep("L2")] }, { section: "S2", lines: [keep("L3"), keep("L4"), keep("L6")] }, { section: "S3", lines: [keep("L7")] }] }, 1);
    await answer("critic", found(finding("L4", "The answer now rushes its point.", "Slow it down.", "pacing")), 3);
    await answer("repairer", { lines: [{ line: "L4", text: "Because the light you wake to, day after day, sets the night you get.", claims: [] }] }, 2);
    expect((await pass()).run.state).toBe("idle");
    // The review before the repair covers every line left, and is not taken for a review of what is left.
    expect(await calls("critic")).toBe(4);
    expect(await calls("repairer")).toBe(2);

    const d = await doc();
    const gone = lines(d).find((l) => l.text === "And a good night starts the day before.")!;
    const scene = d.storyboard!.scenes.find((s) => s.scriptLineIds.includes(gone.id))!;
    const before = await ws.modelCalls();
    await personChange([{ op: "editScene", sceneId: scene.id, patch: { scriptLineIds: scene.scriptLineIds.filter((id) => id !== gone.id) } }, { op: "removeScriptLine", lineId: gone.id }]);
    const { report } = await pass();
    expect(await ws.modelCalls()).toBe(before);
    expect(outcomes(report, "review-chapter")).toEqual([["ch-1", "reused"], ["ch-2", "reused"]]);
  });

  it("leaves a line someone commented on, and one with a delivery direction, in place, and its section's others too", { timeout: 120_000 }, async () => {
    await ws.create();
    expect((await pass()).run.state).toBe("idle");
    const stray = lines(await doc()).find((l) => l.text === "The evening was never the whole story.")!;
    const remove = { sections: [{ section: "S1", lines: [keep("L1"), keep("L2")] }, { section: "S2", lines: [keep("L3"), keep("L4"), keep("L6")] }, { section: "S3", lines: [keep("L7")] }] };
    const attached = [
      { op: "addComment", comment: { id: "c-1", target: { kind: "script-line", lineId: stray.id }, text: "I like this one", kind: "note" } },
      { op: "editScriptLine", lineId: stray.id, delivery: { rate: 1, pronunciations: { evening: "eev-ning" } } },
    ];
    const open = async () => viewOf(await doc(), 1).sections.map((s) => s.open);
    expect(await open()).toEqual([true, true, true]);
    await personChange([attached[1]]);
    expect(await open()).toEqual([true, false, true]);
    await personChange([{ op: "editScriptLine", lineId: stray.id, delivery: null }]);
    expect(await open()).toEqual([true, true, true]);
    await personChange([attached[0], attached[1]]);
    // A corrected claim has the chapter reviewed again, and the repair would take the line out.
    await personChange([corrected(claimByText(await doc(), "People who saw"), "In one study of 40 adults, people who saw morning light fell asleep earlier that night.")]);
    await answer("critic", found(STRAY), 3);
    await answer("repairer", remove, 1);
    const refused = await pass();
    expect(refused.run.reason).toContain("in a section whose lines are fixed");
    expect(lines(await doc()).find((l) => l.id === stray.id)).toMatchObject({ text: stray.text, delivery: { pronunciations: { evening: "eev-ning" } } });
    // Nothing unusable was stored, so Resume asks again and a repair that only rewords settles it.
    expect(await recordsOf("repair-chapter")).toEqual([]);
    await answer("repairer", { lines: [{ line: "L5", text: "The evening was only half the story.", claims: [] }] }, 2);
    expect((await pass()).run.state).toBe("idle");
    expect(lines(await doc()).find((l) => l.id === stray.id)).toMatchObject({ text: "The evening was only half the story.", delivery: { pronunciations: { evening: "eev-ning" } } });
  });

  it("answers for a chapter a person merged past a generated one's size", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    const merged = structuredClone(await doc());
    merged.script!.chapters = [{ id: "ch-1", title: "All", sectionIds: merged.script!.sections.map((s) => s.id) }];
    // A section of eleven lines, as a person's edits can leave one.
    const extra = Array.from({ length: 9 }, (_, i) => ({ id: `line-x${i}`, speaker: "narrator" as const, text: `Another point, number ${i}.`, claimIds: [], estimatedMs: 1_500 }));
    merged.script!.sections[0].lines.push(...extra);
    sceneOfSection(merged, merged.script!.sections[0].id).scriptLineIds.push(...extra.map((l) => l.id));
    const view = viewOf(merged, 0);
    expect(view.sections).toHaveLength(5);
    expect(view.sections[0].lineIds.length).toBeGreaterThan(8);
    const schema = REPAIR_SCHEMA.properties.sections;
    expect(schema.maxItems).toBeGreaterThanOrEqual(view.sections.length);
    expect(schema.items.properties.lines.maxItems).toBeGreaterThanOrEqual(view.sections[0].lineIds.length);
    const label = (id: string) => `L${view.lines.findIndex((l) => l.id === id) + 1}`;
    const whole = (first: unknown[] = []) => ({ sections: view.sections.map((s, i) => ({ section: `S${i + 1}`, lines: [...s.lineIds.map((id) => keep(label(id))), ...(i === 0 ? first : [])] })) });
    const parse = (output: unknown) => parseRepair(output, view, new Set(view.lines.map((l) => l.id)), [], (n) => `line-r-${n}`);
    expect(parse(whole())).toMatchObject({ ok: true });
    expect(parse(whole([fresh("One more.")]))).toMatchObject({ ok: false, message: expect.stringContaining("more than the 8 it may have") });
  });

  it("tells one line moved from the lines it passed", () => {
    const line = (id: string) => ({ lineId: id, text: `Text ${id}.`, claimIds: [] });
    const section = (...ids: string[]) => ({ sectionId: "s", lines: ids.map(line) });
    const before = section("a", "b", "c", "d");
    const moved = (...ids: string[]) => repairChanges({ findings: [], before: [before], sections: [section(...ids)] }).map((c) => [c.kind, "line" in c ? c.line.lineId : c.was.lineId]);
    expect(moved("d", "a", "b", "c")).toEqual([["moved", "d"]]);
    expect(moved("b", "c", "d", "a")).toEqual([["moved", "a"]]);
    expect(moved("a", "b", "c", "d")).toEqual([]);
    expect(stayingLines(before.lines, section("d", "new", "a", "c").lines)).toEqual(["a", "c"]);
  });

  it.each([
    ["a section left with no line", { sections: [{ section: "S1", lines: [keep("L1"), keep("L2")] }, { section: "S2", lines: [keep("L3"), keep("L4"), keep("L5"), keep("L6"), keep("L7")] }, { section: "S3", lines: [] }] }, "leaves a section with no line"],
    ["a claim it may not cite", { sections: [{ section: "S1", lines: [keep("L1"), keep("L2"), fresh("Light cures insomnia.", ["C3"])] }, { section: "S2", lines: [keep("L3"), keep("L4"), keep("L5"), keep("L6")] }, { section: "S3", lines: [keep("L7")] }] }, "cites a claim it may not cite"],
  ])("is refused whole for %s: nothing of it is applied or stored", { timeout: 120_000 }, async (_, repair, why) => {
    await ws.create();
    await answer("critic", found(BRIDGE), 2);
    await answer("repairer", repair);
    const { report, run } = await pass();
    expect(run.state).toBe("failed");
    expect(run.reason).toContain(why);
    expect(outcomes(report, "repair-chapter")).toEqual([["ch-2", "failed"]]);
    expect(textsOf(await doc(), 1)).toEqual(SHAPED.chapters[1].sections.map((s) => s.lines.map((l) => l.text)));
    expect(await recordsOf("repair-chapter")).toEqual([]);
  });
});

describe("a repair the server stopped in the middle of", () => {
  /** Fails the write of this kind's record in this state once, before or after it is written. */
  function crash(status: StepRecord["status"], after: boolean) {
    const write = Ledger.prototype.writeStep;
    let crashed = false;
    return vi.spyOn(Ledger.prototype, "writeStep").mockImplementation(async function (this: Ledger, record) {
      const now = !crashed && record.kind === "repair-chapter" && record.status === status;
      if (!now || after) await write.call(this, record);
      if (now) {
        crashed = true;
        throw new Error("the server stopped");
      }
    });
  }

  it.each([
    ["after it was stored and before its commit", "committing", true, false],
    ["between its commit and its record", "succeeded", false, true],
  ] as const)("%s is committed once, with the same ids, and costs no second call", { timeout: 120_000 }, async (_, status, after, applied) => {
    const spy = crash(status, after);
    await restructured("failed");
    spy.mockRestore();
    const [stored] = await recordsOf("repair-chapter");
    expect(stored.status).toBe("committing");
    const planned = (stored.proposal as ChapterRepair).sections.flatMap((s) => s.lines.map((l) => l.lineId));
    const isApplied = async () => viewOf(await doc(), 1).lines.map((l) => l.id).join() === planned.join();
    expect(await isApplied()).toBe(applied);

    const { run } = await pass();
    expect(run.state).toBe("idle");
    expect(await calls("repairer")).toBe(1);
    expect(await isApplied()).toBe(true);
    expect((await recordsOf("repair-chapter")).map((r) => [r.status, r.outputs.round, r.changeSetId])).toEqual([["succeeded", "1", stored.changeSetId]]);
    expect((await doc()).stage).toBe("review");
  });
});

describe("what a second round reads", () => {
  it("is what the first found and changed, for the critic and the repairer, and there is no third", { timeout: 120_000 }, async () => {
    await ws.create();
    await answer("critic", found(BRIDGE, STRAY), 2);
    await answer("critic", found(finding("L6", "The question hangs.", "Answer it at once.", "clarity")), 3);
    await answer("critic", found(finding("L6", "The question still hangs.", "Answer it at once.", "clarity")), 4);
    await answer("repairer", RESTRUCTURED, 1);
    await answer("repairer", { lines: [{ line: "L6", text: "Why does a morning matter so much?", claims: [] }] }, 2);
    const { report, run } = await pass();
    expect(run.state).toBe("idle");
    expect(await calls("repairer")).toBe(2);
    expect(report.findings.filter((f) => f.code === "editorial_open")).toEqual([expect.objectContaining({ message: expect.stringContaining("still open after 2 repair rounds") })]);

    const [, first, second, third] = await inputsOf("critic");
    const [repairOne, repairTwo] = await inputsOf("repairer");
    for (const input of [first, repairOne]) expect(input).not.toContain("Earlier repair round");
    for (const input of [second, repairTwo]) {
      const outside = outsideBlocks(input);
      expect(outside).toContain("Earlier repair round 1 of this chapter. Its review found (2):");
      expect(outside).not.toContain("Earlier repair round 2");
      // Split and reworded, moved, added twice, and one taken out.
      expect(outside).toContain("What that repair changed (5):");
      for (const change of ["Reworded (now L5), from:", "Moved (now L3):", "Added (now L4):", "Added (now L6):", "Removed:"]) expect(outside).toContain(change);
      // Every text is in a block of its own, the line as the review read it and the line as it became among them.
      for (const text of [BRIDGE.problem, BRIDGE.fix, "So, back to that calmer morning. Why did it matter so much?", "So, back to that calmer morning.", "And a good night starts the day before."]) expect(blocksOf(input)).toContain(text);
      expect(outside).not.toContain("calmer morning");
    }
    expect(outsideBlocks(third)).toContain("Earlier repair round 2 of this chapter. Its review found (1):");

    // A stop, a restart or Resume gives no round back.
    const before = await ws.modelCalls();
    await pass();
    expect(await ws.modelCalls()).toBe(before);
  });
});

describe("what the listener has already heard", () => {
  it("is read by both models, and changing it leaves the later chapter's review as it was", { timeout: 120_000 }, async () => {
    await restructured();
    const heard = SHAPED.chapters[0].sections.flatMap((s) => s.lines.map((l) => l.text)).join("\n");
    const [one, two] = await inputsOf("critic");
    expect(one).toContain("What the listener has already heard, the lines of the earlier chapters in order, context only (0; the person's own lines among them, left out: 0):\n(none)");
    expect(blocksOf(two)).toContain(heard);
    expect(blocksOf((await inputsOf("repairer"))[0])).toContain(heard);

    // A corrected claim revises chapter 1's line: that chapter is reviewed again, and chapter 2 is not.
    const before = await calls("critic");
    await answer("reviser", { text: "Screens in the evening hold back melatonin in most adults.", claims: ["C2"] });
    await personChange([corrected(claimByText(await doc(), "Evening screens"), "Evening screens hold back melatonin release in most adults.")]);
    const { report } = await pass();
    expect(outcomes(report, "review-chapter")).toEqual([["ch-1", "ran"], ["ch-2", "reused"]]);
    expect(await calls("critic")).toBe(before + 1);
  });

  it("counts the person's lines and never shows them", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const view = viewOf(d, 1, ["line-2"]);
    expect(view.earlier.lines.map((l) => l.id)).toEqual(["line-1", "line-3"]);
    const input = criticInput(d, view, [], DEFAULT_WPM);
    expect(outsideBlocks(input)).toContain("context only (2; the person's own lines among them, left out: 1):");
    expect(input).not.toContain(lines(d)[1].text);
  });
});

describe("a section a repair may only reword", () => {
  const claims = [{ ref: "C1", id: "claim-1", text: "A claim.", basis: "assessed" as const }];
  const all = (d: Production) => new Set(lines(d).map((l) => l.id));

  it("is one whose scene the person planned or holds, whose lines another scene shows, or that has a line of the person's", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    expect(viewOf(d, 1).sections.map((s) => s.open)).toEqual([true, true, true]);
    const variant = (change: (v: Production) => void) => {
      const v = structuredClone(d);
      change(v);
      return viewOf(v, 1).sections.map((s) => s.open);
    };
    const summary = (v: Production) => v.storyboard!.scenes.find((s) => s.scriptLineIds.includes("line-6"))!;
    expect(variant((v) => void (summary(v).provenance = { ...summary(v).provenance!, by: "user" }))).toEqual([true, false, true]);
    expect(variant((v) => void (summary(v).status = "final"))).toEqual([true, false, true]);
    expect(variant((v) => void v.storyboard!.scenes[0].scriptLineIds.push("line-7"))).toEqual([true, false, true]);
    expect(variant((v) => void summary(v).scriptLineIds.pop())).toEqual([true, false, true]);
    expect(viewOf(d, 1, ["line-7"]).sections.map((s) => s.open)).toEqual([true, false, true]);

    // The same words in the same order are taken with a line reworded; a line added, moved or removed is not.
    const view = viewOf(d, 1, ["line-7"]);
    const repair = (middle: unknown[], last: unknown[] = [keep("L6")]) => parseRepair({ sections: [{ section: "S1", lines: [keep("L1"), keep("L2")] }, { section: "S2", lines: middle }, { section: "S3", lines: last }] }, view, all(d), claims, (n) => `line-r-${n}`);
    expect(repair([{ line: "L3", text: "So, back to that morning.", claims: [] }, keep("L4"), keep("L5")])).toMatchObject({ ok: true });
    for (const middle of [[keep("L3"), keep("L4")], [keep("L4"), keep("L3"), keep("L5")], [keep("L3"), fresh("New."), keep("L4"), keep("L5")]]) {
      expect(repair(middle)).toEqual({ ok: false, message: "the repair adds, moves or removes a line in a section whose lines are fixed" });
    }
  });

  it("is refused when the video would pass the format's length, and only when the repair makes it longer", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    const before = sectionsOf(viewOf(d, 1));
    const long = { lineId: "line-r-1", text: "One more thing to say about the light in the morning and the hours that follow it, slowly, all day long.".repeat(2), claimIds: [] };
    const after = before.map((s, i) => (i === 1 ? { ...s, lines: [...s.lines, long] } : s));
    expect(tooLong(d, { before, sections: after }, DEFAULT_WPM)).toBeNull();
    const tight = structuredClone(d);
    tight.format.maxDurationMs = tight.storyboard!.scenes.reduce((sum, s) => sum + s.durationTargetMs.max, 0) + 1_000;
    expect(tooLong(tight, { before, sections: after }, DEFAULT_WPM)).toMatch(/longer than the \d+ seconds this format allows/);
    // A repair stored while the video still had room is held to the length it has now.
    const stored = { findings: [], before, sections: after };
    expect(canCommit(d, stored, viewOf(d, 1), all(d), DEFAULT_WPM)).toBe(true);
    expect(canCommit(tight, stored, viewOf(tight, 1), all(tight), DEFAULT_WPM)).toBe(false);
    tight.format.maxDurationMs = 5_000;
    expect(tooLong(tight, { before, sections: before }, DEFAULT_WPM)).toBeNull();
    expect(repairOps(d, { findings: [], before, sections: before }, DEFAULT_WPM).ops).toEqual([]);
  });

  it("is held to the lengths the scenes were planned at, whatever the rate the repair is sized at (#396)", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    const d = await doc();
    // A video planned at 150 words a minute, with one second of room under what the format allows.
    const tight = structuredClone(d);
    tight.format.maxDurationMs = tight.storyboard!.scenes.reduce((sum, s) => sum + s.durationTargetMs.max, 0) + 1_000;
    const before = sectionsOf(viewOf(d, 1));
    const scene = tight.storyboard!.scenes.find((x) => x.scriptLineIds.includes(before[1].lines[0].lineId))!;
    expect(scene.durationTargetMs.max).toBe(sectionMs(before[1].lines, DEFAULT_WPM));
    // The voice has since been measured at 120 words a minute: the same words take a quarter longer.
    expect(sectionMs(before[1].lines, 120)).toBeGreaterThan(scene.durationTargetMs.max + 1_000);

    // A repair that moves lines and adds no words changes no scene's length, so the video is no longer than it was.
    const reordered = before.map((s, i) => (i === 1 ? { ...s, lines: [...s.lines].reverse() } : s));
    expect(tooLong(tight, { before, sections: reordered }, 120)).toBeNull();
    expect(tooLong(tight, { before, sections: reordered }, DEFAULT_WPM)).toBeNull();
    expect(canCommit(tight, { findings: [], before, sections: reordered }, viewOf(tight, 1), all(tight), 120)).toBe(true);
    // What is committed is the length that was checked.
    const edit = repairOps(tight, { findings: [], before, sections: reordered }, 120).ops.find((op) => op.op === "editScene");
    expect(edit).toMatchObject({ sceneId: scene.id, patch: { durationTargetMs: { min: scene.durationTargetMs.max, max: scene.durationTargetMs.max } } });

    // One that adds enough words to pass the format's limit is still refused, at either rate.
    const long = { lineId: "line-r-1", text: "One more thing to say about the light in the morning and the hours that follow it, slowly, all day long.".repeat(2), claimIds: [] };
    const longer = before.map((s, i) => (i === 1 ? { ...s, lines: [...s.lines, long] } : s));
    for (const wpm of [DEFAULT_WPM, 120]) expect(tooLong(tight, { before, sections: longer }, wpm), `${wpm} words a minute`).toMatch(/longer than the \d+ seconds this format allows/);
    expect(canCommit(tight, { findings: [], before, sections: longer }, viewOf(tight, 1), all(tight), 120)).toBe(false);
  });
});

describe("a review made under the previous prompt version", () => {
  /** Rewrites the ledger's reviews as the version before this one made them, with the findings given per chapter. */
  async function asPrevious(findings: Record<string, unknown[]>) {
    for (const record of await recordsOf("review-chapter")) {
      const inputs = { ...record.inputs, prompt: digest(EDITORIAL_PROMPT_VERSION - 1) };
      await rm(path.join(ws.workdir, "video", ID, "autopilot", "steps", `${record.fingerprint}.json`));
      await ledger().writeStep({ ...record, inputs, fingerprint: digest({ kind: record.kind, unit: record.unit, inputs }), proposal: findings[record.unit] ?? [] });
    }
  }
  const stored = (severity: "material" | "minor") => ({ lineId: "line-6", title: null, rubric: "structure", severity, problem: "A problem.", fix: "A fix." });

  it("is kept when it found nothing material, and made again when it did", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    await asPrevious({ "ch-2": [stored("minor")] });
    const before = await calls("critic");
    const kept = await pass();
    expect(await calls("critic")).toBe(before);
    expect(outcomes(kept.report, "review-chapter")).toEqual([["ch-1", "reused"], ["ch-2", "reused"]]);
    expect(kept.report.findings.filter((f) => f.code === "editorial_note")).toHaveLength(1);

    await asPrevious({ "ch-2": [stored("material")] });
    const again = await pass();
    expect(await calls("critic")).toBe(before + 1);
    expect(outcomes(again.report, "review-chapter")).toEqual([["ch-1", "reused"], ["ch-2", "ran"]]);
    expect(again.report.findings.filter((f) => f.code === "editorial_open")).toEqual([]);
  });

  /** The person rewrites every line of the second chapter, so nothing is left in it to review but its titles. */
  async function takeEveryLine() {
    const d = await doc();
    const ids = d.script!.chapters![1].sectionIds.flatMap((id) => d.script!.sections.find((s) => s.id === id)!.lines.map((l) => l.id));
    await personChange(ids.map((id) => ({ op: "editScriptLine", lineId: id, text: `Mine, ${id}.`, claimIds: [] })));
  }
  const open = (report: ReconcileReport) => report.findings.filter((f) => f.code === "editorial_open");

  it("still holds for the chapter's titles once every line is the person's, when no review can be made", { timeout: 120_000 }, async () => {
    await ws.create();
    await answer("critic", found(finding("T1", "The title states a fact.", "Ask a question.", "factual-accuracy")), 2);
    await pass();
    expect((await doc()).stage).not.toBe("review");
    await asPrevious({ "ch-2": [{ lineId: null, title: "Who sets the clock", rubric: "factual-accuracy", severity: "material", problem: "The title states a fact.", fix: "Ask a question." }] });
    await takeEveryLine();
    const before = await ws.modelCalls();
    const { report } = await pass();
    expect(await ws.modelCalls()).toBe(before);
    expect(open(report)).toHaveLength(1);
    expect((await doc()).stage).not.toBe("review");
  });

  it("and so does a review from before a repair took a line out, when the one after it was never made", { timeout: 120_000 }, async () => {
    await ws.create();
    await answer("critic", found(STRAY, finding("T1", "The title states a fact.", "Ask a question.", "factual-accuracy")), 2);
    await answer("critic", { nonsense: true }, 3);
    await answer("repairer", { sections: [{ section: "S1", lines: [keep("L1"), keep("L2")] }, { section: "S2", lines: [keep("L3"), keep("L4"), keep("L6")] }, { section: "S3", lines: [keep("L7")] }] }, 1);
    expect((await pass()).run.state).toBe("failed");
    await takeEveryLine();
    const { report } = await pass();
    expect(open(report)).toHaveLength(1);
    expect((await doc()).stage).not.toBe("review");
  });

  it("is made again from two versions back, whatever it found", { timeout: 120_000 }, async () => {
    await ws.create();
    await pass();
    for (const record of await recordsOf("review-chapter")) {
      const inputs = { ...record.inputs, prompt: digest(EDITORIAL_PROMPT_VERSION - 2) };
      await rm(path.join(ws.workdir, "video", ID, "autopilot", "steps", `${record.fingerprint}.json`));
      await ledger().writeStep({ ...record, inputs, fingerprint: digest({ kind: record.kind, unit: record.unit, inputs }) });
    }
    const before = await calls("critic");
    await pass();
    expect(await calls("critic")).toBe(before + 2);
  });
});

describe("a repair stored before repairs returned the whole chapter", () => {
  it("is still read for the lines it wrote, and settled after a crash, without a failed pass", { timeout: 120_000 }, async () => {
    await ws.create();
    await answer("critic", found(finding("L2", "It restates the point.", "Say what to do.", "repetition")), 2);
    const TEXT = "One study tied morning light to an earlier bedtime.";
    await answer("repairer", { lines: [{ line: "L2", text: TEXT, claims: ["C1"] }] }, 1);
    await pass();
    const [record] = await recordsOf("repair-chapter");
    const line = lines(await doc()).find((l) => l.text === TEXT)!;
    // As the version before wrote it: only the lines it reworded, left committing by a crash, its line outputs lost.
    const inputs = { ...record.inputs, prompt: digest(EDITORIAL_PROMPT_VERSION - 1) };
    await rm(path.join(ws.workdir, "video", ID, "autopilot", "steps", `${record.fingerprint}.json`));
    await ledger().writeStep({ ...record, status: "committing", inputs, fingerprint: digest({ kind: record.kind, unit: record.unit, inputs }), proposal: [{ lineId: line.id, text: line.text, claimIds: line.claimIds }], outputs: { round: "1", anchor: record.outputs.anchor } });

    const { run } = await pass();
    expect(run.state).toBe("idle");
    const [settled] = await recordsOf("repair-chapter");
    expect(settled.status).toBe("succeeded");
    expect(Object.keys(settled.outputs)).toContain(`line:${line.id}`);
    // The line is still automatic production's: a corrected claim revises it.
    await personChange([corrected(claimByText(await doc(), "People who saw"), "In one study of 40 adults, people who saw morning light fell asleep earlier that night.")]);
    const { report } = await pass();
    expect(outcomes(report, "revise-line")).toContainEqual([line.id, "ran"]);
  });
});
