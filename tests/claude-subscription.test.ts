/**
 * Calls that may use the person's Claude subscription and nothing else (#528),
 * through a stand-in for the CLI that writes down how it was started.
 */
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetPlan, onSubscription, subscriptionEnv } from "@/lib/claude-subscription";
import { claudeMotionCaller, type CallUsage } from "@/lib/video/motion/assistant";

const PLAN = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max", apiKeySource: null };
const INIT = { type: "system", subtype: "init", apiKeySource: "none" };
const DONE = { type: "result", is_error: false, total_cost_usd: 0.42, structured_output: { said: "yes" } };
const limit = (info: Record<string, unknown>) => ({ type: "rate_limit_event", rate_limit_info: { status: "allowed", overageStatus: "rejected", isUsingOverage: false, resetsAt: Date.now() / 1000 + 3600, ...info } });

let dir: string;
const play = async (status: unknown, messages: unknown[], hold = false) => {
  await writeFile(path.join(dir, "status.json"), typeof status === "string" ? status : JSON.stringify(status));
  await writeFile(path.join(dir, "messages.json"), JSON.stringify({ messages, hold }));
  await writeFile(path.join(dir, "started.jsonl"), "");
};
const started = async () => (await readFile(path.join(dir, "started.jsonl"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; env: Record<string, string> });
const modelCalls = async () => (await started()).filter((s) => s.args[0] !== "auth");
const used: CallUsage[] = [];
const ask = () => claudeMotionCaller()({ system: "s", schema: { type: "object" }, input: "x", files: new Map(), effort: "low", signal: new AbortController().signal, used: (u) => void used.push(u) });

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-subscription-"));
  const cli = path.join(dir, "claude.cjs");
  await writeFile(
    cli,
    `#!${process.execPath}
const fs = require("node:fs");
const at = (name) => ${JSON.stringify(dir)} + "/" + name;
fs.appendFileSync(at("started.jsonl"), JSON.stringify({ args: process.argv.slice(2), env: process.env }) + "\\n");
if (process.argv[2] === "auth") {
  process.stdout.write(fs.readFileSync(at("status.json"), "utf8"));
} else {
  const { messages, hold } = JSON.parse(fs.readFileSync(at("messages.json"), "utf8"));
  // In pieces that end inside a message, as a pipe gives them.
  const all = Buffer.from(messages.map((m) => JSON.stringify(m)).join("\\n") + "\\n");
  for (let i = 0; i < all.length; i += 7) process.stdout.write(all.subarray(i, i + 7));
  if (hold) setTimeout(() => {}, 60000);
}
`
  );
  await chmod(cli, 0o755);
  vi.stubEnv("CLAUDE_CLI_PATH", cli);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  forgetPlan();
  used.length = 0;
});

describe("a call on the subscription", () => {
  it("is made, and says what it used at list prices", async () => {
    await play(PLAN, [INIT, { type: "user", message: "ä".repeat(3_000) }, limit({}), DONE]);
    expect(await ask()).toEqual({ said: "yes" });
    expect(used).toEqual([{ estimatedUsd: 0.42 }]);
    const [call] = await modelCalls();
    expect(call.args.join(" ")).toContain("--output-format stream-json --verbose");
    expect(call.args[call.args.indexOf("--max-budget-usd") + 1]).toBe("2");
    expect(call.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe("32000");
    expect(call.args).not.toContain("--fallback-model");
  });

  it("carries nothing that chooses another account, provider or address", async () => {
    const others = { ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ANTHROPIC_PROFILE: "p", ANTHROPIC_CUSTOM_HEADERS: "h", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CODE_USE_FOUNDRY: "1", CLAUDE_CODE_OAUTH_TOKEN: "o", AWS_BEARER_TOKEN_BEDROCK: "b" };
    for (const [name, value] of Object.entries(others)) vi.stubEnv(name, value);
    try {
      await play(PLAN, [INIT, DONE]);
      await ask();
      const all = await started();
      expect(all).toHaveLength(2);
      for (const { env } of all) for (const name of Object.keys(others)) expect(env, name).not.toHaveProperty(name);
      expect(subscriptionEnv({ PATH: "/bin", HOME: "/h", ANTHROPIC_ANYTHING_NEW: "x" } as never)).toEqual({ PATH: "/bin", HOME: "/h" });
    } finally {
      for (const name of Object.keys(others)) vi.stubEnv(name, undefined as never);
    }
  });

  it("is never started without a claude.ai plan", async () => {
    for (const status of [{ ...PLAN, loggedIn: false }, { ...PLAN, authMethod: "api_key", apiKeySource: "ANTHROPIC_API_KEY" }, { ...PLAN, authMethod: "oauth_token" }, { ...PLAN, apiProvider: "bedrock" }, { ...PLAN, subscriptionType: null }, { ...PLAN, apiKeySource: "/login managed key" }, "not json", ""]) {
      await play(status, [INIT, DONE]);
      await expect(ask(), JSON.stringify(status)).rejects.toMatchObject({ code: "no_subscription" });
      expect(await modelCalls()).toHaveLength(0);
    }
    expect(used).toEqual([]);
    expect(await onSubscription({ PATH: "/nowhere" } as never)).toBe(false);
  });

  it("is stopped when it says that it runs on a key, and its answer is not taken", async () => {
    await play(PLAN, [{ ...INIT, apiKeySource: "/login managed key" }], true);
    await expect(ask()).rejects.toMatchObject({ code: "no_subscription" });
    await play(PLAN, [DONE]);
    await expect(ask()).rejects.toMatchObject({ code: "no_subscription" });
    expect(used).toEqual([{ estimatedUsd: null }, { estimatedUsd: null }]);
  });

  it("is stopped as soon as paid extra usage is used, and none follows until the plan resets", async () => {
    await play(PLAN, [INIT, limit({ status: "rejected", overageStatus: "allowed", isUsingOverage: true })], true);
    await expect(ask()).rejects.toMatchObject({ code: "plan_limit" });
    await play(PLAN, [INIT, DONE]);
    await expect(ask()).rejects.toMatchObject({ code: "plan_limit" });
    expect(await started()).toHaveLength(0);
    expect(used).toEqual([{ estimatedUsd: null }]);
  });

  it("stops before the plan's limit only while extra usage could follow it", async () => {
    await play(PLAN, [INIT, limit({ status: "allowed_warning" }), DONE]);
    await ask();
    await expect(ask()).resolves.toEqual({ said: "yes" });
    await play(PLAN, [INIT, limit({ status: "allowed_warning", overageStatus: "allowed" }), DONE]);
    await ask();
    await expect(ask()).rejects.toMatchObject({ code: "plan_limit" });
    expect(await modelCalls()).toHaveLength(1);
  });
});
