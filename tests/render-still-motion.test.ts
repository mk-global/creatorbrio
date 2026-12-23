/**
 * How a still is framed (#513), worked out without FFmpeg: the named motions,
 * the windows the compiler makes of a framing, the window shown at each frame,
 * and the expressions the export writes, evaluated here frame by frame against
 * `windowAt`, the rule the preview uses. `render-still-parity.test.ts` proves
 * the same on real pictures.
 */
import { describe, expect, it } from "vitest";

import { rectAt, splitFraming, stretchFraming } from "@/lib/video/production/framing";
import { videoRun } from "@/lib/video/render/ffmpeg-graph";
import { coverPlacement, framingWindows, MAX_FRAMING_ZOOM, windowAt, type Size } from "@/lib/video/render/placement";
import type { FrameWindow, RenderPlan } from "@/lib/video/render/plan";
import { INSTAGRAM_PROFILE } from "@/lib/video/render/profile";
import { CLOSENESS, DEFAULT_FOCUS, FOCUS_POINTS, framingFor, motionOf, STILL_MOVES, type Closeness } from "@/lib/video/still-motion";
import type { Keyframe, Rect } from "@/types/production";

const TALL = { width: 1080, height: 1920 };
const WIDE = { width: 1920, height: 1080 };
/** Wider, taller, the same shape, smaller than the canvas, and odd sizes. */
const PICTURES: Size[] = [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 6001, height: 1001 }, { width: 333, height: 4001 }, { width: 160, height: 90 }];
const CLOSE = Object.keys(CLOSENESS) as Closeness[];

function windowsOf(framing: Keyframe<Rect>[], picture: Size, canvas: Size): FrameWindow[] {
  const windows = framingWindows(framing, picture, canvas, coverPlacement(picture, canvas));
  if ("problem" in windows) throw new Error(windows.problem);
  return windows;
}

describe("the named motions", () => {
  const cases = PICTURES.flatMap((picture) => [TALL, WIDE].flatMap((canvas) => STILL_MOVES.flatMap((move) => CLOSE.flatMap((closeness) => [{ x: 0.5, y: 0.5 }, ...FOCUS_POINTS, DEFAULT_FOCUS].map((focus) => ({ picture, canvas, motion: { move, closeness, focus } }))))));

  it("are read back by name: the same move and closeness, and a focus that means the same crops", () => {
    for (const { picture, canvas, motion } of cases) {
      const framing = framingFor(motion, picture, canvas, 75);
      const read = motionOf(framing, picture, canvas, 75)!;
      expect(read, JSON.stringify({ picture, canvas, motion })).not.toBeNull();
      expect(read.move).toBe(motion.move);
      if (motion.move === "none") continue;
      expect(read.closeness).toBe(motion.closeness);
      // Near an edge of the picture two focus points can give one crop, so the crops are compared, not the points.
      const again = framingFor(read, picture, canvas, 75);
      again.forEach((k, i) => (["x", "y", "width", "height"] as const).forEach((side) => expect(Math.abs(k.value[side] - framing[i].value[side])).toBeLessThan(0.5)));
    }
  });

  it("always stay inside the picture, in the canvas's shape, and compile", () => {
    for (const { picture, canvas, motion } of cases) {
      const framing = framingFor(motion, picture, canvas, 75);
      for (const { value: r } of framing) {
        expect(Math.min(r.x, r.y)).toBeGreaterThanOrEqual(0);
        expect(r.x + r.width).toBeLessThanOrEqual(picture.width + 0.002);
        expect(r.y + r.height).toBeLessThanOrEqual(picture.height + 0.002);
      }
      if (framing.length > 0) for (const w of windowsOf(framing, picture, canvas)) expect(w.width / w.height).toBeCloseTo(canvas.width / canvas.height, 2);
    }
  });

  it("start a push on the clip's own framing, so it meets the moving clip beside it", () => {
    const placement = coverPlacement(WIDE, TALL);
    const [wide, near] = windowsOf(framingFor({ move: "push-in", closeness: "close", focus: { x: 0.5, y: 0.5 } }, WIDE, TALL, 60), WIDE, TALL);
    expect(Math.abs(wide.x - placement.offsetX)).toBeLessThan(1);
    expect(Math.abs(wide.width - TALL.width)).toBeLessThan(0.25);
    expect(TALL.width / near.width).toBeCloseTo(CLOSENESS.close, 2);
  });

  it("does not name a crop or an ease that no motion makes", () => {
    const push = framingFor({ move: "push-in", closeness: "gentle", focus: { x: 0.5, y: 0.5 } }, WIDE, WIDE, 60);
    expect(motionOf([push[0], { ...push[1], ease: "ease-in" }], WIDE, WIDE, 60)).toBeNull();
    expect(motionOf([push[0], { ...push[1], frame: 59 }], WIDE, WIDE, 60)).toBeNull();
    expect(motionOf([{ frame: 0, value: { x: 3, y: 5, width: 700, height: 300 } }], WIDE, WIDE, 60)).toBeNull();
  });
});

