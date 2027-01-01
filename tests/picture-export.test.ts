/**
 * Transitions and effects are the same in the preview and the export (#615),
 * from real files: the film beyond a cut is measured, the export is decoded
 * from the finished MP4, and the preview's canvas is drawn by the page's own
 * engine from the proxy, played by a video element as the page plays it. The source is one file with two scenes: in the first a
 * red marker moves 20 px a frame, in the second a blue one, so where a marker is says
 * which frame of which scene is on screen.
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
import { drawingAt, treatedRanges } from "@/lib/video/picture/drawing";
import { pictureEngine } from "@/lib/video/picture/engine";
import { filmHandles } from "@/lib/video/picture/handles";
import { LAYER, MIX, VERTEX } from "@/lib/video/picture/shader";
import { starterOf } from "@/lib/video/picture/starters";
import { admitProduction } from "@/lib/video/production";
import { chromeExecutable, OVERLAY_CHROME_ARGS } from "@/lib/video/render/chrome";
import { compile } from "@/lib/video/render/compile";
import { executeRender, lastPicture } from "@/lib/video/render/execute";
import { bundledFonts } from "@/lib/video/render/fonts";
import { buildOverlay } from "@/lib/video/render/overlay";
import type { RenderPlan } from "@/lib/video/render/plan";
import { profileFor } from "@/lib/video/render/profile";
import { sourceWindow } from "@/lib/video/studio/preview-layout";
import { previewElements, elementTarget } from "@/lib/video/studio/preview-plan";
import type { EffectRecipe, PictureEdit, TransitionRecipe } from "@/types/picture";
import type { Production, VideoClip } from "@/types/production";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { footageProduction } from "./helpers/production-fixtures";

const run = promisify(execFile);
const MISSING = FFMPEG_MISSING ?? (chromeExecutable() ? null : "no Chromium is installed for Puppeteer");
const FPS = 30;
const PICTURE = { width: 1920, height: 1080 };
const STEP = 20;
const SIZE = 60;
/** The scene changes at this frame of the source. */
const CHANGE = 60;
const RED = { x: 400, y: 300 };
const BLUE = { x: -400, y: 700 };
/** Two resamplers and chroma subsampling; the next frame is 20 px away. */
const BOUND_PX = 3;
const PROVENANCE = { by: "user" as const, changeSetId: "cs-parity" };
type Spots = Partial<Record<"red" | "blue", { x: number; y: number }>>;

/** A hard wipe to the right, so both pictures keep their own colours. */
const WIPE: TransitionRecipe = { v: 1, kind: "transition", name: "Wipe", seconds: 20 / FPS, out: { channels: {} }, in: { channels: {} }, mix: { shape: "linear", angle: 0, feather: 0, channels: { mix: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } } };

let root: string;
let registry: MediaRegistry;
let jobs: MediaJobs;
let record: MediaRecord;

const ffmpeg = (args: string[]) => run(toolPath("ffmpeg")!, ["-nostdin", "-hide_banner", "-v", "error", "-y", ...args], { maxBuffer: 1 << 26, timeout: 120_000 });
const RGB = "scale=in_color_matrix=bt709:in_range=tv:out_range=pc:flags=accurate_rnd+full_chroma_int,format=rgb24";

