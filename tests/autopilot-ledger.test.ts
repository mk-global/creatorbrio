/**
 * Automatic production's durable foundations (#283, under #278): the run
 * record, the lease, the step ledger, attempts, reports, the budget's
 * arithmetic and step fingerprints. The controller that uses them arrives
 * separately; these tests hold each guarantee it relies on, directly.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A seam on the ledger's file system: a test may hold one hard link until it lets it go. */
const linkHook = vi.hoisted(() => ({ pause: null as null | { target: string; reached: () => void; release: Promise<void> } }));
/** While `events` is set, the files synced and renamed, in order. */
const fsTrace = vi.hoisted(() => ({ events: null as null | Array<["sync", string] | ["rename", string, string]> }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        fsTrace.events?.push(["sync", String(args[0])]);
        return sync();
      };
      return handle;
    },
    rename: async (from: string, to: string) => {
      fsTrace.events?.push(["rename", from, to]);
      return actual.rename(from, to);
    },
    link: async (existing: string, target: string) => {
      const pause = linkHook.pause;
      if (pause && target.endsWith(pause.target)) {
        linkHook.pause = null;
        pause.reached();
        await pause.release;
      }
      return actual.link(existing, target);
    },
  };
});

import { changedInputs, clipSlice, digest, fingerprint, productionSlice, sceneSlice } from "@/lib/video/autopilot/fingerprint";
import { Ledger, newBudget, remainingNarrationCharacters, remainingUsd, REPORTS_RETAINED } from "@/lib/video/autopilot/ledger";
import type { AttemptRecord, ReconcileReport, StepRecord } from "@/lib/video/autopilot/types";
import { PRODUCTION_SCHEMA_VERSION, type Clip, type Production, type Scene } from "@/types/production";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "autopilot-ledger-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const FP = (n: number) => n.toString(16).padStart(64, "0");
const AT = "2026-12-01T00:00:00.000Z";

function step(over: Partial<StepRecord> = {}): StepRecord {
  return {
    kind: "realize",
    unit: "scene-1",
    fingerprint: FP(1),
    status: "succeeded",
    inputs: { title: digest("A") },
    outputs: { clips: digest(["c1"]) },
    changeSetId: "cs-1",
    findings: [],
    proposal: null,
    costUsd: null,
    model: null,
    failure: null,
    at: AT,
    ...over,
  };
}

function attempt(id: string, startedAt: string): AttemptRecord {
  return { attemptId: id, fingerprint: FP(2), role: "director.outline", model: "opus", effort: "medium", capUsd: 0.5, status: "reserved", costUsd: null, startedAt, endedAt: null };
}

function report(pass: number): ReconcileReport {
  return { pass, startedAt: AT, endedAt: AT, trigger: "edit", state: "idle", committedChangeSets: 0, costUsd: 0, steps: [], findings: [] } as ReconcileReport;
}

