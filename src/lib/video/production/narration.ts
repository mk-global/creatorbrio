/**
 * What a scene's script lines show (#345, under #274): the part of a script
 * that may be narrated, the one place that decides it for automatic
 * production and for the compiler.
 *
 * A held line (it cites a claim that may not be narrated now, see
 * `lineNarratable`) stays in the script but is left out of its scene's
 * caption, because until narration exists the caption is what is narrated;
 * releasing it brings it back. Pure, and reading only the production, so it
 * holds whether or not a run is going.
 */
import type { Clip, Production, Scene } from "@/types/production";
import { isAutomaticCaption } from "./caption-source";
import { lineNarratable, narratableClaimIds } from "./claims";

export { isAutomaticCaption, sceneCaptionSource, type CaptionSource } from "./caption-source";

/** A scene's script lines as its caption uses them: those it may show, and how many are held. */
export function sceneLines(doc: Production, scene: Scene, ok: ReadonlySet<string> = narratableClaimIds(doc)): { shown: string[]; held: number } {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const shown: string[] = [];
  let held = 0;
  for (const id of scene.scriptLineIds) {
    const line = lines.get(id);
    if (!line?.text) continue;
    if (lineNarratable(doc, line.claimIds, ok)) shown.push(line.text);
    else held += 1;
  }
  return { shown, held };
}

/** The caption a scene shows: the text of its script lines that may be shown, in order. */
export function sceneCaption(doc: Production, scene: Scene): string {
  return sceneLines(doc, scene).shown.join(" ");
}

/**
 * What the compiler shows in a captions clip in place of the words it holds,
 * or undefined when it shows them as stored: the one rule for it, which the
 * Outline's mark (through `sceneCaptionSource`) follows too.
 *
 * - An automatic caption (`isAutomaticCaption`) always shows what its scene's
 *   lines that may be narrated say now, empty when none may, whatever run
 *   state the production is in: a line rewritten, deleted, held or released is
 *   shown as the script says without any pass realizing the scene again.
 * - Any other captions clip (words a person or an agent wrote, or a clip a
 *   person split) shows as stored, except that while its scene has a held line
 *   it shows what the scene's lines that may be narrated say too, so a held
 *   line is never in the picture or the sidecars.
 *
 * A move, a trim or a re-timing writes no words, so such an edit leaves a
 * clip automatic (`keepAutomaticCaptions`). A clip whose cues already say this
 * text, in any timing, is left as stored by the compiler: showing it changes
 * nothing, and a person's re-timing is kept.
 */
export function captionOverride(doc: Production, clip: Clip, ok: ReadonlySet<string> = narratableClaimIds(doc)): string | undefined {
  if (clip.kind !== "graphics" || clip.sceneId === undefined || !doc.script) return undefined;
  const scene = doc.storyboard?.scenes.find((s) => s.id === clip.sceneId);
  if (!scene) return undefined;
  const { shown, held } = sceneLines(doc, scene, ok);
  return isAutomaticCaption(doc, clip) || held > 0 ? shown.join(" ") : undefined;
}
