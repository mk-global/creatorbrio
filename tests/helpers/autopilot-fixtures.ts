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

export const BRAND = { name: "Synthetic Brand", colors: { primary: "#224466", secondary: "#113355" } };

/**
 * The stand-in Claude CLI. It counts its calls and records its arguments, the
 * model-override variables it was given and its input, then acts out the
 * scenario in its folder: `ok`, `slow` (answers after 1.5 s), `hang` or
 * `garbage` (output the CLI wrapper cannot read). The researcher (#343) and
 * the verifier (#344) are answered from `output-researcher.json` and
 * `output-verifier.json` when those files exist; each call's input is kept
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
  const role = argv.includes("You are the researcher") ? "researcher" : argv.includes("You are the fact verifier") ? "verifier" : "other";
  fs.appendFileSync(path.join(dir, "roles"), role + "\\n");
  fs.writeFileSync(path.join(dir, "stdin-" + role), input);
  fs.writeFileSync(path.join(dir, "stdin-" + role + "-" + n), input);
  const own = path.join(dir, "output-" + role + ".json");
  const output = JSON.parse(fs.readFileSync(fs.existsSync(own) ? own : path.join(dir, "output.json"), "utf8"));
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
