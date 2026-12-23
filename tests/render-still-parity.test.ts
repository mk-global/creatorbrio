/**
 * Preview and export parity for held frames and still motion (#513, ADR
 * decision 3: "No footage transform ships without [a parity] test").
 *
 * The source is a real clip whose red marker moves 20 px every frame, so where
 * red is says which source frame is on screen, and whose green and blue
 * markers stand still, so they measure the crop. One timeline plays it, holds
 * one frame with a push-in, and plays on from that frame. The export's frames
 * are decoded from the finished MP4; the preview's are the proxy frame at the
 * time `targetMediaSeconds` asks for, laid out by the Studio's own box and
 * transform in Chromium. Both must show the same source frame, through the
 * same window, on every side of both cuts.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import puppeteer from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { MediaJobs } from "@/lib/video/media/jobs";
import { MediaRegistry, type MediaRecord } from "@/lib/video/media/registry";
import { toolPath } from "@/lib/video/media/tools";
import { admitProduction } from "@/lib/video/production";
import { chromeExecutable, OVERLAY_CHROME_ARGS } from "@/lib/video/render/chrome";
import { compile } from "@/lib/video/render/compile";
import { executeRender } from "@/lib/video/render/execute";
import { bundledFonts } from "@/lib/video/render/fonts";
import { buildOverlay } from "@/lib/video/render/overlay";
import { windowAt } from "@/lib/video/render/placement";
import type { RenderPlan } from "@/lib/video/render/plan";
import { profileFor } from "@/lib/video/render/profile";
import { framingFor } from "@/lib/video/still-motion";
import { framingTransform, scaledLayerBox } from "@/lib/video/studio/preview-layout";
import { activeAt, previewElements, targetMediaSeconds } from "@/lib/video/studio/preview-plan";
import type { Production, StillClip, VideoClip } from "@/types/production";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { footageProduction } from "./helpers/production-fixtures";

const run = promisify(execFile);
const MISSING = FFMPEG_MISSING ?? (chromeExecutable() ? null : "no Chromium is installed for Puppeteer");

const FPS = 30;
const PICTURE = { width: 1920, height: 1080 };
/** The source frame held, and the timeline frames it is held for. */
const HELD = 30;
const HOLD = { start: 30, frames: 45 };
const STEP = 20;
const SIZE = 60;
const RED = { x: 300, y: 500 };
const FIXED = { green: { x: 700, y: 300 }, blue: { x: 1300, y: 760 } };
/** Two resamplers and chroma subsampling, as in `render-preview-parity.test.ts`; a wrong source frame is 20 px away. */
const BOUND_PX = 2;

const PROVENANCE = { by: "user" as const, changeSetId: "cs-parity" };
type Spot = { x: number; y: number };
type Spots = Partial<Record<"red" | "green" | "blue", Spot>>;

let root: string;
let registry: MediaRegistry;
let jobs: MediaJobs;
let record: MediaRecord;

async function ffmpeg(args: string[]): Promise<void> {
  await run(toolPath("ffmpeg")!, ["-nostdin", "-hide_banner", "-v", "error", "-y", ...args], { maxBuffer: 1 << 26, timeout: 120_000 });
}

/** The centre of every marker in a picture file or a video's frame. */
async function measure(input: string, size: { width: number; height: number }, select = ""): Promise<Spots> {
  const { stdout } = await run(
    toolPath("ffmpeg")!,
    ["-nostdin", "-hide_banner", "-v", "error", "-i", input, "-frames:v", "1", "-vf", `${select}scale=in_color_matrix=bt709:in_range=tv:out_range=pc:flags=accurate_rnd+full_chroma_int,format=rgb24`, "-f", "rawvideo", "pipe:1"],
    { encoding: "buffer", maxBuffer: 1 << 26, timeout: 60_000 }
  );
  const sums = { red: [0, 0, 0], green: [0, 0, 0], blue: [0, 0, 0] };
  for (let i = 0, p = 0; p < size.width * size.height; p++, i += 3) {
    const high = [stdout[i] > 170, stdout[i + 1] > 170, stdout[i + 2] > 170];
    const low = [stdout[i] < 90, stdout[i + 1] < 90, stdout[i + 2] < 90];
    const s = high[0] && low[1] && low[2] ? sums.red : low[0] && high[1] && low[2] ? sums.green : low[0] && low[1] && high[2] ? sums.blue : null;
    if (!s) continue;
    s[0] += (p % size.width) + 0.5;
    s[1] += Math.floor(p / size.width) + 0.5;
    s[2]++;
  }
  return Object.fromEntries(Object.entries(sums).filter(([, s]) => s[2] > 200).map(([c, s]) => [c, { x: s[0] / s[2], y: s[1] / s[2] }]));
}

