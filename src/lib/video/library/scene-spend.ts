/**
 * What scene summaries have spent (#419): one durable ledger for the
 * installation, which shows a person the cost and bounds how often one video
 * is called for, across restarts (`scene-run.ts`).
 *
 *   data/video-media/scene-summaries/ledger.json
 *     { version: 1, entries: [{ id?, at, settledAt?, collectionId, mediaId, analyser?, costUsd, counted, outcome }] }
 *
 * - A call is reserved before it is made: an entry `reserved` that counts at
 *   the call's cap. Settling it replaces that entry with how the call ended.
 *   The total counts every entry's `costUsd`, so a call that is under way, or
 *   that a stopped server left unsettled, always counts at its cap. Counting
 *   twice is the safe side; never counting is not.
 * - `counted` is `reported` when the CLI reported the call's cost, and `cap`
 *   when it did not (a timeout, a stop, an unreadable answer, a call left
 *   unsettled): such a call may have spent its whole allowance.
 * - If the reservation cannot be written, no call is made. A ledger that
 *   cannot be read is never treated as empty, and one that cannot be written
 *   ends the run: a damaged file can never hide what was spent.
 * - Writes are atomic (a temporary file, synced, then a rename) and serialised
 *   in the process; only the run holding the installation's run lock writes.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

import { nodeFs } from "@/lib/video/production/store/fs";
import type { MediaRegistry } from "../media/registry";

export interface SpendEntry {
  /** Names a reservation so that settling it replaces it; absent from an entry written before reservations. */
  id?: string;
  /** When the call was reserved. */
  at: string;
  /** When a reservation was settled, or found unsettled. */
  settledAt?: string;
  collectionId: string;
  mediaId: string;
  /** The summaries' version the call was for, which names its inputs; absent from an entry written before summaries were automatic. */
  analyser?: string;
  /** What the entry counts: the call's cap while reserved or when its cost is unknown, else the cost reported. */
  costUsd: number;
  counted: "reported" | "cap";
  outcome: "reserved" | "summarised" | "failed" | "uncertain" | "stopped";
}

interface Ledger {
  version: 1;
  entries: SpendEntry[];
}

export class SpendLedgerUnreadable extends Error {
  constructor(what = "scene summaries") {
    super(`the ${what}' spending ledger cannot be read, so no call is made until it is repaired`);
    this.name = "SpendLedgerUnreadable";
  }
}

export class SpendLedgerUnwritable extends Error {
  constructor(what = "scene summaries") {
    super(`the ${what}' spending ledger cannot be written, so no call is made until it is repaired`);
    this.name = "SpendLedgerUnwritable";
  }
}

/** Whether an error is the ledger's own, which ends a run at once. */
export const isLedgerError = (error: unknown): error is SpendLedgerUnreadable | SpendLedgerUnwritable => error instanceof SpendLedgerUnreadable || error instanceof SpendLedgerUnwritable;

const OUTCOMES = new Set(["reserved", "summarised", "failed", "uncertain", "stopped"]);
const validEntry = (e: unknown): e is SpendEntry => {
  if (!e || typeof e !== "object") return false;
  const x = e as Record<string, unknown>;
  return (
    (x.id === undefined || typeof x.id === "string") &&
    (x.analyser === undefined || typeof x.analyser === "string") &&
    (x.settledAt === undefined || typeof x.settledAt === "string") &&
    typeof x.at === "string" &&
    typeof x.collectionId === "string" &&
    typeof x.mediaId === "string" &&
    typeof x.costUsd === "number" &&
    Number.isFinite(x.costUsd) &&
    x.costUsd >= 0 &&
    (x.counted === "reported" || x.counted === "cap") &&
    OUTCOMES.has(x.outcome as string)
  );
};

export class SceneSpendLedger {
  readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();

