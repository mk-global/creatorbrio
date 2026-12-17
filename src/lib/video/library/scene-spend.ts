/**
 * What scene summaries have spent (#419, F5 on #398): one durable ledger for
 * the installation, so a person's cap holds across runs and restarts.
 *
 *   data/video-media/scene-summaries/ledger.json
 *     { version: 1, entries: [{ at, collectionId, mediaId, costUsd, counted, outcome }] }
 *
 * - An entry is written after every model call, before the next one starts.
 * - `counted` is `reported` when the CLI reported the call's cost, and `cap`
 *   when it did not (a timeout, a stop, an unreadable answer): such a call may
 *   have spent its whole allowance, so it is counted at its cap.
 * - Writes are atomic (a temporary file, then a rename) and serialised in the
 *   process; one summary run at a time per installation writes it.
 * - A ledger that cannot be read is never treated as empty: the run refuses to
 *   start, so a damaged file can never hide what was spent.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import type { MediaRegistry } from "../media/registry";

export interface SpendEntry {
  at: string;
  collectionId: string;
  mediaId: string;
  costUsd: number;
  counted: "reported" | "cap";
  outcome: "summarised" | "failed" | "uncertain" | "stopped";
}

interface Ledger {
  version: 1;
  entries: SpendEntry[];
}

export class SpendLedgerUnreadable extends Error {
  constructor() {
    super("the scene summaries' spending ledger cannot be read, so no call is made until it is repaired");
    this.name = "SpendLedgerUnreadable";
  }
}

const OUTCOMES = new Set(["summarised", "failed", "uncertain", "stopped"]);
const validEntry = (e: unknown): e is SpendEntry => {
  if (!e || typeof e !== "object") return false;
  const x = e as Record<string, unknown>;
  return (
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

  constructor(registry: MediaRegistry) {
    this.file = path.join(/*turbopackIgnore: true*/ registry.root, "scene-summaries", "ledger.json");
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

  /** The total spent, in US dollars. */
  async spentUsd(): Promise<number> {
    return round((await this.entries()).reduce((sum, e) => sum + e.costUsd, 0));
  }

  /** Records one call, after it ended. */
  record(entry: SpendEntry): Promise<void> {
    const next = this.queue.then(async () => {
      const entries = [...(await this.entries()), entry];
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify({ version: 1, entries } satisfies Ledger, null, 2) + "\n", { mode: 0o644 });
      await rename(tmp, this.file);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}

/** Dollars to the hundredth of a cent, so sums of reported costs compare as written. */
export const round = (usd: number) => Math.round(usd * 10_000) / 10_000;
