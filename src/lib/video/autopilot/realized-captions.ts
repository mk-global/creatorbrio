/**
 * The caption words automatic production realized for each captions clip
 * (#372), beside its step ledger in
 * `data/video/<productionId>/autopilot/captions/<clipId>.json`.
 *
 * The production view says who wrote an automatic caption's stored words from
 * the journal, which the store keeps for at least the newest 64 generations.
 * Past that, this record answers for automatic production: the cue texts it
 * realized for a clip are its words for as long as the clip holds them or a
 * run of them (a trim, or the half of a split that keeps the clip's id, cuts
 * whole cues away). The pass keeps them once a realization is committed, or
 * found already as it would be made, under its run's lease; the production
 * view reads one small file for each caption it asks about, and never writes.
 * A record that is missing, damaged or too large answers nothing, and the
 * view then says what the journal says.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { ID_PATTERN } from "@/lib/video/production/primitives";

/** The realizations kept for a clip, newest last; an older one drops out, and its words are then answered by the journal alone. */
export const REALIZED_CAPTIONS_RETAINED = 8;
/** The largest record read: eight realizations at the captions' limits fit well within it. */
const MAX_BYTES = 1 << 20;
const VERSION = 1;

export interface RealizedCaptions {
  version: typeof VERSION;
  clipId: string;
  /** Each realization's cue texts, in cue order, oldest first. */
  realized: string[][];
}

/** The record's file in a production's `autopilot` folder, or null for an id that cannot name a file. */
export function realizedCaptionsFile(autopilotDir: string, clipId: string): string | null {
  return ID_PATTERN.test(clipId) ? path.join(/*turbopackIgnore: true*/ autopilotDir, "captions", `${clipId}.json`) : null;
}

/** The realizations a record holds, or none when it is not a record of this clip as this code writes it. */
export function parseRealizedCaptions(raw: string, clipId: string): string[][] {
  try {
    const value = JSON.parse(raw) as Partial<RealizedCaptions>;
    const ok = value?.version === VERSION && value.clipId === clipId && Array.isArray(value.realized) && value.realized.every((r) => Array.isArray(r) && r.every((t) => typeof t === "string"));
    return ok ? value.realized!.slice(-REALIZED_CAPTIONS_RETAINED) : [];
  } catch {
    return [];
  }
}

/** The cue texts automatic production realized for a clip, oldest first; none when it kept none or the record cannot be read. Read-only. */
export async function readRealizedCaptions(storeRoot: string, productionId: string, clipId: string): Promise<string[][]> {
  if (!ID_PATTERN.test(productionId)) return [];
  const file = realizedCaptionsFile(path.join(/*turbopackIgnore: true*/ storeRoot, productionId, "autopilot"), clipId);
  if (!file) return [];
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_BYTES) return [];
    return parseRealizedCaptions(await readFile(file, "utf-8"), clipId);
  } catch {
    return [];
  }
}
