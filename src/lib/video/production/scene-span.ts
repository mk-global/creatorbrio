/**
 * How long a scene is on the timeline (#531). A scene is measured from its
 * clips, but not from the motion graphics automatic production placed in it
 * from the plan: they lie over the scene, so moving or deleting one changes
 * neither the scene's length nor where it begins. Pure, for the page too.
 */
import type { Clip, Production } from "@/types/production";

/** Whether a clip is a motion graphic from the plan (`StoryStructure.graphics`). */
export const isPlanned = (clip: object): boolean => "plannedAt" in clip && clip.plannedAt !== undefined;

/** From a scene's first clip to the end of its last, `end` exclusive; null when it has none. */
export function sceneSpan(doc: Pick<Production, "timeline">, sceneId: string): { start: number; end: number } | null {
  const own = doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === sceneId && !isPlanned(c)));
  if (own.length === 0) return null;
  return { start: Math.min(...own.map((c) => c.start)), end: Math.max(...own.map((c) => c.start + c.duration)) };
}
