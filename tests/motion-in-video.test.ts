/**
 * Motion graphics in a video (#528): where one is placed, that the store
 * accepts what the Studio sends, that the video keeps its own copy, how one
 * counts in the usage report, and that preview and export draw the same
 * pixels, pictures included.
 */
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer from "puppeteer";
import sharp, { type Sharp } from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { MOTION_CAPABILITY } from "@/lib/video/motion/capability";
import { graphicDocument } from "@/lib/video/motion/document";
import { NO_PLACEMENT } from "@/lib/video/motion/design";
import type { MotionContent } from "@/lib/video/motion/library-types";
import { STARTERS } from "@/lib/video/motion/starters";
import { REFERENCE, type MotionGraphic } from "@/lib/video/motion/types";
import { applyChangeSet } from "@/lib/video/production/changes";
import { newEditProduction } from "@/lib/video/production/new-production";
import { chromeExecutable } from "@/lib/video/render/chrome";
import { compile } from "@/lib/video/render/compile";
import type { OverlayPicture } from "@/lib/video/render/execute-types";
import { buildOverlay, EXPORT_OVERLAY_CSP, overlayFonts, previewOverlayAt } from "@/lib/video/render/overlay";
import { OverlayBrowser, servedFiles } from "@/lib/video/render/overlay-browser";
import { bundledFonts } from "@/lib/video/render/fonts";
import { profileFor } from "@/lib/video/render/profile";
import { fullestFrame, lengthRange, motionOf, placeGraphic, refreshed, setGraphicOps } from "@/lib/video/studio/motion-library";
import { MediaRegistry, type MediaRecord } from "@/lib/video/media/registry";
import { runTool } from "@/lib/video/media/tools";
import { loadPictures } from "@/lib/video/render/pictures";
import type { ProductionOp } from "@/lib/video/studio/types";
import { usageReport } from "@/lib/video/usage/report";
import type { GraphicsClip, Production } from "@/types/production";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";

const contentOf = (id: string): MotionContent => ({ design: structuredClone(STARTERS.find((s) => s.id === `starter-${id}`)!.design), values: {}, style: {}, speed: 1 });
const PHOTO = "a".repeat(64);
const AT = "2026-12-24T00:00:00.000Z";
const video = (format: "youtube" | "instagram-reel" = "youtube"): Production => newEditProduction({ id: "prod-motion", name: "Motion", at: AT, format });

const apply = (production: Production, ops: ProductionOp[]): Production => {
  const result = applyChangeSet(production, { id: "cs-motion", baseRevision: production.revision, at: AT, by: "user", summary: "Test", ops });
  if (result.status !== "applied") throw new Error(`not applied: ${JSON.stringify(result).slice(0, 400)}`);
  return result.production;
};
const place = (production: Production, content: MotionContent, frame: number, clipId: string) => {
  const plan = placeGraphic(production, { id: "starter-x", name: "A graphic" }, content, frame, clipId, []);
  if (!plan.ok) throw new Error(plan.reason);
  return apply(production, plan.ops);
};
const clipOf = (production: Production, id: string) => {
  for (const track of production.timeline.tracks) for (const clip of track.clips) if (clip.id === id) return { track, clip: clip as GraphicsClip };
  throw new Error(`no clip ${id}`);
};
const facts = (kind: "image" | "video") => ({ width: 1920, height: 1080, codedWidth: 1920, codedHeight: 1080, rotation: 0, frameRate: 30, codec: "h264", variableFrameRate: false, pixelFormat: "yuv420p", bitDepth: 8, color: {}, dynamicRange: "sdr", ...(kind === "image" ? { frameRate: null } : {}) });
const record = (mediaId: string, kind: "image" | "video"): MediaRecord =>
  ({ version: 2, mediaId, kind, originalName: kind === "image" ? "photo.jpg" : "film.mp4", extension: kind === "image" ? ".jpg" : ".mp4", sizeBytes: 1, importedAt: AT, facts: { kind, container: "x", durationUs: kind === "video" ? 60_000_000 : null, video: facts(kind), audio: null }, provenance: { origin: { kind: "local-file" }, rights: { status: "usable", basis: "own", licence: null, attribution: null, decidedBy: "person" } } }) as unknown as MediaRecord;
const compiled = (production: Production, records: MediaRecord[] = []) => {
  const result = compile(production, new Map(records.map((r) => [r.mediaId, r])), { profile: profileFor(production.format), catalog: DEFAULT_CATALOG });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.plan;
};

