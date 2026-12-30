/**
 * The overlay renderer (#144, ADR decision 3): draws the frames of one
 * script-free overlay document with hardened Chromium browsers
 * (`OverlayBrowser`, one per worker) and hands them over in frame order as
 * RGBA PNGs.
 *
 * - Only frames inside `activeRanges` are captured; every other frame is one
 *   cached transparent PNG. The captured frames are split into fixed chunks
 *   of `CHUNK_FRAMES`, dealt round-robin to the workers, and reassembled in
 *   order through a window of `workers + 1` chunks, so memory stays bounded
 *   however long the render is.
 * - Each chunk starts on a freshly loaded document. Chromium keeps a moving
 *   layer's raster from earlier frames, so a frame with animated text
 *   depended on which frames the same page drew before it (measured: 6 of
 *   16 frames of a sliding lower third differed between 1 and 4 workers).
 *   With fixed chunks every frame has the same history at any worker count,
 *   and the frames are identical.
 * - Within a chunk a frame on which nothing changed since the one before it is
 *   that frame again and is not drawn (#603): a caption stands still for all but
 *   a few frames of its sentence, and drawing it was most of an export's time.
 *   The browser says so from what its animations make of the document at both
 *   times (`OverlayBrowser.capture`), and the frames are the same bytes either way.
 * - The digest is SHA-256 over the screenshots' own PNG bytes, in frame order,
 *   one that stands for several frames counted for each; the transparent frames are not part of it.
 * - On an abort or any failure every browser is killed, and `close()` waits
 *   for each to exit (SIGKILL when a clean close does not finish quickly).
 */
import { createHash } from "node:crypto";

import { RenderFailure, type FontAsset, type OverlayDocument } from "./execute-types";
import { browserFailure, DEFAULT_FRAME_DEADLINE_MS, DEFAULT_LOAD_DEADLINE_MS, interrupted, OverlayBrowser, servedFiles, type BrowserSettings } from "./overlay-browser";
import { toRgbaPng, transparentPng } from "./overlay-png";

/** Captured frames per chunk, each drawn on a freshly loaded document. Independent of the worker count by design. */
export const CHUNK_FRAMES = 15;
/**
 * The same for frames drawn smaller than they are laid out, which only a draft's are (#603). Loading the document afresh is
 * most of the work once unmoved frames are kept, and it is what makes an export come out the same every time; nobody
 * compares a draft with another.
 */
const DRAFT_CHUNK_FRAMES = 150;
const chunkOf = (options: Pick<OverlayRendererOptions, "layout">) => (options.layout ? DRAFT_CHUNK_FRAMES : CHUNK_FRAMES);

export interface OverlayRendererOptions {
  executablePath: string;
  overlay: OverlayDocument;
  fonts: readonly FontAsset[];
  canvas: { width: number; height: number };
  /** The size the document is laid out at, when it is drawn smaller than that. */
  layout?: { width: number; height: number };
  fps: number;
  durationFrames: number;
  /** Browsers to run; fewer are launched when there are fewer frames to capture. */
  workers: number;
  /** A folder for the browsers' profiles, inside the render's scratch folder. */
  profileDir: string;
  signal: AbortSignal;
  frameDeadlineMs?: number;
  loadDeadlineMs?: number;
  /**
   * Frames that are always drawn, with the chunk they are in, also when nothing on them changed. An export names its motion
   * graphics here: Chromium draws a blurred or scaled layer a few levels apart depending on what it drew before, so only for
   * the other capabilities is a frame kept the very bytes of a frame drawn (`tests/overlay-frames-kept.test.ts`).
   */
  drawAlways?: ReadonlyArray<{ startFrame: number; endFrame: number }>;
}

export interface OverlayStreamResult {
  framesCaptured: number;
  /** SHA-256 over the screenshots' PNG bytes, in frame order. */
  digest: string;
}

/** The frames to capture, from sorted, disjoint `[startFrame, endFrame)` ranges inside the render. */
function framesToCapture(ranges: OverlayDocument["activeRanges"], durationFrames: number): number[] {
  const frames: number[] = [];
  let previousEnd = 0;
  for (const range of ranges) {
    const { startFrame, endFrame } = range;
    if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || startFrame < previousEnd || endFrame <= startFrame || endFrame > durationFrames) {
      throw new RenderFailure("permanent", "internal_error", "the overlay document's active ranges are not sorted, disjoint frame ranges inside the render");
    }
    for (let frame = startFrame; frame < endFrame; frame++) frames.push(frame);
    previousEnd = endFrame;
  }
  return frames;
}

export class OverlayRenderer {
  private failure: unknown = null;
  private closed = false;
  private readonly onAbort = () => this.fail(interrupted());

  private constructor(
    private readonly browsers: OverlayBrowser[],
    private readonly frames: number[],
    private readonly transparent: Buffer,
    private readonly options: OverlayRendererOptions
  ) {
    options.signal.addEventListener("abort", this.onAbort);
  }