function production(framing: StillClip["framing"]): Production {
  const base = footageProduction();
  const format = { ...PICTURE, fps: FPS as 30, maxDurationMs: 600_000, platform: "youtube" as const };
  const us = (frames: number) => Math.round((frames * 1e6) / FPS);
  const film = (id: string, start: number, duration: number, inUs: number): VideoClip => ({ kind: "video", id, start, duration, source: { mediaId: record.mediaId, inUs, outUs: inUs + us(duration) }, provenance: PROVENANCE });
  const clips = [
    film("before", 0, HOLD.start, 0),
    { kind: "still" as const, id: "hold", start: HOLD.start, duration: HOLD.frames, mediaId: record.mediaId, frameUs: us(HELD), ...(framing ? { framing } : {}), provenance: PROVENANCE },
    film("after", HOLD.start + HOLD.frames, 20, us(HELD)),
  ];
  return {
    ...base,
    script: null,
    storyboard: null,
    review: { comments: [] },
    format,
    deliverables: [{ id: "deliv-parity", label: "YouTube", format }],
    media: [{ mediaId: record.mediaId, role: "b-roll", label: "Source" }],
    timeline: { tracks: [{ id: "track-picture", kind: "video", role: "b-roll", hidden: false, clips }], captions: { presetId: null, hidden: false }, audio: base.timeline.audio, markers: [] },
  };
}

async function exportOf(doc: Production, name: string): Promise<{ plan: RenderPlan; video: string }> {
  const admitted = admitProduction(doc, { ledger: await registry.ledger() });
  if (!admitted.ok) throw new Error(JSON.stringify(admitted.issues));
  const records = new Map((await registry.list()).map((r) => [r.mediaId, r]));
  const profile = profileFor(doc.format);
  const compiled = compile(admitted.production, records, { profile, catalog: DEFAULT_CATALOG });
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
  const { plan } = compiled;
  const fonts = await bundledFonts();
  const workDir = path.join(root, `export-${name}`);
  await mkdir(workDir);
  const media = new Map(plan.inputs.map((i) => [i.mediaId, { record: records.get(i.mediaId)!, originalPath: registry.originalPath(records.get(i.mediaId)!) }]));
  const result = await executeRender({ plan, profile, overlay: buildOverlay(plan, { catalog: DEFAULT_CATALOG, fonts, target: "export" }), fonts, media, workDir, workers: 1, signal: new AbortController().signal });
  return { plan, video: result.videoFile };
}

/** Where the markers of source frame `source` land through the window shown at a clip frame. */
function predict(plan: RenderPlan, frame: number, source: number): Required<Spots> {
  const layer = plan.video.find((l) => activeAt(l, frame))!;
  const w = layer.framing ? windowAt(layer.framing, frame - layer.startFrame) : { x: layer.placement.offsetX, y: layer.placement.offsetY, width: PICTURE.width, height: PICTURE.height };
  const zoom = PICTURE.width / w.width;
  const at = (m: Spot) => ({ x: (m.x + SIZE / 2 - w.x) * zoom, y: (m.y + SIZE / 2 - w.y) * zoom });
  return { red: at({ x: RED.x + STEP * source, y: RED.y }), green: at(FIXED.green), blue: at(FIXED.blue) };
}

