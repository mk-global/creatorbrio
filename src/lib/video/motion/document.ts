/**
 * A graphic by itself (#528), outside any production: the overlay document a
 * video would show it with, for the library's previews and for the pictures
 * its maker looks at. It is compiled by the same capability and checked by the
 * same rules, so what is seen here is what a video draws.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp, { type OverlayOptions, type Sharp } from "sharp";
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

export async function graphicDocument(graphic: MotionGraphic, options: { layout: CanvasLayout; frames?: number; target: "export" | "preview"; pictures?: readonly OverlayPicture[]; standIns?: boolean }): Promise<{ overlay: OverlayDocument; fonts: Awaited<ReturnType<typeof overlayFonts>>; frames: number }> {
  const frames = options.frames ?? naturalFrames(graphic);
  const plan = planOf(graphic, REFERENCE[options.layout], frames);
  const fonts = await overlayFonts(plan, DEFAULT_CATALOG, true);
  return { overlay: buildOverlay(plan, { catalog: DEFAULT_CATALOG, fonts, target: options.target, pictures: options.pictures, standIns: options.standIns, graphicsOnly: true }), fonts, frames };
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

const LABEL = 26;
const GAP = 10;
/** One picture of a sheet: an encoded image, or raw RGB of the cell's own size. */
export interface SheetCell {
  label: string;
  picture: Buffer;
  raw?: true;
}
/** Pictures of one size side by side on white, each under its label; `title` is printed above them. */
export function sheetOf(cells: readonly SheetCell[], { columns, width, height, title }: { columns: number; width: number; height: number; title?: string }): Sharp {
  const text = (words: string, w: number) => Buffer.from(`<svg width="${w}" height="${LABEL}"><text x="2" y="19" font-family="Helvetica, Arial, sans-serif" font-size="17" fill="#111">${words}</text></svg>`);
  const down = title ? LABEL : 0;
  const drawn: OverlayOptions[] = title ? [{ input: text(title, 400), left: GAP, top: GAP / 2 }] : [];
  cells.forEach(({ label, picture, raw }, i) => {
    const left = GAP + (i % columns) * (width + GAP);
    const top = down + GAP + Math.floor(i / columns) * (height + LABEL + GAP);
    drawn.push({ input: text(label, width), left, top }, { input: picture, left, top: top + LABEL, ...(raw ? { raw: { width, height, channels: 3 as const } } : {}) });
  });
  const rows = Math.ceil(cells.length / columns);
  return sharp({ create: { width: GAP + columns * (width + GAP), height: down + GAP + rows * (height + LABEL + GAP), channels: 3, background: "#ffffff" } }).composite(drawn);
}

/** Moments of a graphic side by side in one PNG, each with its time, over a plain ground where it is see-through. */
export async function contactSheet(graphic: MotionGraphic, options: SheetOptions): Promise<Buffer> {
  const { layout, at, columns, width, signal } = options;
  const canvas = REFERENCE[layout];
  // A chosen picture has its place, and what shows only with it, but is never sent: its stand-in is drawn.
  const { overlay, fonts, frames } = await graphicDocument(graphic, { layout, target: "export", standIns: true });
  const executablePath = chromeExecutable();
  if (!executablePath) throw new RenderFailure("configuration", "browser_missing", "no Chromium is installed (npx puppeteer browsers install chrome)");
  const profileDir = await mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "creatorbrio-motion-"));
  const height = Math.round((width * canvas.height) / canvas.width);
  let browser: OverlayBrowser | null = null;
  try {
    browser = await OverlayBrowser.launch(0, { signal, executablePath, profileDir, canvas, fps: PREVIEW_FPS, frameDeadlineMs: DEFAULT_FRAME_DEADLINE_MS, loadDeadlineMs: DEFAULT_LOAD_DEADLINE_MS, served: servedFiles(overlay, fonts) });
    const cells: SheetCell[] = [];
    for (const share of at) {
      if (signal.aborted) throw new RenderFailure("transient", "interrupted", "the graphic was cancelled");
      const frame = Math.min(frames - 1, Math.round(share * frames));
      const shot = await sharp(await browser.capture(frame)).resize(width, height).flatten({ background: "#5b6472" }).png().toBuffer();
      cells.push({ label: `${(frame / PREVIEW_FPS).toFixed(2)} s`, picture: shot });
    }
    return await sheetOf(cells, { columns, width, height }).png().toBuffer();
  } finally {
    await browser?.close();
    await rm(profileDir, { recursive: true, force: true });
  }
}
