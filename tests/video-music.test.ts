import { describe, expect, it } from "vitest";

// Where the plan's music plays and how it ends (#559), over synthetic scenes at 30 frames a second. No media is read.
import { filmsOwn, musicOps, musicStretches, type MusicPiece } from "@/lib/video/autopilot/music";
import { layoutOps } from "@/lib/video/autopilot/materialize";
import { musicRefused } from "@/lib/video/studio/autopilot-status";
import { musicWithout } from "@/lib/video/studio/media-placement";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { AudioClip, Clip, Keyframe, Production } from "@/types/production";

const FPS = 30;
const SONG = "a".repeat(64);
const piece = (seconds: number): MusicPiece => ({ mediaId: SONG, durationUs: seconds * 1_000_000, lufs: -14 });

/** Scenes one after another: narrated for so many seconds, or a moment of film. */
function video(scenes: Array<{ seconds: number; film?: boolean; quotes?: boolean }>, only: string[] | null = null): Production {
  let at = 0;
  const clips = scenes.map((s, i) => {
    const clip = { kind: "still", id: `still-${i + 1}`, sceneId: `s${i + 1}`, start: at, duration: s.seconds * FPS };
    at += clip.duration;
    return clip;
  });
  return {
    format: { fps: FPS },
    script: { sections: [{ id: "sec", lines: scenes.map((_, i) => ({ id: `l${i + 1}`, speaker: "narrator", text: "Words.", claimIds: [], ...(scenes[i].quotes ? { spoken: { mediaId: "f".repeat(64), inUs: 0, outUs: 1 } } : {}) })) }] },
    storyboard: { structure: { music: { mediaId: SONG, level: "quiet", scenes: only } }, scenes: scenes.map((s, i) => ({ id: `s${i + 1}`, scriptLineIds: s.film ? [] : [`l${i + 1}`], ...(s.film ? { cut: { moment: { mediaId: "f".repeat(64), inUs: 0, outUs: 1 } } } : {}) })) },
    timeline: { tracks: [{ id: STUDIO_TRACKS.images, kind: "video", clips }, { id: STUDIO_TRACKS.music, kind: "audio", role: "music", clips: [] }], audio: { masterLufs: -14, ducking: { depthDb: 12, attackMs: 80, releaseMs: 300 } } },
  } as unknown as Production;
}
const laid = (doc: Production, seconds: number) => musicOps(doc, piece(seconds), -24).flatMap((op) => (op.op === "insertClip" ? [op.clip as AudioClip] : []));

