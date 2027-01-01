/**
 * Draws a plan's treated pictures for the export (#615): the frames a
 * transition or an effect changes, by the engine the preview uses
 * (`picture/engine.ts`), into one file for each stretch. FFmpeg decodes the
 * originals as it would for the final run, a browser draws, and FFmpeg keeps
 * the result; `videoRun` then puts each file in its track.
 *
 * The browser holds nothing of the production but pixels and numbers. It is a
 * hardened one of its own, sandboxed, with its profile in the render's scratch
 * folder. Its page is empty and may only talk to this server, on 127.0.0.1
 * under a path nobody else knows, and no other host resolves. A cancelled or
 * failed render closes it and every tool.
 */
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Readable, Writable } from "node:stream";
import puppeteer, { type Browser } from "puppeteer";

import { runTool } from "@/lib/video/media/tools";
import { drawingAt, treatedRanges, type Drawing } from "@/lib/video/picture/drawing";
import { pictureEngine, type EngineSource } from "@/lib/video/picture/engine";
import { LAYER, MIX, VERTEX } from "@/lib/video/picture/shader";
import { OVERLAY_CHROME_ARGS, sandboxDisablingFlags } from "./chrome";
import { RenderFailure } from "./execute-types";
import { framesRun, keepRun, runArgs, sliceLayer, type FfmpegRun, type TreatedFile, type VideoSourceFile } from "./ffmpeg-graph";
import type { RenderPlan } from "./plan";

/** Stretches are drawn in pieces of at most this many frames, several at once. */
const PIECE_FRAMES = 240;
const AT_ONCE = 3;
/** Frames fetched ahead, and sent back without waiting, in one piece. */
const AHEAD = 3;
/** Frames sent back between clearings: the browser holds each until its memory is collected, which it does not do in time by itself, and runs out near 3 GB. */
const CLEAR_EVERY = 12;
/** Beyond so much treated film its files are kept smaller: grain over a whole video would fill many gigabytes. */
const LONG_SECONDS = 180;
const FRAME_MS = 3_000;
const START_MS = 60_000;