describe("the windows of a framing", () => {
  it("show the whole picture as its cover placement does", () => {
    for (const picture of PICTURES) {
      const placement = coverPlacement(picture, TALL);
      const [w] = windowsOf([{ frame: 0, value: { x: 0, y: 0, ...picture } }], picture, TALL);
      expect(Math.abs(w.x - placement.offsetX)).toBeLessThanOrEqual(0.75);
      expect(Math.abs(w.y - placement.offsetY)).toBeLessThanOrEqual(0.75);
      expect(Math.abs(w.width - TALL.width)).toBeLessThanOrEqual(1);
    }
  });

  it("refuse a crop that leaves the picture, and one closer than the limit", () => {
    const placement = coverPlacement(WIDE, WIDE);
    const at = (value: Rect) => framingWindows([{ frame: 0, value }], WIDE, WIDE, placement);
    expect(at({ x: 900, y: 0, width: 1200, height: 675 })).toHaveProperty("problem");
    expect(at({ x: -1, y: 0, width: 960, height: 540 })).toHaveProperty("problem");
    expect(at({ x: 0, y: 0, width: WIDE.width / MAX_FRAMING_ZOOM - 1, height: WIDE.height / MAX_FRAMING_ZOOM })).toHaveProperty("problem");
    expect(at({ x: 0, y: 0, width: WIDE.width / MAX_FRAMING_ZOOM, height: WIDE.height / MAX_FRAMING_ZOOM })).toHaveLength(1);
  });

  it("wait before the first keyframe, stay after the last, and travel by the later one's ease", () => {
    const windows: FrameWindow[] = [
      { frame: 10, x: 0, y: 0, width: 1920, height: 1080 },
      { frame: 20, x: 100, y: 50, width: 960, height: 540, ease: "ease-in" },
      { frame: 30, x: 200, y: 90, width: 480, height: 270, ease: "hold" },
    ];
    expect([0, 9, 10, 15, 20, 29, 30, 500].map((f) => windowAt(windows, f).x)).toEqual([0, 0, 0, 25, 100, 100, 200, 200]);
    expect(windowAt(windows.slice(0, 1), 3)).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
  });
});

/** The window edges the export's `perspective` samples at each frame, in the picture its chain cropped; `on` counts from 1. */
function sampled(windows: FrameWindow[], durationFrames: number) {
  const placement = { scaledWidth: 1920, scaledHeight: 1080, offsetX: 0, offsetY: 0 };
  const canvas = { ...WIDE, fps: 30 as const };
  const input = { mediaId: "m", kind: "image" as const, display: WIDE, rotation: 0 as const, dynamicRange: "sdr" as const, hasAudio: false };
  const plan: RenderPlan = {
    version: 1, productionId: "p", revision: 1, profile: "youtube", canvas, durationFrames, audio: [], graphics: [], captions: [], inputs: [input], loudness: { targetLufs: -14 },
    video: [{ clipId: "c", trackId: "t", trackIndex: 0, kind: "still", mediaId: "m", startFrame: 0, durationFrames, placement, framing: windows }],
  };
  const { graph } = videoRun(plan, INSTAGRAM_PROFILE, new Map([["m", { path: "/m.png", input }]]), "/a.wav", "/r.mp4");
  const crop = /crop=w=\d+:h=\d+:x=(\d+):y=(\d+)/.exec(graph)!;
  const edges = Object.fromEntries([...graph.matchAll(/([xy][0-3])='([^']*)'/g)].map(([, name, text]) => {
    // Written for FFmpeg, read as JavaScript: `if` and `lt` are the only functions.
    const read = new Function("on", "iff", "lt", `return ${text.replaceAll("if(", "iff(")}`);
    let depth = 0;
    let deepest = 0;
    for (const c of text) if (c === "(") deepest = Math.max(deepest, ++depth); else if (c === ")") depth--;
    return [name, { deepest, at: (frame: number) => Number(read(frame + 1, (test: boolean, a: number, b: number) => (test ? a : b), (a: number, b: number) => a < b)) }];
  }));
  return { edges, left: Number(crop[1]), top: Number(crop[2]) };
}

