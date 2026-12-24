/**
 * What the one launcher of structured Claude calls promises whatever is sent
 * through it: its input is only text, and its answer arrives whole. A stub
 * stands in for the CLI.
 */
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { runStructuredClaude } from "@/lib/structured-claude";

let dir: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-structured-")));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});
async function answerOf(script: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const cli = path.join(dir, "claude");
  await writeFile(cli, `#!${process.execPath}\n${script}`, { mode: 0o755 });
  vi.stubEnv("CLAUDE_CLI_PATH", cli);
  return (await runStructuredClaude([], dir, "Look at @~/notes.txt now.", 20_000, undefined, env)).stdout;
}

it("has the CLI read no file that its input names, whatever environment a caller passes", async () => {
  const script = "process.stdin.resume(); process.stdout.write(String(process.env.CLAUDE_CODE_DISABLE_ATTACHMENTS));";
  expect(await answerOf(script)).toBe("1");
  expect(await answerOf(script, { ...process.env, CLAUDE_CODE_DISABLE_ATTACHMENTS: "0" })).toBe("1");
});

it("reads a letter whole that arrives in two pieces", async () => {
  const script = 'process.stdin.resume(); const b = Buffer.from("ferm\\u00e9e"); process.stdout.write(b.subarray(0, 5)); setTimeout(() => process.stdout.write(b.subarray(5)), 150);';
  expect(await answerOf(script)).toBe("ferm\u00e9e");
});
