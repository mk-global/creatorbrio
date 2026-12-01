/**
 * Automatic production's durable foundations (#283, under #278): the run
 * record, the lease, the step ledger, attempts, reports, the budget's
 * arithmetic and step fingerprints. The controller that uses them arrives
 * separately; these tests hold each guarantee it relies on, directly.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { changedInputs, clipSlice, digest, fingerprint, sceneSlice } from "@/lib/video/autopilot/fingerprint";
import { Ledger, newBudget, remainingUsd, REPORTS_RETAINED } from "@/lib/video/autopilot/ledger";
import type { AttemptRecord, ReconcileReport, StepRecord } from "@/lib/video/autopilot/types";
import type { Clip, Scene } from "@/types/production";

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

describe("the lease", () => {
  it("is held by one instance at a time while its owner lives, and released only by its owner", async () => {
    const a = new Ledger(root, "prod-a", "instance-a");
    const b = new Ledger(root, "prod-a", "instance-b");
    expect(await a.acquire()).toBe(true);
    expect(await a.acquire()).toBe(true); // its own lease
    expect(await b.acquire()).toBe(false); // this process, the owner, is alive
    await b.release(); // not b's to release
    expect(await b.acquire()).toBe(false);
    await a.release();
    expect(await b.acquire()).toBe(true);
  });

  it("breaks a lease whose owner process is gone, and leaves nothing stale behind", async () => {
    const ledger = new Ledger(root, "prod-a", "instance-b");
    await ledger.acquire();
    await ledger.release();
    await writeFile(path.join(ledger.dir, "lock"), JSON.stringify({ pid: deadPid(), instance: "instance-a" }));
    expect(await ledger.acquire()).toBe(true);
    await ledger.release();
    expect((await readdir(ledger.dir)).filter((n) => n.startsWith("lock"))).toEqual([]);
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
});