  /** Launches the workers' browsers and loads the document in each. Throws RenderFailure. */
  static async open(options: OverlayRendererOptions): Promise<OverlayRenderer> {
    if (options.signal.aborted) throw interrupted();
    const { width, height } = options.canvas;
    if (!Number.isSafeInteger(options.workers) || options.workers < 1) throw new RenderFailure("permanent", "internal_error", "the overlay renderer needs at least one worker");
    const frames = framesToCapture(options.overlay.activeRanges, options.durationFrames);
    const settings: BrowserSettings = {
      signal: options.signal,
      executablePath: options.executablePath,
      profileDir: options.profileDir,
      canvas: options.canvas,
      ...(options.layout ? { layout: options.layout } : {}),
      fps: options.fps,
      frameDeadlineMs: options.frameDeadlineMs ?? DEFAULT_FRAME_DEADLINE_MS,
      loadDeadlineMs: options.loadDeadlineMs ?? DEFAULT_LOAD_DEADLINE_MS,
      served: servedFiles(options.overlay, options.fonts),
    };
    // The document is always loaded and checked in at least one browser, even with nothing to capture.
    const count = Math.max(1, Math.min(options.workers, Math.ceil(frames.length / chunkOf(options))));
    const launches = await Promise.allSettled(Array.from({ length: count }, (_, index) => OverlayBrowser.launch(index, settings)));
    const browsers = launches.flatMap((launch) => (launch.status === "fulfilled" ? [launch.value] : []));
    const failed = launches.find((launch): launch is PromiseRejectedResult => launch.status === "rejected");
    if (failed || options.signal.aborted) {
      await Promise.all(browsers.map((browser) => browser.close()));
      throw options.signal.aborted ? interrupted() : browserFailure(failed!.reason);
    }
    return new OverlayRenderer(browsers, frames, transparentPng(width, height), options);
  }

  get chromeVersion(): string {
    return this.browsers[0].version;
  }

  /** The browsers' process ids, for diagnostics and tests. */
  get pids(): number[] {
    return this.browsers.map((browser) => browser.pid);
  }

  private fail(error: unknown): void {
    if (this.failure === null) this.failure = error;
    for (const browser of this.browsers) browser.kill(error instanceof RenderFailure ? error : undefined);
    this.wake();
  }

  private wakeWaiters: (() => void)[] = [];

  private wake(): void {
    const waiters = this.wakeWaiters;
    this.wakeWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private changed(): Promise<void> {
    return new Promise((resolve) => this.wakeWaiters.push(resolve));
  }

  /**
   * Writes every frame of the render, in order, through `write`: a captured
   * RGBA PNG inside the active ranges, the transparent PNG elsewhere. A
   * rejection from `write` stops the stream and is rethrown unchanged; every
   * other failure is a RenderFailure.
   */
  async stream(write: (png: Buffer) => Promise<void>, onCaptured?: (done: number, total: number) => void): Promise<OverlayStreamResult> {
    if (this.closed) throw new RenderFailure("permanent", "internal_error", "the overlay renderer is closed");
    const { width, height } = this.options.canvas;
    const total = this.frames.length;
    const workers = this.browsers.length;
    const size = chunkOf(this.options);
    const chunks = Math.ceil(total / size);
    const ready = new Map<number, { raw: Buffer; png: Buffer }>();
    let written = 0;

    const worker = async (index: number) => {
      const browser = this.browsers[index];
      for (let chunk = index; chunk < chunks; chunk += workers) {
        // At most `workers + 1` chunks are drawn or waiting ahead of the writer.
        while (chunk > Math.floor(written / size) + workers && this.failure === null) await this.changed();
        if (this.failure !== null) return;
        await browser.prepare();
        let before: { raw: Buffer; png: Buffer } | null = null;
        const inChunk = this.frames.slice(chunk * size, (chunk + 1) * size);
        const drawAll = (this.options.drawAlways ?? []).some((r) => inChunk.some((f) => f >= r.startFrame && f < r.endFrame));
        for (let k = chunk * size; k < Math.min(total, (chunk + 1) * size); k++) {
          if (this.failure !== null) return;
          const raw: Buffer | null = await browser.capture(this.frames[k], before !== null && !drawAll);
          if (raw !== null) before = { raw, png: toRgbaPng(raw, width, height) };
          ready.set(k, before!);
          this.wake();
        }
      }
    };

    const writer = async (): Promise<string> => {
      const digest = createHash("sha256");
      for (let frame = 0; frame < this.options.durationFrames; frame++) {
        if (this.failure !== null) break;
        if (written < total && this.frames[written] === frame) {
          while (!ready.has(written) && this.failure === null) await this.changed();
          const entry = ready.get(written);
          if (!entry) break;
          ready.delete(written);
          digest.update(entry.raw);
          written++;
          this.wake();
          await write(entry.png);
          onCaptured?.(written, total);
        } else {
          await write(this.transparent);
        }
      }
      return digest.digest("hex");
    };

    const workerRuns = this.browsers.map((_, index) =>
      worker(index).catch((error) => this.fail(this.browsers[index].explain(error)))
    );
    const digest = await writer().catch((error) => {
      this.fail(error);
      return "";
    });
    await Promise.all(workerRuns);
    if (this.failure === null) {
      try {
        for (const browser of this.browsers) browser.check();
      } catch (error) {
        this.fail(error);
      }
    }
    if (this.failure !== null) throw this.failure;
    return { framesCaptured: total, digest };
  }

  /** Stops every browser and waits for each to exit. Safe to call more than once. */
  async close(): Promise<void> {
    this.closed = true;
    this.options.signal.removeEventListener("abort", this.onAbort);
    await Promise.all(this.browsers.map((browser) => browser.close()));
    this.wake();
  }
}
