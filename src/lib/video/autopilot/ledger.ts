/**
 * The step ledger (#283, under #278): the durable record of one production's
 * run, beside its journal in `data/video/<productionId>/autopilot/`.
 *
 *   run.json                 RunRecord, replaced atomically
 *   lock                     the controller's exclusive lease: { pid, instance }
 *   steps/<fingerprint>.json StepRecord; final once succeeded
 *   attempts/<id>.json       AttemptRecord; reserved before a model call
 *   reports/<pass>.json      ReconcileReport
 *
 * Like the production store and the media registry, it writes its own files
 * (atomically, by write-and-rename) instead of going through `src/lib/data.ts`,
 * because it lives inside a production's folder. Nothing here is served over
 * HTTP; only the controller reads and writes it.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Mutex } from "async-mutex";

import type { AttemptRecord, Budget, ReconcileReport, RunRecord, StepRecord } from "./types";
import { RUN_RECORD_VERSION } from "./types";

const FINGERPRINT = /^[0-9a-f]{64}$/;
const ATTEMPT_ID = /^att-[0-9a-f-]{36}$/;
/** Reports kept, newest first; older ones are removed. */
export const REPORTS_RETAINED = 50;

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf-8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  await rename(tmp, file);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function newBudget(capUsd: number): Budget {
  return { capUsd, spentUsd: 0, uncertainUsd: 0, narrationCharacters: 0, otherPaidUsd: 0 };
}

/** What is left of the cap after completed and uncertain spend. */
export function remainingUsd(budget: Budget): number {
  return Math.max(0, budget.capUsd - budget.spentUsd - budget.uncertainUsd - budget.otherPaidUsd);
}

const RUN_LOCKS = new Map<string, Mutex>();

export class Ledger {
  readonly dir: string;

  constructor(storeRoot: string, readonly productionId: string, private readonly instance: string) {
    this.dir = path.join(/*turbopackIgnore: true*/ storeRoot, productionId, "autopilot");
  }

  // -- run record ------------------------------------------------------------

  readRun(): Promise<RunRecord | null> {
    return readJson<RunRecord>(path.join(this.dir, "run.json")).then((r) => (r && r.version === RUN_RECORD_VERSION && r.productionId === this.productionId ? r : null));
  }

  writeRun(run: RunRecord): Promise<void> {
    return writeJsonAtomic(path.join(this.dir, "run.json"), run);
  }

  /**
   * Reads, changes and writes the run record as one step among this
   * process's writers, so a budget change and a pass saving its spend never
   * overwrite each other. The controller is the only writer (one per server).
   */
  async updateRun(change: (onDisk: RunRecord | null) => RunRecord): Promise<RunRecord> {
    let lock = RUN_LOCKS.get(this.dir);
    if (!lock) RUN_LOCKS.set(this.dir, (lock = new Mutex()));
    return lock.runExclusive(async () => {
      const next = change(await this.readRun());
      await this.writeRun(next);
      return next;
    });
  }

  newRun(capUsd: number, at: string): RunRecord {
    return {
      version: RUN_RECORD_VERSION,
      productionId: this.productionId,
      state: "running",
      reason: null,
      budget: newBudget(capUsd),
      continuedAtGeneration: 0,
      passes: 0,
      openRunId: null,
      labels: [],
      createdAt: at,
      updatedAt: at,
    };
  }

  // -- lease -------------------------------------------------------------------

