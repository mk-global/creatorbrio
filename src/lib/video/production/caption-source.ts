/**
 * Whose words a scene's captions clip holds (#345, under #274): the one
 * decision of whether it is automatic production's own, which the compiler
 * (through `narration.ts`, which re-exports it) and the Studio's Outline both
 * ask, so they agree.
 *
 * Only automatic production stamps a clip `system`, and it makes a scene's
 * captions only from the scene's script lines. The engine keeps that stamp on
 * a captions clip through any change that writes no words: a move, a trim, a
 * split, a re-timing or a new look leaves the stamp as it was, because the
 * words are still the script's (`keepAutomaticCaptions` in
 * `changes/caption-ownership.ts`). A change that writes words (a cue's text, a
 * cue added or removed with no trim or split, a clip made by hand) stamps the
 * clip with whoever made it, and a clip that still holds the script's words
 * cannot be moved out of its scene (`detachedCaptionIssues`). So a captions clip
 * stamped `system` holds words that came from the script, and the move
 * automatic production makes to keep scenes contiguous leaves a person's or an
 * agent's stamp as it is (`moveClip` in `changes/apply.ts`). Pure, with no
 * dependency beyond types, so the browser can import it.
 */
import type { Clip, GraphicsClip, Production, Scene } from "@/types/production";

/**
 * Whether a captions clip is automatic production's own: it belongs to a
 * scene, automatic production made it, and the production has a script it was
 * made from. The caller has already decided the clip is a captions clip.
 */
export function isAutomaticCaption(doc: Pick<Production, "script" | "storyboard">, clip: Pick<GraphicsClip, "sceneId" | "provenance">): boolean {
  if (clip.sceneId === undefined || clip.provenance.by !== "system" || !doc.script) return false;
  return (doc.storyboard?.scenes ?? []).some((scene) => scene.id === clip.sceneId);
}

/** Where a scene's caption comes from: `script` when every captions clip it owns is automatic, `own` when one is not, `none` when it owns none. */
export type CaptionSource = "script" | "own" | "none";

/** `isCaptions` tells a captions clip from another graphic, which the capability catalog knows and this module does not. */
export function sceneCaptionSource(doc: Pick<Production, "script" | "storyboard" | "timeline">, scene: Pick<Scene, "id">, isCaptions: (clip: GraphicsClip) => boolean): CaptionSource {
  const clips = doc.timeline.tracks.flatMap((track) => (track.clips as Clip[]).filter((clip): clip is GraphicsClip => clip.kind === "graphics" && clip.sceneId === scene.id && isCaptions(clip)));
  if (clips.length === 0) return "none";
  return clips.every((clip) => isAutomaticCaption(doc, clip)) ? "script" : "own";
}

/**
 * The texts of a captions clip's cues in order, or null when its parameters
 * are not cues of text. Read from the stored parameters, so the engine needs
 * no capability catalog: only the words matter here, never the timing.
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

/**
 * Whether a captions clip's words are a person's or an agent's: it is not
 * stamped `system` (#357). Who last changed a clip is not part of what it
 * shows, but whose words a caption holds is, since an automatic caption shows
 * the script instead, so the realization digest and the locked-scene and scope
 * guards count this, and nothing else of a clip's provenance.
 */
export function captionIsTheirs(clip: Clip): boolean {
  return clip.kind === "graphics" && clip.provenance.by !== "system" && captionTexts(clip) !== null;
}
