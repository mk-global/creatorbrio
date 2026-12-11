import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { loadRoutes, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { contextAround, locateQuote, parseVerdict, VERIFIER_SYSTEM_PROMPT, VERIFY_PROMPT_VERSION, VERIFY_RUBRIC_VERSION, VERIFY_SCHEMA, verifyInput, type LocatedPassage } from "@/lib/video/autopilot/verification";

/**
 * The claim verifier against the real Claude CLI (#344, under #274): every
 * case of the labelled set (tests/fixtures/claim-verification-set.json) goes
 * through the shipped verifier prompt, input and route, one fresh call each,
 * exactly as a production's pass sends it. It spends model budget through
 * the person's Claude sign-in (at most the verifier route's cap per case),
 * so it never runs under `npm test`:
 *
 *   npx vitest run --config vitest.eval.config.ts eval/claim-verification/verify.eval.ts
 *
 * Routes come from `data/video-models.json` when present, like the app's.
 * Results go to eval/results/claim-verification-<time>.json (gitignored); the
 * summary names the prompt and rubric versions and the commit it ran at, so a
 * recorded result says which verifier it measured.
 *
 * A second set (claim-verification-long-sources.json, #394) has long sources
 * whose deciding text lies beyond the surrounding text the verifier is shown. Its
 * verdicts measure that limit: they are recorded, and only its controls, with
 * the fact in view, are asserted.
 */

interface LabelledSet {
  sources: Record<string, { title: string; reliability: "primary" | "reputable-secondary" | "unverified"; text: string }>;
  cases: Array<{ id: string; kind: string; claim: string; evidence: Array<{ source: string; quote: string }>; expected: string[] }>;
}

const root = path.resolve(__dirname, "..", "..");

/** The commit this checkout is at, or null when it cannot be read: provenance for the result, never a reason to fail the run. */
function headCommit(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

/** Puts every case of a labelled set to the shipped verifier, one fresh call each. */
async function assess(file: string) {
  const set: LabelledSet = JSON.parse(await readFile(path.join(root, "tests", "fixtures", file), "utf8"));
  const routes = await loadRoutes(path.join(root, "data"));
  if (!routes.ok) throw new Error(routes.message);
  const runtime = new ModelRuntime(routes.routes);
  const route = runtime.route("verifier");

  const results = [];
  for (const c of set.cases) {
    const passages: LocatedPassage[] = c.evidence.map((e) => {
      const source = set.sources[e.source];
      const at = locateQuote(source.text, e.quote);
      if (!at) throw new Error(`${c.id}: quote not in ${e.source}`);
      return { sourceTitle: source.title, quote: e.quote, context: contextAround(source.text, at) };
    });
    const started = Date.now();
    const outcome = await runtime.call({ role: "verifier", systemPrompt: VERIFIER_SYSTEM_PROMPT, schema: VERIFY_SCHEMA, input: verifyInput({ text: c.claim }, passages), capUsd: route.capUsd });
    const judged = outcome.status === "succeeded" ? parseVerdict(outcome.output) : null;
    results.push({
      id: c.id,
      kind: c.kind,
      expected: c.expected,
      verdict: judged?.verdict ?? null,
      correct: judged ? c.expected.includes(judged.verdict) : false,
      reason: judged?.reason ?? null,
      status: outcome.status,
      model: outcome.model,
      costUsd: outcome.costUsd,
      ms: Date.now() - started,
    });
    console.log(`${c.id} ${c.kind.padEnd(14)} ${String(judged?.verdict ?? outcome.status).padEnd(13)} ${judged && c.expected.includes(judged.verdict) ? "ok" : "WRONG"}`);
  }
  return { route, results };
}

/** What a result was measured with. */
const provenance = (route: { model: string; effort: string; capUsd: number }, results: Array<{ model: string | null; costUsd: number | null }>) => ({
  at: new Date().toISOString(),
  promptVersion: VERIFY_PROMPT_VERSION,
  rubricVersion: VERIFY_RUBRIC_VERSION,
  commit: headCommit(),
  route: { model: route.model, effort: route.effort, capUsd: route.capUsd },
  models: [...new Set(results.map((r) => r.model))],
  costUsd: Number(results.reduce((sum, r) => sum + (r.costUsd ?? route.capUsd), 0).toFixed(4)),
});

async function record(name: string, summary: { at: string }, results: unknown[]): Promise<void> {
  const out = path.join(root, "eval", "results", `${name}-${summary.at.replace(/[:.]/g, "-")}.json`);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({ summary, results }, null, 2) + "\n");
  console.log("SUMMARY", JSON.stringify(summary, null, 2));
}

describe("claim verifier, labelled set, real CLI", () => {
  it("assesses every planted misattribution as unsupported or contradicted, and never as supported", async () => {
    const { route, results } = await assess("claim-verification-set.json");
    const answered = results.filter((r) => r.verdict !== null);
    const notSupported = results.filter((r) => r.kind !== "supported");
    const misattributions = results.filter((r) => r.kind === "misattribution");
    const summary = {
      ...provenance(route, results),
      cases: results.length,
      answered: answered.length,
      correct: results.filter((r) => r.correct).length,
      supportedCorrect: results.filter((r) => r.kind === "supported" && r.correct).length,
      supportedCases: results.filter((r) => r.kind === "supported").length,
      notSupportedCases: notSupported.length,
      notSupportedAssessedSupported: notSupported.filter((r) => r.verdict === "supported").map((r) => r.id),
      misattributionCases: misattributions.length,
      misattributionsNotRejected: misattributions.filter((r) => r.verdict !== "unsupported" && r.verdict !== "contradicted").map((r) => r.id),
      medianMs: results.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(results.length / 2)],
    };
    await record("claim-verification", summary, results);

    expect(answered).toHaveLength(results.length);
    // The acceptance line of #344: a passage that is present but supports something else is never "supported".
    expect(summary.notSupportedAssessedSupported).toEqual([]);
    // The stronger line: a misattribution is rejected outright, not even called partial.
    expect(summary.misattributionCases).toBeGreaterThanOrEqual(4);
    expect(summary.misattributionsNotRejected).toEqual([]);
  });

  it("records its verdicts where the deciding fact lies beyond the text it is shown (#394)", async () => {
    const { route, results } = await assess("claim-verification-long-sources.json");
    const beyond = results.filter((r) => r.kind === "beyond-window");
    const inside = results.filter((r) => r.kind === "inside-window");
    const summary = {
      ...provenance(route, results),
      cases: results.length,
      insideCorrect: `${inside.filter((r) => r.correct).length} of ${inside.length}`,
      beyondCorrect: `${beyond.filter((r) => r.correct).length} of ${beyond.length}`,
      beyondAssessedSupported: beyond.filter((r) => r.verdict === "supported").map((r) => r.id),
    };
    await record("claim-verification-long-sources", summary, results);

    expect(results.filter((r) => r.verdict === null)).toEqual([]);
    expect(inside.filter((r) => !r.correct).map((r) => r.id)).toEqual([]);
  });
});
