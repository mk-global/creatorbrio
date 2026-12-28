/**
 * How long a narrated video runs (#348, under #274): a narrated scene lasts as
 * long as its take and a short silence, so a video whose estimate fit can run
 * past its format, and the pass checks before placing takes. Before it buys
 * the first take of a pass, it also says when the video is expected to miss
 * the brief's length (#402), counting the scenes still to narrate by #396's
 * estimate. Where the footage bears only a clearly shorter video than was
 * asked for (#585), the length is that one (`madeTo`).
 */
import type { Production, Scene } from "@/types/production";
import { durationRange, targetForDuration } from "@/lib/video/production/new-production";
import { sceneSpan } from "@/lib/video/production/scene-span";
import { framesFor, sceneMs } from "./materialize";
import { NARRATION_TAIL_MS, type SceneNarration } from "./narration";
import type { Finding, RunRecord } from "./types";
import { MIN_TAKES, type VoiceRate } from "./voice-rate";

type Length = Production["brief"]["targetDurationMs"];

/** The usual range around the `seconds` a treatment found its footage to bear (#585), or null unless all of it is shorter than what was asked for. */
export function shorterLength(doc: Production, seconds: number): Length | null {
  if (seconds <= 0) return null;
  const format = doc.format.platform === "youtube" ? "youtube" : "instagram-reel";
  const target = targetForDuration(format, Math.max(durationRange(format).min, seconds));
  return target.max < doc.brief.targetDurationMs.min ? target : null;
}

/** The production as its words are asked for and judged: with the shorter length its footage bears (#585) in place of the one it was found for, which another the person asked for since is not. */
export function madeTo(doc: Production, { shorter }: Pick<RunRecord, "shorter">): Production {
  const asked = doc.brief.targetDurationMs;
  if (!shorter || shorter.asked.min !== asked.min || shorter.asked.max !== asked.max) return doc;
  return { ...doc, brief: { ...doc.brief, targetDurationMs: shorter.target } };
}

/** The lengths a check has nothing to say about: from the least the video is made to, up to the longest asked for. */
export const lengthsAllowed = (doc: Production, run: Pick<RunRecord, "shorter">): Length => ({ min: madeTo(doc, run).brief.targetDurationMs.min, max: doc.brief.targetDurationMs.max });

/** Whose length that is, in a finding. */
const whose = (doc: Production, run: Pick<RunRecord, "shorter">): string => (madeTo(doc, run) === doc ? "the brief asks for" : "this video is to run");

/** A scene as long as it is now: its clips' span, else its planned length. */
function currentFrames(doc: Production, scene: Scene): number {
  const span = sceneSpan(doc, scene.id);
  return span ? span.end - span.start : framesFor(doc, scene.durationTargetMs.max);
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

/** How long the scenes last as they stand, in milliseconds: not what a person placed beyond them. */
export function scenesMs(doc: Production): number {
  const frames = (doc.storyboard?.scenes ?? []).reduce((sum, s) => {
    const span = sceneSpan(doc, s.id);
    return span ? sum + span.end - span.start : sum;
  }, 0);
  return (frames * 1000) / doc.format.fps;
}

/** How much longer than the accepted miss a new one may be: a tenth of it, at least a second (#451). */
const missTolerance = (missMs: number) => Math.max(1000, missMs * 0.1);

/**
 * Whether the length a person accepted still covers what is expected now
 * (#451): the same target, missed on the same side, by no more than what they
 * accepted and a tolerance. A miss that shrinks is always covered.
 */
export function stillAccepted(accepted: { expectedMs: number; target: { min: number; max: number } }, ms: number, target: { min: number; max: number }): boolean {
  if (accepted.target.min !== target.min || accepted.target.max !== target.max) return false;
  const [was, now] = [missOf(accepted.expectedMs, target), missOf(ms, target)];
  if (now === 0) return true;
  return Math.sign(was) === Math.sign(now) && Math.abs(now) <= Math.abs(was) + missTolerance(Math.abs(was));
}

const missOf = (ms: number, target: { min: number; max: number }) => (ms < target.min ? ms - target.min : ms > target.max ? ms - target.max : 0);

/**
 * Whether a video that already misses the accepted target, `was` long now, is taken further from it: takes seldom last
 * exactly what was estimated, so the video may miss it by more than was shown, and a change that adds nothing to that is
 * covered. No tolerance here, so small edits cannot add up (#451).
 */
export function takenFurther(accepted: { min: number; max: number }, was: number, ms: number, target: { min: number; max: number }): boolean {
  if (accepted.min !== target.min || accepted.max !== target.max) return true;
  const [before, now] = [missOf(was, target), missOf(ms, target)];
  return now !== 0 && (Math.sign(before) !== Math.sign(now) || Math.abs(now) > Math.abs(before));
}

/** The code of the warning before narration is bought (#402), which Resume accepts once a report shows it. */
export const LENGTH_WARNING = "narration_expected_off_target";

/**
 * The warning before narration is bought (#402): material, so the person
 * decides, with the expected length, the target, the rate the estimate used
 * and where that rate came from, and how to go on.
 */
export function expectedLengthFinding(ms: number, doc: Production, run: Pick<RunRecord, "shorter">, rate: VoiceRate): Finding {
  const target = lengthsAllowed(doc, run);
  const off = ms < target.min ? `${seconds(target.min - ms)} seconds shorter than` : `${seconds(ms - target.max)} seconds longer than`;
  const from = rate.takes > 0 ? `measured from ${rate.takes} takes of this voice` : `the default, since this voice has fewer than ${MIN_TAKES} takes long enough to measure`;
  return {
    code: LENGTH_WARNING,
    severity: "material",
    message: `The narration is expected to make the video ${seconds(ms)} seconds long, ${off} the ${seconds(target.min)} to ${seconds(target.max)} seconds ${whose(doc, run)}, counting the takes already bought as they are and the other lines at ${rate.wpm} words a minute (${from}). Nothing more is narrated until you decide: change the lines in the Outline, or press Resume to narrate it as it is`,
  };
}

/**
 * The finding about the narrated length, or null: material past
 * `format.maxDurationMs`, information outside the brief's target. `exact` is
 * false while some scenes have no take yet.
 */
export function lengthFinding(doc: Production, takes: ReadonlyMap<string, SceneNarration>, pending: ReadonlySet<string>, run: Pick<RunRecord, "shorter">): Finding | null {
  const ms = (narratedFrames(doc, takes, pending) * 1000) / doc.format.fps;
  const exact = pending.size === 0;
  const target = lengthsAllowed(doc, run);
  const asks = target ? `; ${whose(doc, run)} ${seconds(target.min)} to ${seconds(target.max)} seconds` : "";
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