  /** `folder` names the work the ledger is for: each kind of work keeps its own (`understanding/run.ts`, #534). */
  constructor(registry: MediaRegistry, folder = "scene-summaries") {
    this.file = path.join(/*turbopackIgnore: true*/ registry.root, folder, "ledger.json");
  }

  /** Every entry; none before the first call. Throws `SpendLedgerUnreadable` for a damaged file. */
  async entries(): Promise<SpendEntry[]> {
    let raw: string;
    try {
      raw = await readFile(this.file, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new SpendLedgerUnreadable();
    }
    try {
      const parsed = JSON.parse(raw) as Ledger;
      if (parsed?.version !== 1 || !Array.isArray(parsed.entries) || !parsed.entries.every(validEntry)) throw new Error("malformed");
      return parsed.entries;
    } catch {
      throw new SpendLedgerUnreadable();
    }
  }

  /** The total spent, in US dollars, every unsettled reservation counted at its cap. */
  async spentUsd(): Promise<number> {
    return total(await this.entries());
  }

  /** Writes a reservation counted at `capUsd`, durably, before the call is made; resolves with its id. */
  async reserve(call: { at: string; collectionId: string; mediaId: string; analyser: string; capUsd: number }): Promise<string> {
    const id = `res-${randomUUID()}`;
    await this.change((entries) => [...entries, { id, at: call.at, collectionId: call.collectionId, mediaId: call.mediaId, analyser: call.analyser, costUsd: call.capUsd, counted: "cap", outcome: "reserved" }]);
    return id;
  }

  /**
   * Settles a reservation with how the call ended. A reported cost replaces
   * the cap; an unknown one (`null`) keeps the reservation at its cap.
   */
  async settle(id: string, at: string, outcome: Exclude<SpendEntry["outcome"], "reserved">, costUsd: number | null): Promise<void> {
    await this.change((entries) => {
      const i = entries.findIndex((e) => e.id === id && e.outcome === "reserved");
      if (i < 0) throw new SpendLedgerUnreadable();
      const settled: SpendEntry = { ...entries[i], settledAt: at, outcome, ...(costUsd === null ? {} : { costUsd, counted: "reported" as const }) };
      return entries.map((e, j) => (j === i ? settled : e));
    });
  }

  /**
   * Marks every reservation still unsettled as `uncertain`, still counted at
   * its cap, and returns them. Only the run holding the run lock reserves, so
   * one found when that lock is taken belongs to a server that stopped mid-call: its
   * call may have been charged, and may still be.
   */
  async recoverUnsettled(at: string): Promise<SpendEntry[]> {
    const found: SpendEntry[] = [];
    await this.change((entries) => {
      const next = entries.map((e) => {
        if (e.outcome !== "reserved") return e;
        const recovered: SpendEntry = { ...e, settledAt: at, outcome: "uncertain", counted: "cap" };
        found.push(recovered);
        return recovered;
      });
      return found.length === 0 ? null : next;
    });
    return found;
  }

  /** Reads the entries, changes them and writes them, as one step among this process's; `null` writes nothing. */
  private change(apply: (entries: SpendEntry[]) => SpendEntry[] | null): Promise<void> {
    const next = this.queue.then(async () => {
      const entries = apply(await this.entries());
      if (entries) await this.write(entries);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async write(entries: SpendEntry[]): Promise<void> {
    const dir = path.dirname(this.file);
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try {
      await mkdir(dir, { recursive: true });
      const handle = await open(tmp, "wx", 0o644);
      try {
        await handle.writeFile(JSON.stringify({ version: 1, entries } satisfies Ledger, null, 2) + "\n", "utf-8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tmp, this.file);
      await nodeFs.syncDir(dir);
    } catch {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw new SpendLedgerUnwritable();
    }
  }
}

const total = (entries: readonly SpendEntry[]) => round(entries.reduce((sum, e) => sum + e.costUsd, 0));

/** Dollars to the hundredth of a cent, so sums of reported costs compare as written. */
export const round = (usd: number) => Math.round(usd * 10_000) / 10_000;
