/**
 * Whose words a scene's captions clip holds (#345, under #274): the one
 * decision of whether it is automatic production's own, which the compiler
 * (through `narration.ts`, which re-exports it) and the Studio's Outline both
 * ask, so they agree.
 *
 * Only automatic production stamps a clip `system`, and it makes a scene's
 * captions only from the scene's script lines. So a captions clip stamped
 * `system` holds words that came from the script and that no one has changed
 * since: a person's or an agent's edit, trim or move stamps the clip with
 * them, and the move automatic production makes to keep scenes contiguous
 * leaves their stamp as it is (`moveClip` in `changes/apply.ts`). Pure, with no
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
