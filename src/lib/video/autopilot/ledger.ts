/**
 * The step ledger (#283, under #278): the durable record of one production's
 * run, beside its journal in `data/video/<productionId>/autopilot/`.
 *
 *   run.json                 RunRecord, replaced atomically
 *   lease/<n>.json           the controller's exclusive lease, numbered; the highest is current
 *   steps/<fingerprint>.json StepRecord; final once succeeded
 *   attempts/<id>.json       AttemptRecord; reserved before a model call
 *   takes/<fingerprint>.json KeptTake; a narration take paid for, before it is registered (#348)
 *   reports/<pass>.json      ReconcileReport
 *   captions/<clipId>.json   the caption words realized for a clip (#372, `realized-captions.ts`)
 *
 * Like the production store and the media registry, it writes its own files
 * (atomically, by write-and-rename) instead of going through `src/lib/data.ts`,
 * because it lives inside a production's folder. Nothing here is served over
 * HTTP; only the controller reads and writes it, except that the production
 * view reads the caption words realized for a clip to say who wrote them.
 */
import { randomUUID } from "node:crypto";
import { link, mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Mutex } from "async-mutex";

import { currentProcess, ownerAlive, type ProcessOwner } from "@/lib/video/process-owner";
import { ID_PATTERN } from "@/lib/video/production/primitives";
import { nodeFs } from "@/lib/video/production/store/fs";
import type { NarrationProvenance } from "@/lib/video/narration/types";
import { isTranscript } from "@/lib/video/narration/transcripts";
import type { Transcript } from "@/types/production";
import { parseRealizedCaptions, REALIZED_CAPTIONS_RETAINED, realizedCaptionsFile, type RealizedCaptions } from "./realized-captions";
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

/**
 * Replaces `file` with `value` durably: the new content is synced before it
 * replaces the old, and the folder after, as the production store writes, so
 * a record acted on (a request marked before it is sent) survives a power
 * loss (#366).
 */
async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  const handle = await open(tmp, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value, null, 2) + "\n", "utf-8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(tmp, file);
  await nodeFs.syncDir(dir);
}

interface LeaseOwner extends ProcessOwner {
  instance: string;
}
/** A lease is held by an owner, or released by one: release writes the next number, never deletes. */
type LeaseRecord = LeaseOwner | { released: true; instance: string };

const LEASE_FILE = /^(\d{10})\.json$/;
/** A temporary lease file older than this was left by a process that died while writing it. */
const STALE_TMP_MS = 60_000;
const leaseFile = (n: number) => `${String(n).padStart(10, "0")}.json`;

/**
 * Creates `file` holding `record`, only if it does not exist: the content is
 * written to a temporary file first and hard-linked into place, so the file
 * is never seen empty or half written (the production store's own pattern).
 */