/** A process id that existed and has exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", ""]);
  return child.pid;
}

describe("the budget", () => {
  it("counts completed, uncertain and other paid spend against the cap, and never goes below zero", () => {
    expect(remainingUsd(newBudget(2))).toBe(2);
    expect(remainingUsd({ ...newBudget(2), spentUsd: 0.5, uncertainUsd: 0.5, otherPaidUsd: 0.25 })).toBe(0.75);
    expect(remainingUsd({ ...newBudget(1), uncertainUsd: 3 })).toBe(0);
  });

  it("fails closed: an amount that is not a finite number leaves nothing to spend", () => {
    expect(remainingUsd({ ...newBudget(2), spentUsd: NaN })).toBe(0);
    expect(remainingUsd({ ...newBudget(2), uncertainUsd: null as unknown as number })).toBe(0);
    expect(remainingUsd({ ...newBudget(Infinity) })).toBe(0);
    expect(remainingUsd({ ...newBudget(2), spentUsd: -100 })).toBe(0);
    expect(remainingUsd({ ...newBudget(-1) })).toBe(0);
  });

  it("counts narration characters possibly charged against the narration cap with those charged, failing closed (#366)", () => {
    expect(remainingNarrationCharacters(newBudget(1, 1000))).toBe(1000);
    expect(remainingNarrationCharacters({ ...newBudget(1, 1000), narrationCharacters: 300, narrationUncertainCharacters: 200 })).toBe(500);
    expect(remainingNarrationCharacters({ ...newBudget(1, 1000), narrationUncertainCharacters: 2000 })).toBe(0);
    expect(remainingNarrationCharacters({ ...newBudget(1, 1000), narrationUncertainCharacters: -5 })).toBe(0);
    expect(remainingNarrationCharacters({ ...newBudget(1, 1000), narrationUncertainCharacters: 1.5 })).toBe(0);
  });
});

describe("the run record", () => {
  it("reads back what was written, and nothing written for another production or version", async () => {
    const ledger = new Ledger(root, "prod-a", "i1");
    const run = ledger.newRun(2, AT);
    expect(run).toMatchObject({ state: "running", passes: 0, openRunId: null, labels: [], budget: newBudget(2) });
    await ledger.writeRun(run);
    expect(await ledger.readRun()).toEqual(run);
    expect(await new Ledger(root, "prod-b", "i1").readRun()).toBeNull();
    // A record moved into another production's folder, or of another version, is not this run's.
    await writeFile(path.join(root, "prod-a", "autopilot", "run.json"), JSON.stringify({ ...run, productionId: "prod-b" }));
    expect(await ledger.readRun()).toBeNull();
    await writeFile(path.join(root, "prod-a", "autopilot", "run.json"), JSON.stringify({ ...run, version: 99 }));
    expect(await ledger.readRun()).toBeNull();
  });

  it("applies concurrent updates one after another, so neither overwrites the other", async () => {
    const ledger = new Ledger(root, "prod-a", "i1");
    await ledger.writeRun(ledger.newRun(2, AT));
    await Promise.all([
      ledger.updateRun((r) => ({ ...r!, budget: { ...r!.budget, capUsd: 5 } })),
      ledger.updateRun((r) => ({ ...r!, budget: { ...r!.budget, spentUsd: r!.budget.spentUsd + 0.1 } })),
      ledger.updateRun((r) => ({ ...r!, passes: r!.passes + 1 })),
    ]);
    expect(await ledger.readRun()).toMatchObject({ passes: 1, budget: { capUsd: 5, spentUsd: 0.1 } });
  });
});

describe("a production's folder", () => {
  it("is refused for an id that is not a short identifier", () => {
    for (const id of ["../escape", "a/b", "", ".hidden"]) expect(() => new Ledger(root, id, "i1")).toThrow(/short identifiers/);
  });
});

const LEASE_FILE = (n: number) => `${String(n).padStart(10, "0")}.json`;

async function leases(ledger: Ledger): Promise<Array<{ n: number; record: Record<string, unknown> }>> {
  const dir = path.join(ledger.dir, "lease");
  const names = (await readdir(dir)).filter((n) => /^\d{10}\.json$/.test(n)).sort();
  return Promise.all(names.map(async (name) => ({ n: Number(name.slice(0, 10)), record: JSON.parse(await readFile(path.join(dir, name), "utf-8")) as Record<string, unknown> })));
}

async function writeLease(ledger: Ledger, n: number, record: Record<string, unknown>) {
  await mkdir(path.join(ledger.dir, "lease"), { recursive: true });
  await writeFile(path.join(ledger.dir, "lease", LEASE_FILE(n)), JSON.stringify(record));
}

/** Races `count` separate processes for one production's lease, and counts winners while every one is still alive. */
async function raceProcesses(productionId: string, count: number): Promise<{ won: number; errors: string[] }> {
  const jiti = path.join(process.cwd(), "node_modules", ".bin", "jiti");
  const script = path.join(process.cwd(), "tests", "helpers", "lease-contender.ts");
  const env = { ...process.env, JITI_ALIAS: JSON.stringify({ "@": path.join(process.cwd(), "src") }) };
  const children = Array.from({ length: count }, (_, i) => spawn(jiti, [script, root, productionId, `process-${i}`], { env, stdio: ["pipe", "pipe", "pipe"] }));
  const linesOf = (child: (typeof children)[number]) => {
    const waiting: Array<(line: string) => void> = [];
    let buffer = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      let at: number;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        waiting.shift()?.(line);
      }
    });
    return () => new Promise<string>((resolve) => waiting.push(resolve));
  };
  const next = children.map(linesOf);
  try {
    expect(await Promise.all(next.map((read) => read()))).toEqual(Array(count).fill("ready"));
    const answers = next.map((read) => read());
    for (const child of children) child.stdin!.write("go\n");
    const results = (await Promise.all(answers)).map((line) => JSON.parse(line) as { won?: boolean; error?: string });
    return { won: results.filter((r) => r.won).length, errors: results.flatMap((r) => (r.error ? [r.error] : [])) };
  } finally {
    for (const child of children) child.stdin!.end();
    await Promise.all(children.map((child) => new Promise((resolve) => (child.exitCode !== null ? resolve(null) : child.once("exit", resolve)))));
  }
}