/** The overlay browser's flags without those that keep it off the graphics chip, which draws these frames many times faster; without one, Chromium draws them itself. */
export const PICTURE_CHROME_ARGS: readonly string[] = [...OVERLAY_CHROME_ARGS.filter((a) => !a.startsWith("--disable-gpu")), "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--js-flags=--expose-gc", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"];

export interface TreatedOptions {
  plan: RenderPlan;
  files: ReadonlyMap<string, VideoSourceFile>;
  executablePath: string;
  at(name: string): string;
  graphFor(name: string, run: FfmpegRun): Promise<string[]>;
  signal: AbortSignal;
}

/** Frames of one clip, read in order and no faster than they are asked for. */
class ClipFrames {
  private frame: number;
  private held: Buffer | null = null;
  private readonly chunks: AsyncIterator<Buffer>;
  private rest: Buffer = Buffer.alloc(0);

  constructor(output: Readable, first: number, private readonly size: number) {
    this.frame = first - 1;
    this.chunks = output[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }

  /** The clip's frame `n`; never one before the last asked for. */
  async at(n: number): Promise<Buffer> {
    while (this.frame < n || !this.held) {
      const parts = [this.rest];
      let have = this.rest.length;
      while (have < this.size) {
        const { value, done } = await this.chunks.next();
        if (done) throw new RenderFailure("permanent", "tool_failed", "FFmpeg gave fewer frames than a transition or effect needs");
        parts.push(value);
        have += value.length;
      }
      const all = Buffer.concat(parts, have);
      this.held = all.subarray(0, this.size);
      this.rest = all.subarray(this.size);
      this.frame++;
    }
    return this.held;
  }
}

interface Piece {
  file: TreatedFile;
  drawings: Drawing[];
}

function piecesOf(plan: RenderPlan, at: (name: string) => string): Piece[] {
  return treatedRanges(plan).flatMap(({ trackIndex, startFrame, durationFrames }) =>
    Array.from({ length: Math.ceil(durationFrames / PIECE_FRAMES) }, (_, i): Piece => {
      const from = startFrame + i * PIECE_FRAMES;
      const frames = Math.min(PIECE_FRAMES, startFrame + durationFrames - from);
      const drawings = Array.from({ length: frames }, (__, k) => {
        const drawing = drawingAt(plan, trackIndex, from + k);
        if (!drawing) throw new RenderFailure("permanent", "internal_error", "a treated frame has nothing to draw");
        return drawing;
      });
      return { file: { trackIndex, startFrame: from, durationFrames: frames, path: at(`picture-${trackIndex}-${from}.mkv`) }, drawings };
    })
  );
}

/** What runs in the page: fetches each frame's pictures, draws and sends them back. */
async function drawPiece(args: { engine: string; shaders: { vertex: string; layer: string; mix: string }; width: number; height: number; base: string; drawings: Drawing[]; ahead: number; clearEvery: number }): Promise<string> {
  const { width, height, base, drawings, ahead, clearEvery } = args;
  const make = (0, eval)(`(${args.engine})`) as typeof pictureEngine;
  let engine: ReturnType<typeof pictureEngine>;
  try {
    engine = make(new OffscreenCanvas(width, height), args.shaders, width, height);
  } catch (error) {
    return `no-engine ${String((error as Error)?.message).slice(0, 300)}`;
  }
  if (!engine) return "no-webgl";
  const last: Array<Uint8Array | null> = [null, null];
  const get = async (k: number, side: number): Promise<Uint8Array | null> => {
    if (!drawings[k].layers[side]) return null;
    const answer = await fetch(`${base}/in/${k}/${side}`);
    if (!answer.ok) throw new Error("a frame was not served");
    const pixels = new Uint8Array(await answer.arrayBuffer());
    // Nothing: the same picture as the frame before.
    return pixels.length === 0 ? null : pixels;
  };
  const coming: Array<Promise<Array<Uint8Array | null>>> = [];
  const ask = (k: number) => {
    if (k < drawings.length) coming[k] = Promise.all([get(k, 0), get(k, 1)]);
  };
  const sending = new Set<Promise<void>>();
  for (let k = 0; k < ahead; k++) ask(k);
  for (let k = 0; k < drawings.length; k++) {
    const frames = await coming[k];
    delete coming[k];
    ask(k + ahead);
    const sources = [0, 1].map((side): EngineSource | null => {
      if (!drawings[k].layers[side]) return null;
      last[side] = frames[side] ?? last[side];
      return { pixels: last[side]!, width, height, window: [0, 0, 1, 1] };
    }) as [EngineSource | null, EngineSource | null];
    engine.draw(drawings[k], sources, false);
    const pixels = new Uint8Array(width * height * 4);
    engine.read(pixels);
    // As a blob: a plain body is copied through the browser's network process many times slower.
    const sent = fetch(`${base}/out/${k}`, { method: "POST", body: new Blob([pixels]) }).then((r) => {
      if (!r.ok) throw new Error("a frame was not taken");
      sending.delete(sent);
    });
    sending.add(sent);
    if (sending.size >= ahead) await Promise.race(sending);
    if (k % clearEvery === clearEvery - 1) await (globalThis as unknown as { gc(options: object): Promise<void> }).gc({ type: "major", execution: "async" });
  }
  await Promise.all(sending);
  return "drawn";
}

export async function drawTreated(options: TreatedOptions): Promise<{ files: TreatedFile[]; ms: number }> {
  const { plan, files, at, graphFor } = options;
  const pieces = piecesOf(plan, at);
  if (pieces.length === 0) return { files: [], ms: 0 };
  const long = pieces.reduce((n, p) => n + p.drawings.length, 0) > LONG_SECONDS * plan.canvas.fps;
  const started = performance.now();
  const { width, height, fps } = plan.canvas;
  const size = width * height * 4;
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  options.signal.addEventListener("abort", onAbort, { once: true });
  if (options.signal.aborted) onAbort();
  const secret = randomBytes(24).toString("hex");
  type Handler = (path: string[], request: http.IncomingMessage, response: http.ServerResponse) => Promise<void>;
  const handlers = new Map<string, Handler>();
  const server = http.createServer((request, response) => {
    const [, key, piece, ...rest] = (request.url ?? "").split("/");
    if (key !== secret) return void response.writeHead(404).end();
    if (piece === "page") {
      response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store", "content-security-policy": "default-src 'none'; connect-src 'self'; script-src 'unsafe-eval'" });
      return void response.end("<!doctype html><title>Pictures</title>");
    }
    const handler = handlers.get(piece);
    if (!handler) return void response.writeHead(404).end();
    handler(rest, request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  // A connection closed for being idle just as the page uses it again would lose a frame.
  server.keepAliveTimeout = 0;
  server.requestTimeout = 0;
  let browser: Browser | null = null;
  const kill = () => void browser?.process()?.kill("SIGKILL");
  stop.signal.addEventListener("abort", kill);
  try {
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${secret}`;
    browser = await puppeteer.launch({ executablePath: options.executablePath, headless: true, pipe: true, args: [...PICTURE_CHROME_ARGS], userDataDir: at("chrome-pictures"), protocolTimeout: START_MS + PIECE_FRAMES * FRAME_MS, timeout: START_MS, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
    if (stop.signal.aborted) throw new RenderFailure("transient", "interrupted", "the render was cancelled");
    const disabled = sandboxDisablingFlags(browser.process()?.spawnargs ?? []);
    if (disabled.length > 0) throw new RenderFailure("configuration", "browser_sandbox_disabled", `the picture browser was started with its sandbox disabled (${disabled.join(", ")})`);

    const draw = async ({ file, drawings }: Piece, index: number) => {
      const timeoutMs = START_MS + drawings.length * FRAME_MS;
      const own = new AbortController();
      const end = () => own.abort();
      stop.signal.addEventListener("abort", end, { once: true });
      const tools: Promise<unknown>[] = [];
      // Each clip is decoded once, from the first of its frames that is needed to the last.
      const clips = new Map<string, { from: number; to: number }>();
      for (const d of drawings) for (const l of d.layers) if (l) clips.set(l.clipId, { from: Math.min(l.frame, clips.get(l.clipId)?.from ?? l.frame), to: Math.max(l.frame + 1, clips.get(l.clipId)?.to ?? l.frame + 1) });
      const readers = new Map<string, ClipFrames>();
      const page = await browser!.newPage();
      try {
        let n = 0;
        for (const [clipId, { from, to }] of clips) {
          const layer = plan.video.find((l) => l.clipId === clipId)!;
          const source = files.get(layer.mediaId);
          if (!source) throw new RenderFailure("permanent", "internal_error", "a picture layer's media is not available");
          const run = framesRun(plan, sliceLayer(layer, from, to, fps), source);
          const args = runArgs(run, await graphFor(`picture-${index}-${n++}`, run));
          tools.push(runTool("ffmpeg", args, { timeoutMs, signal: own.signal, stdout: (output) => readers.set(clipId, new ClipFrames(output, from, size)) }));
        }
        const keep = keepRun(plan, file.path, long);
        let sink: Writable | null = null;
        const kept = runTool("ffmpeg", runArgs(keep, await graphFor(`picture-${index}-keep`, keep)), { timeoutMs, signal: own.signal, stdin: (input) => (sink = input) });
        tools.push(kept);
        for (const t of tools) t.catch(end);

        // Each clip's frames are read one after another in the order they are drawn, whatever order and side they are
        // asked for in: the incoming picture of a transition is the only one after it.
        const shown: Array<string | null> = [null, null];
        const queues = new Map<string, Promise<void>>();
        const wanted = drawings.map((d) =>
          d.layers.map((layer, side) => {
            if (!layer) return null;
            const name = `${layer.clipId} ${layer.frame}`;
            const again = shown[side] === name;
            shown[side] = name;
            const before = queues.get(layer.clipId) ?? Promise.resolve();
            let done = () => {};
            queues.set(layer.clipId, new Promise((resolve) => (done = resolve)));
            return { again, before, done };
          })
        );
        const written: Array<() => void> = [];
        const turn = drawings.map((_, k) => (k === 0 ? Promise.resolve() : new Promise<void>((resolve) => (written[k] = resolve))));
        handlers.set(String(index), async ([what, at_, side_], request, response) => {
          const k = Number(at_);
          const drawing = drawings[k];
          if (!drawing) return void response.writeHead(404).end();
          if (what === "in" && request.method === "GET") {
            const side = side_ === "1" ? 1 : 0;
            const [layer, turn] = [drawing.layers[side], wanted[k][side]];
            if (!layer || !turn) return void response.writeHead(404).end();
            await turn.before;
            const pixels = await (turn.again ? Promise.resolve(null) : readers.get(layer.clipId)!.at(layer.frame)).finally(turn.done);
            if (!pixels) return void response.writeHead(200, { "content-length": 0 }).end();
            response.writeHead(200, { "content-type": "application/octet-stream", "content-length": pixels.length, "cache-control": "no-store" }).end(pixels);
            return;
          }
          if (what !== "out" || request.method !== "POST") return void response.writeHead(404).end();
          const parts: Buffer[] = [];
          let have = 0;
          for await (const part of request as AsyncIterable<Buffer>) {
            have += part.length;
            if (have > size) throw new Error("a frame is too large");
            parts.push(part);
          }
          if (have !== size) throw new Error("a frame is not whole");
          await turn[k];
          await new Promise<void>((resolve, reject) => sink!.write(Buffer.concat(parts, have), (error) => (error ? reject(error) : resolve())));
          written[k + 1]?.();
          response.writeHead(200, { "content-length": 0 }).end();
        });
        await page.goto(`${origin}/page`, { timeout: START_MS });
        const outcome = await Promise.race([
          page.evaluate(drawPiece, { engine: pictureEngine.toString(), shaders: { vertex: VERTEX, layer: LAYER, mix: MIX }, width, height, base: `${origin}/${index}`, drawings, ahead: AHEAD, clearEvery: CLEAR_EVERY }),
          new Promise<never>((_, reject) => own.signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true })),
        ]).catch(async (error) => {
          // A tool that failed is why its frames did not come.
          own.abort();
          const failed = (await Promise.allSettled(tools)).find((r): r is PromiseRejectedResult => r.status === "rejected" && (r.reason as { reason?: string }).reason !== "aborted");
          throw failed?.reason ?? error;
        });
        if (outcome === "no-webgl") throw new RenderFailure("configuration", "picture_engine_missing", "this computer's Chromium cannot draw transitions and effects (WebGL 2 is not available)");
        if (outcome.startsWith("no-engine ")) throw new RenderFailure("configuration", "picture_engine_missing", `this computer's Chromium cannot draw transitions and effects (${outcome.slice("no-engine ".length)})`);
        (sink as Writable | null)?.end();
        await Promise.all(tools);
      } finally {
        own.abort();
        stop.signal.removeEventListener("abort", end);
        handlers.delete(String(index));
        await page.close().catch(() => undefined);
        await Promise.allSettled(tools);
      }
    };
    let next = 0;
    const work = Array.from({ length: Math.min(AT_ONCE, pieces.length) }, async () => {
      while (next < pieces.length && !stop.signal.aborted) {
        const i = next++;
        await draw(pieces[i], i);
      }
    });
    // The first failure stops the others, and none is left running.
    const failure = await Promise.all(work).then(() => null, (error: unknown) => ({ error }));
    if (failure) {
      stop.abort();
      await Promise.allSettled(work);
      if (failure.error instanceof RenderFailure || (failure.error as Error)?.name === "ToolError") throw failure.error;
      throw new RenderFailure("permanent", "tool_failed", "the browser that draws transitions and effects failed");
    }
    if (stop.signal.aborted) throw new RenderFailure("transient", "interrupted", "the render was cancelled");
    return { files: pieces.map((p) => p.file), ms: performance.now() - started };
  } finally {
    options.signal.removeEventListener("abort", onAbort);
    stop.signal.removeEventListener("abort", kill);
    await browser?.close().catch(() => undefined);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
