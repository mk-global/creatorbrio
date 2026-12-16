/**
 * How long a narrated video runs (#348, under #274): a narrated scene lasts as
 * long as its take and a short silence, so a video whose estimate fit can run
 * past its format, and the pass checks before placing takes.
 */
import type { Production, Scene } from "@/types/production";
import { framesFor, ownedClips, sceneMs } from "./materialize";
import { NARRATION_TAIL_MS, type SceneNarration } from "./narration";
import type { Finding } from "./types";

/** A scene as long as it is now: its clips' span, else its planned length. */
function currentFrames(doc: Production, scene: Scene): number {
  const owned = ownedClips(doc, scene.id);
  if (owned.length === 0) return framesFor(doc, scene.durationTargetMs.max);
  return Math.max(...owned.map((o) => o.clip.start + o.clip.duration)) - Math.min(...owned.map((o) => o.clip.start));
}

/**
 * The video's length in frames with these takes: a scene with a take as the
 * take and its silence, a scene still to narrate (`pending`) as only that
 * silence, the least it can be whatever its take turns out to be, and every
 * other scene (held, or saying nothing) as it is now. With nothing pending it
 * is the length exactly.
 */
export function narratedFrames(doc: Production, takes: ReadonlyMap<string, SceneNarration>, pending: ReadonlySet<string>): number {
  let frames = 0;
  for (const scene of doc.storyboard?.scenes ?? []) {
    const take = takes.get(scene.id);
    frames += take ? framesFor(doc, sceneMs(scene, take)) : pending.has(scene.id) ? framesFor(doc, NARRATION_TAIL_MS) : currentFrames(doc, scene);
  }
  return frames;
}

const seconds = (ms: number) => String(Math.round(ms / 100) / 10);

/**
 * The finding about the narrated length, or null: material past
 * `format.maxDurationMs`, information outside the brief's target. `exact` is
 * false while some scenes have no take yet.
 */
export function lengthFinding(doc: Production, takes: ReadonlyMap<string, SceneNarration>, pending: ReadonlySet<string>): Finding | null {
  const ms = (narratedFrames(doc, takes, pending) * 1000) / doc.format.fps;
  const exact = pending.size === 0;
  const target = doc.brief.targetDurationMs;
  const asks = target ? `; the brief asks for ${seconds(target.min)} to ${seconds(target.max)} seconds` : "";
  if (ms > doc.format.maxDurationMs) {
    const scenes = doc.storyboard?.scenes ?? [];
    const longest = scenes
      .filter((s) => takes.has(s.id))
      .map((s) => ({ n: scenes.indexOf(s) + 1, ms: sceneMs(s, takes.get(s.id)!) }))
      .sort((a, b) => b.ms - a.ms || a.n - b.n)
      .slice(0, 3)
      .map((s) => `scene ${s.n} (${seconds(s.ms)} s)`);
    const named = longest.length > 1 ? `${longest.slice(0, -1).join(", ")} and ${longest.at(-1)}` : (longest[0] ?? "");
    return {
      code: "narration_too_long",
      severity: "material",
      message: `The narration makes the video ${exact ? "" : "at least "}${seconds(ms)} seconds long, ${seconds(ms - doc.format.maxDurationMs)} more than the ${seconds(doc.format.maxDurationMs)} seconds this format exports${asks}, so nothing is narrated and the video is silent until it is shorter. Shorten the lines of the longest scenes in the Outline${named ? `: ${named}` : ""}; the takes already bought are kept for the scenes you do not change`,
    };
  }
  if (exact && target && takes.size > 0 && (ms < target.min || ms > target.max)) {
    return { code: "narration_off_target", severity: "info", message: `The narration makes the video ${seconds(ms)} seconds long${asks.replace(";", ",")}` };
  }
  return null;
}