describe("the plan's music under a video (#559)", () => {
  it("passes over a short stretch by itself, and plays under one the creator named", () => {
    expect(musicStretches(video([{ seconds: 5 }, { seconds: 4, film: true }, { seconds: 20 }]))).toEqual([{ from: 270, to: 870 }]);
    expect(musicStretches(video([{ seconds: 5 }, { seconds: 20 }], ["s1"]))).toEqual([{ from: 0, to: 150 }]);
    expect(musicStretches(video([{ seconds: 20, film: true }]))).toEqual([]);
    // Nor under the film's own words, also when its scene is asked for.
    expect(musicStretches(video([{ seconds: 10 }, { seconds: 8, quotes: true }, { seconds: 10 }]))).toEqual([{ from: 0, to: 300 }, { from: 540, to: 840 }]);
    expect(musicStretches(video([{ seconds: 10 }, { seconds: 8, quotes: true }], ["s2"]))).toEqual([]);
  });

  it("ends with the piece when it runs out just before the passage does, instead of beginning again for a moment", () => {
    const clips = laid(video([{ seconds: 61 }]), 60);
    expect(clips.map((c) => [c.start, c.duration, c.fadeOutFrames])).toEqual([[0, 60 * FPS, 3 * FPS]]);
  });

  it("begins again when a real part of the passage is left, with a soft join", () => {
    const clips = laid(video([{ seconds: 80 }]), 60);
    expect(clips.map((c) => [c.start, c.duration, c.fadeOutFrames])).toEqual([[0, 1800, 24], [1800, 600, 90]]);
  });

  /** The video with its music laid by a pass, or with some of it made the person's. */
  const withMusic = (doc: Production, seconds: number, byHand: string[] = []): Production => {
    const clips = laid(doc, seconds).map((c) => ({ ...c, provenance: { by: byHand.includes(c.id) ? "user" : "system" } }));
    return { ...doc, timeline: { ...doc.timeline, tracks: doc.timeline.tracks.map((t) => (t.id === STUDIO_TRACKS.music ? { ...t, clips } : t)) } } as unknown as Production;
  };
  const placed = (doc: Production) => (doc.timeline.tracks.find((t) => t.id === STUDIO_TRACKS.music)!.clips as Clip[]).map((c) => [c.id, c.start, c.duration]);

  it("stays down in the silences of a scene with one steady sound of the film's place under it (#582)", () => {
    const doc = video([{ seconds: 20 }]);
    const sound = (id: string, start: number, duration: number) => ({ kind: "audio", id, sceneId: "s1", start, duration, source: { mediaId: "f".repeat(64), inUs: 0, outUs: duration * 40_000 }, gainDb: [{ frame: 0, value: -12 }] });
    const over = (room: unknown[]) => ({ ...doc, timeline: { ...doc.timeline, tracks: [...doc.timeline.tracks, { id: STUDIO_TRACKS.narration, kind: "audio", role: "voice", clips: [sound("v1", 0, 200), sound("v2", 210, 90), sound("v3", 360, 200)] }, { id: STUDIO_TRACKS.room, kind: "audio", role: "ambience", clips: room }] } }) as unknown as Production;
    // Not in the short breath after the first take, and where the last words are over.
    expect(filmsOwn(over([sound("r1", 0, 300), sound("r2", 300, 300)]))).toEqual([{ from: 300, to: 360 }, { from: 560, to: 600 }]);
    expect(filmsOwn(over([]))).toEqual([]);
  });

  it("stays down in a silence left to the film, and comes up in a breath between two lines", () => {
    const doc = video([{ seconds: 20 }]);
    const gain = (...keys: Array<[number, number]>): Keyframe<number>[] => keys.map(([frame, value]) => ({ frame, value }));
    const film = { kind: "video", id: "film", sceneId: "s1", start: 0, duration: 600, source: { mediaId: "f".repeat(64), inUs: 0, outUs: 20_000_000 }, audio: { gainDb: gain([0, -20], [90, -20], [96, -10], [111, -10], [117, -20], [300, -20], [306, -10], [354, -10], [360, -20]) } };
    const withFilm = { ...doc, timeline: { ...doc.timeline, tracks: [...doc.timeline.tracks, { id: "t-b", kind: "video", role: "b-roll", clips: [film] }] } } as unknown as Production;
    expect(filmsOwn(withFilm)).toEqual([{ from: 306, to: 354 }]);
    expect(laid(withFilm, 60)[0].gainDb).toEqual([{ frame: 0, value: -19 }, { frame: 297, value: -19 }, { frame: 306, value: -31 }, { frame: 354, value: -31 }, { frame: 363, value: -19 }]);
    // The film's own track is a voice, for which the mix makes room itself.
    const spoken = { ...withFilm, timeline: { ...withFilm.timeline, tracks: withFilm.timeline.tracks.map((t) => (t.id === "t-b" ? { ...t, role: "a-roll" } : t)) } } as unknown as Production;
    expect(laid(spoken, 60)[0].gainDb).toEqual([{ frame: 0, value: -19 }]);
  });

  it("does not come back where a piece of it was deleted, however the pieces lie over the scenes", () => {
    const cases: Array<[number[], number, string, string[] | null]> = [
      [[40, 40, 40], 30, "music-1", ["s2", "s3"]],
      [[40, 40, 40], 30, "music-2", ["s1", "s3"]],
      [[40, 40, 40], 30, "music-4", ["s1", "s2"]],
      [[25, 35, 30, 40], 60, "music-3", ["s1", "s2", "s3"]],
      [[90], 60, "music-2", null],
      [[20, 20], 60, "music-1", null],
    ];
    for (const [seconds, song, gone, scenes] of cases) {
      const doc = withMusic(video(seconds.map((s) => ({ seconds: s }))), song);
      expect(musicWithout(doc, new Set([gone]))?.scenes ?? null, `${seconds} without ${gone}`).toEqual(scenes);
    }
    const doc = withMusic(video([{ seconds: 40 }]), 60);
    expect(musicWithout(doc, new Set(["still-1"]))).toBeUndefined();
  });

  it("keeps its place in the film, and gives way, once a piece of it is the person's", () => {
    // Two passages with a moment of film between them.
    const two = [{ seconds: 10 }, { seconds: 8, film: true }, { seconds: 10 }, { seconds: 10 }];
    const apart = withMusic(video(two), 120, ["music-1"]);
    expect(placed(apart)).toEqual([["music-1", 0, 300], ["music-2", 540, 600]]);
    const moved = layoutOps(apart, { order: ["s1", "s3", "s4"] });
    expect(moved.blocked).toEqual([]);
    expect(moved.ops).toContainEqual({ op: "moveClip", clipId: "music-2", start: 300 });
    // Without a hand on it every pass lays it again, so it is left alone.
    expect(layoutOps(withMusic(video(two), 120), { order: ["s1", "s3", "s4"] }).music).toBe(false);

    // Two that touch, the later one the person's: the plan's is cut short for it, and nothing stands in the way.
    const touching = withMusic(video([{ seconds: 5 }, { seconds: 15 }, { seconds: 15 }]), 20, ["music-2"]);
    expect(placed(touching)).toEqual([["music-1", 0, 600], ["music-2", 600, 450]]);
    const cut = layoutOps(touching, { order: ["s2", "s3"] });
    expect(cut.blocked).toEqual([]);
    expect(cut.ops).toContainEqual({ op: "moveClip", clipId: "music-2", start: 450 });
    expect(cut.ops).toContainEqual({ op: "insertClip", trackId: STUDIO_TRACKS.music, clip: expect.objectContaining({ id: "music-1", start: 0, duration: 450 }) });

    // None of it is heard after the video.
    const last = layoutOps(withMusic(video([{ seconds: 10 }, { seconds: 10 }, { seconds: 10 }]), 20, ["music-1"]), { order: ["s1", "s2"] });
    expect(last.ops).toContainEqual({ op: "removeClip", clipId: "music-2", ripple: false });
  });

  it("is not taken from a file while nothing would lay it", () => {
    expect((["idle", "running", "waiting", "paused_for_history"] as const).map(musicRefused)).toEqual([null, null, null, null]);
    for (const state of ["stopped", "failed", "interrupted", "budget_exhausted"] as const) expect(musicRefused(state)).toMatch(/Press Resume/);
  });
});