describe("placing one in a video", () => {
  it("puts it exactly where the person chose, on a track of its own when the titles are taken", () => {
    let production = place(video(), contentOf("quote"), 30, "clip-one");
    production = place(production, contentOf("lower-third"), 60, "clip-two");
    production = place(production, contentOf("lower-third"), 600, "clip-three");
    const [one, two, three] = ["clip-one", "clip-two", "clip-three"].map((id) => clipOf(production, id));
    expect([one.clip.start, two.clip.start, three.clip.start]).toEqual([30, 60, 600]);
    expect(two.track.id).not.toBe(one.track.id);
    expect(three.track.id).toBe(one.track.id);
    const ids = production.timeline.tracks.map((t) => t.id);
    expect(ids.indexOf(two.track.id)).toBeGreaterThan(ids.indexOf(one.track.id));
    expect(ids.indexOf(two.track.id)).toBeLessThan(ids.indexOf("t-captions"));
  });

  it("gives the video a copy of its own, to be said again with other words, and takes the library's newer design only when asked", () => {
    const content = contentOf("lower-third");
    let production = place(video("instagram-reel"), content, 0, "clip-one");
    content.design.layers.pop();
    const held = motionOf(clipOf(production, "clip-one").clip)!;
    expect(held.design.layers.length).toBe(content.design.layers.length + 1);
    production = apply(production, setGraphicOps(production, "clip-one", { ...held, values: { name: "Ada Finch" }, place: { x: 10, y: -20, scale: 0.8 } }, []));
    const set = motionOf(clipOf(production, "clip-one").clip)!;
    expect(set).toMatchObject({ values: { name: "Ada Finch" }, place: { x: 10, y: -20, scale: 0.8 }, from: { id: "starter-x" } });
    expect(refreshed(set, content)).toMatchObject({ values: { name: "Ada Finch" }, place: { x: 10 }, design: { layers: content.design.layers } });
    expect(compiled(production).graphics[0].capability.params).toMatchObject({ values: { name: "Ada Finch" } });
  });

  it("lists its pictures in the video, and knows how long it may be and where it is at its fullest", () => {
    const content = { ...contentOf("character-intro"), values: { photo: { mediaId: PHOTO, frameUs: 2_000_000 } } };
    let production = place(video(), content, 90, "clip-one");
    expect(production.media).toEqual([expect.objectContaining({ mediaId: PHOTO, role: "b-roll" })]);
    production = place(production, contentOf("quote"), 600, "clip-two");
    const { clip } = clipOf(production, "clip-one");
    expect(lengthRange(production, clip).max).toBe(510);
    const frame = fullestFrame(production, "clip-one")!;
    expect(frame).toBeGreaterThan(90);
    expect(frame).toBeLessThan(90 + clip.duration);
    expect(fullestFrame(production, "nobody")).toBeNull();
  });

  it("cannot be drawn when its parameters were tampered with", () => {
    const production = place(video(), contentOf("quote"), 0, "clip-one");
    const held = motionOf(clipOf(production, "clip-one").clip)!;
    const bad = { ...held, style: { palette: { accent: "url(https://example.com)" } } } as unknown as MotionGraphic;
    const tampered = applyChangeSet(production, { id: "cs-bad", baseRevision: production.revision, at: AT, by: "user", summary: "x", ops: setGraphicOps(production, "clip-one", bad, []) });
    if (tampered.status === "applied") expect(compile(tampered.production, new Map(), { profile: profileFor(production.format), catalog: DEFAULT_CATALOG }).ok).toBe(false);
  });
});

describe("in the usage report", () => {
  const use = (values: MotionContent["values"], records: MediaRecord[], origin: "source" | "own" = "source") => {
    const production = place(video(), { ...contentOf("character-intro"), values }, 0, "clip-one");
    const plan = compiled(production, records);
    return { plan, report: usageReport(plan, new Map(records.map((r) => [r.mediaId, { origin, label: "x" }]))) };
  };
  it("counts one of our own drawing as original, and one that shows a frame of the film as the film", () => {
    expect(use({}, []).report.picture.graphics.frames).toBeGreaterThan(0);
    expect(use({}, []).report.sourcePicture.frames).toBe(0);
    const own = use({ photo: { mediaId: PHOTO } }, [record(PHOTO, "image")], "own").report;
    expect(own.sourcePicture.frames).toBe(0);
    const { plan, report } = use({ photo: { mediaId: PHOTO, frameUs: 2_000_000 } }, [record(PHOTO, "video")]);
    expect(plan.graphics[0].pictures).toEqual([{ mediaId: PHOTO, frameUs: 2_000_000 }]);
    expect(plan.inputs.map((i) => i.mediaId)).toContain(PHOTO);
    expect(report.picture.stills.frames).toBeGreaterThan(0);
    expect(report.picture.graphics.frames).toBe(0);
    expect(report.sourcePicture.frames).toBeGreaterThan(0);
  });
  it("cannot be exported while it names a media the library does not have", () => {
    const production = place(video(), { ...contentOf("character-intro"), values: { photo: { mediaId: PHOTO } } }, 0, "clip-one");
    expect(compile(production, new Map(), { profile: profileFor(production.format), catalog: DEFAULT_CATALOG }).ok).toBe(false);
  });
});

