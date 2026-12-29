// Shared setup for automatic production's tests (#283, under #278): a fresh
// work folder with the real store, media registry and render jobs (the render
// pipeline faked), and a subprocess standing in for the Claude CLI. A test
// file mocks `@/lib/claude-path` to return `workspace.claudePath`, so no
// network and no model are ever reached.
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MediaRegistry } from "@/lib/video/media/registry";
import { ProductionStore } from "@/lib/video/production/store";
import { RenderJobs } from "@/lib/video/render/jobs";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { fakePipeline } from "./render-fixtures";

export const PRODUCTION_ID = "auto-1";
export const AT = "2026-01-01T10:00:00.000Z";

/** The outline the stand-in answers with: synthetic, three scenes. */
export const OUTLINE = {
  scenes: [
    { title: "Sleep better tonight", caption: "Three small habits that make evenings calmer." },
    { title: "Morning light", caption: "Get outside within an hour of waking." },
    { title: "Earlier coffee", caption: "Move the last cup before noon." },
  ],
};

/** The verdict the stand-in verifier gives unless a test sets another (#344). */
export const VERDICT = { verdict: "supported", reason: "The cited passage states the claim directly." };

/**
 * The script the stand-in story director writes (#345): two chapters, about
 * 90 words, its one fact citing the first claim it may cite.
 */
export const SCRIPT = {
  hooks: [
    { text: "What if one small change tonight could give you a calmer morning?", technique: "question", rationale: "Opens on the viewer's own evening." },
    { text: "Your evenings decide your mornings.", technique: "bold-claim", rationale: "A short promise." },
  ],
  chapters: [
    {
      title: "Why evenings matter",
      sections: [
        { role: "hook", lines: [{ text: "What if one small change tonight could give you a calmer morning?", claims: [] }] },
        { role: "context", lines: [{ text: "Most of us blame a bad night on the night itself.", claims: [] }, { text: "But the hours before bed set the stage, and light is the loudest signal of all.", claims: [] }] },
      ],
    },
    {
      title: "What the research found",
      sections: [
        { role: "point", lines: [{ text: "In one study, people who saw morning light soon after waking fell asleep earlier that night.", claims: ["C1"] }, { text: "That is a habit you can start tomorrow.", claims: [] }] },
        { role: "summary", lines: [{ text: "So step outside after you wake, and let tonight take care of itself.", claims: [] }] },
      ],
    },
  ],
};

/**
 * A narrator-only script as the story director answers it for a run made from a source collection (#477): the same
 * chapters, each section declared a narrator section, as the source script's schema requires.
 */
export function asSourceScript<T extends { chapters: ReadonlyArray<{ sections: ReadonlyArray<object> }> }>(script: T): T {
  return { ...script, chapters: script.chapters.map((c) => ({ ...c, sections: c.sections.map((s) => ({ kind: "narrator", ...s })) })) };
}
/** The stand-in critic's answer when a chapter has nothing to report (#346). */
export const NO_FINDINGS = { findings: [] };

/** The answer of the stand-in that chooses motion graphics, unless a test sets another (#531). */
export const NO_GRAPHICS = { graphics: [] };

/** The stand-in reviser's line (#345). */
export const REVISION = { text: "One study found that morning light soon after waking was followed by an earlier bedtime.", claims: ["C1"] };

/**
 * One synthetic page research reads in a narrated run (#345), and what the
 * stand-in researcher makes of it: two claims whose quotes are on the page
 * and one whose quote is not, so it is unsupported without a model call.
 */
export const NARRATED_PAGE = {
  url: "https://sleep.example/study",
  host: "sleep.example",
  title: "Morning light and sleep",
  text:
    "Morning light and sleep. In a 2019 study of 40 adults, people who spent time in morning light soon after waking fell asleep earlier that night. " +
    "Evening screens delay the release of melatonin in most adults. The study did not test children.",
};
export const NARRATED_RESEARCH = {
  pages: [{ page: "S1", reliability: "primary" }],
  claims: [
    { text: "People who saw morning light soon after waking fell asleep earlier that night.", sensitive: false, evidence: [{ page: "S1", quote: "people who spent time in morning light soon after waking fell asleep earlier that night" }] },
    { text: "Evening screens delay melatonin release in most adults.", sensitive: false, evidence: [{ page: "S1", quote: "Evening screens delay the release of melatonin in most adults" }] },
    { text: "Morning light cures insomnia.", sensitive: false, evidence: [{ page: "S1", quote: "a passage the page never held about curing insomnia" }] },
  ],
};