async function pixels(input: string, select = ""): Promise<Buffer> {
  return (await run(toolPath("ffmpeg")!, ["-nostdin", "-hide_banner", "-v", "error", "-i", input, "-frames:v", "1", "-vf", `${select}${RGB}`, "-f", "rawvideo", "pipe:1"], { encoding: "buffer", maxBuffer: 1 << 26, timeout: 60_000 })).stdout;
}
function spotsOf(rgb: Buffer): Spots {
  const sums = { red: [0, 0, 0], blue: [0, 0, 0] };
  for (let i = 0, p = 0; p < PICTURE.width * PICTURE.height; p++, i += 3) {
    const s = rgb[i] > 170 && rgb[i + 2] < 90 && rgb[i + 1] < 90 ? sums.red : rgb[i + 2] > 170 && rgb[i] < 90 && rgb[i + 1] < 90 ? sums.blue : null;
    if (!s) continue;
    s[0] += (p % PICTURE.width) + 0.5;
    s[1] += Math.floor(p / PICTURE.width) + 0.5;
    s[2]++;
  }
  // A marker the wipe cuts through measures nothing.
  return Object.fromEntries(Object.entries(sums).filter(([, s]) => s[2] > SIZE * SIZE * 0.95).map(([c, s]) => [c, { x: s[0] / s[2], y: s[1] / s[2] }]));
}
const redAt = (source: number) => ({ x: RED.x + STEP * source + SIZE / 2, y: RED.y + SIZE / 2 });
const blueAt = (source: number) => ({ x: BLUE.x + STEP * (source - CHANGE) + SIZE / 2, y: BLUE.y + SIZE / 2 });
const far = (a: { x: number; y: number } | undefined, b: { x: number; y: number }) => (a ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity);
const at = (frame: number) => `trim=start_frame=${frame},`;

/** Two shots with a cut at frame 40: source frames 20 to 59, up to the change of scene, and 40 from `second`. */
function production(second: number, picture: PictureEdit[]): Production {
  const base = footageProduction();
  const format = { ...PICTURE, fps: FPS as 30, maxDurationMs: 600_000, platform: "youtube" as const };
  const us = (frames: number) => Math.round((frames * 1e6) / FPS);
  const film = (id: string, start: number, from: number): VideoClip => ({ kind: "video", id, start, duration: 40, source: { mediaId: record.mediaId, inUs: us(from), outUs: us(from + 40) }, provenance: PROVENANCE });
  return {
    ...base,
    script: null,
    storyboard: null,
    review: { comments: [] },
    format,
    deliverables: [{ id: "deliv-parity", label: "YouTube", format }],
    media: [{ mediaId: record.mediaId, role: "b-roll", label: "Source" }],
    timeline: { tracks: [{ id: "track-picture", kind: "video", role: "b-roll", hidden: false, clips: [film("first", 0, 20), film("second", 40, second)] }], captions: { presetId: null, hidden: false }, audio: base.timeline.audio, markers: [], ...(picture.length > 0 ? { picture } : {}) },
  };
}
const wipe = (): PictureEdit => ({ id: "look-wipe", kind: "transition", into: { clip: { clipId: "second" } }, recipe: WIPE, by: "user" });

/** A film of three seconds of picture and six of sound, as many recordings end, and its sound alone goes on. */
let tail: MediaRecord;

async function planOf(doc: Production): Promise<RenderPlan> {
  const admitted = admitProduction(doc, { ledger: await registry.ledger() });
  if (!admitted.ok) throw new Error(JSON.stringify(admitted.issues));
  const records = new Map((await registry.list()).map((r) => [r.mediaId, r]));
  const compiled = compile(admitted.production, records, { profile: profileFor(doc.format), catalog: DEFAULT_CATALOG, handles: await filmHandles(admitted.production, records, registry) });
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
  return compiled.plan;
}
async function exported(plan: RenderPlan, name: string): Promise<string> {
  const fonts = await bundledFonts();
  const workDir = path.join(root, `export-${name}`);
  await mkdir(workDir);
  const media = new Map([record, tail].map((r) => [r.mediaId, { record: r, originalPath: registry.originalPath(r) }]));
  return (await executeRender({ plan, profile: profileFor({ ...PICTURE, fps: FPS } as never), overlay: buildOverlay(plan, { catalog: DEFAULT_CATALOG, fonts, target: "export" }), fonts, media, workDir, workers: 1, signal: new AbortController().signal })).videoFile;
}