async function createExclusive(file: string, record: LeaseRecord): Promise<boolean> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(record), { mode: 0o600 });
    await link(tmp, file);
    return true;
  } catch (error) {
    // Taken by another contender, or the folder (or this temporary file) vanished under us: not created.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || code === "ENOENT") return false;
    throw error;
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

/** A lease record; `gone` when the file no longer exists; null when it is not a lease record. */
async function readLease(file: string): Promise<LeaseRecord | "gone" | null> {
  let raw: string;
  try {
    raw = await readFile(file, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "gone";
    throw error;
  }
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (typeof v.instance !== "string") return null;
    if (v.released === true) return { released: true, instance: v.instance };
    if (typeof v.pid !== "number" || typeof v.host !== "string") return null;
    return { pid: v.pid, host: v.host, instance: v.instance, ...(typeof v.startedAt === "number" ? { startedAt: v.startedAt } : {}) };
  } catch {
    return null;
  }
}

const isOwner = (r: LeaseRecord | null): r is LeaseOwner => r !== null && !("released" in r);
const sameOwner = (a: LeaseOwner, b: LeaseOwner) => a.instance === b.instance && a.pid === b.pid && a.host === b.host && a.startedAt === b.startedAt;

export function newBudget(capUsd: number, narrationCapCharacters = 0): Budget {
  return { capUsd, spentUsd: 0, uncertainUsd: 0, narrationCharacters: 0, ...(narrationCapCharacters > 0 ? { narrationCapCharacters } : {}), otherPaidUsd: 0 };
}

/** Narration characters still allowed (#348): the cap less those charged and those possibly charged (#366); none when no cap was set, or when an amount is not a whole number of at least zero. */
export function remainingNarrationCharacters(budget: Budget): number {
  const amounts = [budget.narrationCapCharacters ?? 0, budget.narrationCharacters, budget.narrationUncertainCharacters ?? 0];
  if (!amounts.every((n) => Number.isSafeInteger(n) && n >= 0)) return 0;
  const [cap, charged, uncertain] = amounts;
  return Math.max(0, cap - charged - uncertain);
}

/**
 * A narration take kept the moment it is paid for (#348), before it is
 * settled or registered: its media id (the SHA-256 of its audio, written
 * first in the registry's generated folder), its word timings and what the
 * engine reported, in this one record, written after the audio. A pass that
 * stops before the take's step record settles and registers it from these
 * and never buys it again.
 */
export interface KeptTake {
  mediaId: string;
  provenance: NarrationProvenance;
  transcript: Transcript;
}

function isKeptTake(value: unknown): value is KeptTake {
  if (typeof value !== "object" || value === null) return false;
  const t = value as Record<string, unknown>;
  if (typeof t.mediaId !== "string" || !FINGERPRINT.test(t.mediaId) || !isTranscript(t.transcript, t.mediaId)) return false;
  const p = t.provenance as Record<string, unknown> | null;
  if (typeof p !== "object" || p === null) return false;
  if (typeof p.engine !== "string" || typeof p.model !== "string" || typeof p.voiceId !== "string") return false;
  if (!(p.plan === null || typeof p.plan === "string") || !(p.requestId === null || typeof p.requestId === "string")) return false;
  if (!Number.isSafeInteger(p.characters) || (p.characters as number) < 0) return false;
  return Array.isArray(p.notApplied) && p.notApplied.every((n) => typeof n === "string");
}

/** What is left of the cap after completed and uncertain spend; nothing when any amount is negative or not a finite number. */
export function remainingUsd(budget: Budget): number {
  const amounts = [budget.capUsd, budget.spentUsd, budget.uncertainUsd, budget.otherPaidUsd];
  if (!amounts.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) return 0;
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

  newRun(capUsd: number, at: string, narrationCapCharacters = 0): RunRecord {
    return {
      version: RUN_RECORD_VERSION,
      productionId: this.productionId,
      state: "running",
      reason: null,
      budget: newBudget(capUsd, narrationCapCharacters),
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
   * Takes the production's lease. Leases are numbered files under `lease/`,
   * each created whole and exclusively (hard link), and the highest number is
   * the current one. A free lease (none, or released) or one whose owner
   * process is gone (process id and start time, `process-owner.ts`) is taken
   * by creating the next number, which only one contender can do; nothing is
   * deleted to take a lease, so a lease never disappears from under its owner.
   * A contender that created a number from an out-of-date view finds a higher
   * one and withdraws. A lease owned on another host is never taken: if the
   * machine's host name changed, stop the server and delete `lease/`.
   */
  async acquire(): Promise<boolean> {
    const dir = path.join(this.dir, "lease");
    const mine: LeaseOwner = { ...currentProcess(), instance: this.instance };
    for (let attempt = 0; attempt < 5; attempt++) {
      // Each attempt makes sure the folder exists: an operator may remove it, as the runbook says.
      await mkdir(dir, { recursive: true });
      const top = await this.currentLease(dir);
      if (top?.record === "gone") continue; // tidied away after a newer lease was taken
      const held = top && isOwner(top.record) ? top.record : null;
      if (held && sameOwner(held, mine)) return true;
      if (held && ownerAlive(held) !== false) return false;
      const n = (top?.n ?? 0) + 1;
      if (!(await createExclusive(path.join(dir, leaseFile(n)), mine))) continue;
      const numbers = await this.leaseNumbers(dir);
      if (numbers[numbers.length - 1] !== n) {
        // Our view was out of date: a newer lease exists, so this number is not the lease.
        await rm(path.join(dir, leaseFile(n)), { force: true });
        continue;
      }
      // Older numbers can no longer be current; leaving them would only grow the folder.
      await Promise.all(numbers.filter((m) => m < n).map((m) => rm(path.join(dir, leaseFile(m)), { force: true })));
      await this.sweepTemporary(dir);
      return true;
    }
    return false;
  }

  /** Releases the lease if this instance, in this process, holds it, by recording the release as the next number. */
  async release(): Promise<void> {
    const dir = path.join(this.dir, "lease");
    const top = await this.currentLease(dir).catch(() => null);
    if (!top || top.record === "gone" || !isOwner(top.record)) return;
    if (!sameOwner(top.record, { ...currentProcess(), instance: this.instance })) return;
    if (await createExclusive(path.join(dir, leaseFile(top.n + 1)), { released: true, instance: this.instance })) {
      await rm(path.join(dir, leaseFile(top.n)), { force: true });
    }
  }

  /** Removes temporary files a process left when it died mid-write; a recent one may still be another contender's. */
  private async sweepTemporary(dir: string): Promise<void> {
    const cutoff = Date.now() - STALE_TMP_MS;
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith(".tmp")) continue;
      const file = path.join(dir, name);
      const info = await stat(file).catch(() => null);
      if (info && info.mtimeMs < cutoff) await rm(file, { force: true });
    }
  }

  private async leaseNumbers(dir: string): Promise<number[]> {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return names.map((name) => LEASE_FILE.exec(name)).filter((m): m is RegExpExecArray => m !== null).map((m) => Number(m[1])).sort((a, b) => a - b);
  }

  /** The highest-numbered lease and its record (null when unreadable, which is treated as free to take). */
  private async currentLease(dir: string): Promise<{ n: number; record: LeaseRecord | "gone" | null } | null> {
    const numbers = await this.leaseNumbers(dir);
    if (numbers.length === 0) return null;
    const n = numbers[numbers.length - 1];
    return { n, record: await readLease(path.join(dir, leaseFile(n))) };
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

  // -- realized captions --------------------------------------------------------

  /**
   * Keeps the cue texts automatic production realized for a captions clip
   * (#372), unless they are kept already: the newest `REALIZED_CAPTIONS_RETAINED`
   * realizations of the clip, newest last.
   */
  async keepRealizedCaptions(clipId: string, texts: readonly string[]): Promise<void> {
    const file = realizedCaptionsFile(this.dir, clipId);
    if (!file || texts.length === 0) return;
    await lockFor(`${this.dir}#captions`).runExclusive(async () => {
      const kept = parseRealizedCaptions(await readFile(file, "utf-8").catch(() => ""), clipId);
      const key = JSON.stringify(texts);
      if (kept.some((r) => JSON.stringify(r) === key)) return;
      const record: RealizedCaptions = { version: 1, clipId, realized: [...kept, [...texts]].slice(-REALIZED_CAPTIONS_RETAINED) };
      await writeJsonAtomic(file, record);
    });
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

  // -- kept narration takes (#348) ------------------------------------------------

  /** The take bought for a narrate fingerprint, kept before it was registered, or null. */
  async readTake(fingerprint: string): Promise<KeptTake | null> {
    if (!FINGERPRINT.test(fingerprint)) return null;
    const value = await readJson<unknown>(path.join(this.dir, "takes", `${fingerprint}.json`)).catch(() => null);
    return isKeptTake(value) ? value : null;
  }

  async writeTake(fingerprint: string, take: KeptTake): Promise<void> {
    if (!FINGERPRINT.test(fingerprint) || !isKeptTake(take)) throw new Error("not a kept narration take");
    await writeJsonAtomic(path.join(this.dir, "takes", `${fingerprint}.json`), take);
  }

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

const isPlainObject = (value: unknown): boolean => typeof value === "object" && value !== null && !Array.isArray(value);

/** A step record that is a narrate step with the inputs and outputs a take's rate is read from. */
const isNarrateStep = (step: StepRecord | null): step is StepRecord => step !== null && step.kind === "narrate" && isPlainObject(step.inputs) && isPlainObject(step.outputs);

/** A narration take kept on this installation, with the succeeded step that registered it. */
export interface InstallationTake {
  take: KeptTake;
  step: StepRecord;
}

/**
 * Every narration take kept on this installation whose step succeeded, read
 * only, for a voice's measured rate (#396): each production's
 * `autopilot/takes/<fingerprint>.json` with its `steps/<fingerprint>.json`.
 * Both are replaced whole by rename, so no half-written file is read; one
 * that cannot be read, or is not a take and its narrate step (a step whose
 * `inputs` or `outputs` is not an object is not one), is passed over.
 */
export async function installationTakes(storeRoot: string): Promise<InstallationTake[]> {
  const out: InstallationTake[] = [];
  for (const id of await readdir(storeRoot).catch(() => [] as string[])) {
    if (!ID_PATTERN.test(id)) continue;
    const dir = path.join(/*turbopackIgnore: true*/ storeRoot, id, "autopilot");
    for (const name of await readdir(path.join(dir, "takes")).catch(() => [] as string[])) {
      const fingerprint = name.slice(0, -".json".length);
      if (!name.endsWith(".json") || !FINGERPRINT.test(fingerprint)) continue;
      const take = await readJson<unknown>(path.join(dir, "takes", name)).catch(() => null);
      const step = await readJson<StepRecord>(path.join(dir, "steps", name)).catch(() => null);
      if (isKeptTake(take) && isNarrateStep(step) && step.status === "succeeded" && step.fingerprint === fingerprint) out.push({ take, step });
    }
  }
  return out;
}
