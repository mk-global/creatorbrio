/**
 * Whether the server must be restarted because the Node.js binary it runs from
 * was removed (#309), and what `/api/status` and the doctor say about it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { resetServerRuntimeReportsForTests, runtimeExists, serverRestartRequired } from "@/lib/server-runtime";

let workdir: string;

beforeEach(async () => {
  resetServerRuntimeReportsForTests();
  workdir = await mkdtemp(path.join(tmpdir(), "creatorbrio-runtime-"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(workdir, { recursive: true, force: true });
});

const replacedEvents = () => vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("Node.js runtime this server started with was removed"));

describe("the server runtime check (#309)", () => {
  it("needs no restart while the binary the server runs from exists", async () => {
    const binary = path.join(workdir, "node");
    await writeFile(binary, "");
    expect(serverRestartRequired({ execPath: binary, exists: (p) => p === binary, buildsOnDemand: true })).toBe(false);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("needs a restart once that binary is gone, against the real file system", async () => {
    const binary = path.join(workdir, "node");
    await writeFile(binary, "");
    expect(serverRestartRequired({ execPath: binary, exists: runtimeExists, buildsOnDemand: true })).toBe(false);
    await rm(binary);
    expect(serverRestartRequired({ execPath: binary, exists: runtimeExists, buildsOnDemand: true })).toBe(true);
  });

  it("logs the first detection once, with no path, however often status is read", () => {
    const probe = { execPath: "/synthetic/runtime/bin/node", exists: () => false, buildsOnDemand: true };
    for (let i = 0; i < 5; i++) expect(serverRestartRequired(probe)).toBe(true);
    expect(replacedEvents()).toHaveLength(1);
    expect(replacedEvents()[0][1]).toMatchObject({ failureCategory: "runtime_replaced" });
    expect(JSON.stringify(replacedEvents())).not.toContain("/synthetic/runtime");
  });

  it.skipIf(process.getuid?.() === 0)("fails open on the real file system when the binary's folder cannot be read, logging the code and no path", async () => {
    const folder = path.join(workdir, "locked");
    await mkdir(folder);
    const binary = path.join(folder, "node");
    await writeFile(binary, "");
    await chmod(folder, 0o000);
    try {
      expect(serverRestartRequired({ execPath: binary, exists: runtimeExists, buildsOnDemand: true })).toBe(false);
    } finally {
      await chmod(folder, 0o700);
    }
    const unchecked = vi.mocked(console.warn).mock.calls.filter((c) => c[0] === "[server] could not check the Node.js runtime");
    expect(unchecked).toHaveLength(1);
    expect(unchecked[0][1]).toEqual({ failureCategory: "runtime_check_failed", code: "EACCES" });
    expect(JSON.stringify(unchecked)).not.toContain(workdir);
  });

  it("fails open when it cannot check, logging that once", () => {
    const probe = { execPath: "/synthetic/node", exists: () => { throw new Error("synthetic stat failure"); }, buildsOnDemand: true };
    expect(serverRestartRequired(probe)).toBe(false);
    expect(serverRestartRequired(probe)).toBe(false);
    const unchecked = vi.mocked(console.warn).mock.calls.filter((c) => c[0] === "[server] could not check the Node.js runtime");
    expect(unchecked).toHaveLength(1);
  });

  it("never asks a production server to restart: it builds nothing on demand and keeps answering", () => {
    const probe = { execPath: "/synthetic/runtime/bin/node", exists: () => false, buildsOnDemand: false };
    expect(serverRestartRequired(probe)).toBe(false);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("needs no restart for the binary this test runs on, read from the real file system", async () => {
    expect(serverRestartRequired({ execPath: process.execPath, exists: runtimeExists, buildsOnDemand: true })).toBe(false);
  });
});

describe("the status route's restart field (#309)", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/server-runtime");
    vi.resetModules();
  });

  it.each([true, false])("reports restartRequired %s as a boolean and nothing else about the runtime", async (required) => {
    vi.resetModules();
    vi.doMock("@/lib/server-runtime", () => ({ serverRestartRequired: () => required }));
    const { GET } = await import("@/app/api/status/route");
    const body = await (await GET()).json();
    expect(body.server).toEqual({ restartRequired: required });
    expect(JSON.stringify(body)).not.toContain(process.execPath);
    expect(JSON.stringify(body)).not.toContain(process.versions.node);
  });
});

describe("the doctor's running-server check (#309)", () => {
  // A fake server on a free port stands in for CreatorBrio; the doctor is pointed at it with PORT.
  let server: Server | null = null;
  const listen = (body: unknown) =>
    new Promise<number>((resolve, reject) => {
      server = createServer((req, res) => {
        res.writeHead(req.url === "/api/status" ? 200 : 404, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      });
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve((server!.address() as AddressInfo).port));
    });
  const doctor = (port: number) =>
    new Promise<string>((resolve) =>
      // A minimal environment, as the #246 doctor tests use: no PATH, so no real Claude CLI is found or run.
      execFile(process.execPath, [path.resolve("scripts/doctor.mjs")], { cwd: workdir, env: { HOME: workdir, PORT: String(port) } as unknown as NodeJS.ProcessEnv }, (_e, stdout) =>
        resolve(stdout)
      )
    );
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
  });

  it.each([
    [{ server: { restartRequired: true } }, /Running server\s+Node\.js was updated while CreatorBrio was running: restart it \(`\/stop (\d+)`, then `\/start \1`\)/],
    [{ server: { restartRequired: false } }, /Running server\s+no restart needed/],
    [{}, /Running server\s+this server does not report its Node\.js runtime/],
  ])("reports %j", async (body, expected) => {
    const port = await listen(body);
    expect(await doctor(port)).toMatch(expected);
  }, 60_000);

  it("says it could not check when no server is running on the port", async () => {
    const port = await listen({});
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
    expect(await doctor(port)).toMatch(/Running server\s+no CreatorBrio server answered on port \d+, so its Node\.js runtime could not be checked/);
  }, 60_000);

  it.each(["70000", "0", "3000x"])("warns that PORT=%s is not a port and checks 3000 instead", async (value) => {
    // The fallback is port 3000, where a person's CreatorBrio may be running: the doctor's fetch is replaced so nothing is sent,
    // and each call records the address it was asked for.
    const offline = path.join(workdir, "offline.mjs");
    await writeFile(offline, 'globalThis.fetch = async (url) => { console.log(`FETCH ${url}`); throw new TypeError("fetch failed"); };\n');
    const out = await new Promise<string>((resolve) =>
      execFile(process.execPath, ["--import", offline, path.resolve("scripts/doctor.mjs")], { cwd: workdir, env: { HOME: workdir, PORT: value } as unknown as NodeJS.ProcessEnv }, (_e, stdout) =>
        resolve(stdout)
      )
    );
    expect(out).toMatch(/PORT\s+is not a port number from 1 to 65535, so port 3000 is checked instead/);
    expect(out).toMatch(/Port 3000\s/);
    expect(out.split("\n").filter((l) => l.startsWith("FETCH "))).toEqual(["FETCH http://127.0.0.1:3000/api/status"]);
    expect(out).toMatch(/Running server\s+no CreatorBrio server answered on port 3000, so its Node\.js runtime could not be checked/);
  }, 60_000);

  it("says it could not check when the server never answers", async () => {
    server = createServer(() => {});
    const port = await new Promise<number>((resolve) => server!.listen(0, "127.0.0.1", () => resolve((server!.address() as AddressInfo).port)));
    const out = await doctor(port);
    server.closeAllConnections();
    expect(out).toMatch(/Running server\s+the server on port \d+ did not answer within 5 seconds, so its Node\.js runtime could not be checked/);
  }, 60_000);
});
