/**
 * Turns a design into a picture (#614), with the markup the editor shows
 * (`draw.ts`) in a Chromium of its own: the operating system's sandbox on, no
 * scripts in the page, and no request answered but for the design's own
 * pictures, which come from memory. Its fonts are the ones the editor loads
 * (`/api/fonts/css`), inside the page.
 *
 * One browser is kept for a little while after it was used, because a person
 * who works on a thumbnail asks for the next picture seconds later.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import sharp from "sharp";

import { getInlinedFontCSS } from "@/lib/fonts";
import { chromeExecutable, OVERLAY_CHROME_ARGS, sandboxDisablingFlags } from "@/lib/video/render/chrome";
import { CANVAS, facesIn, hasItalic, picturesIn, type Design } from "./design";
import { drawDesign } from "./draw";

export interface Stored {
  bytes: Buffer;
  type: "image/jpeg" | "image/png";
}
export type ReadPicture = (id: string) => Promise<Stored>;

export class PaintFailure extends Error {
  constructor(readonly code: "browser_missing" | "browser_failed" | "stopped", message: string) {
    super(message);
  }
}

const ORIGIN = "http://thumbnail.invalid";
const IDLE_MS = 45_000;
const DEADLINE_MS = 45_000;

interface Kept {
  browser: Browser;
  profile: string;
}
let kept: Promise<Kept> | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
/** One picture at a time: each may hold several large ones in memory. */
let last: Promise<unknown> = Promise.resolve();

