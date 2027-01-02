/**
 * The engine of a lasting conversation with Claude (#634), without Claude: a
 * stand-in plays each stretch. What must hold however a stretch ends: nothing
 * the person said is lost, what was used is counted, and it only goes on when
 * something allows it.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, chmod, mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { confine } from "@/lib/claude-session/confined";
import { estimatedUsd } from "@/lib/claude-session/prices";
import { Sessions, type Bench, type Host } from "@/lib/claude-session/sessions";
import { SessionStore } from "@/lib/claude-session/store";
import { stretchArgs, stretchEnv, type RunStretch, type StretchEnd, type StretchRequest } from "@/lib/claude-session/stretch";
import { inputOf, words, type Tool } from "@/lib/claude-session/tool";
import { newSession, SESSION_LIMITS, type SessionRecord } from "@/lib/claude-session/types";
import { currentProcess } from "@/lib/video/process-owner";

const ID = "talk-1";
const ORIGIN = "http://127.0.0.1:3000";
type Play = (r: StretchRequest, call: (name: string, args?: unknown) => Promise<string>) => Promise<StretchEnd>;
const turn = (text: string, usd = 1): StretchEnd => ({ how: "turn", text, usd, begun: true });

let root: string;
let store: SessionStore<SessionRecord>;
let made: string[];
let asked: StretchRequest[];
const open: Array<Sessions<SessionRecord, null>> = [];

const tools: Tool<null>[] = [
  { name: "make", description: "", changes: true, input: inputOf({ what: words("") }), doing: () => "Making it", run: async (_d, a) => (made.push(String(a.what)), "made") },
  { name: "look", description: "", input: inputOf({}), doing: () => null, run: async () => "seen" },
];
const spec = { prompt: "p", model: "claude-opus-5-6", effort: "high", server: { name: "talk", path: "/mcp" }, builtIn: [], allowed: [] };

function sessions(plays: Play[], host: Partial<Host<SessionRecord, null>> = {}, waits: number[] = [0, 0, 0]) {
  const run: RunStretch = async (r) => {
    asked.push(r);
    const play = plays[asked.length - 1];
    if (!play) throw new Error("one stretch too many");
    return play(r, async (name, args = {}) => {
      const answer = await all.servedTo(r.token)!.call(name, args);
      return typeof answer.content === "string" ? answer.content : answer.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
    });
  };
  const bench = async (): Promise<Bench<SessionRecord, null>> => ({ spec, workDir: path.join(root, ID, "files"), tools, desk: null, opening: async (r) => `OPENING ${r.messages.filter((m) => !m.waiting).map((m) => m.text).join("|")} ${r.notes}` });
  const all: Sessions<SessionRecord, null> = new Sessions(store, { log: "talk", inWords: (m) => `SAID ${m.text}`, goOn: "GO ON", bench, ...host }, { run, retryWaitsMs: waits });
  open.push(all);
  return all.seenAt(ORIGIN);
}
const begin = async (all: Sessions<SessionRecord, null>, allowanceUsd = 20) => all.create(newSession(ID, "session-1", new Date().toISOString(), allowanceUsd) as SessionRecord);
const now = async () => (await store.read(ID))!;
/** Claude gave another answer, so what it was given has reached it. */
const answers = (r: StretchRequest, n: number, usd = 0.1) => r.onAnswer(`a${n}`, usd);

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "cb-session-")));
  store = new SessionStore(root);
  made = [];
  asked = [];
});
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.shutdown()));
  await rm(root, { recursive: true, force: true });
});

