/**
 * A scene's expected length before its narration is bought (#396, under
 * #398): the narrator part of the one estimator beside the length authority
 * (`sceneMs` in `materialize.ts`, `narratedFrames` in `narration-length.ts`).
 *
 * A narrated scene lasts as long as its take and the tail (`sceneMs`); before
 * its take exists, it is expected to last as long as its words take at the
 * voice's rate (`voice-rate.ts`), and the same tail. A measured length always
 * replaces the estimate. A dialogue scene (#477) plays a stretch of its source
 * at the source's own pace, so its length is that stretch in whole frames
 * (`dialogueSceneMs`), with no tail and no minimum; beat scenes keep their
 * planned length, so no second timing system exists.
 *
 * A scene also has a planned length (`sectionMs`), the length of its title
 * card while it has no take and of the silent version: its words at the same
 * rate, at least three seconds, without the tail. Both are built on one
 * estimate of a line (`speechMs`).
 *
 * Words are counted as narration counts them (`spokenWords`), the unit a
 * take's words are matched in and its rate is measured in.
 */
import { spokenWords } from "@/lib/video/production/narration";
import type { Production, Scene } from "@/types/production";
import { NARRATION_TAIL_MS, spokenLines } from "./narration";
import { directionOf, holdOf, pausesMs, pausesOf } from "./scene-cut";

/** The rate estimates use, in words a minute, while a voice has too few takes to measure (#396). */
export const DEFAULT_WPM = 150;

/** How long a line's words take to say at `wpm`, to a tenth of a second, and at least half a second. */
export function speechMs(text: string, wpm: number): number {
  return Math.max(500, Math.round((spokenWords(text).length / wpm) * 600) * 100);
}

/** A narrator scene's expected length before its take exists: its lines' words at `wpm`, then the tail every narrated scene keeps. */
export function narratorSceneMs(lines: ReadonlyArray<{ text: string }>, wpm: number): number {
  return lines.reduce((sum, line) => sum + speechMs(line.text, wpm), 0) + NARRATION_TAIL_MS;
}

/** The shortest scene a script section becomes. */
export const MIN_SECTION_MS = 3_000;

/** A section's planned scene length: its lines' words at `wpm`, at least three seconds. */
export const sectionMs = (lines: ReadonlyArray<{ text: string }>, wpm: number): number =>
  Math.max(MIN_SECTION_MS, lines.reduce((sum, line) => sum + speechMs(line.text, wpm), 0));

/**
 * The length a scene without a take is expected to run before narration is bought (#396): what its narration says, at
 * the voice's rate, plus the tail. A quoted line is never part of it (#474).
 */
export function expectedSceneMs(doc: Production, scene: Scene, ok: ReadonlySet<string>, wpm: number): number {
  const lines = spokenLines(doc, scene, ok);
  // The pauses its plan asks for (#554) count beyond the breath already in the estimate.
  const ids = lines.map((l) => l.id);
  // So does the last picture's hold at the end of the video, unless its last line has a pause of its own.
  const ending = doc.storyboard?.scenes.at(-1)?.id === scene.id && !pausesOf(scene, ids).has(ids.length - 1) ? directionOf(doc)?.ending : null;
  return narratorSceneMs(lines, wpm) + pausesMs(scene, ids, NARRATION_TAIL_MS) + (ending ? Math.max(0, holdOf(ending) - NARRATION_TAIL_MS) : 0);
}

/**
 * A dialogue scene's planned length (#477): the stretch of its source it plays, from its first quoted line's start to its
 * last line's end, in whole frames of `fps` and at least one, as whole milliseconds. A quote plays at its own length, so
 * neither the three-second minimum of a narrator section nor the narration tail applies.
 */
export function dialogueSceneMs(lines: ReadonlyArray<{ range: { inUs: number; outUs: number } }>, fps: number): number {
  const stretchUs = lines[lines.length - 1].range.outUs - lines[0].range.inUs;
  const frames = Math.max(1, Math.round((stretchUs * fps) / 1_000_000));
  return Math.max(1, Math.round((frames * 1000) / fps));
}