async function launch(): Promise<Kept> {
  const executablePath = chromeExecutable();
  if (!executablePath) throw new PaintFailure("browser_missing", "Thumbnails are drawn with Chromium, which is not installed. Run: npx puppeteer browsers install chrome");
  const profile = await mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "creatorbrio-thumbnail-"));
  try {
    const browser = await puppeteer.launch({ executablePath, headless: true, pipe: true, args: [...OVERLAY_CHROME_ARGS], userDataDir: profile, protocolTimeout: DEADLINE_MS, timeout: DEADLINE_MS, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
    if (sandboxDisablingFlags(browser.process()?.spawnargs ?? []).length > 0) {
      await browser.close();
      throw new PaintFailure("browser_failed", "The browser that draws thumbnails would have run without its sandbox, so it was closed.");
    }
    browser.once("disconnected", () => (kept = null));
    return { browser, profile };
  } catch (error) {
    await rm(profile, { recursive: true, force: true });
    throw error instanceof PaintFailure ? error : new PaintFailure("browser_failed", "The browser that draws thumbnails could not be started.");
  }
}

export async function closePainter(): Promise<void> {
  clearTimeout(idle);
  const was = await kept?.catch(() => null);
  kept = null;
  if (!was) return;
  await was.browser.close().catch(() => was.browser.process()?.kill("SIGKILL"));
  await rm(was.profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
}

interface PageOptions {
  design: Design;
  read: ReadPicture;
  scale: number;
  signal?: AbortSignal;
}

/** Runs `work` on a page that shows the design, everything in it loaded. */
function onPage<T>({ design, read, scale, signal }: PageOptions, work: (page: Page) => Promise<T>): Promise<T> {
  const mine = last.then(async () => {
    if (signal?.aborted) throw new PaintFailure("stopped", "Stopped.");
    clearTimeout(idle);
    kept ??= launch();
    kept.catch(() => (kept = null));
    const { browser } = await kept;
    const pictures = new Map<string, Stored>();
    for (const id of picturesIn(design)) {
      const stored = await read(id).catch(() => null);
      if (stored) pictures.set(`${ORIGIN}/${id}`, stored);
    }
    const fonts = await getInlinedFontCSS([...new Set([...facesIn(design), "Inter"])], { italic: hasItalic(design) });
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${fonts.replace(/<\//g, "<\\/")}\nhtml,body{margin:0;background:transparent}</style></head><body>${drawDesign(design, { address: (id) => `${ORIGIN}/${id}`, prefix: "t" })}</body></html>`;
    const page = await browser.newPage();
    try {
      page.setDefaultTimeout(DEADLINE_MS);
      await page.setViewport({ ...CANVAS, deviceScaleFactor: scale });
      await page.setRequestInterception(true);
      page.on("request", (request) => {
        const url = request.url();
        const picture = pictures.get(url);
        if (url === `${ORIGIN}/` && request.isNavigationRequest()) return void request.respond({ status: 200, contentType: "text/html; charset=utf-8", headers: { "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src ${ORIGIN}` }, body: html }).catch(() => undefined);
        if (picture) return void request.respond({ status: 200, contentType: picture.type, body: picture.bytes }).catch(() => undefined);
        if (url.startsWith("data:font/")) return void request.continue().catch(() => undefined);
        void request.abort().catch(() => undefined);
      });
      await page.goto(`${ORIGIN}/`, { waitUntil: "load", timeout: DEADLINE_MS });
      await page.evaluate(async () => {
        await Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode().catch(() => undefined))]);
      });
      return await work(page);
    } catch (error) {
      throw error instanceof PaintFailure ? error : new PaintFailure("browser_failed", "The thumbnail could not be drawn. Try again.");
    } finally {
      await page.close().catch(() => undefined);
      idle = setTimeout(() => void closePainter(), IDLE_MS);
      idle.unref?.();
    }
  });
  last = mine.catch(() => undefined);
  return mine;
}

export interface PaintOptions {
  read: ReadPicture;
  /** The picture's width; its height follows. */
  width: number;
  format: "png" | "jpeg";
  quality?: number;
  signal?: AbortSignal;
}

/** The design as a picture. Smaller ones are drawn at full size and made smaller, as a phone does. */
export async function paint(design: Design, { read, width, format, quality = 92, signal }: PaintOptions): Promise<Buffer> {
  const scale = Math.max(1, width / CANVAS.width);
  const png = await onPage({ design, read, scale, signal }, (page) => page.screenshot({ type: "png", clip: { x: 0, y: 0, ...CANVAS }, captureBeyondViewport: false, optimizeForSpeed: true }));
  const image = sharp(png).removeAlpha().toColourspace("srgb");
  if (width !== Math.round(CANVAS.width * scale)) image.resize({ width, height: Math.round((width * 9) / 16), kernel: "lanczos3" });
  return format === "png" ? image.png({ compressionLevel: 9 }).toBuffer() : image.jpeg({ quality, chromaSubsampling: "4:4:4", mozjpeg: true }).toBuffer();
}

/** Where a text layer's words truly stand, in percent of the canvas. */
export interface Measured {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Wider or higher than its layer. */
  over: boolean;
}

/**
 * Sets the size of words by measuring them in their own font: `fill` makes
 * them as large as their layer takes; `shrink` only makes those smaller that
 * do not fit. `only` names the layers that may change. Answers the design with
 * those sizes and where all words stand.
 */
export async function fitWords(design: Design, how: "fill" | "shrink", { read, only, signal }: { read: ReadPicture; only?: ReadonlySet<string>; signal?: AbortSignal }): Promise<{ design: Design; measured: Measured[] }> {
  const texts = design.layers.flatMap((l) => (l.kind === "text" && !l.hidden ? [{ id: l.id, name: l.name, size: l.size, broken: l.text.includes("\n"), may: !l.held && (!only || only.has(l.id)) }] : []));
  if (texts.length === 0) return { design, measured: [] };
  const plain = { ...design, layers: design.layers.filter((l) => l.kind === "text") };
  const found = await onPage({ design: plain, read, scale: 1, signal }, (page) =>
    page.evaluate(
      (items, fill, canvas) =>
        items.map(({ id, size, broken, may }) => {
          const layer = document.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;
          const said = layer.querySelector<HTMLElement>("[data-words]")!;
          const line = said.parentElement!;
          const [w, h] = [layer.offsetWidth, layer.offsetHeight];
          const fits = (s: number) => {
            line.style.fontSize = `${s}px`;
            // Where the text says how its lines break, nothing else breaks them.
            line.style.whiteSpace = broken ? "pre" : "pre-wrap";
            return said.offsetWidth <= w + 1 && line.offsetHeight <= h + 1;
          };
          let best = size;
          if (may && (fill || !fits(size))) {
            let [low, high] = [10, fill ? 600 : size];
            while (high - low > 0.5) {
              const middle = (low + high) / 2;
              if (fits(middle)) low = middle;
              else high = middle;
            }
            best = Math.floor(low);
          }
          const over = !fits(best);
          line.style.whiteSpace = "pre-wrap";
          const box = said.getBoundingClientRect();
          return { id, size: best, over, x: (box.x / canvas.width) * 100, y: (box.y / canvas.height) * 100, w: (box.width / canvas.width) * 100, h: (box.height / canvas.height) * 100 };
        }),
      texts,
      how === "fill",
      CANVAS
    )
  );
  const sizes = new Map(found.map((f) => [f.id, f.size]));
  return {
    design: { ...design, layers: design.layers.map((l) => (l.kind === "text" && sizes.has(l.id) ? { ...l, size: sizes.get(l.id)! } : l)) },
    measured: found.map((f, i) => ({ id: f.id, name: texts[i].name, over: f.over, x: f.x, y: f.y, w: f.w, h: f.h })),
  };
}