describe("a conversation", () => {
  it("begins with what there is to know, goes on in the same session, and waits for the person", async () => {
    const all = sessions([async (r, call) => (answers(r, 1), await call("make", { what: "one" }), answers(r, 2), turn("Done.")), async (r) => (answers(r, 1), turn("Again.", 2))]);
    await begin(all);
    await all.say(ID, "Make one.");
    await all.settled(ID);
    expect(made).toEqual(["one"]);
    expect(await now()).toMatchObject({ state: "waiting", spent: { usd: 1 }, messages: [{ from: "person", text: "Make one." }, { from: "claude", text: "Done." }] });
    await all.say(ID, "And now?");
    await all.settled(ID);
    expect(asked.map((r) => [r.resume, r.sessionId, r.input])).toEqual([[false, "session-1", "OPENING  \n\n---\n\nSAID Make one."], [true, "session-1", "SAID And now?"]]);
    expect((await now()).spent.usd).toBe(2);
    expect((await store.activity(ID)).map((a) => a.text)).toContain("Making it");
  });

  it("hands over what is said meanwhile with the next tool's answer", async () => {
    let answer = "";
    const all = sessions([async (r, call) => {
      answers(r, 1);
      await all.say(ID, "In blue, please.");
      answer = await call("look");
      answers(r, 2);
      return turn("In blue.");
    }]);
    await begin(all);
    await all.say(ID, "Make one.");
    await all.settled(ID);
    expect(answer).toMatch(/^seen\n[^]*\nSAID In blue, please\.$/);
    expect((await now()).messages.some((m) => m.waiting)).toBe(false);
  });

  it("says again what a broken stretch may not have heard", async () => {
    const all = sessions([async () => ({ how: "broke", usd: null, begun: false }), async (r) => (answers(r, 1), turn("Here."))]);
    await begin(all);
    await all.say(ID, "Hello.");
    await all.settled(ID);
    expect(asked[1].input).toContain("SAID Hello.");
    expect(asked[1].sessionId).not.toBe("session-1");
    expect((await now()).state).toBe("waiting");
  });

  it("starts anew from what was kept when Claude Code has forgotten the session", async () => {
    const all = sessions([async (r) => (answers(r, 1), turn("Blue.", 3)), async () => ({ how: "lost", usd: null, begun: false }), async (r) => (answers(r, 1), turn("Yes.", 0.5))]);
    await begin(all);
    await all.say(ID, "Which colour?");
    await all.settled(ID);
    await store.update(ID, (r) => void (r.notes = "NOTES"));
    await all.say(ID, "Sure?");
    await all.settled(ID);
    expect(asked[2].resume).toBe(false);
    expect(asked[2].input).toBe("OPENING Which colour?|Blue. NOTES\n\n---\n\nSAID Sure?");
    expect((await now()).spent.usd).toBe(3.5);
  });
});

