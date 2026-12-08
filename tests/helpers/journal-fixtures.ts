/**
 * Journal records the current engine never writes, for tests of what the
 * journal says (#372): a change set committed by the engine before #345,
 * which stamped every clip it moved with its own actor, so a pass's move made
 * a person's caption `system`. The record is written exactly as the store
 * writes one (its document under its content hash, then the record under the
 * next generation), on top of the open run, so the store reads it and keeps
 * working from it.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { markDivergence } from "@/lib/video/production/changes";
import { decodeRecord, generationFile } from "@/lib/video/production/store";
import type { Production } from "@/types/production";

/** Commits `edit` of the current document as change set `changeSetId` of the open run, as the earlier engine would have; returns the generation. */
export async function commitAsEarlierEngine(storeRoot: string, productionId: string, changeSetId: string, edit: (doc: Production) => void): Promise<number> {
  const dir = path.join(storeRoot, productionId);
  const generations = (await readdir(path.join(dir, "journal"))).map((n) => Number(n.replace(/\.json$/, ""))).sort((a, b) => a - b);
  const latest = generations.at(-1)!;
  const decoded = decodeRecord(await readFile(path.join(dir, "journal", generationFile(latest)), "utf8"));
  if (!decoded.ok) throw new Error(decoded.message);
  const record = decoded.record;
  if (!record.run) throw new Error("the earlier engine's pass committed in a run: begin one first");
  const doc = JSON.parse(await readFile(path.join(dir, "snapshots", `${record.current}.json`), "utf8")) as Production;
  edit(doc);
  doc.revision = record.revision + 1;
  doc.updatedAt = new Date().toISOString();
  markDivergence(doc);
  const json = JSON.stringify(doc);
  const hash = createHash("sha256").update(json, "utf-8").digest("hex");
  await writeFile(path.join(dir, "snapshots", `${hash}.json`), json);
  const next = { ...record, generation: latest + 1, at: doc.updatedAt, event: { kind: "change", id: changeSetId }, revision: doc.revision, current: hash, run: { ...record.run, changeSetIds: [...record.run.changeSetIds, changeSetId] } };
  await writeFile(path.join(dir, "journal", generationFile(latest + 1)), JSON.stringify(next), { flag: "wx" });
  return latest + 1;
}
