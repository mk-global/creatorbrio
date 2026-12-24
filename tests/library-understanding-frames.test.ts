/**
 * The frames a video is watched by (#534), read by the real FFmpeg from a
 * synthetic clip whose brightness says what time each frame is from, and the
 * cuts the stored shots miss (#539), found in a synthetic dark one.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { detectShots } from "@/lib/video/library/shots";
import { CutFinder, findCuts, shotsFit, viewingShots } from "@/lib/video/library/understanding/cuts";
import { extractFrames, keepFrames } from "@/lib/video/library/understanding/frames";
import { PART_FRAMES } from "@/lib/video/library/understanding/watch";
import { toolPath } from "@/lib/video/media/tools";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { shotsOf } from "./helpers/scene-fixtures";

const run = promisify(execFile);
const S = 1_000_000;

describe.skipIf(FFMPEG_MISSING)(`frames of a preview copy${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  let dir: string;
  let clip: string;
  const signal = new AbortController().signal;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-frames-"));
    clip = path.join(dir, "it's a clip, 100%.mp4");
    // Each frame is 10 brighter for every second it is into the clip.
    await run(toolPath("ffmpeg")!, ["-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=24000/1001:d=20,format=yuv420p,geq=lum='20+10*T':cb=128:cr=128", "-c:v", "libx264", "-qp", "4", "-pix_fmt", "yuv420p", clip]);
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  async function lumaOf(file: string): Promise<number> {
    const { stdout } = await run(toolPath("ffmpeg")!, ["-v", "error", "-i", file, "-vf", "scale=1:1:out_range=tv,format=yuv420p,extractplanes=y", "-f", "rawvideo", "-"], { encoding: "buffer" });
    return stdout[0];
  }

  /** The second a frame is from, read back from its brightness. */
  const secondOf = async (file: string) => ((await lumaOf(file)) - 20) / 10;

  /** Which pictures of a clip came back for some seconds, in a clip whose n-th picture is `base + step * n` bright. */
  async function picturesAt(source: string, output: string[], seconds: number[], base: number, step: number, name: string, shotStart = 0): Promise<number[]> {
    const file = path.join(dir, `${name}.mp4`);
    await run(toolPath("ffmpeg")!, ["-v", "error", "-y", "-f", "lavfi", "-i", `${source},format=yuv420p,geq=lum='${base}+${step}*N':cb=128:cr=128`, ...output, "-c:v", "libx264", "-qp", "4", "-pix_fmt", "yuv420p", file]);
    const files = await extractFrames(file, seconds.map((s) => Math.round(s * S)), 160, path.join(dir, `${name}-${seconds[0]}`), signal, shotStart * S);
    return Promise.all(files.map(async (f) => Math.round(((await lumaOf(f)) - base) / step)));
  }

  it("gives the frame at each time asked for, in order, from the middle of a video too", async () => {
    for (const [name, seconds] of [["whole", [0, 0.5, 3, 3.2, 11, 19]], ["middle", [12, 12.05, 15.5]]] as const) {
      const files = await extractFrames(clip, seconds.map((s) => s * S), 160, path.join(dir, name), signal, name === "middle" ? 11 * S : 0);
      expect(files).toHaveLength(seconds.length);
      const got = await Promise.all(files.map(secondOf));
      for (const [i, s] of seconds.entries()) expect(Math.abs(got[i] - s), `${name} at ${s} s was ${got[i]} s`).toBeLessThan(0.3);
    }
  });

  it("gives as many frames as a whole part shows", async () => {
    const seconds = Array.from({ length: PART_FRAMES }, (_, i) => (i * 19) / PART_FRAMES);
    const files = await extractFrames(clip, seconds.map((s) => Math.round(s * S)), 160, path.join(dir, "part"), signal, 0);
    expect(files).toHaveLength(PART_FRAMES);
    for (const i of [0, 99, 100, PART_FRAMES - 1]) expect(Math.abs((await secondOf(files[i])) - seconds[i])).toBeLessThan(0.3);
  });

  it("gives the last frame for a time past the end, and keeps one frame under two names", async () => {
    const files = await extractFrames(clip, [18 * S, 19.99 * S, 19.99 * S], 160, path.join(dir, "end"), signal, 18 * S);
    expect(files).toHaveLength(3);
    const kept = path.join(dir, "kept");
    await keepFrames(files, ["a.jpg", "b.jpg", "c.jpg"], kept);
    expect((await readdir(kept)).sort()).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    expect((await readFile(path.join(kept, "c.jpg"))).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it("holds the last picture for a time after the pictures end, as when the sound goes on", async () => {
    expect(await picturesAt("color=black:s=320x180:r=2:d=6", [], [4.2, 9, 30], 20, 18, "past", 4)).toEqual([8, 11, 11]);
  });

  it("gives the first picture for a time before the pictures start, and not the next one asked for", async () => {
    expect(await picturesAt("color=black:s=320x180:r=1:d=8", ["-f", "lavfi", "-t", "11", "-i", "anullsrc", "-vf", "setpts=PTS+3/TB", "-fps_mode", "vfr", "-c:a", "aac"], [1, 8], 20, 18, "late")).toEqual([0, 5]);
  });

  it("gives the picture on screen at each time at a low frame rate", async () => {
    expect(await picturesAt("color=black:s=320x180:r=2:d=6", [], [0.2, 1.4, 2.6, 3.9, 5.4, 5.99], 20, 18, "low")).toEqual([0, 2, 5, 7, 10, 11]);
  });

  it("gives the picture on screen at each time when pictures are held for long, as in a screen recording", async () => {
    const at = (seconds: number[], shotStart?: number) => picturesAt("color=black:s=320x180:r=1/20:d=100", ["-fps_mode", "vfr", "-g", "1"], seconds, 40, 40, "held", shotStart);
    expect(await at([5, 39.9, 41, 79])).toEqual([0, 1, 2, 3]);
    // Read from the middle, where the picture on screen began long before the first time.
    expect(await at([59, 81, 99.5], 40)).toEqual([2, 4, 4]);
  });

  it("reads from the start of the shot, so a picture held for longer than half a minute is not missed", async () => {
    const at = (seconds: number[], shotStart: number) => picturesAt("color=black:s=320x180:r=1/60:d=240", ["-fps_mode", "vfr", "-g", "1"], seconds, 40, 40, "minute", shotStart);
    expect(await at([100, 119, 121], 60)).toEqual([1, 1, 2]);
    expect(await at([179, 239], 120)).toEqual([2, 3]);
  });

  it("finds the cut between two dark pictures, which the stored shots miss, and none in a movement", async () => {
    const file = path.join(dir, "dark.mp4");
    // Dark stripes that move sideways, a cut to stripes that lie down, one to a bright picture.
    const stripes = (at: string) => `20+16*mod(floor((${at})/16),2)`;
    const luma = `if(lt(T,2),${stripes("X+3*N")},if(lt(T,4),${stripes("Y")},200))`;
    await run(toolPath("ffmpeg")!, ["-v", "error", "-f", "lavfi", "-i", `color=black:s=320x180:r=24:d=6,format=yuv420p,geq=lum='${luma}':cb=128:cr=128`, "-c:v", "libx264", "-qp", "4", "-pix_fmt", "yuv420p", file]);
    const stored = await detectShots(file, 6 * S, signal);
    expect(stored.map((s) => s.startUs)).toEqual([0, 4 * S]);
    expect(viewingShots(stored, await findCuts(file, 6 * S, signal)).map((s) => [s.startUs, s.endUs])).toEqual([[0, 2 * S], [2 * S, 4 * S], [4 * S, 6 * S]]);
  });

  it("finds the cut in a steady movement whose every fifth frame repeats, and takes none of its frames for one", async () => {
    const file = path.join(dir, "repeats.mp4");
    // Dark stripes that move sideways at 24 frames a second, shown at 30, and from 3 s on lighter ones that lie down and move too.
    const stripes = (at: string) => `20+16*mod(floor((${at})/16),2)`;
    await run(toolPath("ffmpeg")!, ["-v", "error", "-f", "lavfi", "-i", `color=black:s=320x180:r=24:d=6,format=yuv420p,geq=lum='if(lt(T,3),${stripes("X+6*N")},30+${stripes("Y+6*N")})':cb=128:cr=128,fps=30`, "-c:v", "libx264", "-qp", "4", "-pix_fmt", "yuv420p", file]);
    const whole = [{ id: "t00001", startUs: 0, endUs: 6 * S }];
    expect(viewingShots(whole, await findCuts(file, 6 * S, signal)).map((s) => s.startUs)).toEqual([0, 3 * S]);
  });

  it("fails when there is no frame at all, rather than going on without pictures", async () => {
    await expect(extractFrames(clip, [60 * S], 160, path.join(dir, "none"), signal, 60 * S)).rejects.toThrow();
  });
});

describe("the cuts the stored shots miss", () => {
  /** The frames, by number, that start a shot when these score so and every other frame `rest`. */
  const cutsOf = (peaks: Record<number, number>, rest = 0.001, frames = 200) => {
    const finder = new CutFinder();
    for (let i = 0; i < frames; i++) finder.add(i, peaks[i] ?? rest);
    return finder.end();
  };

  it("takes a frame that differs far more than those around it, also at the very start and end", () => {
    expect(cutsOf({ 0: 0.2, 50: 0.031, 100: 0.029, 199: 0.2 })).toEqual([0, 50, 199]);
    // Among moving pictures six times their middle score is needed.
    expect([cutsOf({ 50: 0.1 }, 0.015), cutsOf({ 50: 0.08 }, 0.015)]).toEqual([[50], []]);
    expect(cutsOf({}, 0.5)).toEqual([]);
  });

  it("takes none of three that stand out together, as where frames repeat or a light flickers", () => {
    // Two that score over half as much leave it a cut, three do not; one of just half does not count, nor one 13 frames away.
    const isCut = (others: Record<number, number>) => cutsOf({ 50: 0.1, ...others }).includes(50);
    expect([isCut({ 40: 0.06, 57: 0.06, 62: 0.05, 63: 0.09 }), isCut({ 40: 0.06, 57: 0.06, 62: 0.06 })]).toEqual([true, false]);
    // Every fifth frame of a whole video, but for its ends, where a cut is too close to be one.
    const steady = cutsOf(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i * 5, 0.064 + (i % 5) / 300])));
    expect(steady.filter((frame) => frame > 6 && frame < 193)).toEqual([]);
  });

  it("takes the highest within six frames either way, and the first of two as high", () => {
    expect(cutsOf({ 50: 0.1, 56: 0.2, 63: 0.1 })).toEqual([56, 63]);
    expect(cutsOf({ 50: 0.1, 53: 0.1 })).toEqual([50]);
  });

  it("holds only the frames around the one it judges, however long the video", () => {
    const finder = new CutFinder();
    for (let i = 0; i < 100_000; i++) finder.add(i, 0.001);
    expect((finder as unknown as { frames: unknown[] }).frames.length).toBeLessThanOrEqual(25);
  });

  it("cuts the stored shots again without moving or losing one of theirs", () => {
    const stored = shotsOf(4, 4, 2);
    // Too close to a stored cut, to the start or to the end is that one.
    const shots = viewingShots(stored, [0.1, 2, 3.9, 4, 4.1, 6.5, 9.9, 10].map((s) => s * S));
    expect(shots.map((s) => [s.id, s.startUs / S, s.endUs / S])).toEqual([["v00001", 0, 2], ["v00002", 2, 4], ["v00003", 4, 6.5], ["v00004", 6.5, 8], ["v00005", 8, 10]]);
    expect(viewingShots(stored, []).map((s) => s.endUs)).toEqual(stored.map((s) => s.endUs));
    expect([shotsFit(shots, stored), shotsFit(shots, shotsOf(2, 8)), shotsFit(shots, shotsOf(4, 3, 3)), shotsFit(shots, shotsOf(4, 4)), shotsFit(shots, shotsOf(4, 4, 3))]).toEqual([true, true, false, false, false]);
    expect([shotsFit(shots.toSpliced(1, 1), stored), shotsFit([], stored), shotsFit(null, stored)]).toEqual([false, false, false]);
  });
});