describe("when it may not go on", () => {
  it("stops at once when the person says so, counts what was used, and goes on when they say so", async () => {
    let working = () => {};
    const began = new Promise<void>((resolve) => (working = resolve));
    const all = sessions([
      (r) => new Promise((resolve) => {
        answers(r, 1, 0.7);
        r.signal.addEventListener("abort", () => resolve({ how: "stopped", usd: null, begun: true }));
        working();
      }),
      async (r) => (answers(r, 1), turn("On it.")),
    ]);
    await begin(all);
    await all.say(ID, "Make one.");
    await began;
    expect(all.standing(await now())).toMatchObject({ state: "working", working: true });
    await all.stop(ID);
    expect(await now()).toMatchObject({ state: "stopped", spent: { usd: 0.7 } });
    await all.goOn(ID);
    await all.settled(ID);
    expect(asked[1]).toMatchObject({ resume: true });
    expect(asked[1].input).toContain("GO ON");
  });

  it("rests at the plan's limit and goes on by itself, with what was said meanwhile", async () => {
    const all = sessions([async (r) => (answers(r, 1), { how: "plan_limit", usd: 1, begun: true, until: Date.now() - 3_600_000 }), async (r) => (answers(r, 1), turn("Back."))], {}, [0, 30, 0]);
    await begin(all);
    await all.say(ID, "Make one.");
    await expect.poll(async () => (await now()).messages.at(-1)?.text, { timeout: 5_000 }).toBe("Back.");
  });

  it("never goes on by itself at the edge of paid usage, nor when it is allowed no more", async () => {
    const all = sessions([async (r) => (answers(r, 1), { how: "refused", code: "paid_usage", usd: 1, begun: true }), async (r) => (answers(r, 1), { how: "cap", usd: 2, begun: true })]);
    await begin(all, 2);
    await all.say(ID, "Make one.");
    await all.settled(ID);
    expect((await now()).held).toMatchObject({ code: "paid_usage", until: null });
    await all.goOn(ID);
    await all.settled(ID);
    expect((await now()).held).toMatchObject({ code: "allowance" });
    await expect(all.goOn(ID)).rejects.toMatchObject({ code: "invalid" });
    expect(asked).toHaveLength(2);
  });

  it("keeps what the person allows in one step with going on, or not at all, and begins without a word when there is none", async () => {
    const all = sessions([async (r) => (answers(r, 1), turn("Made it.")), async (r) => (answers(r, 2), turn("More."))]);
    await begin(all, 0);
    await expect(all.goOn(ID, { change: (r) => void (r.notes = "changed") })).rejects.toMatchObject({ code: "invalid" });
    expect(await now()).toMatchObject({ notes: "", spent: { allowanceUsd: 0 }, state: "waiting" });
    await all.goOn(ID, { tell: null, change: (r) => void (r.spent.allowanceUsd = 5) });
    await all.settled(ID);
    expect(asked[0]).toMatchObject({ input: "OPENING  ", capUsd: 5 });
    await all.goOn(ID, { tell: "PRESSED", change: (r) => void (r.notes = "changed") });
    await all.settled(ID);
    expect(asked[1].input).toBe("PRESSED");
    expect((await now()).notes).toBe("changed");
  });

  it("gives up after several failures, and a new try begins with a new session at the end", async () => {
    const broke: Play = async (r) => (answers(r, 1), { how: "broke", usd: null, begun: true });
    const all = sessions([broke, broke, broke, broke]);
    await begin(all);
    await all.say(ID, "Make one.");
    await all.settled(ID);
    expect((await now()).held?.code).toBe("failed");
    expect(asked.map((r) => r.resume)).toEqual([false, true, true, false]);
  });

  it("keeps its session through a time in which Claude cannot be reached", async () => {
    const outside: Play = async () => ({ how: "broke", outside: true, usd: null, begun: false });
    const all = sessions([async (r) => (answers(r, 1), turn("Yes.")), outside, outside, outside, outside, async (r) => (answers(r, 1), turn("Here again."))]);
    await begin(all);
    await all.say(ID, "Are you there?");
    await all.settled(ID);
    await all.say(ID, "And now?");
    await all.settled(ID);
    expect((await now()).held?.code).toBe("failed");
    await all.goOn(ID);
    await all.settled(ID);
    expect(asked.slice(1).map((r) => [r.resume, r.sessionId])).toEqual(Array(5).fill([true, "session-1"]));
    expect(asked.at(-1)!.input).toContain("And now?");
    expect((await now()).messages.at(-1)!.text).toBe("Here again.");
  });

  it("says to the person what is an answer, also when Claude went on after it, and notes what is a word on the way", async () => {
    const long = "A paragraph of an answer. ".repeat(100).trim();
    const all = sessions([async (r) => (answers(r, 1), r.onThought("Looking."), r.onThought(long), answers(r, 2), turn("Done."))]);
    await begin(all);
    await all.say(ID, "Explain it.");
    await all.settled(ID);
    expect((await now()).messages.map((m) => m.text)).toEqual(["Explain it.", long, "Done."]);
    expect((await store.activity(ID)).map((a) => a.text)).toEqual(["Looking."]);
  });

  it("tells Claude when it repeats itself, and stops it when that does not help", async () => {
    const heard: string[] = [];
    const all = sessions([async (r, call) => {
      answers(r, 1);
      for (let i = 0; i < 8; i++) heard.push(await call("look").catch(() => "stopped"));
      return { how: "stopped", usd: null, begun: true };
    }]);
    await begin(all);
    await all.say(ID, "Look.");
    await all.settled(ID);
    expect([heard[1], heard[7]]).toEqual(["seen", "stopped"]);
    expect(heard[2]).toContain("3 times");
    expect((await now()).held?.code).toBe("repeating");
  });

  it("goes by the work itself where that can be asked: a tool that may change something and did not is a repetition, and no reason to try again", async () => {
    let work = "as it was";
    const bench = async (): Promise<Bench<SessionRecord, null>> => ({ spec, workDir: path.join(root, ID, "files"), tools, desk: null, opening: async () => "OPENING", stamp: async () => work });
    const heard: string[] = [];
    const circles = sessions([async (r, call) => {
      answers(r, 1);
      for (let i = 0; i < 10; i++) {
        // What did change is not a repetition.
        if (i === 2) work = "another";
        heard.push(await call("make", { what: "it" }).catch(() => "stopped"));
      }
      return { how: "stopped", usd: null, begun: true };
    }], { bench });
    await begin(circles);
    await circles.say(ID, "Finish.");
    await circles.settled(ID);
    expect(heard.slice(0, 4)).toEqual(["made", "made", "made", "made"]);
    expect(heard[4]).toContain("3 times");
    expect(heard[9]).toBe("stopped");
    expect((await now()).held?.code).toBe("repeating");

    asked = [];
    const broke: Play = async (r, call) => (answers(r, 1), await call("make", { what: "it" }), { how: "broke", usd: null, begun: true });
    const failing = sessions([broke, broke, broke, broke], { bench });
    await failing.goOn(ID);
    await failing.settled(ID);
    expect((await now()).held?.code).toBe("failed");
    expect(asked).toHaveLength(4);
  });

  it("is not worked on by two servers, and is taken over from one that is gone", async () => {
    const all = sessions([async (r) => (answers(r, 1), turn("Mine."))]);
    await begin(all);
    const other = { ...currentProcess(), instance: "other" };
    await store.claim(ID, other);
    await store.update(ID, (r) => void Object.assign(r, { state: "working", owner: other }));
    await expect(all.say(ID, "Hello.")).rejects.toMatchObject({ code: "elsewhere" });
    await expect(all.change(ID, (r) => void (r.notes = "Over it."))).rejects.toMatchObject({ code: "elsewhere" });
    expect((await now()).notes).toBe("");
    const gone = { ...other, pid: 2 ** 22 + 1 };
    await store.release(ID, "other");
    await store.claim(ID, gone);
    await store.update(ID, (r) => void (r.owner = gone));
    expect(all.standing(await now())).toMatchObject({ state: "held", working: false, held: { code: "interrupted" } });
    await all.say(ID, "Hello.");
    await all.settled(ID);
    expect((await now()).messages.at(-1)?.text).toBe("Mine.");
  });
});