export const BRAND = { name: "Synthetic Brand", colors: { primary: "#224466", secondary: "#113355" } };

/**
 * The stand-in Claude CLI. It counts its calls and records its arguments, the
 * model-override variables it was given and its input, then acts out the
 * scenario in its folder: `ok`, `slow` (answers after 1.5 s), `hang` or
 * `garbage` (output the CLI wrapper cannot read). The researcher (#343) and
 * the verifier (#344), the story director and the reviser (#345) are
 * answered from `output-<role>.json` when those files exist; each call's input is kept
 * as `stdin-<role>-<call number>`.
 */
export const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.FAKE_CLAUDE_DIR;
// Calls run at once (the verifier's do), so a call's number is claimed atomically: creating its marker with the
// exclusive flag either gives this process the number or fails because another holds it. "calls" is then the count
// of markers, rewritten until a re-count agrees, so whichever writer finishes last still leaves the right count.
const marks = path.join(dir, "calls.d");
fs.mkdirSync(marks, { recursive: true });
let n = 1;
for (;; n++) {
  try {
    fs.closeSync(fs.openSync(path.join(marks, String(n)), "wx"));
    break;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}
for (let written = -1, now = fs.readdirSync(marks).length; now !== written; now = fs.readdirSync(marks).length) {
  const temporary = path.join(dir, "calls." + process.pid);
  fs.writeFileSync(temporary, String(now));
  fs.renameSync(temporary, path.join(dir, "calls"));
  written = now;
}
fs.writeFileSync(path.join(dir, "argv.json"), JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(path.join(dir, "env.json"), JSON.stringify(Object.keys(process.env).filter((k) => /^(ANTHROPIC_|CLAUDE_CODE_EFFORT|MAX_THINKING)/.test(k))));
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  fs.writeFileSync(path.join(dir, "stdin"), input);
  const scenario = fs.readFileSync(path.join(dir, "scenario"), "utf8");
  // A role with its own answer file gets it (output-researcher.json); every call's role is appended to "roles".
  const argv = process.argv.join(" ");
  const role = argv.includes("You are the researcher")
    ? "researcher"
    : argv.includes("You are the fact verifier")
      ? "verifier"
      : argv.includes("revising one line")
        ? "reviser"
        : argv.includes("repairing lines of one chapter")
          ? "repairer"
          : argv.includes("correcting lines of one chapter")
            ? "corrector"
          : argv.includes("You are the story editor")
            ? "editor"
          : argv.includes("You are the editorial critic")
            ? "critic"
            : argv.includes("You are the story director")
              ? "director"
              : argv.includes("You prepare a search for footage")
                ? "footage-search"
                : argv.includes("You are the film editor")
                  ? "footage-editor"
                  : argv.includes("You are the story researcher")
                    ? "find-plan"
                    : argv.includes("You choose the scenes a narrated video")
                      ? "find-scenes"
                    : argv.includes("You are an essayist who makes videos")
                      ? "idea"
                    : argv.includes("You are an essayist and a film editor")
                      ? "treatment"
                      : argv.includes("where a narrated video gets a motion graphic")
                        ? "graphics-editor"
                        : argv.includes("the last reader before motion graphics")
                          ? "graphics-check"
                          : "other";
  // The k-th call of a role answers from output-<role>.<k>.json when that file exists (#346).
  const k = (fs.existsSync(path.join(dir, "roles")) ? fs.readFileSync(path.join(dir, "roles"), "utf8").split("\\n").filter((r) => r === role).length : 0) + 1;
  fs.appendFileSync(path.join(dir, "roles"), role + "\\n");
  fs.writeFileSync(path.join(dir, "stdin-" + role), input);
  fs.writeFileSync(path.join(dir, "stdin-" + role + "-" + n), input);
  const nth = path.join(dir, "output-" + role + "." + k + ".json");
  const own = path.join(dir, "output-" + role + ".json");
  let output = JSON.parse(fs.readFileSync(fs.existsSync(nth) ? nth : fs.existsSync(own) ? own : path.join(dir, "output.json"), "utf8"));
  // A repair is the whole chapter as it should read (#386). A test that only rewords says { lines: [...] }, and the stand-in
  // returns the chapter it was shown with those lines reworded and every other one kept.
  if (role === "repairer" && Array.isArray(output.lines)) {
    const sections = [];
    const shown = input.replace(/<untrusted-page-content>\\n[\\s\\S]*?\\n<\\/untrusted-page-content>/g, "").split("Findings to resolve")[0];
    for (const [, kind, label] of shown.matchAll(/^(Section|Label): ([SL][0-9]+)$/gm)) {
      if (kind === "Section") sections.push({ section: label, lines: [] });
      else sections.at(-1).lines.push(output.lines.find((l) => l.line === label) ?? { line: label, text: null, claims: [] });
    }
    output = { sections };
  }
  const result = (extra) => process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.04, num_turns: 1, ...extra }));
  if (scenario === "ok") result({ structured_output: output });
  else if (scenario === "hang") setInterval(() => {}, 1000);
  else if (scenario === "slow") setTimeout(() => result({ structured_output: output }), 1500);
  else if (scenario === "garbage") process.stdout.write("not json");
});
`;

/** Forgets the stand-in's calls, as a fresh folder would: the count and the numbers already claimed. */
export const resetCalls = (fakeDir: string) => Promise.all([rm(path.join(fakeDir, "calls"), { force: true }), rm(path.join(fakeDir, "calls.d"), { recursive: true, force: true })]);

export type Scenario = "ok" | "slow" | "hang" | "garbage";

export interface AutopilotWorkspace {
  workdir: string;
  fakeDir: string;
  claudePath: string;
  store: ProductionStore;
  media: MediaRegistry;
  renders: RenderJobs;
  pipeline: ReturnType<typeof fakePipeline>;
  /** Sets what the stand-in CLI does on its next calls. */
  scenario(name: Scenario): Promise<void>;
  /** How many times the stand-in CLI was called. */
  modelCalls(): Promise<number>;
  /** Creates the production from one instruction, as the person. */
  create(instruction?: string): Promise<void>;
  /** Stops the render jobs and removes the work folder. */
  dispose(): Promise<void>;
}

export async function autopilotWorkspace(): Promise<AutopilotWorkspace> {
  const workdir = await mkdtemp(path.join(tmpdir(), "creatorbrio-autopilot-test-"));
  const fakeDir = path.join(workdir, "fake-claude");
  const scenario = (name: Scenario) => writeFile(path.join(fakeDir, "scenario"), name);
  const claudePath = path.join(fakeDir, "claude.cjs");
  const media = new MediaRegistry({ dataDir: workdir });
  const store = new ProductionStore({ root: path.join(workdir, "video"), ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG });
  const pipeline = fakePipeline();
  const renders = new RenderJobs({ root: path.join(workdir, "video-renders"), pipeline, backoff: () => 0 });
  try {
    await mkdir(fakeDir);
    await writeFile(claudePath, FAKE_CLAUDE);
    await chmod(claudePath, 0o755);
    await writeFile(path.join(fakeDir, "output.json"), JSON.stringify(OUTLINE));
    await writeFile(path.join(fakeDir, "output-verifier.json"), JSON.stringify(VERDICT));
    await writeFile(path.join(fakeDir, "output-director.json"), JSON.stringify(SCRIPT));
    await writeFile(path.join(fakeDir, "output-reviser.json"), JSON.stringify(REVISION));
    await writeFile(path.join(fakeDir, "output-critic.json"), JSON.stringify(NO_FINDINGS));
    await writeFile(path.join(fakeDir, "output-editor.json"), JSON.stringify(NO_FINDINGS));
    await writeFile(path.join(fakeDir, "output-graphics-editor.json"), JSON.stringify(NO_GRAPHICS));
    await scenario("ok");
    await renders.start();
  } catch (error) {
    // A setup that failed leaves nothing behind, and its own error is the one reported.
    renders.stop();
    await rm(workdir, { recursive: true, force: true });
    throw error;
  }
  // Set last, and restored on dispose, so a failed setup never leaves it changed.
  const previous = process.env.FAKE_CLAUDE_DIR;
  process.env.FAKE_CLAUDE_DIR = fakeDir;
  return {
    workdir,
    fakeDir,
    claudePath,
    store,
    media,
    renders,
    pipeline,
    scenario,
    modelCalls: async () => Number(await readFile(path.join(fakeDir, "calls"), "utf-8").catch(() => "0")),
    async create(instruction = "Explain three habits for better sleep") {
      const result = await store.create(newAutopilotProduction({ id: PRODUCTION_ID, name: "Sleep", at: AT, format: "youtube", instruction }));
      if (result.status !== "applied") throw new Error(`the production was not created: ${result.status}`);
    },
    async dispose() {
      renders.stop();
      await renders.idle();
      if (previous === undefined) delete process.env.FAKE_CLAUDE_DIR;
      else process.env.FAKE_CLAUDE_DIR = previous;
      await rm(workdir, { recursive: true, force: true });
    },
  };
}
