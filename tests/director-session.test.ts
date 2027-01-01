/**
 * The session and its way in (#622): what the Claude CLI is started with, that
 * only it reaches the tools and only while it works, and the whole way from a
 * person's start to the CLI calling tools over HTTP, with a program standing
 * in for the CLI. Also that what Claude can look up about its tools is true.
 */
import { createServer, type Server } from "node:http";
import { chmod, copyFile, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ getClaudePath: () => cli.path }));

import { forgetPlan } from "@/lib/claude-subscription";
import { answerMcp } from "@/lib/video/director/mcp";
import { estimatedUsd, runStretch, stretchArgs } from "@/lib/video/director/session";
import { TOOLS } from "@/lib/video/director/tools";
import { TIMELINE_OPS, TOPICS } from "@/lib/video/director/tools/help";
import { validateChangeSet, OP_NAMES } from "@/lib/video/production/changes/validate";
import { directorWorkspace, ID, type DirectorWorkspace } from "./helpers/director-fixtures";

const TOKEN = "t".repeat(43);
const rpc = (method: string, params: unknown = {}, headers: Record<string, string> = {}, id: number | null = 1) =>
  new Request("http://127.0.0.1:3000/api/video/director/mcp", { method: "POST", headers: { host: "127.0.0.1:3000", authorization: `Bearer ${TOKEN}`, ...headers }, body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }) });
const nobody = () => null;
const somebody = () => async (name: string) => ({ content: `ran ${name}` });

describe("the way in to Claude's tools", () => {
  it("is closed to everybody without this stretch's token, to other sites and to other names for this computer", async () => {
    expect((await answerMcp(rpc("tools/list"), nobody)).status).toBe(401);
    expect((await answerMcp(rpc("tools/list", {}, { authorization: "" }), somebody)).status).toBe(401);
    expect((await answerMcp(rpc("tools/list", {}, { host: "evil.example" }), somebody)).status).toBe(403);
    expect((await answerMcp(rpc("tools/list", {}, { origin: "https://evil.example" }), somebody)).status).toBe(403);
  });

  it("speaks the protocol as far as tools need it", async () => {
    expect(await (await answerMcp(rpc("initialize", { protocolVersion: "2025-06-18" }), somebody)).json()).toMatchObject({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } });
    expect((await answerMcp(rpc("notifications/initialized", {}, {}, null), somebody)).status).toBe(202);
    expect(await (await answerMcp(rpc("resources/list"), somebody)).json()).toMatchObject({ error: { code: -32601 } });
    const { result } = (await (await answerMcp(rpc("tools/list"), somebody)).json()) as { result: { tools: { name: string; inputSchema: { additionalProperties: boolean } }[] } };
    expect(result.tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(result.tools.every((t) => t.inputSchema.additionalProperties === false)).toBe(true);
  });

  it("answers a call at once and keeps it open while the tool works", async () => {
    let finish!: () => void;
    const res = await answerMcp(rpc("tools/call", { name: "render", arguments: {} }), () => async () => (await new Promise<void>((resolve) => (finish = resolve)), { content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } }], refused: true }));
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(": working\n\n");
    finish();
    const said = new TextDecoder().decode((await reader.read()).value);
    expect(JSON.parse(said.split("data: ")[1])).toMatchObject({ id: 1, result: { isError: true, content: [{ type: "image", data: "AAAA", mimeType: "image/jpeg" }] } });
  });
});

