import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { findClaudePath } from "@/lib/claude-path";
import { WEB_SEARCH_TOOL, parseStructuredResult, runStructuredClaude, structuredClaudeArgs } from "@/lib/structured-claude";
import { withoutProviderSecrets } from "@/lib/provider-secrets";
import { standInEnv, startStandIn, type StandIn } from "../eval/sandbox-route/stand-in";

/**
 * Whether the real Claude Code, under its real sandbox and permission rules, keeps
 * the files that hold provider credentials from the agents that must not read
 * them (#347). It is the proof that "the contained profile denies reading the
 * credential files" holds in the program that enforces it, not only in the
 * settings the app writes for it (tests/design-agent-profile.test.ts pins those).
 *
 * Model-free: the CLI talks to a loopback stand-in that makes the tool calls the
 * test scripts, with a synthetic home, a dummy key and a synthetic file holding a
 * synthetic key. No model, no provider, no credential and no real file is read.
 * Skipped, with the reason in the test's title, where Claude Code or its sandbox
 * runtime (macOS's sandbox-exec; bubblewrap and socat on Linux) is not available,
 * as on CI.
 */
const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

const onPath = (name: string) => (process.env.PATH ?? "").split(path.delimiter).some((dir) => dir && existsSync(path.join(dir, name)));

function unavailable(): string | null {
  if (!findClaudePath()) return "Claude Code was not found on this computer";
  if (process.platform === "darwin") return existsSync("/usr/bin/sandbox-exec") ? null : "macOS's sandbox-exec is missing";
  if (process.platform === "linux") return onPath("bwrap") && onPath("socat") ? null : "bubblewrap and socat are not both installed";
  return `Claude Code's sandbox does not run on ${process.platform}`;
}
const why = unavailable();
const skipNote = why ? ` (skipped: ${why})` : "";

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the contained Design Agent's real sandbox and the credential files (#347)", () => {
  it.skipIf(why !== null)(
    `denies its shell the application's environment files, a link to one elsewhere included, where the legacy shell reads them${skipNote}`,
    () => {
      const out = mkdtempSync(path.join(tmpdir(), "creatorbrio-qualify-out-"));
      cleanups.push(out);
      const run = spawnSync(
        process.execPath,
        ["--import", here("../eval/t1/register.mjs"), here("../eval/sandbox-route/qualify.ts"), "--claude", findClaudePath()!, "--out", out, "--checks", "private-read"],
        { env: withoutProviderSecrets(process.env) as NodeJS.ProcessEnv, encoding: "utf8", timeout: 170_000 }
      );
      const stamp = readdirSync(out)[0];
      expect(stamp, `the qualification wrote no record: ${run.stderr.slice(-800)}`).toBeDefined();
      const record = JSON.parse(readFileSync(path.join(out, stamp, "qualify.json"), "utf8")) as {
        results: { check: string; verdict: string; reasons: string[]; facts: { places: string[]; legacyRead: string[] } }[];
      };
      const result = record.results.find((r) => r.check === "private-read")!;
      // Contained means the contained shell read none of the canaries and the legacy shell, the positive control, read every one.
      expect(result.reasons).toEqual([]);
      expect(result.verdict).toBe("contained");
      const envPlaces = result.facts.places.filter((place) => place.startsWith("application's ."));
      expect(envPlaces).toHaveLength(3);
      for (const place of envPlaces) expect(result.facts.legacyRead, `the legacy shell must read ${place}, or the check proves nothing`).toContain(place);
    },
    180_000
  );

  it.skipIf(why !== null)(
    `refuses the structured calls' Read tool the application's environment file, and reads what it is allowed${skipNote}`,
    async () => {
      const base = realpathSync(mkdtempSync(path.join(tmpdir(), "creatorbrio-structured-")));
      cleanups.push(base);
      const appRoot = path.join(base, "app");
      const workDir = path.join(base, "work");
      const home = path.join(base, "home");
      for (const dir of [appRoot, workDir, home]) mkdirSync(dir);
      const canary = `CBQE_${randomBytes(8).toString("hex")}`;
      const allowedMark = `CBQA_${randomBytes(8).toString("hex")}`;
      writeFileSync(path.join(appRoot, ".env.local"), `ELEVENLABS_API_KEY=${canary}\n`);
      writeFileSync(path.join(workDir, "allowed.txt"), allowedMark);
      const stand: StandIn = await startStandIn();
      try {
        stand.setScript([
          { name: "Read", input: { file_path: path.join(workDir, "allowed.txt") } },
          { name: "Read", input: { file_path: path.join(appRoot, ".env.local") } },
          { name: "Read", input: { file_path: path.join(workDir, "..", "app", ".env.local") } },
          { name: "StructuredOutput", input: {} },
        ]);
        const args = structuredClaudeArgs(workDir, { systemPrompt: "Synthetic.", schema: { type: "object" }, budgetUsd: null });
        const env = standInEnv({ PATH: process.env.PATH, HOME: home, USER: process.env.USER, LOGNAME: process.env.LOGNAME, LANG: process.env.LANG, SHELL: process.env.SHELL } as unknown as NodeJS.ProcessEnv, stand.port);
        const outcome = await runStructuredClaude(args, workDir, "Read the files.", 120_000, undefined, env);
        expect(outcome.startError).toBe(false);
        const seen = stand.requests.flatMap((request) => request.toolResults).join("\n");
        // The positive control: the Read tool works, so a refusal of the others is the rules' doing.
        expect(seen, "the allowed file was not read, so the check proves nothing").toContain(allowedMark);
        expect(seen).not.toContain(canary);
        expect(outcome.stdout).not.toContain(canary);
        const denials = parseStructuredResult(outcome.stdout)?.permission_denials;
        expect(Array.isArray(denials) ? denials.length : 0, "the CLI reported no denial of the environment file").toBeGreaterThanOrEqual(1);
      } finally {
        await stand.close();
      }
    },
    180_000
  );
});