describe("the lease", () => {
  it("goes to exactly one of many instances racing for it", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 25; round++) {
      const contenders = Array.from({ length: 8 }, (_, i) => new Ledger(root, `race-${round}`, `instance-${i}`));
      const won = await Promise.all(contenders.map((c) => c.acquire()));
      expect(won.filter(Boolean), `round ${round}`).toHaveLength(1);
      const current = await leases(contenders[0]);
      expect(current.map((l) => l.n)).toEqual([1]);
      expect(current[0].record.instance).toBe(`instance-${won.indexOf(true)}`);
    }
  });

  it("goes to exactly one of many instances racing to take a dead owner's lease", { timeout: 60_000 }, async () => {
    const dead = deadPid();
    for (let round = 0; round < 25; round++) {
      const contenders = Array.from({ length: 8 }, (_, i) => new Ledger(root, `stale-${round}`, `instance-${i}`));
      await writeLease(contenders[0], 1, { pid: dead, host: hostname(), instance: "gone" });
      const won = await Promise.all(contenders.map((c) => c.acquire()));
      expect(won.filter(Boolean), `round ${round}`).toHaveLength(1);
      // Taken by the next number; the dead owner's record is tidied away.
      const current = await leases(contenders[0]);
      expect(current.map((l) => l.n)).toEqual([2]);
      expect(current[0].record.instance).toBe(`instance-${won.indexOf(true)}`);
    }
  });

  it("goes to exactly one of many separate processes, for a free lease and for a dead owner's", { timeout: 120_000 }, async () => {
    for (let round = 0; round < 2; round++) {
      const free = await raceProcesses(`free-${round}`, 6);
      expect(free, `free round ${round}`).toEqual({ won: 1, errors: [] });
      await writeLease(new Ledger(root, `dead-${round}`, "setup"), 1, { pid: deadPid(), host: hostname(), instance: "gone" });
      const stale = await raceProcesses(`dead-${round}`, 6);
      expect(stale, `dead round ${round}`).toEqual({ won: 1, errors: [] });
    }
  });

  it("is never taken while its owner lives, nor from an owner on another host", async () => {
    const ledger = new Ledger(root, "prod-a", "instance-b");
    await writeLease(ledger, 4, { pid: deadPid(), host: "another-host", instance: "elsewhere" });
    expect(await ledger.acquire()).toBe(false);
    // An older dead record below a live one changes nothing: only the highest number is the lease.
    await writeLease(ledger, 4, { pid: process.pid, host: hostname(), instance: "instance-a" });
    await writeLease(ledger, 2, { pid: deadPid(), host: hostname(), instance: "gone" });
    expect(await ledger.acquire()).toBe(false);
    expect((await leases(ledger)).map((l) => l.n)).toEqual([2, 4]);
  });

  it("retries, rather than failing, when the lease folder vanishes while it is taken", async () => {
    const ledger = new Ledger(root, "prod-a", "instance-a");
    let reached!: () => void;
    const atLink = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    linkHook.pause = { target: path.join("lease", "0000000001.json"), reached, release: new Promise<void>((r) => (release = r)) };
    const taking = ledger.acquire();
    await atLink;
    // The folder goes, temporary file and all, between writing the record and linking it.
    await rm(path.join(ledger.dir, "lease"), { recursive: true, force: true });
    release();
    expect(await taking).toBe(true);
    expect((await leases(ledger)).map((l) => l.record.instance)).toEqual(["instance-a"]);
  });

  it("is held by one instance at a time while its owner lives, and released only by its owner", async () => {
    const a = new Ledger(root, "prod-a", "instance-a");
    const b = new Ledger(root, "prod-a", "instance-b");
    expect(await a.acquire()).toBe(true);
    expect(await a.acquire()).toBe(true); // its own lease
    expect(await b.acquire()).toBe(false); // this process, the owner, is alive
    await b.release(); // not b's to release
    expect(await b.acquire()).toBe(false);
    await a.release();
    // Released by recording the release as the next number, never by deleting the lease.
    expect((await leases(a)).map((l) => [l.n, l.record.released ?? false])).toEqual([[2, true]]);
    expect(await b.acquire()).toBe(true);
    expect((await leases(b)).map((l) => [l.n, l.record.instance])).toEqual([[3, "instance-b"]]);
  });

  it("is not its own for an instance of the same name in another process", async () => {
    const ledger = new Ledger(root, "prod-a", "instance-a");
    await writeLease(ledger, 1, { pid: deadPid(), host: hostname(), instance: "instance-a" });
    expect(await ledger.acquire()).toBe(true);
    // Taken as a dead owner's lease, under a new number, rather than assumed to be its own.
    expect((await leases(ledger)).map((l) => [l.n, l.record.pid])).toEqual([[2, process.pid]]);
  });

  it("is not taken by a contender whose view went out of date while others took, released and took it again", async () => {
    const late = new Ledger(root, "prod-a", "instance-late");
    const a = new Ledger(root, "prod-a", "instance-a");
    const b = new Ledger(root, "prod-a", "instance-b");
    await writeLease(late, 3, { pid: deadPid(), host: hostname(), instance: "gone" });
    let reached!: () => void;
    const atLink = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    linkHook.pause = { target: `${path.sep}lease${path.sep}${LEASE_FILE(4)}`, reached, release: new Promise<void>((resolve) => (release = resolve)) };
    // The late contender reads the dead lease 3 and stops just before creating 4.
    const lateTry = late.acquire();
    await atLink;
    expect(await a.acquire()).toBe(true); // 4
    await a.release(); // 5, released
    expect(await b.acquire()).toBe(true); // 6
    release();
    // It creates 4 (tidied away meanwhile), sees 6 above it and withdraws; b keeps its lease.
    expect(await lateTry).toBe(false);
    expect((await leases(b)).map((l) => [l.n, l.record.instance])).toEqual([[6, "instance-b"]]);
    expect(await b.acquire()).toBe(true);
  });

  it("clears temporary files a dead process left, but not one another contender may be writing", async () => {
    const ledger = new Ledger(root, "prod-a", "instance-a");
    const lease = path.join(ledger.dir, "lease");
    await mkdir(lease, { recursive: true });
    const old = path.join(lease, `${LEASE_FILE(1)}.left-by-a-crash.tmp`);
    const fresh = path.join(lease, `${LEASE_FILE(1)}.being-written.tmp`);
    await writeFile(old, "{}");
    await writeFile(fresh, "{}");
    const anHourAgo = new Date(Date.now() - 3_600_000);
    await utimes(old, anHourAgo, anHourAgo);
    expect(await ledger.acquire()).toBe(true);
    expect((await readdir(lease)).sort()).toEqual([LEASE_FILE(1), path.basename(fresh)].sort());
  });

  it("is taken past a damaged record", async () => {
    const ledger = new Ledger(root, "prod-a", "instance-a");
    await mkdir(path.join(ledger.dir, "lease"), { recursive: true });
    await writeFile(path.join(ledger.dir, "lease", LEASE_FILE(3)), "{not json");
    expect(await ledger.acquire()).toBe(true);
    expect((await leases(ledger)).map((l) => l.n)).toEqual([4]);
  });
});

