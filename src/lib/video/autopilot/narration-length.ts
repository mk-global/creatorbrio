/**
 * How long a narrated video runs (#348, under #274): a narrated scene lasts as
 * long as its take and a short silence, so a video whose estimate fit can run
 * past its format, and the pass checks before placing takes. Before it buys
 * the first take of a pass, it also says when the video is expected to miss
 * the brief's length (#402), counting the scenes still to narrate by #396's
 * estimate.
 */
import type { Production, Scene } from "@/types/production";
import { framesFor, ownedClips, sceneMs } from "./materialize";
import { NARRATION_TAIL_MS, type SceneNarration } from "./narration";
import type { Finding } from "./types";
import { MIN_TAKES, type VoiceRate } from "./voice-rate";

/** A scene as long as it is now: its clips' span, else its planned length. */
function currentFrames(doc: Production, scene: Scene): number {
  const owned = ownedClips(doc, scene.id);
  if (owned.length === 0) return framesFor(doc, scene.durationTargetMs.max);
  return Math.max(...owned.map((o) => o.clip.start + o.clip.duration)) - Math.min(...owned.map((o) => o.clip.start));
}

/**
 * The video's length in frames with these takes: a scene with a take as the
 * take and its silence, a scene still to narrate (`pending`) as its estimate
 * in `estimates` when one is given, else as only that silence, the least it
 * can be whatever its take turns out to be, and every other scene (held, or
 * saying nothing) as it is now. With nothing pending it is the length exactly.
 */
export function narratedFrames(doc: Production, takes: ReadonlyMap<string, SceneNarration>, pending: ReadonlySet<string>, estimates?: ReadonlyMap<string, number>): number {
  let frames = 0;
  for (const scene of doc.storyboard?.scenes ?? []) {
    const take = takes.get(scene.id);
    frames += take ? framesFor(doc, sceneMs(scene, take)) : pending.has(scene.id) ? framesFor(doc, estimates?.get(scene.id) ?? NARRATION_TAIL_MS) : currentFrames(doc, scene);
  }
  return frames;
}

/**
 * The length, in milliseconds, the narration is expected to make the video
 * before its takes are bought (#402): the takes there are as they are, each
 * scene in `estimates` as its estimate (`narratorSceneMs`, which includes the
 * tail), and every other scene as it is now.
 */
export function expectedNarratedMs(doc: Production, takes: ReadonlyMap<string, SceneNarration>, estimates: ReadonlyMap<string, number>): number {
  return (narratedFrames(doc, takes, new Set(estimates.keys()), estimates) * 1000) / doc.format.fps;
}

const seconds = (ms: number) => String(Math.round(ms / 100) / 10);

/** The code of the warning before narration is bought (#402), which Resume accepts once a report shows it. */
export const LENGTH_WARNING = "narration_expected_off_target";

/**
 * The warning before narration is bought (#402): material, so the person
 * decides, with the expected length, the target, the rate the estimate used
 * and where that rate came from, and how to go on.
 */
export function expectedLengthFinding(ms: number, target: { min: number; max: number }, rate: VoiceRate): Finding {
  const off = ms < target.min ? `${seconds(target.min - ms)} seconds shorter than` : `${seconds(ms - target.max)} seconds longer than`;
  const from = rate.takes > 0 ? `measured from ${rate.takes} takes of this voice` : `the default, since this voice has fewer than ${MIN_TAKES} takes long enough to measure`;
  return {
    code: LENGTH_WARNING,
    severity: "material",
    message: `The narration is expected to make the video ${seconds(ms)} seconds long, ${off} the ${seconds(target.min)} to ${seconds(target.max)} seconds the brief asks for, counting the takes already bought as they are and the other lines at ${rate.wpm} words a minute (${from}). Nothing more is narrated and the video is silent until you decide: change the lines in the Outline, or press Resume to narrate it as it is`,
  };
}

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
