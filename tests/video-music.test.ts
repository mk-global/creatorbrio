import { describe, expect, it } from "vitest";

// Where the plan's music plays and how it ends (#559), over synthetic scenes at 30 frames a second. No media is read.
import { musicOps, musicStretches, type MusicPiece } from "@/lib/video/autopilot/music";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { AudioClip, Production } from "@/types/production";

const FPS = 30;
const SONG = "a".repeat(64);
const piece = (seconds: number): MusicPiece => ({ mediaId: SONG, durationUs: seconds * 1_000_000, lufs: -14 });

/** Scenes one after another: narrated for so many seconds, or a moment of film. */
function video(scenes: Array<{ seconds: number; film?: boolean }>, only: string[] | null = null): Production {
  let at = 0;
  const clips = scenes.map((s, i) => {
    const clip = { kind: "still", id: `still-${i + 1}`, sceneId: `s${i + 1}`, start: at, duration: s.seconds * FPS };
    at += clip.duration;
    return clip;
  });
  return {
    format: { fps: FPS },
    script: { sections: [{ id: "sec", lines: scenes.map((_, i) => ({ id: `l${i + 1}`, speaker: "narrator", text: "Words.", claimIds: [] })) }] },
    storyboard: { structure: { music: { mediaId: SONG, level: "quiet", scenes: only } }, scenes: scenes.map((s, i) => ({ id: `s${i + 1}`, scriptLineIds: s.film ? [] : [`l${i + 1}`], ...(s.film ? { cut: { moment: { mediaId: "f".repeat(64), inUs: 0, outUs: 1 } } } : {}) })) },
    timeline: { tracks: [{ id: STUDIO_TRACKS.images, kind: "video", clips }, { id: STUDIO_TRACKS.music, kind: "audio", role: "music", clips: [] }] },
  } as unknown as Production;
}
const laid = (doc: Production, seconds: number) => musicOps(doc, piece(seconds), -24).flatMap((op) => (op.op === "insertClip" ? [op.clip as AudioClip] : []));

describe("the plan's music under a video (#559)", () => {
  it("passes over a short stretch by itself, and plays under one the creator named", () => {
    expect(musicStretches(video([{ seconds: 5 }, { seconds: 4, film: true }, { seconds: 20 }]))).toEqual([{ from: 270, to: 870 }]);
    expect(musicStretches(video([{ seconds: 5 }, { seconds: 20 }], ["s1"]))).toEqual([{ from: 0, to: 150 }]);
    expect(musicStretches(video([{ seconds: 20, film: true }]))).toEqual([]);
  });

  it("ends with the piece when it runs out just before the passage does, instead of beginning again for a moment", () => {
    const clips = laid(video([{ seconds: 61 }]), 60);
    expect(clips.map((c) => [c.start, c.duration, c.fadeOutFrames])).toEqual([[0, 60 * FPS, 3 * FPS]]);
  });

  it("begins again when a real part of the passage is left, with a soft join", () => {
    const clips = laid(video([{ seconds: 80 }]), 60);
    expect(clips.map((c) => [c.start, c.duration, c.fadeOutFrames])).toEqual([[0, 1800, 24], [1800, 600, 90]]);
  });
});
