/**
 * The step ledger (#283, under #278): the durable record of one production's
 * run, beside its journal in `data/video/<productionId>/autopilot/`.
 *
 *   run.json                 RunRecord, replaced atomically
 *   lock                     the controller's exclusive lease: its owner process and instance
 *   lock.break               held only while a dead owner's lease is being removed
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
import { link, mkdir, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { Mutex } from "async-mutex";

import { currentProcess, ownerAlive, type ProcessOwner } from "@/lib/video/process-owner";
import { ID_PATTERN } from "@/lib/video/production/primitives";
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

interface LeaseOwner extends ProcessOwner {
  instance: string;
}

/**
 * Creates `file` holding `owner`, only if it does not exist: the content is
 * written to a temporary file first and hard-linked into place, so the file
 * is never seen empty or half written (the production store's own pattern).
 */
async function createExclusive(file: string, owner: LeaseOwner): Promise<boolean> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(owner), { mode: 0o600 });
  try {
    await link(tmp, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

/** The lease's owner; `gone` when there is no lease; null when the file is not a lease. */
async function readOwner(file: string): Promise<LeaseOwner | "gone" | null> {
  let raw: string;
  try {
    raw = await readFile(file, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "gone";
    throw error;
  }
  try {
    const v = JSON.parse(raw) as Partial<LeaseOwner>;
    if (typeof v.pid !== "number" || typeof v.instance !== "string") return null;
    // A lease written before owners carried their host was written on this host.
    return { pid: v.pid, host: typeof v.host === "string" ? v.host : hostname(), instance: v.instance, ...(typeof v.startedAt === "number" ? { startedAt: v.startedAt } : {}) };
  } catch {
    return null;
  }
}

const sameOwner = (a: LeaseOwner | null, b: LeaseOwner | null) => JSON.stringify(a) === JSON.stringify(b);

export function newBudget(capUsd: number): Budget {
  return { capUsd, spentUsd: 0, uncertainUsd: 0, narrationCharacters: 0, otherPaidUsd: 0 };
}

/** What is left of the cap after completed and uncertain spend; nothing when any amount is not a finite number. */
export function remainingUsd(budget: Budget): number {
  const amounts = [budget.capUsd, budget.spentUsd, budget.uncertainUsd, budget.otherPaidUsd];
  if (!amounts.every((n) => typeof n === "number" && Number.isFinite(n))) return 0;
  return Math.max(0, budget.capUsd - budget.spentUsd - budget.uncertainUsd - budget.otherPaidUsd);
}

const LOCKS = new Map<string, Mutex>();
function lockFor(key: string): Mutex {
  let lock = LOCKS.get(key);
  if (!lock) LOCKS.set(key, (lock = new Mutex()));
  return lock;
}

export class Ledger {
  readonly dir: string;

  constructor(storeRoot: string, readonly productionId: string, private readonly instance: string) {
    if (!ID_PATTERN.test(productionId)) throw new Error("production ids are short identifiers");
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
    return lockFor(`${this.dir}#run`).runExclusive(async () => {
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
   * Takes the production's lease. The lease is created whole and exclusively
   * (hard link), so two processes never both hold it. A lease whose owner
   * process is gone (by process id and start time, `process-owner.ts`) is
   * removed under `lock.break`, which one contender holds at a time, and only
   * if it is still the lease that was judged stale: a lease created meanwhile
   * belongs to a live owner. A lease owned on another host is never broken.
   */
  async acquire(): Promise<boolean> {
    await mkdir(this.dir, { recursive: true });
    const lock = path.join(this.dir, "lock");
    const mine: LeaseOwner = { ...currentProcess(), instance: this.instance };
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await createExclusive(lock, mine)) return true;
      const owner = await readOwner(lock);
      if (owner === "gone") continue; // released between the create and the read
      if (owner?.instance === this.instance) return true;
      if (owner && ownerAlive(owner) !== false) return false;
      if (!(await this.breakStale(lock, owner))) return false;
    }
    return false;
  }

  /** Removes a stale lease if it is still the one judged stale; false when another contender is breaking it. */
  private async breakStale(lock: string, stale: LeaseOwner | null): Promise<boolean> {
    const breaker = `${lock}.break`;
    if (!(await createExclusive(breaker, { ...currentProcess(), instance: this.instance }))) {
      // A breaker that died while breaking would block every later one: clear it, and let the next attempt break.
      const other = await readOwner(breaker);
      if (other !== "gone" && (other === null || ownerAlive(other) === false)) await rm(breaker, { force: true });
      return false;
    }
    try {
      const again = await readOwner(lock);
      // Only an owner removes its own lease, and a dead one cannot, so the lease is unchanged since it was read here.
      if (again !== "gone" && sameOwner(again, stale)) await rm(lock, { force: true });
    } finally {
      await rm(breaker, { force: true });
    }
    return true;
  }

  async release(): Promise<void> {
    const lock = path.join(this.dir, "lock");
    const owner = await readOwner(lock).catch(() => null);
    if (owner !== "gone" && owner?.instance === this.instance) await rm(lock, { force: true });
  }

  // -- steps -------------------------------------------------------------------

  readStep(fingerprint: string): Promise<StepRecord | null> {
    if (!FINGERPRINT.test(fingerprint)) return Promise.resolve(null);
    return readJson<StepRecord>(path.join(this.dir, "steps", `${fingerprint}.json`)).then((r) => (r && r.fingerprint === fingerprint ? r : null));
  }

  /**
   * Writes a step record. Succeeded evidence is never replaced by an
   * unfinished or failed record, only by newer succeeded evidence for the same
   * inputs (a step made again after an undo); a failed one may be retried.
   * Writes are serialized, so the check and the write are one step.
   */
  async writeStep(record: StepRecord): Promise<void> {
    if (!FINGERPRINT.test(record.fingerprint)) throw new Error("not a fingerprint");
    await lockFor(`${this.dir}#steps`).runExclusive(async () => {
      const existing = await this.readStep(record.fingerprint);
      if (existing?.status === "succeeded" && record.status !== "succeeded") throw new Error("a succeeded step record is never replaced by an unfinished one");
      await writeJsonAtomic(path.join(this.dir, "steps", `${record.fingerprint}.json`), record);
    });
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
