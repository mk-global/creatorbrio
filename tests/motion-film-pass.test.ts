/**
 * The local reading of a whole video (#608) holds the pictures of the sheets
 * it is filling, and not those of the whole video, however long that is.
 */
import { afterEach, expect, it, vi } from "vitest";

import { readThrough } from "@/lib/video/motion/film-pass";
import type { ReferenceFile } from "@/lib/video/motion/reference";

const { source, drawn } = vi.hoisted(() => ({ source: { read: async (take: (picture: Buffer) => void, size: number): Promise<void> => void [take, size] }, drawn: [] as number[] }));
vi.mock("@/lib/video/motion/reference", async (original) => ({
  ...(await original<typeof import("@/lib/video/motion/reference")>()),
  eachPicture: (_: unknown, { width, height }: { width: number; height: number }, take: (picture: Buffer) => void) => source.read(take, width * height * 3),
  drawnSheet: async (cells: unknown[]) => {
    drawn.push(cells.length);
    return { code: `S${drawn.length}`, bytes: Buffer.alloc(0) };
  },
}));
afterEach(() => void (drawn.length = 0));

const RATE = 8;
const SECONDS = 1_800;
const file = { path: "/x.mp4", name: "x.mp4", durationUs: SECONDS * 1e6, sizeBytes: 1, modifiedMs: 1, video: { width: 1920, height: 1080, rotation: 0, frameRate: { num: RATE, den: 1 } } } as unknown as ReferenceFile;
const total = () => drawn.reduce((a, b) => a + b, 0);

it("draws each sheet as soon as it is full, in order, and loses no picture", async () => {
  let most = 0;
  source.read = async (take, size) => {
    const pictures = [20, 60, 100, 140, 180, 220].map((v) => Buffer.alloc(size, v));
    for (let i = 0; i < SECONDS * RATE; i++) {
      // A fade of some pictures every ten seconds, there and back.
      const [turn, step] = [Math.floor(i / 80), Math.min(5, i % 80)];
      take(pictures[turn % 2 === 0 ? step : 5 - step]);
      // Eight pictures of each change so far go on a strip, and one of each second on a sheet.
      most = Math.max(most, Math.floor(i / RATE) + 1 + 8 * turn - total());
    }
  };
  const { parts } = await readThrough(file, 7, new AbortController().signal);
  expect(parts.length).toBe(Math.ceil(SECONDS / 252));
  const changes = parts.reduce((sum, p) => sum + p.changes, 0);
  expect(changes).toBeGreaterThan(150);
  expect(total()).toBe(SECONDS + 8 * changes);
  // The sheets being filled of a part and its neighbour, and never more than that.
  expect(most).toBeLessThan(2 * 36 + 2 * 80 + 16);
  expect(parts.slice(0, -1).map((p) => p.sheets.length)).toEqual(Array(parts.length - 1).fill(7));
});

it("tells why a video could not be read to its end, also when sheets were drawn already", async () => {
  source.read = async (take, size) => {
    const picture = Buffer.alloc(size, 9);
    for (let i = 0; i < 100 * RATE; i++) take(picture);
    throw new Error("the drive went away");
  };
  await expect(readThrough(file, 7, new AbortController().signal)).rejects.toThrow("the drive went away");
  expect(drawn).toEqual([36, 36]);
});
