/** When a scene plays: from its first clip to the end of its last. */
import type { Clip, Production } from "@/types/production";

/** The frames a scene's clips span, or null when it has none. */
export function sceneSpan(doc: Pick<Production, "timeline">, sceneId: string): { start: number; end: number } | null {
  const own = doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === sceneId));
  return own.length === 0 ? null : { start: Math.min(...own.map((c) => c.start)), end: Math.max(...own.map((c) => c.start + c.duration)) };
}