describe("step records", () => {
  it("keeps succeeded evidence final: an unfinished record never replaces it", async () => {
    const ledger = new Ledger(root, "prod-a", "i1");
    await ledger.writeStep(step({ status: "committing", changeSetId: "cs-1" }));
    await ledger.writeStep(step({ status: "succeeded" }));
    await expect(ledger.writeStep(step({ status: "failed", failure: "later" }))).rejects.toThrow(/never replaced/);
    await expect(ledger.writeStep(step({ status: "committing" }))).rejects.toThrow(/never replaced/);
    expect(await ledger.readStep(FP(1))).toMatchObject({ status: "succeeded", failure: null });
    // The same inputs made again (after an undo) may record newer succeeded evidence.
    await ledger.writeStep(step({ status: "succeeded", changeSetId: "cs-2" }));
    expect((await ledger.readStep(FP(1)))?.changeSetId).toBe("cs-2");
  });

  it("never lets concurrent writes replace succeeded evidence with an unfinished record", async () => {
    const ledger = new Ledger(root, "prod-a", "i1");
    for (let round = 0; round < 20; round++) {
      const fp = FP(100 + round);
      const writes = await Promise.allSettled([ledger.writeStep(step({ fingerprint: fp, status: "succeeded" })), ledger.writeStep(step({ fingerprint: fp, status: "committing" }))]);
      const record = await ledger.readStep(fp);
      // Whichever came first, succeeded evidence is never followed by an unfinished record.
      if (record?.status === "committing") expect(writes[1].status).toBe("fulfilled");
      if (writes[1].status === "fulfilled" && writes[0].status === "fulfilled") expect(record?.status).toBe("succeeded");
    }
  });

  it("lets a failed step be retried", async () => {
    const ledger = new Ledger(root, "prod-a", "i1");
    await ledger.writeStep(step({ status: "failed", failure: "timed out" }));
    await ledger.writeStep(step({ status: "succeeded" }));
    expect((await ledger.readStep(FP(1)))?.status).toBe("succeeded");
  });

  it("refuses names that are not fingerprints, and ignores a record filed under another fingerprint", async () => {
    const ledger = new Ledger(root, "prod-a", "i1");
    await expect(ledger.writeStep(step({ fingerprint: "../run" }))).rejects.toThrow(/not a fingerprint/);
    expect(await ledger.readStep("../run")).toBeNull();
    await ledger.writeStep(step({ fingerprint: FP(3) }));
    await writeFile(path.join(ledger.dir, "steps", `${FP(4)}.json`), JSON.stringify(step({ fingerprint: FP(3) })));
    expect(await ledger.readStep(FP(4))).toBeNull();
    expect((await ledger.listSteps()).map((s) => s.fingerprint)).toEqual([FP(3)]);
  });
});

