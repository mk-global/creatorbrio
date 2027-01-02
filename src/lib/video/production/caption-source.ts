/** The words a captions clip holds, for whoever needs them and not their look. Pure, for the page too. */
import type { GraphicsClip } from "@/types/production";

/**
 * The texts of a captions clip's cues in order, or null when its parameters
 * are not cues of text. Read from the stored parameters, so no capability
 * catalog is needed.
 */
export function captionTexts(clip: Pick<GraphicsClip, "capability">): string[] | null {
  const params: unknown = clip.capability.params;
  if (typeof params !== "object" || params === null) return null;
  const cues: unknown = (params as { cues?: unknown }).cues;
  if (!Array.isArray(cues)) return null;
  const texts: string[] = [];
  for (const cue of cues) {
    const text: unknown = typeof cue === "object" && cue !== null ? (cue as { text?: unknown }).text : undefined;
    if (typeof text !== "string") return null;
    texts.push(text);
  }
  return texts;
}