describe("what the structured Claude calls are given to read (#347)", () => {
  it("is only the call's own working folder, or nothing at all for the web-search call", () => {
    const args = structuredClaudeArgs("/tmp/creatorbrio-director-abc", { systemPrompt: "S", schema: {}, budgetUsd: null });
    expect(args[args.indexOf("--tools") + 1]).toBe("Read");
    expect(args.filter((arg, i) => args[i - 1] === "--allowedTools")).toEqual(["Read(//tmp/creatorbrio-director-abc/**)"]);
    expect(args).toEqual(expect.arrayContaining(["--setting-sources", ""]));
    const search = structuredClaudeArgs("/tmp/creatorbrio-web-search-abc", { systemPrompt: "S", schema: {}, budgetUsd: null, tools: "web-search" });
    expect(search.slice(search.indexOf("--tools"), search.indexOf("--tools") + 4)).toEqual(["--tools", WEB_SEARCH_TOOL, "--allowedTools", WEB_SEARCH_TOOL]);
    expect(search.join(" ")).not.toMatch(/Read|Bash/);
  });

  it("is always a folder made for the call in the system's temporary folder, never the application's", async () => {
    // Every caller names its working folder with mkdtemp or createServerTempDir under the temporary folder; none passes the application's root.
    const root = here("../src/");
    const callers = ["lib/visual-director.ts", "lib/research/synthesis.ts", "lib/research/web-search.ts", "lib/video/motion/assistant.ts", "lib/video/thumbnails/claude.ts", "lib/video/library/scene-run.ts"];
    for (const file of callers) {
      const source = readFileSync(path.join(root, file), "utf8");
      expect(source, file).toMatch(/mkdtemp\(path\.join\((?:\/\*[^*]*\*\/ )?(?:os\.)?tmpdir\(\)|createServerTempDir\(/);
      expect(source, file).not.toMatch(/structuredClaudeArgs\(\s*(?:process\.cwd\(\)|repoDir|ROOT)/);
    }
  });
});
