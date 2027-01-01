#!/usr/bin/env node
// Stands in for the Claude CLI in the director's tests (#622): signed in with
// a plan, it reads its tool server from the arguments as the real one does,
// calls the tools its script names over HTTP, and answers as a stream of
// messages. What it was started with is written beside the script.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
  process.exit(0);
}
const script = new URL("./script.json", import.meta.url);
const after = (name) => args[args.indexOf(name) + 1];
const session = after(args.includes("--resume") ? "--resume" : "--session-id");
let input = "";
for await (const chunk of process.stdin) input += chunk;
appendFileSync(new URL("./started.jsonl", import.meta.url), `${JSON.stringify({ args, input, env: Object.keys(process.env), cwd: process.cwd() })}\n`);

const say = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const { studio } = JSON.parse(readFileSync(after("--mcp-config"), "utf-8")).mcpServers;
const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: studio.headers.Authorization.replace(/\$\{(\w+)\}/g, (_, name) => process.env[name] ?? "") };
let id = 0;
async function rpc(method, params) {
  const res = await fetch(studio.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
  const body = await res.text();
  const data = res.headers.get("content-type")?.includes("event-stream") ? body.split("\n").find((l) => l.startsWith("data: "))?.slice(6) : body;
  const message = JSON.parse(data);
  if (message.error) throw new Error(message.error.message);
  return message.result;
}

// Exactly what the CLI (2.1.358) answers when it has no such session, before it asked anything.
if (existsSync(new URL("./forgotten", import.meta.url)) && args.includes("--resume")) {
  say({ type: "result", subtype: "error_during_execution", duration_ms: 0, duration_api_ms: 0, is_error: true, num_turns: 0, stop_reason: null, session_id: session, total_cost_usd: 0, modelUsage: {}, permission_denials: [], errors: [`No conversation found with session ID: ${session}`], startup_failure_reason: "resume_target_not_found" });
  process.exit(1);
}
say({ type: "system", subtype: "init", session_id: session, apiKeySource: "none" });
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
const { tools } = await rpc("tools/list", {});
const stretches = JSON.parse(readFileSync(script, "utf-8"));
const n = readFileSync(new URL("./started.jsonl", import.meta.url), "utf-8").trim().split("\n").length - 1;
const { calls = [], text = "", usd = 1 } = stretches[n] ?? {};
for (const [name, given] of calls) {
  // `["limit", info]`: what the CLI says of the plan's limit.
  if (name === "limit") {
    say({ type: "rate_limit_event", rate_limit_info: given });
    await new Promise((r) => setTimeout(r, 300));
    continue;
  }
  // `["until", file]`: at work until the test writes the file beside the script.
  if (name === "until") {
    while (!existsSync(new URL(`./${given}`, import.meta.url))) await new Promise((r) => setTimeout(r, 100));
    continue;
  }
  if (!tools.some((t) => t.name === name)) throw new Error(`no tool ${name}`);
  say({ type: "assistant", message: { content: [{ type: "text", text: `Now ${name}.` }, { type: "tool_use", name: `mcp__studio__${name}` }] } });
  const answer = await rpc("tools/call", { name, arguments: given });
  appendFileSync(new URL("./answers.jsonl", import.meta.url), `${JSON.stringify({ name, refused: answer.isError === true, kinds: answer.content.map((c) => c.type), text: answer.content.filter((c) => c.type === "text").map((c) => c.text).join("\n") })}\n`);
}
say({ type: "assistant", message: { content: [{ type: "text", text }] } });
say({ type: "result", subtype: "success", is_error: false, result: text, total_cost_usd: usd, session_id: session });
