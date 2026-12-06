/**
 * Whether the Inspector offers to keep a caption's own words (#357).
 *
 * A caption a person typed before automatic production stopped taking clips
 * over (#345), and that a pass of the earlier engine moved since, carries a
 * `system` stamp, so the compiler shows the script's lines in it instead of
 * the person's words. The document cannot tell such a caption from one
 * automatic production wrote, and nothing reads the journal to find out, so
 * the person decides: an automatic caption whose stored words are not what
 * the preview shows of it is offered `keepCaptionWords`, which makes it
 * theirs with the words it holds. Decided from the preview the compiler made,
 * so the words compared are exactly the words a render shows.
 */
import { captionWords } from "@/lib/video/capabilities/captions";
import { captionTexts, isAutomaticCaption } from "@/lib/video/production/caption-source";
import type { RenderPlan } from "@/lib/video/render/plan";
import type { GraphicsClip, Production } from "@/types/production";

/**
 * The words an automatic caption holds when the preview shows other words for
 * it (or none), or null when there is nothing to offer. `plan` must be the
 * preview of `production`'s current revision. A caption on a hidden track, or
 * with captions hidden, is drawn by nothing, so what it shows cannot be told.
 */
export function keepableWords(production: Production, clip: GraphicsClip, plan: Pick<RenderPlan, "captions"> | null): string | null {
  if (!plan || production.timeline.captions?.hidden || !isAutomaticCaption(production, clip)) return null;
  const track = production.timeline.tracks.find((t) => t.clips.some((c) => c.id === clip.id));
  if (track?.kind !== "graphics" || track.hidden) return null;
  const texts = captionTexts(clip);
  const stored = texts === null ? "" : captionWords(texts.join(" "));
  if (stored === "") return null;
  const shown = captionWords(
    plan.captions
      .filter((c) => c.clipId === clip.id)
      .map((c) => c.text)
      .join(" ")
  );
  return stored === shown ? null : stored;
}