describe("the export's own arithmetic", () => {
  const EASES = [undefined, "linear", "ease-in", "ease-out", "ease-in-out", "hold"] as const;
  const many = (count: number, first: number, step: number): FrameWindow[] =>
    Array.from({ length: count }, (_, i) => {
      const width = 960 + ((i * 131) % 900);
      const ease = EASES[i % EASES.length];
      return { frame: first + i * step, x: (i * 37) % (1920 - width), y: (i * 17) % (1080 - (width * 9) / 16), width, height: (width * 9) / 16, ...(ease ? { ease } : {}) };
    });

  it.each([
    ["one window", many(1, 0, 1)],
    ["one late window", many(1, 12, 1)],
    ["a late start and every ease", many(13, 7, 9)],
    ["a window on every frame", many(120, 0, 1)],
  ])("is windowAt at every frame: %s", (_, windows) => {
    const { edges, left, top } = sampled(windows, 130);
    for (let frame = 0; frame < 130; frame++) {
      const w = windowAt(windows, frame);
      const wanted = { x0: w.x, x1: w.x + w.width, x2: w.x, x3: w.x + w.width, y0: w.y, y1: w.y, y2: w.y + w.height, y3: w.y + w.height };
      for (const [name, value] of Object.entries(wanted)) expect(Math.abs(edges[name].at(frame) + (name[0] === "x" ? left : top) - value), `${name} at ${frame}`).toBeLessThan(1e-3);
    }
  });

  it("never nests as deep as FFmpeg refuses, however many keyframes a still has", () => {
    // FFmpeg's expressions fail from a depth of about a hundred, and admission allows 10,000 keyframes.
    const { edges } = sampled(many(10_000, 0, 1), 10_001);
    expect(edges.x0.deepest).toBeLessThan(30);
  });
});

describe("a framing when its still changes length", () => {
  const r = (x: number): Rect => ({ x, y: 0, width: 100, height: 100 });

  it("stretches to end on the new last frame, dropping what would share a frame", () => {
    const frames: Keyframe<Rect>[] = [{ frame: 0, value: r(0) }, { frame: 1, value: r(1) }, { frame: 100, value: r(9), ease: "ease-in" }];
    expect(stretchFraming(frames, 100, 200).map((k) => k.frame)).toEqual([0, 2, 200]);
    expect(stretchFraming(frames, 100, 10)).toEqual([{ frame: 0, value: r(1) }, { frame: 10, value: r(9), ease: "ease-in" }]);
    expect(stretchFraming(frames, 100, 1)).toEqual([{ frame: 0, value: r(1) }, { frame: 1, value: r(9), ease: "ease-in" }]);
    expect(stretchFraming([], 100, 1)).toEqual([]);
  });

  it("splits a move under way so both halves show the crop at the cut", () => {
    const frames: Keyframe<Rect>[] = [{ frame: 0, value: r(0) }, { frame: 100, value: r(50) }];
    const { left, right } = splitFraming(frames, 40);
    expect(left).toEqual([{ frame: 0, value: r(0) }, { frame: 40, value: r(20) }]);
    expect(right).toEqual([{ frame: 0, value: r(20) }, { frame: 60, value: r(50) }]);
    for (let f = 0; f <= 100; f++) expect(rectAt(f < 40 ? left : right, f < 40 ? f : f - 40).x).toBeCloseTo(rectAt(frames, f).x, 9);
  });

  it("leaves a steady crop one keyframe on both sides, so it keeps its name", () => {
    const steady = framingFor({ move: "detail", closeness: "closer", focus: { x: 0.8, y: 0.2 } }, WIDE, WIDE, 60);
    const { left, right } = splitFraming(steady, 20);
    expect(left).toEqual(steady);
    expect(right).toEqual(steady);
    expect(motionOf(left, WIDE, WIDE, 20)).toMatchObject({ move: "detail", closeness: "closer" });
  });

  it("keeps the ease of the segment that ends exactly at the cut, not the next one's", () => {
    const frames: Keyframe<Rect>[] = [{ frame: 0, value: r(0) }, { frame: 10, value: r(10), ease: "ease-in" }, { frame: 20, value: r(30), ease: "hold" }];
    const { left, right } = splitFraming(frames, 10);
    expect(left).toEqual(frames.slice(0, 2));
    expect(right).toEqual([{ frame: 0, value: r(10) }, { frame: 10, value: r(30), ease: "hold" }]);
    // The last keyframe, too, when the cut falls on it.
    expect(splitFraming(frames.slice(0, 2), 10).left).toEqual(frames.slice(0, 2));
  });

  it("holds the first crop through a cut made before the move starts", () => {
    const { left, right } = splitFraming([{ frame: 30, value: r(5) }, { frame: 60, value: r(9), ease: "ease-out" }], 10);
    expect([0, 9, 10].map((f) => rectAt(left, f).x)).toEqual([5, 5, 5]);
    expect(right.map((k) => k.frame)).toEqual([0, 20, 50]);
    expect(rectAt(right, 19).x).toBe(5);
  });
});
