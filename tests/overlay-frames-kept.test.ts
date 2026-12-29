/**
 * A frame of the overlay on which nothing changed is the frame before it
 * again (#603): every frame must be, byte for byte, the one that drawing it
 * gives. A motion graphic is drawn on every frame of an export, because
 * Chromium itself does not draw one the same way twice; that is checked too.
 * With the app's own capabilities in the real hardened browsers; skipped where
 * Chromium is missing.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { STARTERS } from "@/lib/video/motion/starters";
import { chromeExecutable } from "@/lib/video/render/chrome";
import { buildOverlay, overlayFonts } from "@/lib/video/render/overlay";
import { OverlayBrowser } from "@/lib/video/render/overlay-browser";
import { OverlayRenderer } from "@/lib/video/render/overlay-renderer";
import { PLAN_VERSION, type GraphicPlacement, type RenderPlan } from "@/lib/video/render/plan";
import type { JsonValue } from "@/types/production";

const MISSING = chromeExecutable() ? null : "no Chromium is installed for Puppeteer (npx puppeteer browsers install chrome)";
const WIDE = { width: 1920, height: 1080, fps: 30 as const };

const graphic = (clipId: string, trackIndex: number, startFrame: number, durationFrames: number, id: string, params: unknown): GraphicPlacement => ({ clipId, trackId: `track-${trackIndex}`, trackIndex, capability: { id, version: "1.0.0", params: params as JsonValue }, startFrame, durationFrames });
const planOf = (graphics: GraphicPlacement[], durationFrames: number): RenderPlan => ({ version: PLAN_VERSION, productionId: "prod-kept", revision: 1, profile: "youtube", canvas: WIDE, durationFrames, video: [], audio: [], graphics, captions: [], inputs: [], loudness: { targetLufs: -14 } });

/** What a video usually has: captions said sentence by sentence, a title, a label, a lower third and the closing fade. */
const ORDINARY = planOf([
  graphic("cap", 3, 0, 150, "captions.timed", { preset: "sentence", position: "lower", cues: [{ start: 0, end: 60, text: "The rowing club had no boat." }, { start: 60, end: 118, text: "So they built one." }] }),
  graphic("words", 4, 40, 60, "captions.timed", { preset: "kinetic", position: "center", cues: [{ start: 0, end: 30, text: "Nine" }, { start: 30, end: 60, text: "winters" }] }),
  graphic("title", 1, 0, 45, "graphics.title-card", { title: "Nine winters", align: "center", scrim: true }),
  graphic("label", 2, 50, 60, "graphics.episode-label", { text: "Season 1, Episode 2" }),
  graphic("third", 5, 70, 60, "graphics.lower-third", { title: "The boat builder", subtitle: "Who never rowed" }),
  graphic("fade", 7, 130, 20, "graphics.fade", { to: "black" }),
], 150);

const NUMBER = graphic("number", 6, 20, 90, "graphics.motion", { design: STARTERS.find((s) => s.id === "starter-statistic")!.design, values: { value: 9, label: "winters" }, style: {}, speed: 1, place: { x: 0, y: 0, scale: 1 }, from: { id: "starter-statistic", name: "Counting percentage" } });

async function frames(plan: RenderPlan, drawAlways: Array<{ startFrame: number; endFrame: number }>, canvas: { width: number; height: number } = WIDE) {
  const profileDir = await mkdtemp(path.join(tmpdir(), "cb-kept-"));
  const fonts = await overlayFonts(plan, DEFAULT_CATALOG);
  const renderer = await OverlayRenderer.open({ executablePath: chromeExecutable()!, overlay: buildOverlay(plan, { catalog: DEFAULT_CATALOG, fonts, target: "export" }), fonts, canvas, ...(canvas === WIDE ? {} : { layout: WIDE }), fps: WIDE.fps, durationFrames: plan.durationFrames, workers: 2, profileDir, signal: new AbortController().signal, drawAlways });
  try {
    const out: Buffer[] = [];
    const { digest, framesCaptured } = await renderer.stream(async (png) => void out.push(png));
    return { out, digest, framesCaptured };
  } finally {
    await renderer.close();
    await rm(profileDir, { recursive: true, force: true });
  }
}

describe.skipIf(MISSING)(`overlay frames that did not change (needs Chromium${MISSING ? `: ${MISSING}` : ""})`, () => {
  it("are the same bytes as drawing each one in an export, look the same in a draft, and most are not drawn", { timeout: 240_000 }, async () => {
    const drawn: number[] = [];
    const capture = OverlayBrowser.prototype.capture;
    OverlayBrowser.prototype.capture = async function (this: OverlayBrowser, frame: number, reuse?: boolean) {
      const png = await (capture as (f: number, r?: boolean) => Promise<Buffer | null>).call(this, frame, reuse);
      if (png !== null) drawn.push(frame);
      return png;
    } as typeof capture;
    try {
      const every = await frames(ORDINARY, [{ startFrame: 0, endFrame: 150 }]);
      expect(drawn.splice(0)).toHaveLength(every.framesCaptured);
      const kept = await frames(ORDINARY, []);
      expect(every.out.flatMap((png, i) => (png.equals(kept.out[i]) ? [] : [i]))).toEqual([]);
      expect([kept.digest, kept.framesCaptured]).toEqual([every.digest, every.framesCaptured]);
      expect(drawn.splice(0).length).toBeLessThan(every.framesCaptured * 0.8);

      // At a third of the size Chromium does not place every glyph the same way twice, so a draft is only held to look the same.
      const DRAFT = { width: 640, height: 360 };
      const [small, again] = [await frames(ORDINARY, [{ startFrame: 0, endFrame: 150 }], DRAFT), await frames(ORDINARY, [], DRAFT)];
      for (let i = 0; i < 150; i += 7) {
        const [a, b] = await Promise.all([small.out[i], again.out[i]].map((png) => sharp(png).raw().toBuffer({ resolveWithObject: true })));
        expect([a.info.width, a.info.height, b.info.width, b.info.height]).toEqual([640, 360, 640, 360]);
        expect(a.data.reduce((n, v, k) => n + (v === b.data[k] ? 0 : 1), 0) / a.data.length).toBeLessThan(0.005);
      }
      drawn.splice(0);

      // The chunks of a motion graphic (frames 15-119 here) are drawn whole when an export names it.
      await frames(planOf([...ORDINARY.graphics, NUMBER], 150), [{ startFrame: 20, endFrame: 110 }]);
      expect(drawn.filter((f) => f >= 15 && f < 120).sort((a, b) => a - b)).toEqual(Array.from({ length: 105 }, (_, i) => i + 15));
    } finally {
      OverlayBrowser.prototype.capture = capture;
    }
  });
});
