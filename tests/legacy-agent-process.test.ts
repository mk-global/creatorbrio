import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { endLegacyAgentGroup, legacyAgentLeadsGroup, signalLegacyAgent } from "@/lib/legacy-agent-process";

/**
 * How the legacy Design Agent's CLI and what it started are stopped (#347), with
 * real processes: the CLI leads its own process group, a stop is sent to the
 * whole group and, after the CLI has exited, once more as SIGKILL, and the
 * server's exit or hang-up ends a CLI that is still running. Synthetic
 * processes only; no model, no network.
 */
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(condition: () => boolean, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The code of a stand-in CLI: it writes its own id and its child's, once the child has put its SIGTERM disposition in place. */
const CLI_SOURCE = (dir: string, childIgnoresTerm: boolean) => `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const child = spawn(process.execPath, ["-e", ${JSON.stringify((childIgnoresTerm ? "process.on('SIGTERM', () => {});" : "") + "console.log('ready'); setInterval(() => {}, 1000)")}], { stdio: ["ignore", "pipe", "ignore"] });
child.stdout.once("data", () => writeFileSync(${JSON.stringify(path.join(dir, "pids"))}, process.pid + " " + child.pid));
setInterval(() => {}, 1000);
`;

let dir: string;
const started: ChildProcess[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-legacy-process-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const child of started.splice(0)) {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      // Gone, or never led a group.
    }
    child.kill("SIGKILL");
  }
  try {
    const [cli, child] = readFileSync(path.join(dir, "pids"), "utf8").split(" ").map(Number);
    for (const pid of [cli, child]) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Not a group leader.
      }
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone.
      }
    }
  } catch {
    // Never written.
  }
  await rm(dir, { recursive: true, force: true });
});

/** A stand-in CLI that leads its own process group, as the route starts the real one, with a child in the group. */
async function startCli(childIgnoresTerm: boolean, cliIgnoresTerm = false) {
  const source = (cliIgnoresTerm ? "process.on('SIGTERM', () => {});" : "") + CLI_SOURCE(dir, childIgnoresTerm);
  const cli = spawn(process.execPath, ["-e", source], { detached: true, stdio: "ignore" });
  started.push(cli);
  await waitFor(() => existsSync(path.join(dir, "pids")));
  const [cliPid, childPid] = readFileSync(path.join(dir, "pids"), "utf8").split(" ").map(Number);
  expect(cliPid).toBe(cli.pid);
  return { cli, child: childPid };
}

describe("signalling the legacy CLI's process group", () => {
  it("starts it where a process has a group, and never on Windows", () => {
    expect(legacyAgentLeadsGroup("darwin")).toBe(true);
    expect(legacyAgentLeadsGroup("linux")).toBe(true);
    expect(legacyAgentLeadsGroup("win32")).toBe(false);
  });

  it("reaches a child of the CLI that the CLI's own SIGTERM and SIGKILL would not", async () => {
    const { cli, child } = await startCli(true, true);
    // Both ignore SIGTERM: the stop is sent and nothing ends.
    signalLegacyAgent(cli, "SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(isAlive(cli.pid!)).toBe(true);
    expect(isAlive(child)).toBe(true);
    // The kill that follows goes to the group: the CLI and its child end together.
    signalLegacyAgent(cli, "SIGKILL");
    await waitFor(() => cli.exitCode !== null || cli.signalCode !== null);
    await waitFor(() => !isAlive(child));
  });

  it("sends the signal to the CLI alone where there is no group to signal", async () => {
    const { cli, child } = await startCli(true);
    signalLegacyAgent(cli, "SIGKILL", "win32");
    await waitFor(() => cli.signalCode !== null);
    // Its child is in the CLI's group, and nothing sent to that group.
    expect(isAlive(child)).toBe(true);
  });

  it("falls back to the process itself when its group cannot be signalled, and never signals the group of the process that asked", async () => {
    // A child that does not lead a group (it is in this process's own group), as one started without `detached` would be.
    const plain = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    started.push(plain);
    await waitFor(() => plain.pid !== undefined);
    signalLegacyAgent(plain, "SIGKILL");
    await waitFor(() => plain.signalCode !== null);
    // This process is in the same group as the child, and was not signalled.
    expect(isAlive(process.pid)).toBe(true);
  });

  it("does not signal a group by the id of a CLI that has been reaped, whose id may belong to another process", () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const child = { pid: 4242, exitCode: 0, signalCode: null, kill: vi.fn(() => false) };
    signalLegacyAgent(child, "SIGTERM");
    expect(kill).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("kills what is left of the group as the CLI exits, so a process that ignored the stop does not outlive it", async () => {
    // The CLI ends on SIGTERM; its child ignores it and is left in the group.
    const { cli, child } = await startCli(true);
    cli.kill("SIGTERM");
    await waitFor(() => cli.signalCode !== null);
    expect(isAlive(child)).toBe(true);
    endLegacyAgentGroup(cli);
    await waitFor(() => !isAlive(child));
  });
});

describe("the server's own end while a legacy CLI runs (#347)", () => {
  /** A stand-in server: it tracks a running CLI as the route does, then ends as `how` says. */
  async function runServer(how: "exit" | "hangup" | "untracked") {
    const url = pathToFileURL(fileURLToPath(new URL("../src/lib/legacy-agent-process.ts", import.meta.url))).href;
    const driver = path.join(dir, "driver.mjs");
    await writeFile(
      driver,
      `
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { trackLegacyAgent } from ${JSON.stringify(url)};
const cli = spawn(process.execPath, ["-e", ${JSON.stringify(CLI_SOURCE(dir, true))}], { detached: true, stdio: "ignore" });
while (!existsSync(${JSON.stringify(path.join(dir, "pids"))})) await new Promise((resolve) => setTimeout(resolve, 10));
const untrack = trackLegacyAgent(cli);
if (${JSON.stringify(how)} === "untracked") untrack();
if (${JSON.stringify(how)} === "hangup") process.kill(process.pid, "SIGHUP");
else process.exit(0);
setInterval(() => {}, 1000);
`
    );
    const server = spawn(process.execPath, [driver], { stdio: "ignore" });
    started.push(server);
    const ended = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => server.once("exit", (code, signal) => resolve({ code, signal })));
    const [cli, child] = readFileSync(path.join(dir, "pids"), "utf8").split(" ").map(Number);
    return { ended, cli, child };
  }

  it("ends the CLI and what it started when the server exits", async () => {
    const { ended, cli, child } = await runServer("exit");
    expect(ended).toEqual({ code: 0, signal: null });
    await waitFor(() => !isAlive(cli) && !isAlive(child));
  });

  it("ends the CLI and what it started when the server's terminal is closed, and the server still ends by the signal", async () => {
    const { ended, cli, child } = await runServer("hangup");
    expect(ended.signal).toBe("SIGHUP");
    await waitFor(() => !isAlive(cli) && !isAlive(child));
  });

  it("leaves a CLI that has exited and is no longer tracked alone", async () => {
    const { ended, cli, child } = await runServer("untracked");
    expect(ended).toEqual({ code: 0, signal: null });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(isAlive(cli)).toBe(true);
    expect(isAlive(child)).toBe(true);
  });
});
