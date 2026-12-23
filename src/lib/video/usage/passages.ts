/**
 * Passages (#514): stretches of the timeline that run on through one source.
 * A cut, a split, a trim of a few frames or a pause on the frame the motion
 * stopped at does not start a new passage, so cutting or freezing does not
 * hide how long a source runs.
 */
import { mergeIntervals } from "@/lib/video/render/audio-envelope";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import type { FrameRate } from "@/types/production";
import type { Excerpts, Passage } from "./types";

/** How far a source may jump at a cut and still be the same passage. */
export const PASSAGE_JUMP_US = 1_000_000;

/** Consecutive frames of one clip. */
export interface Run {
  startFrame: number;
  endFrame: number;
  mediaId: string;
  clipId: string;
  /** The source time at its first frame and just after its last; equal for a held frame. */
  fromUs: number;
  toUs: number;
}

export interface RunPassage extends Passage {
  runs: Run[];
}

/** Joins runs, in timeline order, whose source runs on across at most `maxGapFrames` of something else. */
export function passagesOf(runs: readonly Run[], fps: FrameRate, maxGapFrames: number): RunPassage[] {
  const passages: RunPassage[] = [];
  for (const run of runs) {
    const last = passages[passages.length - 1];
    const before = last?.runs[last.runs.length - 1];
    const gap = before ? run.startFrame - before.endFrame : 0;
    if (before && before.mediaId === run.mediaId && gap <= maxGapFrames && Math.abs(run.fromUs - before.toUs) <= PASSAGE_JUMP_US + framesToSourceSpanUs(gap, fps)) {
      last.runs.push(run);
      last.endFrame = run.endFrame;
    } else {
      passages.push({ startFrame: run.startFrame, endFrame: run.endFrame, mediaId: run.mediaId, clipId: run.clipId, runs: [run] });
    }
  }
  return passages;
}

export function excerptsOf(passages: readonly RunPassage[], fps: FrameRate): Excerpts {
  const frameUs = framesToSourceSpanUs(1, fps);
  const byMedia = new Map<string, { startUs: number; endUs: number }[]>();
  let longest: RunPassage | null = null;
  for (const passage of passages) {
    if (!longest || lengthOf(passage) > lengthOf(longest)) longest = passage;
    const spans = byMedia.get(passage.mediaId) ?? [];
    // A held frame is one frame of its source, however long it is held.
    for (const run of passage.runs) spans.push({ startUs: run.fromUs, endUs: Math.max(run.toUs, run.fromUs + frameUs) });
    byMedia.set(passage.mediaId, spans);
  }
  let distinctUs = 0;
  for (const spans of byMedia.values()) for (const s of mergeIntervals(spans)) distinctUs += s.endUs - s.startUs;
  return {
    count: passages.length,
    distinctUs,
    longest: longest && { startFrame: longest.startFrame, endFrame: longest.endFrame, mediaId: longest.mediaId, clipId: longest.clipId },
  };
}

export const lengthOf = (p: Pick<Passage, "startFrame" | "endFrame">): number => p.endFrame - p.startFrame;
