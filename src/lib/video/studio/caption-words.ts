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
 *
 * Nothing is offered in a scene still as its realization made it (`diverged`
 * false), whose words were the script's when realized, nor for words that are
 * a run of the scene's lines, held lines included, nor in a locked scene,
 * which the engine refuses to change. Without the journal the Studio cannot
 * tell every typed caption from one automatic production wrote: in a scene
 * edited by hand, a caption may hold a rewritten line's earlier words, and
 * those are offered too, under the offer's "if you typed these words" and
 * with Undo.
 */
import { captionWords } from "@/lib/video/capabilities/captions";
import { isCaptionsClip } from "@/lib/video/capabilities/catalog";
import { captionTexts, isAutomaticCaption } from "@/lib/video/production/caption-source";
import type { RenderPlan } from "@/lib/video/render/plan";
import type { Clip, GraphicsClip, Production } from "@/types/production";

export interface KeepableWords {
  /** The words the caption holds, which it shows once kept. */
  words: string;
  /** What the preview shows in it now, "" for nothing. */
  shown: string;
  /**
   * What it shows once kept while a line of its scene is held, by the
   * compiler's rule for a person's caption: the scene's other lines when it is
   * the scene's only captions clip and another line may be shown, otherwise
   * nothing; null when no line of the scene is held.
   */
  whileHeld: "other lines" | "nothing" | null;
}

/**
 * What to offer for an automatic caption, or null when there is nothing to
 * offer. `plan` must be the preview of `production`'s current revision, and
 * `heldLineIds` the lines the production's view names as held. A caption on a
 * hidden track, or with captions hidden, is drawn by nothing, so what it shows
 * cannot be told.
 */
export function keepableWords(production: Production, clip: GraphicsClip, plan: Pick<RenderPlan, "captions"> | null, heldLineIds: readonly string[]): KeepableWords | null {
  if (!plan || production.timeline.captions?.hidden || !isAutomaticCaption(production, clip)) return null;
  const track = production.timeline.tracks.find((t) => t.clips.some((c) => c.id === clip.id));
  if (track?.kind !== "graphics" || track.hidden) return null;
  const scene = production.storyboard?.scenes.find((s) => s.id === clip.sceneId);
  if (!scene || scene.status === "locked" || scene.realization?.diverged === false) return null;
  const texts = captionTexts(clip);
  const words = texts === null ? "" : captionWords(texts.join(" "));
  const lines = new Map((production.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const sceneLines = scene.scriptLineIds.flatMap((id) => lines.get(id) ?? []);
  const script = captionWords(sceneLines.map((l) => l.text).join(" "));
  if (words === "" || ` ${script} `.includes(` ${words} `)) return null;
  const shown = captionWords(
    plan.captions
      .filter((c) => c.clipId === clip.id)
      .map((c) => c.text)
      .join(" ")
  );
  if (words === shown) return null;
  const held = new Set(heldLineIds);
  if (!sceneLines.some((l) => held.has(l.id))) return { words, shown, whileHeld: null };
  const others = sceneLines.some((l) => l.text !== "" && !held.has(l.id));
  // The compiler counts a scene's captions clips on hidden tracks too.
  const captions = production.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c): c is GraphicsClip => c.kind === "graphics" && c.sceneId === scene.id && isCaptionsClip(c)));
  return { words, shown, whileHeld: others && captions.length <= 1 ? "other lines" : "nothing" };
}
