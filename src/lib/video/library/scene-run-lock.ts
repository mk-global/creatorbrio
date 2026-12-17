/**
 * The one scene summary run of an installation, across processes (#419):
 * `data/video-media/scene-summaries/run.lock`, so two servers on one data
 * folder never both make calls and write the ledger.
 *
 * - The lock holds its owner's process id, host and start time
 *   (`process-owner.ts`) and the instance that took it. It is written whole to
 *   a temporary file and hard-linked into place, so it is never seen empty or
 *   half written, and only one contender can create it.
 * - A lock whose owner process is gone (or whose process id now belongs to
 *   another process) is stale and taken over. One owned on another host, or
 *   by a live process, is never taken. A lock that cannot be read is treated
 *   as held, so the lock is never broken on a guess; deleting the file is the
 *   operator's step once no server is running.
 * - A lock this instance already holds (one a failed release left) is ours.
 */
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { currentProcess, ownerAlive, type ProcessOwner } from "@/lib/video/process-owner";

type Holder = ProcessOwner & { instance: string };

/** `ours` is a lock this instance already holds. */
export type LockResult = "acquired" | "ours" | "held";

function parseHolder(raw: string): Holder | null {
  try {
    const holder = JSON.parse(raw) as Holder;
    return typeof holder?.pid === "number" && typeof holder.host === "string" && typeof holder.instance === "string" ? holder : null;
  } catch {
    return null;
  }
}

/** Removes the lock only if it still holds `raw`: it is moved aside, checked, and put back when it was another's. */
async function removeIf(file: string, raw: string): Promise<boolean> {
  const aside = `${file}.${randomUUID()}.stale`;
  try {
    await rename(file, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
  const moved = await readFile(aside, "utf-8").catch(() => null);
  if (moved !== raw) {
    await link(aside, file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  await rm(aside, { force: true });
  return moved === raw;
}

export class SceneRunLock {
  readonly file: string;
  private readonly instance = randomUUID();

  constructor(private readonly dir: string) {
    this.file = path.join(/*turbopackIgnore: true*/ dir, "run.lock");
  }

  /** Takes the lock, or says why not: `held` by a live process, another host, or a lock that cannot be read. */
  async acquire(): Promise<LockResult> {
    const identity = JSON.stringify({ ...currentProcess(), instance: this.instance });
    for (let attempt = 0; attempt < 3; attempt++) {
      await mkdir(this.dir, { recursive: true });
      const tmp = `${this.file}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, identity, { mode: 0o644 });
        await link(tmp, this.file);
        return "acquired";
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      } finally {
        await rm(tmp, { force: true });
      }
      const raw = await readFile(this.file, "utf-8").catch(() => null);
      if (raw === null) continue;
      const holder = parseHolder(raw);
      if (!holder) return "held";
      if (holder.instance === this.instance) return "ours";
      if (ownerAlive(holder) !== false) return "held";
      if (!(await removeIf(this.file, raw))) return "held";
    }
    return "held";
  }

  /** Removes the lock if this instance holds it. */
  async release(): Promise<void> {
    const holder = parseHolder(await readFile(this.file, "utf-8").catch(() => ""));
    if (holder?.instance === this.instance) await rm(this.file, { force: true });
  }
}
