/** Cutting out and finding frames on this computer (#614): the real helper where there is one, and doing without it elsewhere. */
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import { cutOut, see, VisionFailure, visionReady } from "@/lib/vision/vision";

/** A light card on a dark ground: what a thumbnail shown inside a video looks like. */
const card = () =>
  sharp({ create: { width: 640, height: 640, channels: 3, background: "#101418" } })
    .composite([{ input: Buffer.from('<svg width="480" height="270"><rect width="480" height="270" fill="#f4d35e"/><circle cx="350" cy="130" r="90" fill="#c1121f"/></svg>'), left: 80, top: 120 }])
    .png()
    .toBuffer();

let ready = false;
beforeAll(async () => {
  ready = await visionReady();
}, 130_000);

describe("vision", () => {
  it("finds a picture shown inside a picture", async ({ skip }) => {
    if (!ready) skip();
    const [seen, unread] = await see([await card(), Buffer.from("no picture")]);
    expect(unread).toBeNull();
    // Where the card was drawn, in percent of the picture, within two of them.
    const near = seen!.frames.some((f) => [12.5, 18.75, 75, 42.2].every((n, i) => Math.abs(f[i] - n) < 2));
    expect(near, JSON.stringify(seen!.frames)).toBe(true);
  });

  it("says when nothing stands in front of the background, or when it cannot be done here", async () => {
    const plain = await sharp({ create: { width: 320, height: 180, channels: 3, background: "#808080" } }).png().toBuffer();
    const failed = await cutOut(plain).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(VisionFailure);
    expect((failed as VisionFailure).code).toBe(ready ? "no_subject" : "unavailable");
  });

  it("stops when it is told to", async ({ skip }) => {
    if (!ready) skip();
    await expect(cutOut(await card(), AbortSignal.abort())).rejects.toMatchObject({ code: "stopped" });
  });
});
