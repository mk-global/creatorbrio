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
import type { Production, Scene } from "@/types/production";
import { lineNarratable, narratableClaimIds } from "./claims";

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
 * The caption of every scene that has a held line, by scene id: what its
 * lines that may be narrated say, empty when none may. A scene with no held
 * line is not in the map. The compiler shows these in place of the caption
 * clips such a scene holds, so a held line is in no preview, render or export
 * even where nothing has realized the scene again since its claim changed.
 */
export function heldCaptions(doc: Production): Map<string, string> {
  const out = new Map<string, string>();
  if (!doc.script) return out;
  const ok = narratableClaimIds(doc);
  for (const scene of doc.storyboard?.scenes ?? []) {
    const { shown, held } = sceneLines(doc, scene, ok);
    if (held > 0) out.set(scene.id, shown.join(" "));
  }
  return out;
}