describe("what the session is started with", () => {
  it("has the studio's tools and web search, and nothing of the person's computer or settings", () => {
    const args = stretchArgs({ sessionId: "s", resume: false, capUsd: 12 }, "/x/mcp.json");
    const after = (name: string) => args[args.indexOf(name) + 1];
    expect(after("--tools")).toBe("WebSearch");
    expect(args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--permission-mode"))).toEqual(["mcp__studio", "WebSearch"]);
    expect([after("--permission-mode"), after("--setting-sources"), after("--mcp-config"), after("--max-budget-usd"), after("--session-id")]).toEqual(["dontAsk", "", "/x/mcp.json", "12.00", "s"]);
    expect(args).toContain("--strict-mcp-config");
    expect(args.join(" ")).not.toMatch(/dangerously|bypass/);
    expect(stretchArgs({ sessionId: "s", resume: true, capUsd: 1 }, "x").slice(-2)).toEqual(["--resume", "s"]);
  });
});

describe("what an answer is counted at before the session says what it cost", () => {
  it("counts what was read, kept and written at its own price", () => {
    const usage = { input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 2_000_000, cache_creation: { ephemeral_1h_input_tokens: 1_000_000 }, output_tokens: 999_000 };
    // 4 read new, 0.20 read again, 5 and 8 kept for five minutes and an hour, 20 written with what was thought.
    expect(estimatedUsd({ usage, content: [] })).toBeCloseTo(37.2, 6);
    // Written is counted from the words when the CLI counted before they were there, and never as nothing.
    expect(estimatedUsd({ usage: { output_tokens: 1 }, content: [{ type: "text", text: "x".repeat(35_000) }] })).toBeGreaterThan(0.2);
    expect(estimatedUsd(undefined)).toBeCloseTo(0.02, 3);
  });
});

describe("the whole way through the CLI", () => {
  let dir: string;
  let server: Server;
  let origin: string;
  let ws: DirectorWorkspace;
  const lines = async (name: string) => (await readFile(path.join(dir, name), "utf-8")).trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);

  beforeEach(async () => {
    forgetPlan();
    dir = await realpath(await mkdtemp(path.join(tmpdir(), "cb-fake-cli-")));
    cli.path = path.join(dir, "fake-director-cli.mjs");
    await copyFile(path.join(__dirname, "helpers/fake-director-cli.mjs"), cli.path);
    await chmod(cli.path, 0o755);
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const answer = await answerMcp(new Request(`${origin}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: Buffer.concat(chunks) }), (t) => ws.directors.toolsOf(t));
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      if (answer.body) for await (const c of answer.body as unknown as AsyncIterable<Uint8Array>) res.write(c);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await ws?.dispose();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  it("makes its changes through the tools, in one session over two stretches", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "synthetic");
    vi.stubEnv("ELEVENLABS_API_KEY", "synthetic");
    ws = await directorWorkspace({ run: runStretch });
    const film = ws.film.slice(0, 8);
    await writeFile(
      path.join(dir, "script.json"),
      JSON.stringify([
        { calls: [["studio_overview", {}], ["read_film", { film }], ["write_part", { part: { id: "open", title: "Open", beats: [{ say: "They left it open.", pictures: [{ film, from: 20.3, sound: "silent" }] }] } }]], text: "WAIT", usd: 1.5 },
        { calls: [["read_video", {}], ["nothing_like_this", {}]].slice(0, 1), text: "WAIT", usd: 2 },
      ])
    );
    await ws.create();
    await ws.directors.begin(ID, { task: "make", instruction: "A short video.", format: "youtube", length: null, narrated: true, source: { collectionId: "fixture-shorts", mediaIds: [ws.film] }, rules: [] }, { allowanceUsd: 30, narrationCharacters: 100, origin });
    await vi.waitFor(async () => expect((await ws.files.read(ID))!.state).toBe("waiting"), { timeout: 20_000 });
    await ws.directors.settled(ID);
    await ws.directors.say(ID, "How does it look?", {}, origin);
    await vi.waitFor(async () => expect((await lines("started.jsonl")).length).toBe(2), { timeout: 20_000 });
    await ws.directors.settled(ID);

    const [first, second] = (await lines("started.jsonl")) as { args: string[]; input: string; env: string[]; cwd: string }[];
    expect(first.env).not.toContain("ANTHROPIC_API_KEY");
    expect(first.env).not.toContain("ELEVENLABS_API_KEY");
    expect(first.cwd).toBe(path.join(ws.dir, "data/video-director", ID, "work"));
    expect(second.args.slice(-2)).toEqual(["--resume", first.args.at(-1)]);
    expect(second.input).toContain("How does it look?");
    const answers = (await lines("answers.jsonl")) as { name: string; refused: boolean }[];
    expect(answers.map((a) => [a.name, a.refused])).toEqual([["studio_overview", false], ["read_film", false], ["write_part", false], ["read_video", false]]);
    expect((await ws.doc()).storyboard?.scenes.map((s) => s.id)).toEqual(["open"]);
    const view = (await ws.directors.view(ID))!;
    expect(view.spent.usd).toBe(2);
    expect(view.activity.some((a) => a.kind === "thought" && a.text === "Now read_film.")).toBe(true);
    // The token is in no file, and the session's tool settings are gone.
    expect((await readdir(path.join(ws.dir, "data/video-director", ID))).filter((n) => n.startsWith("mcp-"))).toEqual([]);
    vi.unstubAllEnvs();
  });

  it("goes on with a video whose session the CLI has forgotten, and never says that nobody is signed in", async () => {
    ws = await directorWorkspace({ run: runStretch });
    await writeFile(path.join(dir, "script.json"), JSON.stringify([{ calls: [["notes", { text: "The idea: the door." }]], text: "WAIT", usd: 1 }, {}, { calls: [["read_video", {}]], text: "Here again.", usd: 1 }]));
    await ws.create();
    await ws.directors.begin(ID, { task: "help", instruction: "Help.", format: "youtube", length: null, narrated: true, source: null, rules: [] }, { allowanceUsd: 30, narrationCharacters: 0, origin });
    await ws.directors.say(ID, "Hello.", {}, origin);
    await vi.waitFor(async () => expect((await ws.files.read(ID))!.state).toBe("waiting"), { timeout: 20_000 });
    await ws.directors.settled(ID);
    await writeFile(path.join(dir, "forgotten"), "");
    await ws.directors.say(ID, "Are you there?", {}, origin);
    await vi.waitFor(async () => expect((await ws.files.read(ID))!.messages.at(-1)?.text).toBe("Here again."), { timeout: 20_000 });
    await ws.directors.settled(ID);
    expect(await ws.files.read(ID)).toMatchObject({ held: null, state: "waiting" });
    const started = (await lines("started.jsonl")) as { args: string[]; input: string }[];
    expect(started.map((s) => s.args.includes("--resume"))).toEqual([false, true, false]);
    expect(started[2].input).toContain("The idea: the door.");
    expect(started[2].input).toContain("Are you there?");
  });

  it("ends a stretch under way when the plan is nearly used and paid usage would follow, before the next answer", async () => {
    ws = await directorWorkspace({ run: runStretch });
    await writeFile(path.join(dir, "script.json"), JSON.stringify([{ calls: [["studio_overview", {}], ["limit", { status: "allowed_warning", overageStatus: "allowed", isUsingOverage: false, resetsAt: Date.now() / 1000 + 3600 }], ["read_video", {}]], text: "WAIT", usd: 1 }]));
    await ws.create();
    await ws.directors.begin(ID, { task: "make", instruction: "A short video.", format: "youtube", length: null, narrated: true, source: null, rules: [] }, { allowanceUsd: 30, narrationCharacters: 0, origin });
    await vi.waitFor(async () => expect((await ws.files.read(ID))!.state).toBe("held"), { timeout: 20_000 });
    await ws.directors.settled(ID);
    expect((await ws.files.read(ID))!.held?.code).toBe("paid_usage");
    expect((await lines("answers.jsonl")).map((a) => a.name)).toEqual(["studio_overview"]);
    expect(await lines("started.jsonl")).toHaveLength(1);
  });

  it("works on when the plan is nearly used and nothing paid can follow", async () => {
    ws = await directorWorkspace({ run: runStretch });
    await writeFile(path.join(dir, "script.json"), JSON.stringify([{ calls: [["limit", { status: "allowed_warning", overageStatus: "rejected", isUsingOverage: false, resetsAt: Date.now() / 1000 + 3600 }], ["read_video", {}]], text: "WAIT", usd: 1 }]));
    await ws.create();
    await ws.directors.begin(ID, { task: "make", instruction: "A short video.", format: "youtube", length: null, narrated: true, source: null, rules: [] }, { allowanceUsd: 30, narrationCharacters: 0, origin });
    await vi.waitFor(async () => expect((await ws.files.read(ID))!.state).toBe("waiting"), { timeout: 20_000 });
    expect((await lines("answers.jsonl")).map((a) => a.name)).toEqual(["read_video"]);
  });
});

describe("what Claude can look up", () => {
  it("names only operations the engine has, each in a form it takes", () => {
    expect(TIMELINE_OPS.filter((op) => !(OP_NAMES as readonly string[]).includes(op))).toEqual([]);
    const made = TOPICS.timeline
      .split("\n")
      .flatMap((l) => l.match(/^\{"op".*\}|(?<=, )\{"op".*?"\}/g) ?? [])
      .flatMap((l) => l.split(/(?<=\}), (?=\{"op")/))
      .map((l) =>
        l
          .replace(/"the film's name"/, `"${"a".repeat(64)}"`)
          .replace(/"in" or "out"/, '"in"')
          .replace(/"note" or "question"/, '"note"')
          .replace(/all of its parameters/, "{}")
          .replace(/"the part, or null"|"the part"/, '"part"')
          .replace(/"\.\.\."/g, '"x1"')
          .replace(/"optional"/, '"t-images"')
      );
    expect(made.length).toBeGreaterThan(10);
    for (const text of made) {
      const op = JSON.parse(text) as { op: string };
      const read = validateChangeSet({ id: "cs-1", baseRevision: 0, at: "2027-01-01T00:00:00.000Z", by: "agent", runId: "dir-1", summary: "x", ops: [op] });
      expect(read.ok ? [] : read.issues, text).toEqual([]);
    }
    expect(new Set(made.map((m) => (JSON.parse(m) as { op: string }).op))).toEqual(new Set(TIMELINE_OPS));
  });

  it("promises no tool there is not", () => {
    const names = new Set(TOOLS.map((t) => t.name));
    const said = [...TOOLS.map((t) => t.description), ...Object.values(TOPICS)].join("\n");
    const meant = said.match(/\b(?:list|read|find|search|look_at|listen_to|write|revise|arrange|lay|set|edit|record|preview|make|ask|accept|keep|tell|choose|thumbnail)_[a-z_]+\b/g) ?? [];
    expect(meant.filter((n) => !names.has(n))).toEqual([]);
  });
});
