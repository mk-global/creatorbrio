#!/usr/bin/env node
// Stands in for the Claude CLI in the tests of its conversations (#634):
// signed in with a plan, it reads its tool server from the arguments as the
// real one does, calls the tools its script names over HTTP, and answers as a
// stream of messages. What it was started with is written beside the script.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
  process.exit(0);
}
const beside = (name) => new URL(`./${name}`, import.meta.url);
const after = (name) => args[args.indexOf(name) + 1];
const session = after(args.includes("--resume") ? "--resume" : "--session-id");
let input = "";
for await (const chunk of process.stdin) input += chunk;
const config = JSON.parse(readFileSync(after("--mcp-config"), "utf-8")).mcpServers;
const [[name, server]] = Object.entries(config);
appendFileSync(beside("started.jsonl"), `${JSON.stringify({ args, input, env: process.env, cwd: process.cwd(), token: server.headers.Authorization.slice(7) })}\n`);

const say = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", ...server.headers };
let id = 0;
async function rpc(method, params) {
  const res = await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
  const body = await res.text();
  const data = res.headers.get("content-type")?.includes("event-stream") ? body.split("\n").find((l) => l.startsWith("data: "))?.slice(6) : body;
  const message = JSON.parse(data);
  if (message.error) throw new Error(message.error.message);
  return message.result;
}

// Exactly what the CLI (2.1.358) answers when it has no such session, before it asked anything.
if (existsSync(beside("forgotten")) && args.includes("--resume")) {
  say({ type: "result", subtype: "error_during_execution", duration_ms: 0, duration_api_ms: 0, is_error: true, num_turns: 0, stop_reason: null, session_id: session, total_cost_usd: 0, modelUsage: {}, permission_denials: [], errors: [`No conversation found with session ID: ${session}`], startup_failure_reason: "resume_target_not_found" });
  process.exit(1);
}
say({ type: "system", subtype: "init", session_id: session, apiKeySource: "none" });
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
const { tools } = await rpc("tools/list", {});
const stretches = JSON.parse(readFileSync(beside("script.json"), "utf-8"));
const n = readFileSync(beside("started.jsonl"), "utf-8").trim().split("\n").length - 1;
const { calls = [], text = "", usd = 1, unreached = false } = stretches[n] ?? {};
// What the CLI (2.1.358) says when nothing answers it: words of its own in Claude's place, and a result that is no answer.
if (unreached) {
  const words = "API Error: Connection refused (ECONNREFUSED)";
  say({ type: "assistant", message: { id: `none-${n}`, model: "<synthetic>", content: [{ type: "text", text: words }] } });
  say({ type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", api_error_status: null, result: words, total_cost_usd: 0, session_id: session });
  process.exit(1);
}
// Ids saved earlier in the script: `$0` is the first.
const saved = existsSync(beside("saved.json")) ? JSON.parse(readFileSync(beside("saved.json"), "utf-8")) : [];
const filled = (v) => JSON.parse(JSON.stringify(v).replace(/\$(\d)/g, (_, i) => saved[i] ?? ""));
let answers = 0;
const answer = (content) => say({ type: "assistant", message: { id: `${session}-${n}-${++answers}`, content } });
for (const [what, given] of calls) {
  // `["until", file]`: at work until the test writes the file beside the script.
  if (what === "until") {
    say({ type: "stream_event", event: { type: "message_start" } });
    say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Half a sen" } } });
    while (!existsSync(beside(given))) await new Promise((r) => setTimeout(r, 50));
    continue;
  }
  // `["own", { name, input, gives }]`: a tool of the CLI's own.
  if (what === "own") {
    const use = `use-${n}-${answers}`;
    answer([{ type: "tool_use", id: use, name: given.name, input: given.input }]);
    say({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: use, content: given.gives ?? "" }] } });
    continue;
  }
  // `["say", text]`: something it says before it goes on.
  if (what === "say") {
    answer([{ type: "text", text: given }]);
    continue;
  }
  if (!tools.some((t) => t.name === what)) throw new Error(`no tool ${what}`);
  answer([{ type: "text", text: `Now ${what}.` }, { type: "tool_use", name: `mcp__${name}__${what}`, input: {} }]);
  const got = await rpc("tools/call", { name: what, arguments: filled(given) });
  const words = got.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  const made = /^Saved (\S+) "/.exec(words)?.[1];
  if (made) {
    saved.push(made);
    (await import("node:fs")).writeFileSync(beside("saved.json"), JSON.stringify(saved));
  }
  appendFileSync(beside("answers.jsonl"), `${JSON.stringify({ name: what, refused: got.isError === true, kinds: got.content.map((c) => c.type), text: words })}\n`);
}
answer([{ type: "text", text }]);
say({ type: "result", subtype: "success", is_error: false, result: text, total_cost_usd: usd, session_id: session });