describe("durability", () => {
  it("syncs a record before it replaces the one on disk and its folder after, privately, so a power loss never undoes a record already acted on (#366)", async () => {
    const ledger = new Ledger(root, "prod-a", "i1");
    await ledger.writeRun(ledger.newRun(2, AT));
    fsTrace.events = [];
    try {
      // The mark a narration request carries before it is sent once more, and the run record beside it.
      await ledger.writeStep(step({ status: "failed", outputs: { retried: "true", retryOutcome: "unknown" } }));
      await ledger.updateRun((run) => ({ ...run!, state: "running" }));
      const events = fsTrace.events;
      for (const file of [path.join(ledger.dir, "steps", `${FP(1)}.json`), path.join(ledger.dir, "run.json")]) {
        const renamed = events.findIndex((e) => e[0] === "rename" && e[2] === file);
        expect(renamed, file).toBeGreaterThan(-1);
        const synced = events.findIndex((e) => e[0] === "sync" && e[1] === events[renamed][1]);
        expect(synced, file).toBeGreaterThan(-1);
        expect(synced, file).toBeLessThan(renamed);
        expect(events.findIndex((e, i) => i > renamed && e[0] === "sync" && e[1] === path.dirname(file)), file).toBeGreaterThan(renamed);
        expect((await stat(file)).mode & 0o777, file).toBe(0o600);
      }
    } finally {
      fsTrace.events = null;
    }
  });
});