it("leaves the document of a video without motion graphics as it was", async () => {
  const fonts = await bundledFonts();
  const plan = { canvas: { width: 1080, height: 1920, fps: 30 }, durationFrames: 60, graphics: [{ clipId: "c", trackId: "t", trackIndex: 0, capability: { id: "graphics.title-card", version: "1.0.0", params: { title: "Hello", align: "center", scrim: true } }, startFrame: 0, durationFrames: 60 }] };
  const document = buildOverlay(plan as never, { catalog: DEFAULT_CATALOG, fonts, target: "export" });
  expect(document.pictures).toBeUndefined();
  expect(document.html).not.toMatch(/<img|Oswald|Playfair/);
  const policy = servedFiles(document, fonts).values().next().value!.headers.find((h) => h.name === "content-security-policy")!.value;
  expect(policy).toBe(EXPORT_OVERLAY_CSP);
});

it("holds only so much of its pictures in a preview, and draws a stand-in past that", async () => {
  const bytes = Buffer.alloc(30 * 1024 * 1024, 7);
  const picture: OverlayPicture = { mediaId: PHOTO, type: "image/png", bytes, sha256: "0".repeat(64) };
  const graphic = { ...contentOf("character-intro"), values: { photo: { mediaId: PHOTO } }, place: NO_PLACEMENT };
  const canvas = { ...REFERENCE.wide, fps: 30 };
  const plan = { canvas, durationFrames: 60, graphics: ["a", "b"].map((clipId, trackIndex) => ({ clipId, trackId: clipId, trackIndex, capability: { ...MOTION_CAPABILITY, params: graphic }, startFrame: 0, durationFrames: 60 })) };
  const fonts = await overlayFonts(plan as never, DEFAULT_CATALOG);
  const embedded = (count: number) => buildOverlay({ ...plan, graphics: plan.graphics.slice(0, count) } as never, { catalog: DEFAULT_CATALOG, fonts, target: "preview", pictures: [picture] }).html.split("data:image/png").length - 1;
  expect(embedded(1)).toBe(1);
  expect(embedded(2)).toBe(1);
});