describe("the record", () => {
  it("keeps every message, the old ones beside it, and what Claude did not hear yet in it", async () => {
    await begin(sessions([]));
    const message = (n: number, waiting = false) => ({ id: `m${n}`, from: "person" as const, text: `Word ${n}`, at: new Date(n).toISOString(), ...(waiting ? { waiting: true as const } : {}) });
    const many = SESSION_LIMITS.messages;
    await store.update(ID, (r) => void r.messages.push(...Array.from({ length: many + 3 }, (_, n) => message(n))));
    await store.update(ID, (r) => void r.messages.push(message(many + 3)));
    const ids = (messages: readonly { id: string }[]) => messages.map((m) => m.id);
    expect([(await now()).earlier, (await now()).messages.length, ids(await store.earlier(ID))]).toEqual([4, many, ["m0", "m1", "m2", "m3"]]);
    // The oldest that is left was not heard: nothing is moved over it.
    await store.update(ID, (r) => void ((r.messages[0].waiting = true), r.messages.push(message(many + 4))));
    expect([(await now()).messages[0].id, (await now()).messages.length]).toEqual(["m4", many + 1]);
  });

  it("loses no message to a line that was cut short", async () => {
    await begin(sessions([]));
    const message = (n: number) => ({ id: `m${n}`, from: "person" as const, text: `Word ${n}`, at: new Date(n).toISOString() });
    await appendFile(store.dir(ID, "earlier.jsonl"), '{"id":"m0","from":"per');
    await store.update(ID, (r) => void r.messages.push(...Array.from({ length: SESSION_LIMITS.messages + 2 }, (_, n) => message(n))));
    expect((await store.earlier(ID)).map((m) => m.id)).toEqual(["m0", "m1"]);
  });

  it("finishes a deletion that was cut short", async () => {
    await mkdir(path.join(root, ".removed", "left", "files"), { recursive: true });
    await writeFile(path.join(root, ".removed", "left", "files", "a.txt"), "x");
    await store.sweep();
    expect(await readdir(path.join(root, ".removed"))).toEqual([]);
  });

  it.runIf(process.platform !== "win32")("is deleted whole, whatever Claude's scripts left in the folder", async () => {
    const all = sessions([]);
    await begin(all);
    const locked = store.dir(ID, "files", "locked");
    await mkdir(locked, { recursive: true });
    await writeFile(path.join(locked, "kept.txt"), "x");
    await chmod(locked, 0o500);
    await all.remove(ID);
    expect(await store.read(ID)).toBeNull();
    expect(await store.list()).toEqual([]);
    expect((await readdir(root, { recursive: true })).filter((name) => name.includes("kept"))).toEqual([]);
  });
});

