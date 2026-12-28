/**
 * Scene-relative realization digests (#281, under #278).
 *
 * A scene's realization fingerprint is the digest of the clips the scene owns
 * when it was realized; `diverged` is true while the scene's clips digest to
 * something else, as after a hand edit. Both are scene-relative: each clip is
 * taken with its track and with its start relative to the scene's earliest
 * clip, and without its provenance (which records who last changed it, and
 * stays `system` on a captions clip that only had its timing changed), so a
 * timing ripple that moves a whole scene leaves both unchanged and never
 * marks later scenes hand-edited. A captions clip whose words are a person's
 * or an agent's (not stamped `system`) is the one exception: it is marked as
 * theirs, so a scene whose caption a person made their own, even with the
 * words it already held, is never one automatic production may realize over
 * (#357). Automatic production only realizes clips stamped `system`, so every
 * fingerprint it records is unchanged by this. A motion graphic from the plan
 * (`isPlanned`, #531) is left out: what a person does to it is kept in the plan,
 * so it never makes the scene theirs.
 *
 * The engine owns these fields: it stamps the fingerprint when a realization
 * is recorded and recomputes `diverged` for every scene at every commit, so
 * the flag is a pure function of the document's content and undo, redo and
 * label restores keep it consistent.
 */
import { createHash } from "node:crypto";

import type { Clip, Production } from "@/types/production";
import { captionIsTheirs } from "../caption-source";
import { isPlanned } from "../scene-span";

/** JSON with object keys sorted, so equal content always has one spelling. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** The scene-relative digest of the clips `sceneId` owns, but for the plan's motion graphics, as lower-case SHA-256 hex. */
export function realizationDigest(doc: Production, sceneId: string): string {
  const owned: Array<{ track: string; clip: Clip }> = [];
  for (const track of doc.timeline.tracks) {
    for (const clip of track.clips as Clip[]) if (clip.sceneId === sceneId && !isPlanned(clip)) owned.push({ track: track.id, clip });
  }
  const origin = owned.length === 0 ? 0 : Math.min(...owned.map((o) => o.clip.start));
  const relative = owned
    .map(({ track, clip }) => ({ track, clip: { ...clip, start: clip.start - origin, provenance: undefined }, ...(captionIsTheirs(clip) ? { theirs: true } : {}) }))
    .sort((a, b) => (a.clip.id < b.clip.id ? -1 : a.clip.id > b.clip.id ? 1 : 0));
  return createHash("sha256").update(canonicalJson(relative), "utf-8").digest("hex");
}

/**
 * Sets `diverged` on every realized scene of a freshly admitted copy, in
 * place. Called only on documents no one else holds.
 */
export function markDivergence(doc: Production): void {
  for (const scene of doc.storyboard?.scenes ?? []) {
    if (scene.realization) scene.realization.diverged = realizationDigest(doc, scene.id) !== scene.realization.fingerprint;
  }
}