describe("attempts", () => {
  it("records each model attempt under its own id, listed oldest first", async () => {
    const ledger = new Ledger(root, "prod-a", "i1");
    const first = ledger.newAttemptId();
    const second = ledger.newAttemptId();
    expect(first).toMatch(/^att-[0-9a-f-]{36}$/);
    await ledger.writeAttempt(attempt(second, "2026-12-01T00:00:02.000Z"));
    await ledger.writeAttempt(attempt(first, "2026-12-01T00:00:01.000Z"));
    expect((await ledger.listAttempts()).map((a) => a.attemptId)).toEqual([first, second]);
    expect(() => ledger.writeAttempt(attempt("att-../x", AT))).toThrow(/not an attempt id/);
  });
});

describe("reports", () => {
  it(`keeps the newest ${REPORTS_RETAINED} and reads the latest`, async () => {
    const ledger = new Ledger(root, "prod-a", "i1");
    expect(await ledger.latestReport()).toBeNull();
    for (let pass = 1; pass <= REPORTS_RETAINED + 3; pass++) await ledger.writeReport(report(pass));
    const kept = await readdir(path.join(ledger.dir, "reports"));
    expect(kept).toHaveLength(REPORTS_RETAINED);
    expect(kept.sort()[0]).toBe(`${String(4).padStart(6, "0")}.json`);
    expect((await ledger.latestReport())?.pass).toBe(REPORTS_RETAINED + 3);
  });
});