describe.skipIf(FFMPEG_MISSING)(`the pictures of a graphic${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  let root: string;
  let registry: MediaRegistry;
  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "cb-motion-pictures-")));
    registry = new MediaRegistry({ dataDir: path.join(root, "data") });
  });
  afterAll(() => rm(root, { recursive: true, force: true }));
  const load = async (record: MediaRecord, frameUs?: number) =>
    (await loadPictures(registry, new Map([[record.mediaId, record]]), [{ mediaId: record.mediaId, ...(frameUs === undefined ? {} : { frameUs }) }], "export"))[0];
  /** The mean colour of the middle of a picture. */
  const colour = async (bytes: Uint8Array) => {
    const { width, height } = await sharp(bytes).metadata();
    const { channels } = await sharp(await sharp(bytes).extract({ left: Math.floor(width! / 4), top: Math.floor(height! / 4), width: Math.floor(width! / 2), height: Math.floor(height! / 2) }).toBuffer()).stats();
    return channels.slice(0, 3).map((c) => Math.round(c.mean));
  };
  const near = (got: number[], want: number[]) => got.forEach((value, i) => expect(Math.abs(value - want[i]), `${got} against ${want}`).toBeLessThan(12));

  it("are the frame on screen at the moment that was chosen, in its own colours, on each side of a cut and after the end", { timeout: 60_000 }, async () => {
    const file = path.join(root, "two-shots.mp4");
    const shot = (c: string) => ["-f", "lavfi", "-i", `color=c=${c}:s=640x360:r=30:d=1`];
    await runTool("ffmpeg", ["-nostdin", "-v", "error", "-y", ...shot("0xcc3322"), ...shot("0x2244cc"), "-filter_complex", "[0][1]concat=n=2,format=rgb24,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]", "-map", "[v]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-g", "60", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", file], { timeoutMs: 60_000 });
    const film = (await registry.importPath(file)).record;
    // The last frame before the cut, by its own start.
    const last = await load(film, 966_667);
    expect(await sharp(last.bytes).metadata()).toMatchObject({ width: 640, height: 360 });
    near(await colour(last.bytes), [0xcc, 0x33, 0x22]);
    near(await colour((await load(film, 1_000_000)).bytes), [0x22, 0x44, 0xcc]);
    near(await colour((await load(film, 2_500_000)).bytes), [0x22, 0x44, 0xcc]);
  });

  it("keep what is see-through in a photograph, and are made no larger than a canvas needs", { timeout: 60_000 }, async () => {
    const add = async (name: string, image: Sharp) => {
      await image.toFile(path.join(root, name));
      return (await registry.importPath(path.join(root, name))).record;
    };
    const logo = await load(await add("logo.png", sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 0.5 } } })));
    expect(logo.type).toBe("image/png");
    expect((await sharp(logo.bytes).stats()).isOpaque).toBe(false);
    const large = await load(await add("large.jpg", sharp({ create: { width: 3600, height: 2400, channels: 3, background: "#336699" } })));
    expect(large.type).toBe("image/jpeg");
    expect(await sharp(large.bytes).metadata()).toMatchObject({ width: 2400, height: 1600 });
  });
});

const CHROME = chromeExecutable();
describe.skipIf(!CHROME)("preview and export", () => {
  let root: string;
  beforeAll(async () => void (root = await realpath(await mkdtemp(path.join(tmpdir(), "cb-motion-parity-")))));
  afterAll(() => rm(root, { recursive: true, force: true }));

  // Pixels compared as they look over a mid grey.
  const pixels = async (png: Buffer | Uint8Array) => (await sharp(png).flatten({ background: "#808080" }).raw().toBuffer({ resolveWithObject: true })).data;

  it("draws for the designer what shows only with a chosen picture, with a stand-in and never the picture", async () => {
    const content = contentOf("character-intro");
    const design = structuredClone(content.design);
    const hide = (layers: typeof design.layers): void => layers.forEach((l) => (l.type === "image" ? (l.if = "photo") : "children" in l ? hide(l.children as typeof design.layers) : undefined));
    hide(design.layers);
    const chosen: MotionGraphic = { ...content, design, values: { photo: { mediaId: PHOTO } }, place: NO_PLACEMENT };
    const look = (graphic: MotionGraphic) => graphicDocument(graphic, { layout: "wide", target: "export", standIns: true });
    const [shown, without] = [await look(chosen), await look({ ...chosen, values: {} })];
    expect(shown.overlay.html.length).toBeGreaterThan(without.overlay.html.length);
    expect(shown.overlay.html).not.toContain(PHOTO);
    expect(shown.overlay.pictures).toBeUndefined();
    await expect(graphicDocument(chosen, { layout: "wide", target: "export" })).rejects.toThrow("not prepared");
  });
  it("lets the export load the pictures its graphic names and no other", { timeout: 60_000 }, async () => {
    const bytes = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#3377aa" } }).jpeg().toBuffer();
    const picture: OverlayPicture = { mediaId: PHOTO, type: "image/jpeg", bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
    const graphic: MotionGraphic = { ...contentOf("character-intro"), values: { photo: { mediaId: PHOTO } }, place: NO_PLACEMENT };
    const { overlay, fonts } = await graphicDocument(graphic, { layout: "wide", target: "export", pictures: [picture] });
    const open = (html: string, index: number) =>
      OverlayBrowser.launch(index, { signal: AbortSignal.timeout(50_000), executablePath: CHROME!, profileDir: path.join(root, `policy-${index}`), canvas: REFERENCE.wide, fps: 30, frameDeadlineMs: 15_000, loadDeadlineMs: 30_000, served: servedFiles({ ...overlay, html, sha256: createHash("sha256").update(html).digest("hex") }, fonts) });
    const own = await open(overlay.html, 0);
    await own.close();
    const elsewhere = ["http://127.0.0.1:9/other.jpg", `/pictures/${"0".repeat(64)}.jpg`, "data:image/gif;base64,R0lGODlhAQABAAAAACw="];
    for (const [i, src] of elsewhere.entries()) {
      const html = overlay.html.replace(/(<body[^>]*>)/, `$1<img src="${src}">`);
      expect(html).not.toBe(overlay.html);
      await expect(open(html, i + 1).then(async (b) => void (await b.close())), src).rejects.toThrow();
    }
  });

  // One at a time: a small machine draws one graphic in two browsers in good time, and not three.
  it.each([
    { id: "character-intro", layout: "wide", photo: true },
    { id: "breathing", layout: "tall", photo: false },
    { id: "statistic", layout: "wide", photo: false },
    { id: "quote", layout: "wide", photo: false, place: { x: 20, y: 0, scale: 0.5 } },
  ] as { id: string; layout: "wide" | "tall"; photo: boolean; place?: MotionGraphic["place"] }[])("draw the same picture, words and motion of $id at moments of the entrance, the hold and the exit", { timeout: 90_000 }, async (c) => {
    const bytes = await sharp({ create: { width: 900, height: 1100, channels: 3, background: "#3377aa" } }).composite([{ input: { create: { width: 300, height: 300, channels: 3, background: "#ffcc66" } }, left: 300, top: 400 }]).jpeg({ quality: 95 }).toBuffer();
    const pictures: OverlayPicture[] = c.photo ? [{ mediaId: PHOTO, type: "image/jpeg", bytes, sha256: createHash("sha256").update(bytes).digest("hex") }] : [];
    const canvas = REFERENCE[c.layout];
    const graphic: MotionGraphic = { ...contentOf(c.id), values: c.photo ? { photo: { mediaId: PHOTO }, name: "Tomas Wren" } : {}, place: c.place ?? NO_PLACEMENT };
    const [exported, preview] = await Promise.all((["export", "preview"] as const).map((target) => graphicDocument(graphic, { layout: c.layout, target, pictures })));
    const page = await puppeteer.launch({ executablePath: CHROME!, headless: true, userDataDir: path.join(root, `preview-${c.id}`) });
    try {
      const browser = await OverlayBrowser.launch(0, { signal: AbortSignal.timeout(80_000), executablePath: CHROME!, profileDir: path.join(root, c.id), canvas, fps: 30, frameDeadlineMs: 15_000, loadDeadlineMs: 30_000, served: servedFiles(exported.overlay, exported.fonts) });
      try {
        const tab = await page.newPage();
        await tab.setViewport({ ...canvas, deviceScaleFactor: 1 });
        const shots = new Map<number, Buffer>();
        for (const share of [0.1, 0.22, 0.5, 0.95]) {
          const frame = Math.round(exported.frames * share);
          const srcdoc = previewOverlayAt(preview.overlay, frame, 30).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
          await tab.setContent(`<body style="margin:0"><iframe sandbox="" style="display:block;border:0;width:${canvas.width}px;height:${canvas.height}px" srcdoc="${srcdoc}"></iframe>`, { waitUntil: "load" });
          await tab.frames().find((f) => f !== tab.mainFrame())!.evaluate(async () => void (await Promise.all([document.fonts.ready, ...Array.from(document.images, (i) => i.decode())])));
          const a = await pixels(await tab.screenshot({ omitBackground: true }));
          const b = await pixels(await browser.capture(frame));
          expect(a.length).toBe(b.length);
          let [sum, far] = [0, 0];
          for (let i = 0; i < a.length; i++) {
            const d = Math.abs(a[i] - b[i]);
            sum += d;
            if (d > 64) far++;
          }
          expect(sum / a.length, `at ${share}: mean difference`).toBeLessThan(1);
          expect(far / a.length, `at ${share}: pixels far apart`).toBeLessThan(0.002);
          shots.set(share, b);
        }
        // Moved and made smaller, the ground goes with the words: it is where the graphic is, and nowhere else.
        const held = shots.get(0.5)!;
        const open = (across: number, down: number) => {
          const at = (Math.floor(canvas.height * down) * canvas.width + Math.floor(canvas.width * across)) * 3;
          return held.subarray(at, at + 3).every((v) => v === 0x80);
        };
        if (c.place) expect([open(0.05, 0.5), open(0.6, 0.1), open(0.97, 0.5), open(0.47, 0.27), open(0.93, 0.73)]).toEqual([true, true, true, false, false]);
        // Not vacuous: the moments are not all the same picture.
        expect(shots.get(0.1)!.equals(shots.get(0.5)!)).toBe(false);
      } finally {
        await browser.close();
      }
    } finally {
      await page.close();
    }
  });
});
