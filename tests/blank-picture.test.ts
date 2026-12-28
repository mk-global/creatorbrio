import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Where film has no picture in it (#581): the pure rules on synthetic numbers and frames, then the same through FFmpeg.
import { BLANK_CONTRAST, blankStretches, gridFor, keptClear, looksOf, measureBlank, touches, type Cells, type GreyFrame } from "@/lib/video/media/blank-picture";
import { toolPath } from "@/lib/video/media/tools";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";

const RATE = 24;
const look = (contrast: number, level = 0) => ({ contrast, level });
/** Contrasts with each number held for some frames. */
const held = (...parts: Array<[contrast: number, frames: number]>) => parts.flatMap(([c, n]) => Array.from({ length: n }, () => look(c)));
const found = (looks: Parameters<typeof blankStretches>[0], rate = RATE) => blankStretches(looks, rate).map((s) => [s.from, s.blankFrom, s.blankTo, s.to]);

describe("stretches without a picture", () => {
  it("finds black, white and any flat colour, and takes the frame beside a hard cut with it", () => {
    expect(found(held([180, 48], [0, 24], [150, 48]))).toEqual([[47, 48, 72, 73]]);
    expect(blankStretches([...held([180, 48]), ...Array.from({ length: 24 }, () => look(0, 255))], RATE)).toMatchObject([{ blankFrom: 48, blankTo: 72, level: 255 }]);
  });

  it("leaves a flash shorter than a fifth of a second, a dark scene and film nobody asks about", () => {
    expect(found(held([180, 48], [0, 4], [150, 48]))).toEqual([]);
    expect(found(held([180, 48], [0, 5], [150, 48]))).toHaveLength(1);
    // A dim room whose contrast wavers just above the limit, and falls to it only for moments.
    expect(found(Array.from({ length: 240 }, (_, i) => look(BLANK_CONTRAST + (i % 5 === 0 ? 0 : 1 + (i % 7)))))).toEqual([]);
    expect(found([...held([180, 24]), ...Array.from({ length: 24 }, () => null), ...held([180, 24])])).toEqual([]);
  });

  it("takes in the fade on each side, and none of a hard cut's picture", () => {
    const fade = (n: number) => Array.from({ length: n }, (_, i) => look(Math.round((180 * (i + 1)) / n)));
    const [stretch] = blankStretches([...held([180, 48]), ...fade(24).reverse(), ...held([0, 24]), ...fade(12), ...held([180, 48])], RATE);
    // The fade into it runs from frame 48 to 72, the one out of it from 96 to 108: next to nothing of either is left out.
    expect(stretch.from).toBeLessThanOrEqual(50);
    expect(stretch.from).toBeGreaterThanOrEqual(46);
    expect(stretch.to).toBeGreaterThanOrEqual(106);
    expect(stretch.to).toBeLessThanOrEqual(110);
  });

  it("follows a slow return from white that stands still on its way (2.7 s), and gives up on one after 3 s", () => {
    // Each value stands for three frames, which a rule comparing neighbours takes for the end of the fade.
    const slow = [7, 9, 11, 13, 16, 16, 20, 25, 30, 36, 44, 52, 60, 68, 76, 84, 92, 98, 104, 108, 112, 118].flatMap((c) => [c, c, c].map((x) => look(x)));
    expect(slow.length / RATE).toBeCloseTo(2.75);
    const [stretch] = blankStretches([...held([120, 48], [0, 12]), ...slow, ...held([120, 72])], RATE);
    expect(stretch.to).toBeGreaterThanOrEqual(60 + slow.length - 4);
    expect(stretch.to).toBeLessThanOrEqual(60 + slow.length);
    const endless = Array.from({ length: 240 }, (_, i) => look(10 + i));
    const [far] = blankStretches([...held([0, 12]), ...endless], RATE);
    expect(far.to).toBe(12 + 3 * RATE);
  });

  it("follows a fade up to the last frame there is", () => {
    const [stretch] = blankStretches([...held([0, 12]), ...Array.from({ length: 12 }, (_, i) => look((i + 1) * 15))], RATE);
    expect(stretch.to).toBe(24);
  });
});

describe("how a small grey frame looks", () => {
  const grid = gridFor({ width: 1920, height: 1080 });
  const frame = (at: (x: number, y: number) => number, skip?: Cells): GreyFrame => ({ cells: Uint8Array.from({ length: grid.width * grid.height }, (_, i) => at(i % grid.width, Math.floor(i / grid.width))), ...(skip ? { skip } : {}) });
  const contrast = (...frames: GreyFrame[]) => looksOf(frames, grid).map((l) => l.contrast);

  it("has no contrast in one flat colour, and little in noise", () => {
    expect(contrast(frame(() => 0))).toEqual([0]);
    expect(contrast(frame(() => 255))).toEqual([0]);
    expect(contrast(frame((x, y) => 2 + ((x * 7 + y * 13) % 5)))[0]).toBeLessThanOrEqual(BLANK_CONTRAST);
  });

  it("is measured inside black bars, above and below or at the sides", () => {
    const wide = (y: number) => y >= 7 && y < 47;
    const narrow = (x: number) => x >= 12 && x < 84;
    // The row or column a bar ends in is part of both.
    expect(contrast(frame((_, y) => (wide(y) ? 255 : y === 6 || y === 47 ? 25 : 0)))).toEqual([0]);
    expect(contrast(frame((x) => (narrow(x) ? 255 : x === 11 || x === 84 ? 90 : 0)))).toEqual([0]);
    expect(contrast(frame(() => 0), frame((_, y) => (wide(y) ? 255 : 0)))).toEqual([0, 0]);
    // A picture inside them is one.
    expect(contrast(frame((x, y) => (wide(y) ? (x * 5) % 200 : 0)))[0]).toBeGreaterThan(150);
  });

  it("finds a white-out in an upright picture between bars that leave less than a third of the frame", () => {
    expect(contrast(frame((x) => (x >= 33 && x < 63 ? 255 : 0)))).toEqual([0]);
  });

  it("takes bars of nearly the same size for bars in a tall frame as in a wide one", () => {
    const tall = gridFor({ width: 1080, height: 1920 });
    const between = (g: typeof tall, top: number, bottom: number) => looksOf([{ cells: Uint8Array.from({ length: g.width * g.height }, (_, i) => (Math.floor(i / g.width) >= top && Math.floor(i / g.width) < g.height - bottom ? 255 : 0)) }], g)[0].contrast;
    expect([between(tall, 11, 13), between(grid, 7, 8)]).toEqual([0, 0]);
    expect([between(tall, 11, 14), between(grid, 7, 9)].map((c) => c > 200)).toEqual([true, true]);
  });

  it("takes a flat bright thing on a dark ground for a picture, not for one between bars", () => {
    const lit = (left: number, top: number, right: number, bottom: number) => contrast(frame((x, y) => (x >= left && x < right && y >= top && y < bottom ? 250 : 2)))[0] > 200;
    // Dark below only, at one side only, more at one side than at the other, and all round, in the middle too.
    expect([lit(0, 0, 96, 27), lit(30, 0, 96, 54), lit(20, 0, 86, 54), lit(36, 8, 60, 47), lit(20, 10, 76, 44)]).toEqual([true, true, true, true, true]);
  });

  it("takes a title on a black card, however small, for a picture", () => {
    expect(contrast(frame((x, y) => (y >= 26 && y < 28 && x >= 40 && x < 56 ? 130 : 0)))[0]).toBeGreaterThan(100);
  });

  it("counts nothing under a caption", () => {
    const box = { left: 4, top: 40, right: 92, bottom: 52 };
    const captioned = (skip?: Cells) => frame((x, y) => (y >= 44 && y < 48 && x > 30 && x < 60 ? 250 : 0), skip);
    expect(contrast(captioned())[0]).toBeGreaterThan(200);
    expect(contrast(captioned(box))).toEqual([0]);
  });
});

describe.skipIf(FFMPEG_MISSING !== null)("film measured through FFmpeg", { timeout: 60_000 }, () => {
  let dir: string;
  const S = 1_000_000;
  const { signal } = new AbortController();
  const WIDE = { width: 1920, height: 1080 };
  const make = (name: string, filter: string) => {
    const file = path.join(dir, `${name}.mp4`);
    // Concat refuses pictures whose pixels differ in shape, which scaling to a bar's height leaves them.
    execFileSync(toolPath("ffmpeg")!, ["-nostdin", "-v", "error", "-filter_complex", filter.replaceAll(/\[(\w)\](?=;)/g, ",setsar=1[$1]"), "-c:v", "mpeg4", "-q:v", "3", "-pix_fmt", "yuv420p", "-y", file]);
    return file;
  };
  const picture = (seconds: number, more = "") => `testsrc2=s=640x360:r=24:d=${seconds}${more}`;
  /** The edges measured, in seconds. */
  const measured = async (file: string, from: number, to: number, canvas = WIDE) => (await measureBlank(file, { inUs: from * S, outUs: to * S }, signal, canvas)).map((r) => [r.inUs / S, r.outUs / S]);
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-blank-test-"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("finds black between its two fades, from beside it as well as over it, and no picture anywhere else", async () => {
    // Out from 4 to 5 s, black to 6.5 s, in again to 7 s.
    const file = make("fade", `${picture(5, ",fade=t=out:st=4:d=1")}[a];color=black:s=640x360:r=24:d=1.5[b];${picture(5, ",fade=t=in:st=0:d=0.5")}[c];[a][b][c]concat=n=3:v=1:a=0`);
    for (const [from, to] of [[4.5, 6], [2, 4.2], [7, 9]]) {
      const [[inS, outS], ...more] = await measured(file, from, to);
      expect(more).toEqual([]);
      expect(Math.abs(inS - 4)).toBeLessThan(0.15);
      expect(Math.abs(outS - 7)).toBeLessThan(0.15);
    }
  });

  it("finds a white-out inside black bars, and leaves a scene that is dark but can be read", async () => {
    const bars = "scale=640:268,pad=640:360:0:46:black";
    const white = make("white", `${picture(3, `,${bars}`)}[a];color=white:s=640x268:r=24:d=1,pad=640:360:0:46:black[b];${picture(3, `,${bars}`)}[c];[a][b][c]concat=n=3:v=1:a=0`);
    const [[inS, outS]] = await measured(white, 2, 5);
    expect([Math.abs(inS - 3) < 0.1, Math.abs(outS - 4) < 0.1]).toEqual([true, true]);
    // The same picture with a twelfth of its light: darker on average than most fades.
    expect(await measured(make("dark", picture(6, ",lutyuv=y=16+(val-16)/12:u=128:v=128")), 2, 4)).toEqual([]);
  });

  it("looks only at the part of the film a video of its canvas shows", async () => {
    // Lit at the left side only: a picture in a wide video, black in a tall or a square one.
    const side = make("side", picture(4, ",drawbox=x=130:y=0:w=510:h=360:color=black:t=fill"));
    expect(await measured(side, 1, 3)).toEqual([]);
    for (const canvas of [{ width: 1080, height: 1920 }, { width: 1080, height: 1080 }]) expect(await measured(side, 1, 3, canvas)).toEqual([[0, 4]]);
    // And lit at the top only, in film taller than the video.
    const top = make("top", "testsrc2=s=360x640:r=24:d=4,drawbox=x=0:y=200:w=360:h=440:color=black:t=fill");
    expect([await measured(top, 1, 3, { width: 1080, height: 1920 }), await measured(top, 1, 3)]).toEqual([[], [[0, 4]]]);
  });

  it("finds nothing more once film is put clear of a stretch, wherever its measuring begins", async () => {
    const file = make("edges", `${picture(8)}[a];color=black:s=640x360:r=24:d=3[b];${picture(9)}[c];[a][b][c]concat=n=3:v=1:a=0,fps=24000/1001`);
    type Film = { inUs: number; outUs: number };
    /** How often film of 3 s just before and just after a stretch is found to touch it again. */
    const again = async (r: Film) => {
      let times = 0;
      for (const next of [{ inUs: r.outUs, outUs: r.outUs + 3 * S }, { inUs: r.inUs - 3 * S, outUs: r.inUs }]) times += (await measureBlank(file, next, signal, WIDE)).filter((s) => touches(s, next)).length;
      return times;
    };
    let beside = 0;
    for (const off of [0, 7, 13, 21, 29, 37]) {
      const [stretch] = await measureBlank(file, { inUs: 7 * S + off * 1000, outUs: 12 * S + off * 1000 }, signal, WIDE);
      beside += await again(stretch);
      expect(await again(keptClear({ mediaId: "m", ...stretch }))).toBe(0);
    }
    // Put exactly beside it, some of the film touched it again.
    expect(beside).toBeGreaterThan(0);
  });

  it("says so when the film is not there to measure", async () => {
    await expect(measureBlank(make("short", picture(2)), { inUs: 5 * S, outUs: 6 * S }, signal, WIDE)).rejects.toThrow();
    await expect(measureBlank(path.join(dir, "none.mp4"), { inUs: 0, outUs: S }, signal, WIDE)).rejects.toThrow();
  });
});