  /**
   * Takes the production's lease with an exclusive create. A lease whose
   * owner process is gone is broken; a live owner's never is. Exclusive
   * create, not delete, decides the winner: on this machine a delete can
   * succeed for several callers at once.
   */
  async acquire(): Promise<boolean> {
    await mkdir(this.dir, { recursive: true });
    const lock = path.join(this.dir, "lock");
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const handle = await open(lock, "wx", 0o600);
        await handle.writeFile(JSON.stringify({ pid: process.pid, instance: this.instance }));
        await handle.close();
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const owner = await readJson<{ pid?: number; instance?: string }>(lock).catch(() => null);
        if (owner?.instance === this.instance) return true;
        if (owner && typeof owner.pid === "number" && pidAlive(owner.pid)) return false;
        // The owner is gone: move its lease aside under a unique name, then try the exclusive create again.
        await rename(lock, `${lock}.${randomUUID()}.stale`).catch(() => undefined);
        await rm(`${lock}.stale`, { force: true }).catch(() => undefined);
      }
    }
    return false;
  }

  async release(): Promise<void> {
    const lock = path.join(this.dir, "lock");
    const owner = await readJson<{ instance?: string }>(lock).catch(() => null);
    if (owner?.instance === this.instance) await rm(lock, { force: true });
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      if (name.startsWith("lock.") && name.endsWith(".stale")) await rm(path.join(this.dir, name), { force: true });
    }
  }

  // -- steps -------------------------------------------------------------------

  readStep(fingerprint: string): Promise<StepRecord | null> {
    if (!FINGERPRINT.test(fingerprint)) return Promise.resolve(null);
    return readJson<StepRecord>(path.join(this.dir, "steps", `${fingerprint}.json`)).then((r) => (r && r.fingerprint === fingerprint ? r : null));
  }

  /** Writes a step record. A succeeded record is final and never replaced; a failed one may be retried. */
  async writeStep(record: StepRecord): Promise<void> {
    if (!FINGERPRINT.test(record.fingerprint)) throw new Error("not a fingerprint");
    const existing = await this.readStep(record.fingerprint);
    // Succeeded evidence is only ever replaced by newer succeeded evidence for the same inputs (a step made again after an undo).
    if (existing?.status === "succeeded" && record.status !== "succeeded") throw new Error("a succeeded step record is never replaced by an unfinished one");
    await writeJsonAtomic(path.join(this.dir, "steps", `${record.fingerprint}.json`), record);
  }

  async listSteps(): Promise<StepRecord[]> {
    const names = await readdir(path.join(this.dir, "steps")).catch(() => [] as string[]);
    const records: StepRecord[] = [];
    for (const name of names) {
      const fp = name.replace(/\.json$/, "");
      const record = FINGERPRINT.test(fp) ? await this.readStep(fp) : null;
      if (record) records.push(record);
    }
    return records;
  }

  // -- attempts ----------------------------------------------------------------

  newAttemptId(): string {
    return `att-${randomUUID()}`;
  }

  writeAttempt(record: AttemptRecord): Promise<void> {
    if (!ATTEMPT_ID.test(record.attemptId)) throw new Error("not an attempt id");
    return writeJsonAtomic(path.join(this.dir, "attempts", `${record.attemptId}.json`), record);
  }

  async listAttempts(): Promise<AttemptRecord[]> {
    const names = await readdir(path.join(this.dir, "attempts")).catch(() => [] as string[]);
    const records: AttemptRecord[] = [];
    for (const name of names) {
      const id = name.replace(/\.json$/, "");
      if (!ATTEMPT_ID.test(id)) continue;
      const record = await readJson<AttemptRecord>(path.join(this.dir, "attempts", name));
      if (record && record.attemptId === id) records.push(record);
    }
    return records.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  // -- reports -----------------------------------------------------------------

  async writeReport(report: ReconcileReport): Promise<void> {
    await writeJsonAtomic(path.join(this.dir, "reports", `${String(report.pass).padStart(6, "0")}.json`), report);
    const names = (await readdir(path.join(this.dir, "reports")).catch(() => [] as string[])).filter((n) => /^\d{6}\.json$/.test(n)).sort();
    for (const name of names.slice(0, -REPORTS_RETAINED)) await rm(path.join(this.dir, "reports", name), { force: true });
  }

  async latestReport(): Promise<ReconcileReport | null> {
    const names = (await readdir(path.join(this.dir, "reports")).catch(() => [] as string[])).filter((n) => /^\d{6}\.json$/.test(n)).sort();
    const last = names[names.length - 1];
    return last ? readJson<ReconcileReport>(path.join(this.dir, "reports", last)) : null;
  }
}
