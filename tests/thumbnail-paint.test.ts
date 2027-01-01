/**
 * The browser that draws thumbnails is kept for a while (#614): one that goes
 * takes only itself with it, so the one started meanwhile is used and closed.
 * And only words that are there are measured. No browser runs here.
 */
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

const stand = vi.hoisted(() => ({ browsers: [] as { closed: boolean; gone: () => void }[], shot: null as Buffer | null, measured: [] as string[][] }));
vi.mock("puppeteer", () => ({
  default: {
    launch: async () => {
      let gone = () => {};
      const its = { closed: false, gone: () => gone() };
      stand.browsers.push(its);
      // Asked to measure, it answers that everything fits as it is, and notes what it was asked about.
      const evaluate = async (_work: unknown, _within?: null, items?: { id: string; size: number }[]) => (items ? (stand.measured.push(items.map((i) => i.id)), items.map((i) => ({ ...i, over: false, box: { x: 0, y: 0, width: 128, height: 72 } }))) : undefined);
      const page = { setDefaultTimeout() {}, setViewport: async () => {}, setRequestInterception: async () => {}, on() {}, goto: async () => {}, evaluate, screenshot: async () => stand.shot, close: async () => {} };
      // It is told as gone when the test says so, as a real one is some time after it was asked to close.
      return { process: () => null, once: (_event: string, told: () => void) => void (gone = told), newPage: async () => page, close: async () => void (its.closed = true) };
    },
  },
}));
vi.mock("@/lib/video/render/chrome", () => ({ chromeExecutable: () => "/nowhere/chromium", OVERLAY_CHROME_ARGS: [], sandboxDisablingFlags: () => [] }));
vi.mock("@/lib/fonts", () => ({ getInlinedFontCSS: async () => "" }));

import { readDesign } from "@/lib/video/thumbnails/make/design";
import { closePainter, fitWords, paint } from "@/lib/video/thumbnails/make/paint";

describe("the browser that is kept", () => {
  it("is not forgotten because an earlier one has gone", async () => {
    stand.shot = await sharp({ create: { width: 1280, height: 720, channels: 3, background: "#000000" } }).png().toBuffer();
    const draw = () => paint({ ground: "#000000", layers: [] }, { read: async () => Promise.reject(new Error("none")), width: 320, format: "jpeg" });
    await draw();
    await closePainter();
    await draw();
    stand.browsers[0].gone();
    await draw();
    expect(stand.browsers).toHaveLength(2);
    await closePainter();
    expect(stand.browsers.map((b) => b.closed)).toEqual([true, true]);
  });
});

describe("measuring words", () => {
  it("passes over words that were taken away, which keep their size for when they come back", async () => {
    const words = (id: string, text: string) => ({ id, kind: "text", text, size: 150, x: 0, y: 0, w: 50, h: 50 });
    const { design } = readDesign({ layers: [words("gone", ""), words("there", "BIG"), words("blank", "\n ")] }, new Set(), true)!;
    const read = async () => Promise.reject(new Error("none"));
    const fitted = await fitWords(design, "fill", { read });
    expect(stand.measured).toEqual([["there"]]);
    expect([fitted.measured.map((m) => m.id), fitted.design]).toEqual([["there"], design]);
    await fitWords({ ...design, layers: design.layers.slice(0, 1) }, "fill", { read });
    expect(stand.measured).toHaveLength(1);
    await closePainter();
  });
});
