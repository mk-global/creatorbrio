/**
 * Step fingerprints (#283, under #278).
 *
 * A step's fingerprint is the SHA-256 of its kind, its unit and its named
 * inputs, each a canonical JSON slice of the production (sorted keys, so the
 * Studio's and an agent's spelling of the same content agree). Server stamps
 * are removed from slices by path, never by key name, so a field that happens
 * to share a stamp's name still counts:
 *
 * - `revision`, `schemaVersion`, `createdAt`, `updatedAt`, `brief.updatedAt`, `stageAdvance`;
 * - scene `provenance`, `approvals[].at` and `approvals[].revision`, `advance`,
 *   `realization.materializedAtRevision` and `realization.diverged`;
 * - clip `provenance`;
 * - script line `author` (#380), in the whole-document slice.
 *
 * Substantive content, rights, usage intent and claims always stay in. A
 * verification step's fingerprint also names its validator and version, the
 * policy version and the configuration that changes its verdict, so earlier
 * evidence is reused only while all of those are unchanged.
 */
import { createHash } from "node:crypto";

import { canonicalJson } from "@/lib/video/production/changes";
import type { Clip, Production, Scene } from "@/types/production";

export const sha256 = (text: string): string => createHash("sha256").update(text, "utf-8").digest("hex");

/** The digest of a value's canonical JSON. */
export const digest = (value: unknown): string => sha256(canonicalJson(value));

export interface FingerprintInput {
  kind: string;
  unit: string;
  inputs: Record<string, unknown>;
}

/** The step fingerprint and each input's digest, for the report's "what changed". */
export function fingerprint({ kind, unit, inputs }: FingerprintInput): { fingerprint: string; inputs: Record<string, string> } {
  const digests: Record<string, string> = {};
  for (const [name, value] of Object.entries(inputs)) digests[name] = digest(value);
  return { fingerprint: digest({ kind, unit, inputs: digests }), inputs: digests };
}

/** A copy of `value` without the named keys. */
function without<T extends object>(value: T, keys: readonly string[]): Record<string, unknown> {
  const out = { ...value } as Record<string, unknown>;
  for (const key of keys) delete out[key];
  return out;
}

/** A scene without its stamps. */
export function sceneSlice(scene: Scene): unknown {
  return {
    ...without(scene, ["provenance", "advance", "approvals", "realization"]),
    approvals: scene.approvals.map((a) => without(a, ["at", "revision"])),
    realization: scene.realization && { clipIds: scene.realization.clipIds, fingerprint: scene.realization.fingerprint },
  };
}

/** A clip without its provenance. */
export function clipSlice(clip: Clip): unknown {
  return without(clip, ["provenance"]);
}

/**
 * The production without its stamps, for a whole-document comparison. The
 * schema version is a stamp too: a migration changes it and nothing the person
 * made, so a hold recorded against a document of an older schema must still
 * match the same content once it is read as the current one (#342).
 */
export function productionSlice(doc: Production): unknown {
  return {
    ...without(doc, ["revision", "createdAt", "updatedAt", "stageAdvance", "schemaVersion"]),
    brief: without(doc.brief, ["updatedAt"]),
    // A line's authorship stamp (#380) is the engine's record of who decided it, not content.
    script: doc.script && { ...doc.script, sections: doc.script.sections.map((s) => ({ ...s, lines: s.lines.map((l) => without(l, ["author"])) })) },
    storyboard: doc.storyboard && { ...doc.storyboard, scenes: doc.storyboard.scenes.map(sceneSlice) },
    timeline: { ...doc.timeline, tracks: doc.timeline.tracks.map((t) => ({ ...t, clips: (t.clips as Clip[]).map(clipSlice) })) },
  };
}

/** Lists the inputs whose digests differ between two records, for the report. */
export function changedInputs(before: Record<string, string> | undefined, after: Record<string, string>): string[] {
  if (!before) return Object.keys(after);
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter((n) => before[n] !== after[n]).sort();
}