describe("fingerprints", () => {
  it("do not depend on how a value's keys were ordered, and name the inputs that changed", () => {
    const a = fingerprint({ kind: "realize", unit: "scene-1", inputs: { title: { text: "Hi", size: 3 }, caption: "c" } });
    const b = fingerprint({ kind: "realize", unit: "scene-1", inputs: { caption: "c", title: { size: 3, text: "Hi" } } });
    expect(b.fingerprint).toBe(a.fingerprint);
    expect(fingerprint({ kind: "realize", unit: "scene-2", inputs: { caption: "c", title: { size: 3, text: "Hi" } } }).fingerprint).not.toBe(a.fingerprint);
    const c = fingerprint({ kind: "realize", unit: "scene-1", inputs: { title: { text: "Hello", size: 3 }, caption: "c" } });
    expect(changedInputs(a.inputs, c.inputs)).toEqual(["title"]);
    expect(changedInputs(undefined, c.inputs).sort()).toEqual(["caption", "title"]);
  });

  it("drop stamps by path, so a field that only shares a stamp's name still counts", () => {
    const scene = {
      id: "scene-1",
      title: "Hi",
      provenance: { by: "user", at: AT },
      approvals: [{ by: "user", at: AT, revision: 4, scope: "plan" }],
      realization: { clipIds: ["c1"], fingerprint: "f", materializedAtRevision: 9, diverged: false },
    } as unknown as Scene;
    const restamped = {
      ...scene,
      provenance: { by: "system", at: "2026-12-02T00:00:00.000Z" },
      approvals: [{ by: "user", at: "2026-12-02T00:00:00.000Z", revision: 7, scope: "plan" }],
      realization: { clipIds: ["c1"], fingerprint: "f", materializedAtRevision: 12, diverged: true },
    } as unknown as Scene;
    expect(digest(sceneSlice(restamped))).toBe(digest(sceneSlice(scene)));
    // What was approved is content: an approval of the realization is not an approval of the plan.
    expect(digest(sceneSlice({ ...scene, approvals: [{ ...scene.approvals[0], scope: "realization" }] } as unknown as Scene))).not.toBe(digest(sceneSlice(scene)));

    const clip = { id: "c1", start: 0, provenance: { by: "user" }, params: { revision: 1 } } as unknown as Clip;
    expect(digest(clipSlice({ ...clip, provenance: { by: "agent" } } as unknown as Clip))).toBe(digest(clipSlice(clip)));
    // `revision` inside a clip's parameters is content, not the document stamp.
    expect(digest(clipSlice({ ...clip, params: { revision: 2 } } as unknown as Clip))).not.toBe(digest(clipSlice(clip)));
  });

  it("compare whole productions without their stamps", () => {
    const production = {
      revision: 3,
      createdAt: AT,
      updatedAt: AT,
      name: "Sleep",
      brief: { updatedAt: AT, objective: { value: "x" } },
      storyboard: null,
      timeline: { tracks: [{ id: "t", clips: [{ id: "c1", start: 0, provenance: { by: "user" } }] }] },
    } as unknown as Production;
    const restamped = { ...production, revision: 9, updatedAt: "2026-12-02T00:00:00.000Z", brief: { ...production.brief, updatedAt: "2026-12-02T00:00:00.000Z" }, timeline: { tracks: [{ id: "t", clips: [{ id: "c1", start: 0, provenance: { by: "agent" } }] }] } } as unknown as Production;
    expect(digest(productionSlice(restamped))).toBe(digest(productionSlice(production)));
    expect(digest(productionSlice({ ...production, name: "Rest" }))).not.toBe(digest(productionSlice(production)));
  });

  it("do not tell a document from the same content by its lines' authorship stamps (#380)", () => {
    const line = { id: "l1", speaker: "narrator", text: "Light first.", claimIds: [] };
    const withLines = (lines: unknown[]) => ({ schemaVersion: PRODUCTION_SCHEMA_VERSION, revision: 3, createdAt: AT, updatedAt: AT, name: "Sleep", brief: { updatedAt: AT }, script: { sections: [{ id: "s1", title: "One", lines }] }, storyboard: null, timeline: { tracks: [] } }) as unknown as Production;
    const unstamped = digest(productionSlice(withLines([line])));
    expect(digest(productionSlice(withLines([{ ...line, author: { by: "user", changeSetId: "cs-1" } }])))).toBe(unstamped);
    expect(digest(productionSlice(withLines([{ ...line, author: { by: "system", changeSetId: "cs-2" } }])))).toBe(unstamped);
    expect(digest(productionSlice(withLines([{ ...line, text: "Light last." }])))).not.toBe(unstamped);
  });

  it("do not tell a document from the same content under another schema version (#342)", () => {
    // A history hold recorded against a schema 3 or 4 document is compared with the same content once it is read as the current schema (#380 made it 5).
    for (const older of [3, 4]) {
      const production = { schemaVersion: older, revision: 3, createdAt: AT, updatedAt: AT, name: "Sleep", brief: { updatedAt: AT }, storyboard: null, timeline: { tracks: [] } } as unknown as Production;
      expect(digest(productionSlice({ ...production, schemaVersion: PRODUCTION_SCHEMA_VERSION }))).toBe(digest(productionSlice(production)));
      expect(digest(productionSlice({ ...production, schemaVersion: PRODUCTION_SCHEMA_VERSION, name: "Rest" }))).not.toBe(digest(productionSlice(production)));
    }
  });
});