describe("what Claude is started with", () => {
  it("has of the server's environment what it needs to run, and no name nobody thought of", () => {
    const env = { PATH: "/bin", HOME: "/home/x", HTTPS_PROXY: "http://proxy.example", GH_TOKEN: "synthetic", DATABASE_URL: "synthetic", ANTHROPIC_API_KEY: "synthetic", NODE_OPTIONS: "--inspect" };
    expect(stretchEnv(env as unknown as NodeJS.ProcessEnv)).toEqual({ PATH: "/bin", HOME: "/home/x", HTTPS_PROXY: "http://proxy.example", NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1" });
    // What goes to this server never passes through the person's proxy; what they exempt stays exempt.
    expect(stretchEnv({ http_proxy: "http://proxy.example", no_proxy: "intranet.example" } as unknown as NodeJS.ProcessEnv).NO_PROXY).toBe("intranet.example,127.0.0.1,localhost,::1");
    expect(stretchEnv({ PATH: "/bin" } as unknown as NodeJS.ProcessEnv)).toEqual({ PATH: "/bin" });
  });

  it.runIf(process.platform === "darwin" || process.platform === "linux")("leaves nothing running in its folder when it closes", async () => {
    const folder = path.join(root, "files");
    const confined = await confine(folder, []);
    const left = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: folder, detached: true, stdio: "ignore" });
    const ended = once(left, "exit");
    await once(left, "spawn");
    await confined.close();
    expect((await ended)[1]).toBe("SIGTERM");
  }, 30_000);

  it("is its own tools and nothing of the person's settings", () => {
    const args = stretchArgs({ spec: { ...spec, builtIn: ["WebSearch", "Bash"], allowed: ["WebSearch"], settings: { sandbox: { enabled: true } } }, sessionId: "s", resume: false, capUsd: 12 }, "/x/mcp.json");
    const after = (name: string) => args[args.indexOf(name) + 1];
    expect(args.slice(args.indexOf("--tools") + 1, args.indexOf("--permission-mode"))).toEqual(["WebSearch", "Bash", "--allowedTools", "mcp__talk", "WebSearch"]);
    expect([after("--permission-mode"), after("--setting-sources"), after("--mcp-config"), after("--max-budget-usd"), after("--session-id")]).toEqual(["dontAsk", "", "/x/mcp.json", "12.00", "s"]);
    expect(args).toContain("--strict-mcp-config");
    expect(JSON.parse(after("--settings"))).toEqual({ autoMemoryEnabled: false, enableArtifact: false, sandbox: { enabled: true } });
    expect(args.join(" ")).not.toMatch(/dangerously|bypass/);
    expect(stretchArgs({ spec, sessionId: "s", resume: true, capUsd: 1 }, "x").slice(-2)).toEqual(["--resume", "s"]);
  });

  it.runIf(process.platform !== "win32")("is confined to its folder, without a network or a way to ask for more", async () => {
    const folder = path.join(root, "files");
    const confined = await confine(folder, ["/somewhere/private"]);
    try {
      const { sandbox } = confined.settings as { sandbox: { network: unknown; filesystem: { denyRead: string[]; allowRead: string[] }; [k: string]: unknown } };
      expect(sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, network: { strictAllowlist: true, allowedDomains: [] } });
      expect(sandbox.filesystem.denyRead).toEqual(expect.arrayContaining(["/somewhere/private", homedir(), ...(path.dirname(homedir()) === "/" ? [] : [path.dirname(homedir())]), "/tmp", "/var/tmp", ...(process.platform === "darwin" ? ["/private/tmp", "/private/var/tmp", "/private/var/folders"] : [])]));
      expect(sandbox.filesystem.allowRead).toEqual([await realpath(folder), confined.env.CLAUDE_CODE_TMPDIR]);
      expect(confined.allowed).toEqual(["Bash", `Read(/${await realpath(folder)}/**)`, `Edit(/${await realpath(folder)}/**)`]);
    } finally {
      await confined.close();
    }
  });

  it("is counted at the model's own price, and at the dearest for one nobody knows", () => {
    const usage = { input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 2_000_000, cache_creation: { ephemeral_1h_input_tokens: 1_000_000 }, output_tokens: 999_000 };
    expect(estimatedUsd({ usage, content: [] }, "claude-opus-5-6")).toBeCloseTo(37.2, 6);
    expect(estimatedUsd({ usage, content: [] }, "claude-sonnet-5-6")).toBeLessThan(20);
    expect(estimatedUsd({ usage, content: [] }, "something-new")).toBeGreaterThanOrEqual(estimatedUsd({ usage, content: [] }, "claude-opus-5-6"));
    expect(estimatedUsd({ usage: { output_tokens: 1 }, content: [{ type: "text", text: "x".repeat(35_000) }] }, "claude-opus-5-6")).toBeGreaterThan(0.2);
  });

  it("keeps the record readable by its owner only", async () => {
    const all = sessions([]);
    await begin(all);
    expect((await stat(store.dir(ID, "session.json"))).mode & 0o077).toBe(0);
    await expect(all.say("nobody", "x")).rejects.toMatchObject({ code: "not_found" });
  });
});
