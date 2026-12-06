import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Which provider credentials are configured where the server can read them
 * (#347): the process environment and every environment file that can be in the
 * application's root, whatever mode the server runs in, read fresh, parsed only
 * to learn presence, and failing closed for a file that cannot be checked.
 * Synthetic keys and temporary roots.
 */
const reads = vi.hoisted(() => ({ count: 0 }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => {
      reads.count++;
      return actual.readFileSync(...args);
    }) as typeof actual.readFileSync,
  };
});

const {
  ENVIRONMENT_SOURCE,
  MAX_CACHE_AGE_MS,
  MAX_ENV_FILE_BYTES,
  environmentFilePaths,
  providerCredentialsConfigured,
  watchProviderCredentials,
} = await import("@/lib/provider-credentials");
const { ENVIRONMENT_FILE_LIST, ENVIRONMENT_FILE_NAMES } = await import("@/lib/provider-secrets");

/** Every way the server can be started, as the environment's NODE_ENV: the files read must not depend on it. */
const EVERY_MODE: Array<Record<string, string | undefined>> = [{ NODE_ENV: "development" }, { NODE_ENV: "production" }, { NODE_ENV: "test" }, { NODE_ENV: "staging" }, {}];

const KEY = "sk_synthetic_unit_0123456789abcdef";
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "creatorbrio-credentials-"));
  reads.count = 0;
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

const write = (name: string, text: string | Buffer) => writeFile(path.join(root, name), text);
const configuredIn = (env: Record<string, string | undefined> = { NODE_ENV: "development" }) => providerCredentialsConfigured(root, env);

describe("the environment files the check reads", () => {
  it("are all eight that can be in the application's root: the shared two and a pair for each mode, whatever mode the server runs in", () => {
    expect([...ENVIRONMENT_FILE_NAMES]).toEqual([".env", ".env.local", ".env.development", ".env.development.local", ".env.production", ".env.production.local", ".env.test", ".env.test.local"]);
    expect(environmentFilePaths("/srv/app")).toEqual(ENVIRONMENT_FILE_NAMES.map((name) => `/srv/app/${name}`));
  });

  it("are all named in the advice to remove a key, built from the same list", () => {
    for (const name of ENVIRONMENT_FILE_NAMES) expect(ENVIRONMENT_FILE_LIST, name).toContain(name);
    expect(ENVIRONMENT_FILE_LIST).toBe(".env, .env.local, .env.development, .env.development.local, .env.production, .env.production.local, .env.test and .env.test.local");
  });
});