function worst(a: Spots, b: Required<Spots>): number {
  return Math.max(...(Object.keys(b) as (keyof Spots)[]).map((c) => (a[c] ? Math.hypot(a[c]!.x - b[c].x, a[c]!.y - b[c].y) : Infinity)));
}

describe.skipIf(MISSING)(`a held frame and its motion are the same in the preview and the export${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "cb-still-parity-")));
    registry = new MediaRegistry({ dataDir: path.join(root, "data") });
    jobs = new MediaJobs(registry, { log: () => undefined });
    const box = (colour: string) => ["-f", "lavfi", "-i", `color=c=${colour}:s=${SIZE}x${SIZE}:r=${FPS}`];
    const source = path.join(root, "moving.mp4");
    await ffmpeg([
      "-f", "lavfi", "-i", `color=c=gray:s=1920x1080:r=${FPS}:d=2.2`, ...box("0xff0000"), ...box("0x00ff00"), ...box("0x0000ff"),
      "-filter_complex",
      `[0]format=yuv444p[b];[b][1]overlay=x='${RED.x}+${STEP * FPS}*t':y=${RED.y}:format=yuv444:shortest=1[r];[r][2]overlay=x=${FIXED.green.x}:y=${FIXED.green.y}:format=yuv444[g];[g][3]overlay=x=${FIXED.blue.x}:y=${FIXED.blue.y}:format=yuv444,format=rgb24,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]`,
      "-map", "[v]", "-t", "2.2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", source,
    ]);
    record = (await registry.importPath(source)).record;
    await jobs.enqueue(record.mediaId);
    await jobs.idle();
    expect(await jobs.read(record.mediaId)).toMatchObject({ state: "succeeded" });
  }, 120_000);

  afterAll(async () => {
    jobs?.stop();
    await jobs?.idle();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("holds the exact frame the motion stopped on, moves over it, and plays on from it", { timeout: 240_000 }, async () => {
    const framing = framingFor({ move: "push-in", closeness: "closer", focus: { x: 0.5, y: 0.5 } }, PICTURE, PICTURE, HOLD.frames);
    const before = (await registry.list()).map((r) => r.mediaId);
    const { plan, video } = await exportOf(production(framing), "push");
    const elements = previewElements(plan);
    const browser = await puppeteer.launch({ executablePath: chromeExecutable()!, headless: true, pipe: true, args: [...OVERLAY_CHROME_ARGS], userDataDir: path.join(root, "browser") });
    const errors: Record<number, { export: number; preview: number }> = {};
    try {
      // Each side of both cuts, and the start, middle and end of the hold, with the source frame each must show.
      for (const [frame, source] of [[29, 29], [30, HELD], [31, HELD], [52, HELD], [74, HELD], [75, HELD], [76, HELD + 1]]) {
        const expected = predict(plan, frame, source);
        const element = elements.find((e) => activeAt(e, frame))!;
        const layer = element.layer!;
        expect(element.tag).toBe("video");
        // The frame a player shows at a time is the latest one that starts at or before it.
        const target = targetMediaSeconds(element, frame / FPS, FPS);
        const picture = path.join(root, `proxy-${frame}.png`);
        await ffmpeg(["-i", registry.derivedPath(record, "proxy.mp4"), "-vf", `select='lte(t,${(target + 0.0005).toFixed(6)})',scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24`, "-fps_mode", "passthrough", "-update", "1", picture]);
        const box = scaledLayerBox(layer.placement, 1);
        const transform = layer.framing ? `transform-origin:0 0;transform:${framingTransform(layer.framing, layer.placement, PICTURE, 1, frame - layer.startFrame)}` : "";
        const page = await browser.newPage();
        const shot = path.join(root, `preview-${frame}.png`);
        try {
          await page.setViewport({ ...PICTURE, deviceScaleFactor: 1 });
          await page.setContent(`<body style="margin:0"><div style="position:relative;overflow:hidden;width:1920px;height:1080px"><img style="position:absolute;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;${transform}" src="data:image/png;base64,${(await readFile(picture)).toString("base64")}"></div></body>`, { waitUntil: "load" });
          await page.$eval("img", (img) => (img as HTMLImageElement).decode());
          await writeFile(shot, await page.screenshot({ type: "png" }));
        } finally {
          await page.close();
        }
        errors[frame] = { export: worst(await measure(video, PICTURE, `trim=start_frame=${frame},`), expected), preview: worst(await measure(shot, PICTURE), expected) };
      }
    } finally {
      await browser.close();
    }
    console.info("[still parity] max centroid error in canvas px", errors);
    for (const [frame, e] of Object.entries(errors)) {
      expect(e.export, `export frame ${frame}`).toBeLessThanOrEqual(BOUND_PX);
      expect(e.preview, `preview frame ${frame}`).toBeLessThanOrEqual(BOUND_PX);
    }
    // Nothing was extracted or registered: the hold reads the source itself.
    expect((await registry.list()).map((r) => r.mediaId)).toEqual(before);
    expect(plan.inputs.map((i) => i.mediaId)).toEqual([record.mediaId]);
  });

  it("finds the frame on screen in a turned phone source with gaps and after its picture ends, and pans an image, on a tall canvas", { timeout: 120_000 }, async () => {
    // A phone's picture: stored on its side with a rotation, one frame on screen for two seconds, and sound that runs on after the picture.
    // Red moves 10 px a frame, so frame 9 (on screen until frame 70) and the last frame, 89, are far apart.
    const upright = { width: 1080, height: 1920 };
    const [turned, phone, wide] = ["turned.mp4", "phone.mp4", "wide.png"].map((f) => path.join(root, f));
    const box = (colour: string, size: number) => ["-f", "lavfi", "-i", `color=c=${colour}:s=${size}x${size}:r=${FPS}`];
    const [red, green] = [{ x: 60, y: 600 }, { x: 500, y: 1200 }];
    await ffmpeg([
      "-f", "lavfi", "-i", `color=c=gray:s=1080x1920:r=${FPS}:d=3`, ...box("0xff0000", SIZE), ...box("0x00ff00", SIZE), "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4.5",
      "-filter_complex", `[0]format=yuv444p[b];[b][1]overlay=x='${red.x}+${10 * FPS}*t':y=${red.y}:format=yuv444:shortest=1[r];[r][2]overlay=x=${green.x}:y=${green.y}:format=yuv444:shortest=1,select='lt(n,10)+gte(n,70)',transpose=cclock,format=rgb24,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]`,
      "-map", "[v]", "-map", "3:a", "-fps_mode", "vfr", "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", "-c:a", "aac", turned,
    ]);
    await ffmpeg(["-display_rotation", "-90", "-i", turned, "-c", "copy", phone]);
    // A wide image with two markers near its middle.
    const spots = { green: { x: 1500, y: 500 }, blue: { x: 1300, y: 900 } };
    await ffmpeg(["-f", "lavfi", "-i", "color=c=gray:s=3000x1400", ...box("0x00ff00", SIZE), ...box("0x0000ff", SIZE), "-filter_complex", `[0]format=rgb24[b];[b][1]overlay=x=${spots.green.x}:y=${spots.green.y}:format=gbrp[g];[g][2]overlay=x=${spots.blue.x}:y=${spots.blue.y}:format=gbrp,format=rgb24`, "-frames:v", "1", "-update", "1", wide]);
    const film = (await registry.importPath(phone)).record;
    const image = (await registry.importPath(wide)).record;
    await jobs.enqueue(film.mediaId);
    await jobs.idle();
    expect(film.facts.video).toMatchObject({ width: 1920, height: 1080 });
    expect([90, 270]).toContain(film.facts.video!.rotation);

    const doc = production(undefined);
    const format = { ...upright, fps: FPS as 30, maxDurationMs: 90_000, platform: "instagram-reel" as const };
    const pan = framingFor({ move: "pan-right", closeness: "gentle", focus: { x: 0.47, y: 0.5 } }, { width: 3000, height: 1400 }, upright, 20);
    const us = (frames: number) => Math.round((frames * 1e6) / FPS);
    const holds = [{ id: "gap", at: us(60), source: 9 }, { id: "after", at: us(125), source: 89 }];
    const { plan, video } = await exportOf(
      {
        ...doc,
        format,
        deliverables: [{ id: "deliv-tall", label: "Reel", format }],
        media: [{ mediaId: film.mediaId, role: "b-roll", label: "Phone" }, { mediaId: image.mediaId, role: "image", label: "Wide" }],
        timeline: {
          ...doc.timeline,
          tracks: [{
            id: "track-picture", kind: "video", role: "b-roll", hidden: false,
            clips: [
              ...holds.map((h, i) => ({ kind: "still" as const, id: h.id, start: i * 10, duration: 10, mediaId: film.mediaId, frameUs: h.at, provenance: PROVENANCE })),
              { kind: "still", id: "pan", start: 20, duration: 20, mediaId: image.mediaId, framing: pan, provenance: PROVENANCE },
              { kind: "video", id: "moving", start: 40, duration: 5, source: { mediaId: film.mediaId, inUs: 0, outUs: us(5) }, provenance: PROVENANCE },
            ],
          }],
        },
      },
      "tall"
    );
    const far = (a: Spot | undefined, b: Spot) => (a ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity);
    const centre = (m: Spot) => ({ x: m.x + SIZE / 2, y: m.y + SIZE / 2 });
    const redAt = (source: number) => centre({ x: red.x + 10 * source, y: red.y });
    const errors: Record<string, number> = {};
    for (const [i, hold] of holds.entries()) {
      for (const frame of [i * 10, i * 10 + 9]) {
        const seen = await measure(video, upright, `trim=start_frame=${frame},`);
        errors[`${hold.id} ${frame}`] = Math.max(far(seen.red, redAt(hold.source)), far(seen.green, centre(green)));
      }
      // The preview's own file shows the same source frame at the time it waits at.
      const element = previewElements(plan).find((e) => e.clipId === hold.id)!;
      const picture = path.join(root, `proxy-${hold.id}.png`);
      await ffmpeg(["-i", registry.derivedPath(film, "proxy.mp4"), "-vf", `select='lte(t,${targetMediaSeconds(element, 0, FPS).toFixed(6)})',scale=w=1080:h=1920:in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24`, "-fps_mode", "passthrough", "-update", "1", picture]);
      errors[`${hold.id} preview`] = far((await measure(picture, upright)).red, redAt(hold.source));
    }
    const layer = plan.video.find((l) => l.clipId === "pan")!;
    const enlarged = layer.placement.scaledHeight / 1400;
    for (const frame of [0, 10, 19]) {
      const w = windowAt(layer.framing!, frame);
      const seen = await measure(video, upright, `trim=start_frame=${20 + frame},`);
      const at = (m: Spot) => ({ x: ((m.x + SIZE / 2) * enlarged - w.x) * (upright.width / w.width), y: ((m.y + SIZE / 2) * enlarged - w.y) * (upright.height / w.height) });
      errors[`pan ${frame}`] = Math.max(far(seen.green, at(spots.green)), far(seen.blue, at(spots.blue)));
    }
    // What follows a hold on its track starts on its own frame.
    errors["moving 42"] = far((await measure(video, upright, "trim=start_frame=42,")).red, redAt(2));
    console.info("[still parity] tall canvas, max centroid error in canvas px", errors);
    for (const [name, error] of Object.entries(errors)) expect(error, name).toBeLessThanOrEqual(BOUND_PX);
  });

  it("holds without motion exactly as the moving clip is placed", { timeout: 240_000 }, async () => {
    const { plan, video } = await exportOf(production(undefined), "steady");
    for (const frame of [30, 60, 74]) expect(worst(await measure(video, PICTURE, `trim=start_frame=${frame},`), predict(plan, frame, HELD)), `frame ${frame}`).toBeLessThanOrEqual(BOUND_PX);
  });
});