/** What the page's canvas shows at a frame, paused there: each element at its own time in the proxy, drawn by the page's engine. */
async function previewed(plan: RenderPlan, frame: number): Promise<Buffer> {
  const drawing = drawingAt(plan, 0, frame)!;
  const elements = previewElements(plan);
  const sources = await Promise.all(
    drawing.layers.map(async (l) => {
      if (!l) return null;
      const time = elementTarget(elements.find((e) => e.clipId === l.clipId)!, frame, frame / FPS, FPS);
      return { time, window: sourceWindow(plan.video.find((v) => v.clipId === l.clipId)!, plan.canvas, l.frame) };
    })
  );
  const film = (await readFile(registry.derivedPath(record, "proxy.mp4"))).toString("base64");
  const browser = await puppeteer.launch({ executablePath: chromeExecutable()!, headless: true, pipe: true, args: [...OVERLAY_CHROME_ARGS.filter((a) => !/gpu|webgl/i.test(a)), "--enable-unsafe-swiftshader"], userDataDir: await mkdtemp(path.join(root, "browser-")) });
  try {
    const page = await browser.newPage();
    const url = await page.evaluate(
      async ({ engine, shaders, width, height, drawing, sources, film }) => {
        const canvas = document.createElement("canvas");
        const made = new Function(`return ${engine}`)()(canvas, shaders, width, height);
        if (!made) return null;
        const file = URL.createObjectURL(await (await fetch(`data:video/mp4;base64,${film}`)).blob());
        // The page's own way: a video element, whose colours are the browser's to read.
        const pictures = await Promise.all(sources.map(async (s) => {
          if (!s) return null;
          const video = document.createElement("video");
          video.muted = true;
          video.src = file;
          await new Promise((ok, no) => ((video.onloadeddata = ok), (video.onerror = () => no(new Error(`the proxy does not play: ${video.error?.message}`)))));
          const shown = new Promise((ok) => video.requestVideoFrameCallback(ok));
          await new Promise((ok) => ((video.onseeked = ok), (video.currentTime = s.time)));
          await shown;
          return { pixels: video, width: video.videoWidth, height: video.videoHeight, window: s.window };
        }));
        made.draw(drawing, [pictures[0], pictures[1] ?? null], true);
        return canvas.toDataURL("image/png");
      },
      { engine: pictureEngine.toString(), shaders: { vertex: VERTEX, layer: LAYER, mix: MIX }, ...PICTURE, drawing, sources, film }
    );
    if (!url) throw new Error("no WebGL 2 for the preview");
    const shot = path.join(root, `preview-${frame}-${Math.random().toString(36).slice(2)}.png`);
    await writeFile(shot, Buffer.from(url.split(",")[1], "base64"));
    return await pixels(shot);
  } finally {
    await browser.close();
  }
}
/** The mean difference of two pictures, in levels of 255. */
function apart(a: Buffer, b: Buffer): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