describe("which provider credentials are configured", () => {
  it("is none for an environment without one and a root without files", () => {
    expect(configuredIn()).toEqual({ configured: false, names: [], sources: [], unreadable: [] });
  });

  it("finds a key in the environment it is given, and not in the process's own", () => {
    process.env.BRAVE_SEARCH_API_KEY = KEY;
    try {
      expect(configuredIn({ NODE_ENV: "development" }).configured).toBe(false);
      expect(configuredIn({ NODE_ENV: "development", ELEVENLABS_API_KEY: KEY })).toEqual({ configured: true, names: ["ELEVENLABS_API_KEY"], sources: [ENVIRONMENT_SOURCE], unreadable: [] });
    } finally {
      delete process.env.BRAVE_SEARCH_API_KEY;
    }
  });

  it("does not count an empty or blank value in the environment", () => {
    expect(configuredIn({ NODE_ENV: "development", ELEVENLABS_API_KEY: "", BRAVE_SEARCH_API_KEY: "  " }).configured).toBe(false);
  });

  it("finds a key in every file, whatever Next.js's precedence makes of it", async () => {
    // .env.local sets the name empty, which wins for Next.js; the value in .env is still on disk, where the agent can read it.
    await write(".env.local", "ELEVENLABS_API_KEY=\n");
    await write(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    expect(configuredIn()).toEqual({ configured: true, names: ["ELEVENLABS_API_KEY"], sources: [".env"], unreadable: [] });
    await rm(path.join(root, ".env"));
    await rm(path.join(root, ".env.local"));
    for (const name of ENVIRONMENT_FILE_NAMES) {
      await write(name, `BRAVE_SEARCH_API_KEY=${KEY}\n`);
      expect(configuredIn(), name).toMatchObject({ configured: true, names: ["BRAVE_SEARCH_API_KEY"], sources: [name] });
      await rm(path.join(root, name));
    }
  });

  it("reads every environment file whatever mode the server runs in, because the agent's shell can open each one", async () => {
    // Under `next dev` Next.js ignores .env.production.local and under `next start` .env.development.local, and under the test runner .env.local; the shell reads all of them.
    for (const env of EVERY_MODE) {
      for (const name of ENVIRONMENT_FILE_NAMES) {
        await write(name, `ELEVENLABS_API_KEY=${KEY}\n`);
        expect(configuredIn(env), `${name} under ${JSON.stringify(env)}`).toEqual({ configured: true, names: ["ELEVENLABS_API_KEY"], sources: [name], unreadable: [] });
        await rm(path.join(root, name));
      }
    }
    await write(".env.local", `ELEVENLABS_API_KEY=${KEY}\n`);
    await write(".env.production.local", `BRAVE_SEARCH_API_KEY=${KEY}\n`);
    for (const env of EVERY_MODE) {
      expect(configuredIn(env)).toMatchObject({ names: ["BRAVE_SEARCH_API_KEY", "ELEVENLABS_API_KEY"], sources: [".env.production.local", ".env.local"] });
    }
  });

  it("fails closed for a file of another mode that cannot be checked, as for one of the running mode", async () => {
    await write(".env.production.local", Buffer.from([0]));
    for (const env of EVERY_MODE) expect(configuredIn(env), JSON.stringify(env)).toEqual({ configured: true, names: [], sources: [], unreadable: [".env.production.local"] });
  });

  it("reads the assignments the loader reads, and nothing it does not", async () => {
    await write(
      ".env",
      [
        "﻿# a comment with ELEVENLABS_API_KEY=" + KEY,
        "  export BRAVE_SEARCH_API_KEY = 'quoted value'   # trailing comment",
        "ELEVENLABS_API_KEY_BACKUP=" + KEY,
        "elevenlabs_api_key=" + KEY,
        "OTHER_SETTING=" + KEY,
        "",
      ].join("\r\n")
    );
    expect(configuredIn()).toMatchObject({ names: ["BRAVE_SEARCH_API_KEY"], sources: [".env"] });
    await write(".env", `ELEVENLABS_API_KEY: "${KEY}"\n`);
    expect(configuredIn().names).toEqual(["ELEVENLABS_API_KEY"]);
    await write(".env", "ELEVENLABS_API_KEY=${SOME_OTHER}\n");
    expect(configuredIn().names).toEqual(["ELEVENLABS_API_KEY"]);
    for (const empty of ['ELEVENLABS_API_KEY=""', "ELEVENLABS_API_KEY=''", "ELEVENLABS_API_KEY=   # none", "ELEVENLABS_API_KEY=", "ELEVENLABS_API_KEY"]) {
      await write(".env", `${empty}\n`);
      expect(configuredIn().configured, empty).toBe(false);
    }
  });

  it("never returns, holds in its result or throws a value", async () => {
    await write(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    await write(".env.local", Buffer.from([0, 1, 2, ...Buffer.from(`BRAVE_SEARCH_API_KEY=${KEY}`)]));
    const result = configuredIn();
    expect(result.configured).toBe(true);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });
});

describe("an environment file that cannot be checked fails closed", () => {
  it.each([
    ["holds a NUL byte", () => write(".env.local", Buffer.concat([Buffer.from(`ELEVENLABS_API_KEY=${KEY}`), Buffer.from([0])]))],
    ["is larger than the limit", async () => { await write(".env.local", ""); await truncate(path.join(root, ".env.local"), MAX_ENV_FILE_BYTES + 1); }],
    ["is a link that loops", () => symlink(".env.local", path.join(root, ".env.local"))],
    ["is a named pipe", async () => void execFileSync("mkfifo", [path.join(root, ".env.local")])],
  ])("when it %s", async (_label, make) => {
    await make();
    const result = configuredIn();
    expect(result).toEqual({ configured: true, names: [], sources: [], unreadable: [".env.local"] });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it.skipIf(process.getuid?.() === 0)("when it is not permitted to be read", async () => {
    await write(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    await (await import("node:fs/promises")).chmod(path.join(root, ".env"), 0o000);
    try {
      expect(configuredIn()).toMatchObject({ configured: true, names: [], unreadable: [".env"] });
    } finally {
      await (await import("node:fs/promises")).chmod(path.join(root, ".env"), 0o600);
    }
  });

  it("is still counted alongside a key that was found, each under its own reason", async () => {
    await write(".env.local", Buffer.from([0]));
    await write(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    expect(configuredIn()).toEqual({ configured: true, names: ["ELEVENLABS_API_KEY"], sources: [".env"], unreadable: [".env.local"] });
  });

  it("does not count what Next.js skips: a folder, a missing file, a link to nothing, a root that does not exist", async () => {
    await mkdir(path.join(root, ".env.local"));
    await symlink(path.join(root, "nowhere"), path.join(root, ".env"));
    expect(configuredIn().configured).toBe(false);
    expect(providerCredentialsConfigured(path.join(root, "no-such-folder"), { NODE_ENV: "development" }).configured).toBe(false);
    expect(providerCredentialsConfigured(path.join(root, ".env.local", "x"), { NODE_ENV: "development" }).configured).toBe(false);
  });

  it("follows a link to a real file, as Next.js does", async () => {
    await write("shared.env", `ELEVENLABS_API_KEY=${KEY}\n`);
    await symlink(path.join(root, "shared.env"), path.join(root, ".env.local"));
    expect(configuredIn()).toMatchObject({ names: ["ELEVENLABS_API_KEY"], sources: [".env.local"] });
  });
});

describe("a cache for a check that runs every few seconds", () => {
  it("reads each file once while it is unchanged, again when it changes, and again after the cache's age limit", async () => {
    const cache = new Map();
    await write(".env", "ELEVENLABS_API_KEY=\n");
    expect(providerCredentialsConfigured(root, { NODE_ENV: "development" }, cache).configured).toBe(false);
    expect(reads.count).toBe(1);
    for (let i = 0; i < 5; i++) providerCredentialsConfigured(root, { NODE_ENV: "development" }, cache);
    expect(reads.count).toBe(1);

    await write(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    expect(providerCredentialsConfigured(root, { NODE_ENV: "development" }, cache).names).toEqual(["ELEVENLABS_API_KEY"]);
    expect(reads.count).toBe(2);
    providerCredentialsConfigured(root, { NODE_ENV: "development" }, cache);
    expect(reads.count).toBe(2);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + MAX_CACHE_AGE_MS + 1);
    providerCredentialsConfigured(root, { NODE_ENV: "development" }, cache);
    expect(reads.count).toBe(3);
  });

  it("sees a file that appears, and one that goes away, and reads fresh without a cache every time", async () => {
    const cache = new Map();
    expect(providerCredentialsConfigured(root, { NODE_ENV: "development" }, cache).configured).toBe(false);
    await write(".env.local", `ELEVENLABS_API_KEY=${KEY}\n`);
    expect(providerCredentialsConfigured(root, { NODE_ENV: "development" }, cache).configured).toBe(true);
    await rm(path.join(root, ".env.local"));
    expect(providerCredentialsConfigured(root, { NODE_ENV: "development" }, cache).configured).toBe(false);

    reads.count = 0;
    await write(".env", "X=1\n");
    for (let i = 0; i < 3; i++) configuredIn();
    expect(reads.count).toBe(3);
  });
});

describe("the watch of a running agent", () => {
  const until = async (condition: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error("Timed out");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  it("calls back once, with what it found, when a key appears, and then watches no more", async () => {
    const found: unknown[] = [];
    const watch = watchProviderCredentials({ root, env: { NODE_ENV: "development" }, intervalMs: 10, onConfigured: (check) => found.push(check) });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(found).toEqual([]);
    await write(".env.local", `ELEVENLABS_API_KEY=${KEY}\n`);
    await until(() => found.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(found).toEqual([{ configured: true, names: ["ELEVENLABS_API_KEY"], sources: [".env.local"], unreadable: [] }]);
    watch.stop();
  });

  it("calls back for a file that stops being readable, and for nothing once stopped", async () => {
    const found: unknown[] = [];
    const watch = watchProviderCredentials({ root, env: { NODE_ENV: "development" }, intervalMs: 10, onConfigured: (check) => found.push(check) });
    watch.stop();
    await write(".env", `ELEVENLABS_API_KEY=${KEY}\n`);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(found).toEqual([]);

    const unreadable: unknown[] = [];
    await rm(path.join(root, ".env"));
    const second = watchProviderCredentials({ root, env: { NODE_ENV: "development" }, intervalMs: 10, onConfigured: (check) => unreadable.push(check) });
    await write(".env", Buffer.from([0]));
    await until(() => unreadable.length > 0);
    expect(unreadable).toEqual([{ configured: true, names: [], sources: [], unreadable: [".env"] }]);
    second.stop();
  });

  it("treats a check that throws as a credential it could not rule out", async () => {
    const found: Array<{ unreadable: string[] }> = [];
    const env = {
      get ELEVENLABS_API_KEY(): string {
        throw new Error("a fault in reading the environment");
      },
    };
    watchProviderCredentials({ root, env, intervalMs: 10, onConfigured: (check) => found.push(check) });
    await until(() => found.length > 0);
    expect(found[0]).toMatchObject({ configured: true, names: [], unreadable: ["its environment files"] });
  });
});
