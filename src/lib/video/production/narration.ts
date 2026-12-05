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
import { captionWords } from "@/lib/video/capabilities/captions";
import { captionTexts, isAutomaticCaption } from "./caption-source";
import { realizationDigest } from "./changes/realization";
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

/** What the compiler does with a captions clip: shows it as stored, or makes its cues again from the scene's text. */
export type CaptionShown = { kind: "stored" } | { kind: "derived"; text: string; alone: boolean };

/**
 * Whether `part` (words, as `captionWords` writes them) is a run of
 * consecutive words of `whole`. Nothing is a run of anything.
 */
function isRun(part: string, whole: string): boolean {
  return part === "" || ` ${whole} `.includes(` ${part} `);
}

/**
 * Whether the scene's clips are exactly what its realization made, decided
 * from content as `heldBy` does, never from the stored `diverged` flag: no
 * one has trimmed, split, nudged, re-timed or edited any of them since.
 */
function asRealized(doc: Production, scene: Scene): boolean {
  return scene.realization !== undefined && realizationDigest(doc, scene.id) === scene.realization.fingerprint;
}

/**
 * What the compiler shows for a captions clip, the one rule for it, which the
 * Outline's mark (through `sceneCaptionSource`) follows too. `siblings` is how
 * many captions clips the clip's scene owns, itself included.
 *
 * An automatic caption (`isAutomaticCaption`) shows the scene's lines that may
 * be narrated, `text` below, in every run state, without a pass:
 * - Whose cues already say `text`, in any timing, it shows as stored.
 * - In a scene exactly as its realization made it, the clip is the one the
 *   pass made, so a line rewritten, deleted, held or released since is shown
 *   by making the cues again from `text` over the clip's own length (nothing
 *   when none may be narrated).
 * - In a scene edited by hand (a clip of it trimmed, split, nudged, re-timed
 *   or changed since the pass made them, or none ever realized), the caption
 *   keeps its words while they are still a run of consecutive words of
 *   `text`, so no word of a line held, deleted or rewritten is shown by it.
 *   When they are not, because a line it shows changed or is held, it is made
 *   again from `text` if it is the scene's only captions clip (which can bring
 *   back words a trim cut away), and shows nothing if the scene has several.
 *   Automatic production never realizes a hand-edited scene again, so a line
 *   released or added later appears there only after the person undoes the
 *   edit or edits the caption in the Inspector.
 *
 * Any other captions clip (words a person or an agent wrote) shows as stored,
 * except that while its scene has a held line it shows `text` too if it is the
 * scene's only captions clip, and nothing if there are several, so a held line
 * is never in the picture or the sidecars and the text is never repeated. A
 * move, a trim, a split or a re-timing writes no words, so such an edit leaves
 * a clip automatic (`keepAutomaticCaptions`). The compiler leaves a clip whose
 * made-again cues equal its stored ones as stored.
 */
export function captionShown(doc: Production, clip: Clip, siblings: number, ok: ReadonlySet<string> = narratableClaimIds(doc)): CaptionShown {
  const stored: CaptionShown = { kind: "stored" };
  if (clip.kind !== "graphics" || clip.sceneId === undefined || !doc.script) return stored;
  const scene = doc.storyboard?.scenes.find((s) => s.id === clip.sceneId);
  if (!scene) return stored;
  const { shown, held } = sceneLines(doc, scene, ok);
  const text = shown.join(" ");
  const wanted = captionWords(text);
  const texts = captionTexts(clip);
  const words = texts === null ? null : captionWords(texts.join(" "));
  const alone = siblings <= 1;
  if (!isAutomaticCaption(doc, clip)) {
    if (held === 0 || words === wanted) return stored;
    return { kind: "derived", text, alone };
  }
  if (words === null || words === wanted) return stored;
  if (asRealized(doc, scene)) return { kind: "derived", text, alone };
  return isRun(words, wanted) ? stored : { kind: "derived", text, alone };
}
