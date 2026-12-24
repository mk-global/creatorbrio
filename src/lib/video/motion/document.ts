/**
 * A graphic by itself (#528), outside any production: the overlay document a
 * video would show it with, for the library's previews and for the pictures
 * its maker looks at. It is compiled by the same capability and checked by the
 * same rules, so what is seen here is what a video draws.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { chromeExecutable } from "@/lib/video/render/chrome";
import { RenderFailure, type OverlayDocument, type OverlayPicture } from "@/lib/video/render/execute-types";
import { buildOverlay, overlayFonts } from "@/lib/video/render/overlay";
import { DEFAULT_FRAME_DEADLINE_MS, DEFAULT_LOAD_DEADLINE_MS, OverlayBrowser, servedFiles } from "@/lib/video/render/overlay-browser";
import type { RenderPlan } from "@/lib/video/render/plan";
import type { JsonValue } from "@/types/production";
import { MOTION_CAPABILITY } from "./capability";
import { REFERENCE, type CanvasLayout, type MotionGraphic } from "./types";

export const PREVIEW_FPS = 30;

/** The frames a graphic plays for at its own length and pace. */
export const naturalFrames = (graphic: Pick<MotionGraphic, "design" | "speed">, fps = PREVIEW_FPS): number => Math.max(1, Math.round((graphic.design.duration / graphic.speed) * fps));

function planOf(graphic: MotionGraphic, canvas: { width: number; height: number }, frames: number): Pick<RenderPlan, "canvas" | "graphics" | "durationFrames"> {
  return {
    canvas: { ...canvas, fps: PREVIEW_FPS },
    durationFrames: frames,
    graphics: [{ clipId: "graphic", trackId: "graphic", trackIndex: 0, capability: { ...MOTION_CAPABILITY, params: graphic as unknown as Record<string, JsonValue> }, startFrame: 0, durationFrames: frames }],
  };
}

export async function graphicDocument(graphic: MotionGraphic, options: { layout: CanvasLayout; frames?: number; target: "export" | "preview"; pictures?: readonly OverlayPicture[] }): Promise<{ overlay: OverlayDocument; fonts: Awaited<ReturnType<typeof overlayFonts>>; frames: number }> {
  const frames = options.frames ?? naturalFrames(graphic);
  const plan = planOf(graphic, REFERENCE[options.layout], frames);
  const fonts = await overlayFonts(plan, DEFAULT_CATALOG, true);
  return { overlay: buildOverlay(plan, { catalog: DEFAULT_CATALOG, fonts, target: options.target, pictures: options.pictures, graphicsOnly: true }), fonts, frames };
}

export interface SheetOptions {
  layout: CanvasLayout;
  /** Moments to show, as shares of its length from 0 to 1. */
  at: readonly number[];
  columns: number;
  /** Width of one picture on the sheet. */
  width: number;
  signal: AbortSignal;
}

/** Moments of a graphic side by side in one PNG, each with its time, over a plain ground where it is see-through. */
export async function contactSheet(graphic: MotionGraphic, options: SheetOptions): Promise<Buffer> {
  const { layout, at, columns, width, signal } = options;
  const canvas = REFERENCE[layout];
  // No pictures are chosen while a graphic is made: its stand-ins are drawn.
  const bare: MotionGraphic = { ...graphic, values: withoutPictures(graphic) };
  const { overlay, fonts, frames } = await graphicDocument(bare, { layout, target: "export" });
  const executablePath = chromeExecutable();
  if (!executablePath) throw new RenderFailure("configuration", "browser_missing", "no Chromium is installed (npx puppeteer browsers install chrome)");
  const profileDir = await mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "creatorbrio-motion-"));
  const height = Math.round((width * canvas.height) / canvas.width);
  const label = 26;
  const gap = 10;
  let browser: OverlayBrowser | null = null;
  try {
    browser = await OverlayBrowser.launch(0, { signal, executablePath, profileDir, canvas, fps: PREVIEW_FPS, frameDeadlineMs: DEFAULT_FRAME_DEADLINE_MS, loadDeadlineMs: DEFAULT_LOAD_DEADLINE_MS, served: servedFiles(overlay, fonts) });
    const cells: OverlayOptions[] = [];
    for (const [i, share] of at.entries()) {
      if (signal.aborted) throw new RenderFailure("transient", "interrupted", "the graphic was cancelled");
      const frame = Math.min(frames - 1, Math.round(share * frames));
      const shot = await sharp(await browser.capture(frame)).resize(width, height).flatten({ background: "#5b6472" }).png().toBuffer();
      const left = gap + (i % columns) * (width + gap);
      const top = gap + Math.floor(i / columns) * (height + label + gap);
      const caption = Buffer.from(`<svg width="${width}" height="${label}"><text x="2" y="19" font-family="Helvetica, Arial, sans-serif" font-size="17" fill="#111">${(frame / PREVIEW_FPS).toFixed(2)} s</text></svg>`);
      cells.push({ input: caption, left, top }, { input: shot, left, top: top + label });
    }
    const rows = Math.ceil(at.length / columns);
    return await sharp({ create: { width: gap + columns * (width + gap), height: gap + rows * (height + label + gap), channels: 3, background: "#ffffff" } }).composite(cells).png().toBuffer();
  } finally {
    await browser?.close();
    await rm(profileDir, { recursive: true, force: true });
  }
}

function withoutPictures({ design, values }: MotionGraphic): MotionGraphic["values"] {
  return Object.fromEntries(
    Object.entries(values).flatMap(([id, value]) => {
      const input = design.inputs.find((i) => i.id === id);
      if (input?.type === "image") return [];
      if (input?.type !== "list" || !Array.isArray(value)) return [[id, value]];
      const pictures = input.item.filter((f) => f.type === "image").map((f) => f.id);
      return [[id, value.map((item) => Object.fromEntries(Object.entries(item).map(([k, v]) => [k, pictures.includes(k) ? null : v])))]];
    })
  );
}