describe.skipIf(MISSING)(`a treated picture is the same in the preview and the export${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "cb-picture-export-")));
    registry = new MediaRegistry({ dataDir: path.join(root, "data") });
    jobs = new MediaJobs(registry, { log: () => undefined });
    const source = path.join(root, "two-scenes.mp4");
    const box = (colour: string) => ["-f", "lavfi", "-i", `color=c=${colour}:s=${SIZE}x${SIZE}:r=${FPS}`];
    const seconds = CHANGE / FPS;
    await ffmpeg([
      "-f", "lavfi", "-i", `color=c=0x707070:s=1920x1080:r=${FPS}:d=${seconds}`, "-f", "lavfi", "-i", `color=c=0xb0b0b0:s=1920x1080:r=${FPS}:d=4`, ...box("0xff0000"), ...box("0x0000ff"),
      "-filter_complex",
      `[0]format=yuv444p,drawgrid=w=240:h=180:t=40:c=0x404040[a];[a][2]overlay=x='${RED.x}+${STEP * FPS}*t':y=${RED.y}:format=yuv444:shortest=1[a1];[1]format=yuv444p,drawgrid=w=320:h=270:t=70:c=0x606060[b];[b][3]overlay=x='${BLUE.x}+${STEP * FPS}*t':y=${BLUE.y}:format=yuv444:shortest=1[b1];[a1][b1]concat=n=2:v=1,format=rgb24,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]`,
      "-map", "[v]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", source,
    ]);
    record = (await registry.importPath(source)).record;
    const longer = path.join(root, "sound-goes-on.mp4");
    await ffmpeg([
      "-f", "lavfi", "-i", `color=c=0x707070:s=1920x1080:r=${FPS}:d=3`, ...box("0xff0000"), "-f", "lavfi", "-i", "sine=f=440:d=6",
      "-filter_complex", `[0]format=yuv444p,drawgrid=w=240:h=180:t=40:c=0x404040[a];[a][1]overlay=x='${RED.x}+${STEP * FPS}/3*t':y=${RED.y}:format=yuv444:shortest=1,format=rgb24,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]`,
      "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", "-c:a", "aac", longer,
    ]);
    tail = (await registry.importPath(longer)).record;
    await jobs.enqueue(record.mediaId);
    await jobs.enqueue(tail.mediaId);
    await jobs.idle();
    expect(await jobs.read(record.mediaId)).toMatchObject({ state: "succeeded" });
  }, 120_000);

  afterAll(async () => {
    jobs?.stop();
    await jobs?.idle();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("shows each film's own frames over the cut, never the scene beyond it, and leaves every other frame and the length alone", { timeout: 240_000 }, async () => {
    // The first shot ends where its scene does; the second has 30 frames of its scene before it.
    const [plan, plain] = [await planOf(production(90, [wipe()])), await planOf(production(90, []))];
    const [t] = plan.picture!.transitions;
    // The film's change of scene was found, so the transition leans to the side that has more film.
    expect([t.startFrame, t.durationFrames]).toEqual([21, 20]);
    expect(plan.durationFrames).toBe(plain.durationFrames);
    const [video, before] = [await exported(plan, "wipe"), await exported(plain, "plain")];
    const seen = new Set<string>();
    for (const frame of [24, 31, 35, 38]) {
      // The first shot has no film for the one frame after the cut, so it runs a frame slower by its end.
      const [first] = drawingAt(plan, 0, frame)!.layers;
      expect(frame - first!.frame, `frame ${frame}`).toBeLessThanOrEqual(1);
      const [out, shown] = [spotsOf(await pixels(video, at(frame))), spotsOf(await previewed(plan, frame))];
      for (const [name, spots] of [["export", out], ["preview", shown]] as const) {
        for (const [colour, where] of [["red", redAt(20 + first!.frame)], ["blue", blueAt(90 + frame - 40)]] as const) {
          if (!spots[colour]) continue;
          expect(far(spots[colour], where), `${name} ${frame} ${colour}`).toBeLessThanOrEqual(BOUND_PX);
          seen.add(`${name} ${colour}`);
        }
      }
      expect(Object.keys(out).sort(), `frame ${frame}`).toEqual(Object.keys(shown).sort());
    }
    expect([...seen].sort()).toEqual(["export blue", "export red", "preview blue", "preview red"]);
    for (const frame of [0, 20, 41, 79]) expect(apart(await pixels(video, at(frame)), await pixels(before, at(frame))), `frame ${frame}`).toBeLessThan(1);
  });

  it("lets the film run slower where neither shot has more of it, in both the same", { timeout: 240_000 }, async () => {
    const plan = await planOf(production(CHANGE, [wipe()]));
    const video = await exported(plan, "slow");
    const [t] = plan.picture!.transitions;
    expect([t.startFrame, t.durationFrames]).toEqual([30, 20]);
    let last = 0;
    for (const frame of [32, 36, 40, 44]) {
      const [out, shown] = [spotsOf(await pixels(video, at(frame))), spotsOf(await previewed(plan, frame))];
      if (out.red && shown.red) expect(far(out.red, shown.red), `frame ${frame}`).toBeLessThanOrEqual(BOUND_PX + STEP / 2);
      if (!out.red) continue;
      // It goes on moving, and never past the end of its scene.
      expect(out.red.x).toBeGreaterThan(last);
      expect(out.red.x).toBeLessThanOrEqual(redAt(CHANGE - 1).x + BOUND_PX);
      last = out.red.x;
    }
    expect(last).toBeGreaterThan(0);
  });

  it("shows every frame of a shot in its order where a treated shot comes in by a hard change of picture", { timeout: 240_000 }, async () => {
    // A hard change with an effect over the whole video: the incoming shot is read on one side of the transition, then on the other.
    const hard: TransitionRecipe = { ...WIPE, name: "Hard", mix: { shape: "cut", channels: { mix: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } } };
    const over: EffectRecipe = { v: 1, kind: "effect", name: "Barely", comes: 0, leaves: 0, layer: { channels: { exposure: 0.02 } } };
    const plan = await planOf(production(90, [{ ...wipe(), recipe: hard } as PictureEdit, { id: "look-all", kind: "effect", over: { video: true }, recipe: over, by: "user" }]));
    expect(treatedRanges(plan)).toEqual([{ trackIndex: 0, startFrame: 0, durationFrames: 80 }]);
    const video = await exported(plan, "both");
    for (const frame of [0, 29, 31, 38, 39]) expect(far(spotsOf(await pixels(video, at(frame))).red, redAt(20 + frame)), `frame ${frame}`).toBeLessThanOrEqual(BOUND_PX);
    for (const frame of [40, 41, 47, 49, 50, 51, 52, 55, 60, 79]) expect(far(spotsOf(await pixels(video, at(frame))).blue, blueAt(90 + frame - 40)), `frame ${frame}`).toBeLessThanOrEqual(BOUND_PX);
  });

  it("lays an effect on its shot alone, with the same look in both", { timeout: 240_000 }, async () => {
    const recipe = starterOf("starter-warm-memory")!.recipe as EffectRecipe;
    const effect: PictureEdit = { id: "look-warm", kind: "effect", over: { clip: { clipId: "second" } }, recipe, by: "user" };
    const plan = await planOf(production(90, [effect]));
    expect(treatedRanges(plan)).toEqual([{ trackIndex: 0, startFrame: 40, durationFrames: 40 }]);
    const [video, before] = [await exported(plan, "effect"), await exported(await planOf(production(90, [])), "as filmed")];
    expect(apart(await pixels(video, at(39)), await pixels(before, at(39)))).toBeLessThan(1);
    const [treated, filmed] = [await pixels(video, at(60)), await pixels(before, at(60))];
    const asShown = apart(treated, await previewed(plan, 60));
    console.info("[picture export] effect: levels from the preview", asShown, "from the film", apart(treated, filmed));
    expect(asShown).toBeLessThan(3);
    expect(apart(treated, filmed)).toBeGreaterThan(asShown * 2);
  });

  /** Two shots of the film whose sound goes on: the first begins a second in and its picture ends half way, the second has one picture left. */
  const soundGoesOn = (picture: PictureEdit[]): Production => {
    const doc = production(90, picture);
    const shot = (id: string, start: number, duration: number, inUs: number): VideoClip => ({ kind: "video", id, start, duration, source: { mediaId: tail.mediaId, inUs, outUs: inUs + Math.round((duration * 1e6) / FPS) }, provenance: PROVENANCE });
    doc.media = [{ mediaId: tail.mediaId, role: "b-roll", label: "Source" }];
    (doc.timeline.tracks[0] as { clips: unknown }).clips = [shot("first", 0, 120, 1_000_000), shot("second", 120, 40, 2_980_000)];
    return doc;
  };
  const frames = async (file: string) => Number((await run(toolPath("ffprobe")!, ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file])).stdout.trim());

  it("holds the last picture of a film whose sound goes on, in a transition and after it, for the whole length (#627)", { timeout: 240_000 }, async () => {
    const plan = await planOf(soundGoesOn([wipe()]));
    const [range] = treatedRanges(plan);
    // The transition lies wholly after the first shot's last picture, and what follows it after the second's.
    expect(range.startFrame).toBeGreaterThan(60);
    expect([range.startFrame + range.durationFrames > 120, range.startFrame + range.durationFrames < 160]).toEqual([true, true]);
    const [video, plain] = [await exported(plan, "tail"), await exported(await planOf(soundGoesOn([])), "tail as filmed")];
    expect([await frames(video), await frames(plain)]).toEqual([160, 160]);
    for (const frame of [30, 90, 105, 135, 159]) expect(apart(await pixels(video, at(frame)), await pixels(plain, at(frame))), `frame ${frame}`).toBeLessThan(1);
    // Under the transition too the picture is there, and not black.
    expect(spotsOf(await pixels(video, at(range.startFrame + 1))).red).toBeDefined();
  });

  it.each([
    // As a screen recording ends: nothing moves any more, so there is no later picture, but the file counts its time as picture.
    ["a recording that itself holds it for long, whatever length the file tells", "recording.mp4", ["-an", "-c", "copy", "-bsf:v", "setts=duration=if(eq(N\\,89)\\,7/TB\\,DURATION)"]],
    // A file without an index, whose one keyframe is at its beginning.
    ["a transport stream, which cannot be searched by time", "stream.ts", ["-f", "lavfi", "-i", "sine=d=10", "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac"]],
  ])("holds the last picture of %s (#627)", { timeout: 240_000 }, async (_, name, options) => {
    const file = path.join(root, name);
    await ffmpeg(["-i", registry.originalPath(tail), ...options, file]);
    const held = (await registry.importPath(file)).record;
    await jobs.enqueue(held.mediaId);
    await jobs.idle();
    const doc = soundGoesOn([]);
    doc.media = [{ mediaId: held.mediaId, role: "b-roll", label: "Recording" }];
    const clips = doc.timeline.tracks[0].clips as VideoClip[];
    for (const c of clips) c.source = { mediaId: held.mediaId, inUs: 5_000_000, outUs: 5_000_000 + Math.round((c.duration * 1e6) / FPS) };
    const others = tail;
    tail = held;
    const video = await planOf(doc).then((plan) => exported(plan, name.split(".")[0])).finally(() => (tail = others));
    expect(await frames(video)).toBe(160);
    // What was on screen at five seconds: the last picture, from just before three, give or take two of its 90.
    expect(far(spotsOf(await pixels(video, at(10))).red, { x: RED.x + (STEP * 88) / 3 + SIZE / 2, y: RED.y + SIZE / 2 })).toBeLessThanOrEqual((2 * STEP) / 3);
  });

  it.each([
    ["as filmed", []],
    ["with an effect", [{ id: "look-warm", kind: "effect", over: { clip: { clipId: "second" } }, recipe: starterOf("starter-warm-memory")!.recipe as EffectRecipe, by: "user" }]],
  ] as Array<[string, PictureEdit[]]>)("holds the last picture for a clip that begins after it, %s (#627)", { timeout: 240_000 }, async (name, picture) => {
    const doc = soundGoesOn(picture);
    const second = (doc.timeline.tracks[0].clips as VideoClip[])[1];
    second.source = { ...second.source, inUs: 4_000_000, outUs: 4_000_000 + Math.round((40 * 1e6) / FPS) };
    const video = await exported(await planOf(doc), `after the picture ${name}`);
    expect(await frames(video)).toBe(160);
    for (const frame of [121, 159]) expect(far(spotsOf(await pixels(video, at(frame))).red, { x: RED.x + (STEP * 89) / 3 + SIZE / 2, y: RED.y + SIZE / 2 }), `frame ${frame}`).toBeLessThanOrEqual(BOUND_PX);
  });
});

it("reads when a film's last picture begins from its pictures, and the keyframe it is read from (#627)", () => {
  const said = (times: [string, string][], start = "0.000000") => lastPicture(JSON.stringify({ packets: times.map(([pts_time, flags]) => ({ pts_time, flags })), format: { start_time: start } }));
  // In the order they are stored, which is not the order they are shown in.
  expect(said([["2.000000", "K__"], ["2.933333", "___"], ["2.900000", "___"]])).toEqual({ us: 2_933_333, keyUs: 2_000_000 });
  expect(said([["11.000000", "___"]], "10.000000")).toEqual({ us: 1_000_000, keyUs: null });
  for (const none of ["{}", JSON.stringify({ packets: [] }), JSON.stringify({ packets: [{}] })]) expect(lastPicture(none)).toEqual({ us: 0, keyUs: null });
});
