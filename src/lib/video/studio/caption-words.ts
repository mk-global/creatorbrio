/**
 * Whether the Inspector offers to keep a caption's own words (#357, #372).
 *
 * A caption a person typed before automatic production stopped taking clips
 * over (#345), and that a pass of the earlier engine moved since, carries a
 * `system` stamp, so the compiler shows the script's lines in it instead of
 * the person's words. The document cannot tell such a caption from one
 * automatic production wrote, so the server reads the production's journal
 * and says who wrote each automatic caption's stored words (the production
 * view's `captionAuthors`, from `captionWordsAuthor`). An automatic caption
 * whose stored words are not what the preview shows of it is offered
 * `keepCaptionWords`, which makes it theirs with the words it holds, when a
 * person or an agent wrote them; never when automatic production did, as when
 * a line it wrote a caption for was rewritten in a scene edited by hand. When
 * the journal cannot say (history pruned, words that came with the production
 * when it was made), the offer is made as before, saying so and "if you typed
 * these words", with Undo. Decided from the preview the compiler made, so the
 * words compared are exactly the words a render shows.
 *
 * Nothing is offered in a scene still as its realization made it (`diverged`
 * false), whose words were the script's when realized, nor for words that are
 * a run of the scene's lines, held lines included, nor in a locked scene,
 * which the engine refuses to change (`offScriptCaption`, which the server
 * asks too).
 */
import { captionWords } from "@/lib/video/capabilities/captions";
import { isCaptionsClip } from "@/lib/video/capabilities/catalog";
import { offScriptCaption, type Authorship } from "@/lib/video/production/authorship";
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
  /** Who wrote the words, from the journal: a person, an agent, or `unknown` when it cannot say. */
  writtenBy: Exclude<Authorship, "system">;
}

/**
 * What to offer for an automatic caption, or null when there is nothing to
 * offer. `plan` must be the preview of `production`'s current revision, and
 * `heldLineIds` the lines the production's view names as held. A caption on a
 * hidden track, or with captions hidden, is drawn by nothing, so what it shows
 * cannot be told. `writtenBy` is what the view says of the clip; a clip it
 * does not name is one the journal was not asked about, so it counts as not
 * known.
 */
export function keepableWords(production: Production, clip: GraphicsClip, plan: Pick<RenderPlan, "captions"> | null, heldLineIds: readonly string[], writtenBy: Authorship = "unknown"): KeepableWords | null {
  if (!plan || production.timeline.captions?.hidden || writtenBy === "system") return null;
  const track = production.timeline.tracks.find((t) => t.clips.some((c) => c.id === clip.id));
  if (track?.kind !== "graphics" || track.hidden) return null;
  const offScript = offScriptCaption(production, clip);
  if (!offScript) return null;
  const { scene, words, sceneLines } = offScript;
  const shown = captionWords(
    plan.captions
      .filter((c) => c.clipId === clip.id)
      .map((c) => c.text)
      .join(" ")
  );
  if (words === shown) return null;
  const held = new Set(heldLineIds);
  if (!sceneLines.some((l) => held.has(l.id))) return { words, shown, whileHeld: null, writtenBy };
  const others = sceneLines.some((l) => l.text !== "" && !held.has(l.id));
  // The compiler counts a scene's captions clips on hidden tracks too.
  const captions = production.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c): c is GraphicsClip => c.kind === "graphics" && c.sceneId === scene.id && isCaptionsClip(c)));
  return { words, shown, whileHeld: others && captions.length <= 1 ? "other lines" : "nothing", writtenBy };
}
