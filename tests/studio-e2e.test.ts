/**
 * The Video Studio end to end, in the production build (#150): a person opens
 * it with no pairing (#493), creates a production, imports synthetic footage, sound and a
 * still, places them, adds and edits a title and captions, splits, undoes,
 * redoes and reorders from the keyboard, plays the preview, restarts the
 * server and continues where they left off, exports, and downloads an MP4
 * that ffprobe reads as an Instagram Reel. The page is driven only through
 * what a person can reach (accessible names, the keyboard); what the store
 * holds is checked through the API, so a page that merely looks right
 * cannot pass.
 *
 * The preview of a paused frame is compared with the same frame of the
 * export, with a control frame that must differ, and the originals must be
 * byte-for-byte unchanged. The server runs with no Claude CLI on its PATH.
 *
 * A graphic further on is loaded ahead of time and never seen before its first frame (#499).
 * A sound imported and placed from elsewhere while the production is open is
 * heard once the page shows the production using it, with no reload (#392).
 *
 * Skipped without FFmpeg, Chromium or an up-to-date production build (run
 * `npm run build` first); CI has all three (#142).
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import puppeteer, { type Browser, type ElementHandle, type HTTPRequest, type Page } from "puppeteer";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { toolPath } from "@/lib/video/media/tools";
import { newEditProduction } from "@/lib/video/production/new-production";
import { insertGraphic } from "@/lib/video/studio/clip-placement";
import { placeMedia } from "@/lib/video/studio/media-placement";
import type { MediaView } from "@/lib/video/studio/types";
import type { Production } from "@/types/production";
import { FFMPEG_MISSING, makeMedia } from "./helpers/media-fixtures";
import { handBuiltProduction, TYPED_CAPTION } from "./helpers/production-fixtures";
import { chromiumPath } from "./helpers/native-pdf";
import { builtAppMissing, startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const run = promisify(execFile);
const CHROMIUM = chromiumPath();
const MISSING = FFMPEG_MISSING ?? (CHROMIUM ? null : "Chromium is not installed") ?? builtAppMissing();

const sha256 = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, check: () => Promise<T | null | undefined | false>, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

describe.skipIf(MISSING)(`the Studio end to end in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let key = "";

  /** The Production API as the local human, to check what the store holds. */
  const api = async <T = Record<string, unknown>>(method: string, route: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${app.url}${route}`, { method, headers: { "x-creatorbrio-human-key": key, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json();
    if (!res.ok) throw new Error(`${method} ${route} answered ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
    return json as T;
  };
  type Clip = { id: string; kind: string; start: number; duration: number; capability?: { id: string; params: Record<string, unknown> } };
  type View = { revision: number; generation: number; production: { name: string; timeline: { tracks: { id: string; clips: Clip[] }[] } }; history: { undo: { label: string }[] } };
  const stored = (id: string) => api<View>("GET", `/api/video/productions/${encodeURIComponent(id)}`);
  const track = (view: View, trackId: string) => view.production.timeline.tracks.find((t) => t.id === trackId)!.clips;
  const byName = (name: string) => page.waitForSelector(`::-p-aria(${name})`, { timeout: 30_000 }) as Promise<ElementHandle<Element>>;
  const clickName = async (name: string) => (await byName(name)).click();
  const pressOn = async (handle: ElementHandle<Element>, keys: string) => {
    await handle.focus();
    const parts = keys.split("+");
    for (const k of parts.slice(0, -1)) await page.keyboard.down(k as never);
    await page.keyboard.press(parts.at(-1) as never);
    for (const k of parts.slice(0, -1).reverse()) await page.keyboard.up(k as never);
  };
  /** The timeline clip whose accessible name starts with `prefix`. */
  const timelineClip = (prefix: string, nth = 0) =>
    until(`timeline clip "${prefix}"`, async () => (await page.$$(`[role="button"][aria-label^="${prefix}"]`))[nth] ?? null);
  /**
   * The store's next revision, once the page has finished with the command that made it.
   * The store answers before the page does: the page re-reads the production and its preview after every
   * command and declines another one until then (`ProductionSession`), showing "Saving the change" as it
   * would to a person. A key pressed in that window is dropped, so the next step waits for it to end (#441).
   */
  const revisionAfter = async (id: string, revision: number) => {
    const view = await until(`revision ${revision + 1}`, async () => {
      const now = await stored(id);
      return now.revision > revision ? now : null;
    });
    await until(`the page to finish saving revision ${view.revision}`, async () =>
      page.$eval('[role="group"][aria-label="History"]', (el) => !(el.textContent ?? "").includes("Saving the change"))
    );
    return view;
  };

  beforeAll(async () => {
    app = await startBuiltApp({ chromium: CHROMIUM! });
    // The human key is created on the first request that presents one.
    await fetch(`${app.url}/api/video/productions`, { headers: { "x-creatorbrio-human-key": "unknown" } });
    key = (await readFile(path.join(app.dataDir, "video-studio.key"), "utf8")).trim();
    browser = await puppeteer.launch({ executablePath: CHROMIUM!, headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--enable-unsafe-swiftshader"] });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await app?.stop();
  });

  it("opens without pairing, imports, edits, previews, survives a restart and exports a verified Reel", { timeout: 480_000 }, async () => {
    // The server cannot find a Claude CLI: its PATH holds only Node and the media tools.
    const bin = path.join(path.dirname(path.dirname(app.dataDir)), "bin");
    expect((await readdir(bin)).sort()).toEqual(["ffmpeg", "ffprobe", "node"]);

    const footage = await makeMedia(app.scratch, "video", "footage.mp4");
    const sound = await makeMedia(app.scratch, "audio", "tone.m4a");
    const still = await makeMedia(app.scratch, "image", "logo.png");
    const originals = await Promise.all([footage, sound, still].map(async (f) => ({ f, hash: await sha256(f), mode: (await stat(f)).mode })));

    // The Studio opens straight onto its home: no pairing and no key (#493).
    await page.goto(`${app.url}/studio`, { waitUntil: "networkidle0" });

    // A blank timeline, named and shaped as a Reel, opens in the workspace (#498).
    await clickName('[name="Blank timeline"][role="button"]');
    // The platform's radio is drawn by its card; choosing it is choosing the card's label.
    await (await byName('[name="Instagram Reel"][role="radio"]')).evaluate((el) => (el as HTMLInputElement).click());
    await (await byName("Name")).type("End to end");
    await clickName('[name="Create and open editor"][role="button"]');
    await page.waitForFunction(() => new URL(location.href).searchParams.has("production"), { timeout: 30_000 });
    const id = new URL(page.url()).searchParams.get("production")!;
    let view = await stored(id);
    expect(view.production.name).toBe("End to end");

    // Import by path; the library prepares a proxy for each.
    for (const file of [footage, sound, still]) {
      const field = await byName("Import a file");
      await field.click({ clickCount: 3 });
      await field.type(file);
      await clickName('[name="Import"][role="button"]');
      await byName(`Add ${path.basename(file)} to the timeline`);
    }
    await until("every proxy", async () => {
      const { media } = await api<{ media: { derived: { state: string } }[] }>("GET", "/api/video/media");
      return media.length === 3 && media.every((m) => m.derived.state === "succeeded");
    }, 120_000);

    // Place all three, each one change set.
    for (const file of [footage, sound, still]) {
      const before = view.revision;
      await clickName(`Add ${path.basename(file)} to the timeline`);
      view = await revisionAfter(id, before);
    }
    expect(track(view, "t-footage")).toHaveLength(1);
    expect(track(view, "t-sounds")).toHaveLength(1);
    expect(track(view, "t-images")).toHaveLength(1);
    const footageFrames = track(view, "t-footage")[0].duration;

    // A title, edited in the Inspector and saved with Enter.
    await clickName('[name="Go to start"][role="button"]');
    // Placing media selects it and leaves the Media tab open (#499); the Inspector offers new graphics when nothing is selected.
    await clickName('[name="Properties"][role="tab"]');
    await (await page.$("::-p-aria(Deselect clip)"))?.click();
    let before = view.revision;
    await (await page.waitForSelector("button ::-p-text(Title card)"))!.click();
    view = await revisionAfter(id, before);
    const title = await byName("Title");
    await title.click({ clickCount: 3 });
    await title.type("Made in the Studio");
    before = view.revision;
    await page.keyboard.press("Enter");
    view = await revisionAfter(id, before);
    expect(track(view, "t-titles")[0].capability!.params.title).toBe("Made in the Studio");

    // Captions, with the first cue's text edited and saved.
    await clickName("Deselect clip");
    before = view.revision;
    await (await page.waitForSelector("button ::-p-text(Captions)"))!.click();
    view = await revisionAfter(id, before);
    const cue = await byName("Cue 1 text");
    await cue.click({ clickCount: 3 });
    await cue.type("Every word on time");
    before = view.revision;
    await clickName('[name="Save"][role="button"]');
    view = await revisionAfter(id, before);
    const cues = track(view, "t-captions")[0].capability!.params.cues as { text: string }[];
    expect(cues[0].text).toBe("Every word on time");

    // Split the footage at frame 30 from the keyboard, undo, redo, then swap the halves.
    await clickName('[name="Go to start"][role="button"]');
    const next = await byName('[name="Next frame"][role="button"]');
    for (let i = 0; i < 30; i++) await pressOn(next, "Enter");
    expect(await page.$eval("[data-studio-preview]", (el) => (el as HTMLElement).dataset.frame)).toBe("30");
    before = view.revision;
    await pressOn(await timelineClip("Video"), "s");
    view = await revisionAfter(id, before);
    expect(track(view, "t-footage").map((c) => c.duration)).toEqual([30, footageFrames - 30]);
    expect(view.history.undo.at(-1)!.label).toMatch(/split/i);

    before = view.revision;
    await page.keyboard.down("Control");
    await page.keyboard.press("z");
    await page.keyboard.up("Control");
    view = await revisionAfter(id, before);
    expect(track(view, "t-footage")).toHaveLength(1);
    before = view.revision;
    await page.keyboard.down("Control");
    await page.keyboard.down("Shift");
    await page.keyboard.press("z");
    await page.keyboard.up("Shift");
    await page.keyboard.up("Control");
    view = await revisionAfter(id, before);
    const [firstHalf, secondHalf] = track(view, "t-footage");
    expect([firstHalf.duration, secondHalf.duration]).toEqual([30, footageFrames - 30]);

    before = view.revision;
    await pressOn(await timelineClip("Video", 0), "Alt+ArrowRight");
    view = await revisionAfter(id, before);
    const swapped = track(view, "t-footage");
    expect(swapped.find((c) => c.id === secondHalf.id)!.start).toBe(0);
    expect(swapped.find((c) => c.id === firstHalf.id)!.start).toBe(footageFrames - 30);

    // Nothing in the preview takes keyboard focus without a name.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press("Tab");
      const focused = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return el ? { tag: el.tagName, media: el.hasAttribute("data-studio-media"), name: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "" } : null;
      });
      expect(focused?.media).not.toBe(true);
      expect(["VIDEO", "AUDIO", "IFRAME"]).not.toContain(focused?.tag);
    }

    // Playback: the playhead advances and the playing media follow it.
    await clickName('[name="Go to start"][role="button"]');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Space");
    await sleep(1_200);
    const playing = await page.evaluate(() => ({
      frame: Number((document.querySelector("[data-studio-preview]") as HTMLElement).dataset.frame),
      drift: [...document.querySelectorAll<HTMLElement>("[data-studio-media]")].map((el) => el.dataset.driftMs).filter((d) => d !== undefined).map(Number),
    }));
    await page.keyboard.press("Space");
    expect(playing.frame).toBeGreaterThan(20);
    expect(playing.drift.length).toBeGreaterThan(0);
    // A coarse functional bound; the one-frame criterion is measured over 60 s separately.
    for (const d of playing.drift) expect(Math.abs(d)).toBeLessThan(100);

    // A paused frame of the preview, for the export comparison: the title over the moved footage.
    const COMPARE = 15;
    await clickName('[name="Go to start"][role="button"]');
    for (let i = 0; i < COMPARE; i++) await pressOn(next, "Enter");
    await sleep(1_500);
    const canvas = await byName("Preview canvas, 1080 by 1920");
    const previewShot = Buffer.from(await canvas.screenshot({ type: "png" }));

    // Restart the server: the production and its history survive, and the page needs nothing to go on.
    const kept = await stored(id);
    await app.restart();
    await page.reload({ waitUntil: "networkidle0" });
    await byName(`Undo ${kept.history.undo.at(-1)!.label}`);
    const afterRestart = await stored(id);
    expect(afterRestart.revision).toBe(kept.revision);
    expect(afterRestart.generation).toBe(kept.generation);
    expect(afterRestart.production).toEqual(kept.production);

    // Export, wait for the verified render, and download the MP4 from the page.
    await clickName('[name="Export"][role="button"]');
    // The panel slides in; click once it has settled where a person would see it.
    const exportButton = (await page.waitForSelector('::-p-aria([name="Export Instagram Reel"][role="button"])', { visible: true }))!;
    await sleep(500);
    await exportButton.click();
    await until("a verified render", async () => {
      // A render that ended without succeeding fails the test with its reason, not a timeout.
      const { renders } = await api<{ renders: { state: string; stage?: string; failure?: unknown }[] }>("GET", `/api/video/productions/${encodeURIComponent(id)}/renders`);
      const ended = renders.find((r) => r.state === "failed" || r.state === "cancelled");
      if (ended) throw new Error(`the render ${ended.state}: ${JSON.stringify(ended).slice(0, 1200)}`);
      return (await page.$("::-p-text(Passed the Instagram Reel checks)")) !== null;
    }, 240_000);
    const downloads = path.join(app.scratch, "downloads");
    const cdp = await browser.target().createCDPSession();
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
    await clickName(`Download MP4, revision ${afterRestart.revision}`);
    const mp4 = await until("the downloaded MP4", async () => {
      const names = await readdir(downloads).catch(() => [] as string[]);
      const done = names.find((n) => n.endsWith("video.mp4"));
      return done && (await stat(path.join(downloads, done))).size > 0 ? path.join(downloads, done) : null;
    }, 60_000);

    const { stdout } = await run(toolPath("ffprobe")!, ["-v", "error", "-show_entries", "stream=codec_name,width,height,r_frame_rate,sample_rate,pix_fmt:format=duration", "-of", "json", mp4]);
    const probe = JSON.parse(stdout) as { streams: Record<string, string | number>[]; format: { duration: string } };
    const video = probe.streams.find((s) => s.codec_name === "h264")!;
    const audio = probe.streams.find((s) => s.codec_name === "aac")!;
    expect(video).toMatchObject({ width: 1080, height: 1920, r_frame_rate: "30/1", pix_fmt: "yuv420p" });
    expect(audio).toMatchObject({ sample_rate: "48000" });
    const end = Math.max(...afterRestart.production.timeline.tracks.flatMap((t) => t.clips.map((c) => c.start + c.duration)));
    expect(Number(probe.format.duration)).toBeCloseTo(end / 30, 1);

    // The preview of frame 15 matches the export's frame 15, and not a frame from elsewhere.
    const frameOf = async (n: number) => (await run(toolPath("ffmpeg")!, ["-v", "error", "-i", mp4, "-vf", `select=eq(n\\,${n})`, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"], { encoding: "buffer", maxBuffer: 64 << 20 })).stdout as Buffer;
    const small = (png: Buffer) => sharp(png).resize(90, 160, { fit: "fill" }).removeAlpha().raw().toBuffer();
    const meanDiff = (a: Buffer, b: Buffer) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
    // STUDIO_E2E_ARTIFACTS names a folder to keep the compared frames in, for a person to look at.
    const keep = process.env.STUDIO_E2E_ARTIFACTS;
    if (keep) {
      await writeFile(path.join(keep, "preview-frame.png"), previewShot);
      await writeFile(path.join(keep, "export-frame.png"), await frameOf(COMPARE));
      await writeFile(path.join(keep, "export-control-frame.png"), await frameOf(end - 5));
      await page.screenshot({ path: path.join(keep, "studio-after-export.png") as `${string}.png` });
    }
    const preview = await small(previewShot);
    const same = meanDiff(preview, await small(await frameOf(COMPARE)));
    const other = meanDiff(preview, await small(await frameOf(end - 5)));
    console.info(`preview vs export: frame ${COMPARE} differs by ${same.toFixed(1)}, control frame by ${other.toFixed(1)} (of 255)`);
    expect(same).toBeLessThan(12);
    expect(other).toBeGreaterThan(same * 2);

    // The originals were never changed.
    for (const o of originals) {
      expect(await sha256(o.f)).toBe(o.hash);
      expect((await stat(o.f)).mode).toBe(o.mode);
    }
  });

  it("plays a sound made after the page opened, without a reload (#392)", { timeout: 120_000 }, async () => {
    const id = "late-sound";
    await api("POST", "/api/video/productions", { production: newEditProduction({ id, name: "Late sound", at: new Date().toISOString() }) });
    await page.goto(`${app.url}/studio?production=${id}&view=edit`, { waitUntil: "networkidle0" });
    await byName("Preview");
    await page.evaluate(() => ((window as unknown as { sameDocument: boolean }).sameDocument = true));

    // Another client imports a sound the page has never listed, and places it.
    const late = path.join(app.scratch, "late.m4a");
    await run(toolPath("ffmpeg")!, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=4", "-c:a", "aac", late]);
    const { media } = await api<{ media: MediaView }>("POST", "/api/video/media", { path: late });
    const opened = await api<{ revision: number; production: Production }>("GET", `/api/video/productions/${id}`);
    const placed = placeMedia(opened.production, media, "late-clip");
    if (!placed.ok) throw new Error(placed.reason);
    await api("POST", `/api/video/productions/${id}/changes`, { baseRevision: opened.revision, summary: placed.summary, ops: placed.ops });

    // The page's next edit is refused as out of date, and it shows what the store now holds.
    await clickName('[name="Properties"][role="tab"]');
    await (await page.waitForSelector("button ::-p-text(Title card)"))!.click();
    await page.waitForSelector('audio[data-clip-id="late-clip"]', { timeout: 30_000 });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Space");
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLAudioElement>('audio[data-clip-id="late-clip"]');
      return !!el && !el.paused && !el.muted && el.currentTime > 0.3;
    }, { timeout: 30_000 });
    expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true);
  });

  it("freezes the frame at the playhead, opens its picker over the preview and returns to motion (#513)", { timeout: 120_000 }, async () => {
    const id = "held-frame";
    const file = await makeMedia(app.scratch, "video", "held.mp4");
    await api("POST", "/api/video/productions", { production: newEditProduction({ id, name: "Held frame", at: new Date().toISOString() }) });
    const { media } = await api<{ media: MediaView }>("POST", "/api/video/media", { path: file });
    const opened = await api<{ revision: number; production: Production }>("GET", `/api/video/productions/${id}`);
    const placed = placeMedia(opened.production, media, "shot");
    if (!placed.ok) throw new Error(placed.reason);
    await api("POST", `/api/video/productions/${id}/changes`, { baseRevision: opened.revision, summary: placed.summary, ops: placed.ops });
    await page.goto(`${app.url}/studio?production=${id}&view=edit`, { waitUntil: "networkidle0" });
    const before = await stored(id);
    const footage = track(before, "t-footage");

    await pressOn(await timelineClip("Video"), "f");
    const frozen = await revisionAfter(id, before.revision);
    expect(track(frozen, "t-footage").map((c) => c.kind)).toEqual(["still", "video"]);
    await timelineClip("Held frame");

    // The captions' layer is above the pictures and must stay inside the canvas: outside it, it was drawn over every dialog.
    expect(await page.$eval('[aria-label^="Preview canvas"]', (el) => getComputedStyle(el).isolation)).toBe("isolate");
    await (await page.waitForSelector("button ::-p-text(Choose another moment)"))!.click();
    await byName("The frame chosen");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: 30_000 });

    await (await page.waitForSelector("button ::-p-text(Return to motion)"))!.click();
    const back = await revisionAfter(id, frozen.revision);
    const plain = (clips: Clip[]) => clips.map(({ id: clipId, kind, start, duration }) => ({ clipId, kind, start, duration }));
    expect(plain(track(back, "t-footage"))).toEqual(plain(footage));
  });

  it("puts a transition and an effect on the film, keeps them after a reload, and changes and removes them (#615)", { timeout: 180_000 }, async () => {
    const id = "treated-film";
    const { media } = await api<{ media: MediaView }>("POST", "/api/video/media", { path: await makeMedia(app.scratch, "video", "treated.mp4") });
    await api("POST", "/api/video/productions", { production: newEditProduction({ id, name: "Treated film", at: new Date().toISOString() }) });
    for (const clip of ["first-shot", "second-shot"]) {
      const { revision, production } = await api<{ revision: number; production: Production }>("GET", `/api/video/productions/${id}`);
      const placed = placeMedia(production, media, clip);
      if (!placed.ok) throw new Error(placed.reason);
      await api("POST", `/api/video/productions/${id}/changes`, { baseRevision: revision, summary: placed.summary, ops: placed.ops });
    }
    type Picture = { kind: string; by: string; strength?: number; from?: { name: string } };
    const picture = (view: View) => ((view.production.timeline as { picture?: Picture[] }).picture ?? []).map((e) => [e.from?.name, e.by]);
    const section = 'section[aria-label="Transitions and effects"]';
    const open = async () => {
      await page.goto(`${app.url}/studio?production=${id}&view=edit`, { waitUntil: "networkidle0" });
      await (await timelineClip("Video", 1)).click();
      await page.waitForSelector(section, { timeout: 30_000 });
    };
    /** The look by its own name: another's description may hold the same words. */
    const pick = async (list: string, look: string) =>
      (await until(`${look} among the ${list}`, async () => (await page.$$(`::-p-xpath(//ul[@aria-label="${list}"]//button[.//span[text()="${look}"]])`))[0] ?? null)).click();
    const choose = async (button: string, list: string, look: string) => {
      const before = (await stored(id)).revision;
      await (await page.waitForSelector(`${section} button ::-p-text(${button})`))!.click();
      await pick(list, look);
      return revisionAfter(id, before);
    };
    await open();
    const plain = track(await stored(id), "t-footage");
    await choose("Transition into it", "Transitions", "Dissolve");
    const both = await choose("Effect", "Effects", "Black and white");
    expect(picture(both)).toEqual([["Dissolve", "user"], ["Black and white", "user"]]);
    // They lie on the film: no clip moved, and none got shorter.
    expect(track(both, "t-footage")).toEqual(plain);

    await open();
    await byName("Play Dissolve");
    await clickName("Play Black and white");
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLCanvasElement>("[data-studio-preview] canvas")].some((c) => c.checkVisibility({ opacityProperty: true, visibilityProperty: true })), { timeout: 30_000 });

    // A browser that cannot draw them says so, and never lets the plain film pass for the finished one.
    const told = "This browser cannot show transitions and effects";
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(told);
    const plainBrowser = await puppeteer.launch({ executablePath: CHROMIUM!, headless: true, args: ["--disable-3d-apis"] });
    try {
      const other = await plainBrowser.newPage();
      await other.goto(`${app.url}/studio?production=${id}&view=edit`, { waitUntil: "load" });
      await other.waitForFunction((t) => document.body.innerText.includes(t), { timeout: 30_000 }, told);
    } finally {
      await plainBrowser.close();
    }

    let view = await stored(id);
    await clickName("Replace Dissolve");
    await pick("Transitions", "Dip to black");
    view = await revisionAfter(id, view.revision);
    expect(picture(view).map(([name]) => name).sort()).toEqual(["Black and white", "Dip to black"]);
    await clickName("Remove Black and white");
    view = await revisionAfter(id, view.revision);
    await clickName("Remove Dip to black");
    view = await revisionAfter(id, view.revision);
    expect(picture(view)).toEqual([]);
    await page.waitForSelector(`${section} ::-p-text(A plain cut to the film as it is.)`);
    expect(track(view, "t-footage")).toEqual(plain);

    // One left on nothing, when no shot shows its film any more, is named, and taken out from where it is named (#626).
    await choose("Effect", "Effects", "Black and white");
    view = await stored(id);
    await api("POST", `/api/video/productions/${id}/changes`, { baseRevision: view.revision, summary: "Take the second shot out", ops: [{ op: "trimClip", clipId: "first-shot", edge: "out", toFrame: 6 }, { op: "removeClip", clipId: "second-shot", ripple: false }] });
    await page.goto(`${app.url}/studio?production=${id}&view=edit`, { waitUntil: "networkidle0" });
    await page.waitForSelector(`[aria-label="Left out of the preview"] ::-p-text("Black and white" is not drawn)`, { timeout: 30_000 });
    view = await stored(id);
    await clickName("Remove it");
    view = await revisionAfter(id, view.revision);
    expect(picture(view)).toEqual([]);
    expect(track(view, "t-footage").map((c) => [c.id, c.duration])).toEqual([["first-shot", 6]]);
    await page.waitForFunction(() => !document.querySelector('[aria-label="Left out of the preview"]'), { timeout: 30_000 });
  });

  it("draws a graphic only from its first frame, though it is loaded before (#499)", { timeout: 120_000 }, async () => {
    const id = "later-title";
    const START = 5;
    await api("POST", "/api/video/productions", { production: newEditProduction({ id, name: "Later title", at: new Date().toISOString() }) });
    const { revision, production } = await api<{ revision: number; production: Production }>("GET", `/api/video/productions/${id}`);
    const title = insertGraphic(production, "title-card", START, "later-title-clip");
    if (!title.ok) throw new Error(title.reason);
    await api("POST", `/api/video/productions/${id}/changes`, { baseRevision: revision, summary: "Add a title later on", ops: [title.op] });
    await page.goto(`${app.url}/studio?production=${id}&view=edit`, { waitUntil: "networkidle0" });
    const next = await byName('[name="Next frame"][role="button"]');
    /** The overlay's loaded frames a person can see, and the frame the player shows. */
    const seen = () =>
      page.evaluate(() => ({
        frame: Number((document.querySelector("[data-studio-preview]") as HTMLElement).dataset.frame),
        loaded: [...document.querySelectorAll<HTMLIFrameElement>("[data-studio-overlay] iframe")].filter((f) => f.style.visibility === "visible").length,
        drawn: [...document.querySelectorAll<HTMLIFrameElement>("[data-studio-overlay] iframe")].filter((f) => f.checkVisibility({ opacityProperty: true, visibilityProperty: true })).length,
      }));
    // The next graphic is loaded already, so it is there on time, and none of it shows yet.
    await until("the next graphic to load", async () => (await seen()).loaded === 1);
    expect(await seen()).toEqual({ frame: 0, loaded: 1, drawn: 0 });
    for (let i = 0; i < START - 1; i++) await pressOn(next, "Enter");
    await until("the frame before the graphic", async () => (await seen()).frame === START - 1);
    expect(await seen()).toEqual({ frame: START - 1, loaded: 1, drawn: 0 });
    await pressOn(next, "Enter");
    await until("the graphic's first frame", async () => (await seen()).frame === START);
    expect(await seen()).toEqual({ frame: START, loaded: 1, drawn: 1 });
  });

  it("moves with the story, keeps a draft between the panels, and sends each Outline edit once (#284, #499)", { timeout: 180_000 }, async () => {
    const id = "told-by-hand";
    await api("POST", "/api/video/productions", { production: handBuiltProduction(id, new Date().toISOString()) });
    type Doc = { revision: number; production: { storyboard: { scenes: { title: string }[] } } };
    const doc = () => api<Doc>("GET", `/api/video/productions/${id}`);
    const change = async (summary: string, ops: unknown[]) => api("POST", `/api/video/productions/${id}/changes`, { baseRevision: (await doc()).revision, summary, ops });
    const field = (name: string) => page.$eval(`[aria-label="${name}"]`, (el) => ({ value: (el as HTMLInputElement).value, readOnly: (el as HTMLInputElement).readOnly }));
    const frame = () => page.$eval("[data-studio-preview]", (el) => Number((el as HTMLElement).dataset.frame));
    // Stored text with spacing the field would tidy, made over the API.
    await change("Spaced title", [{ op: "editScene", sceneId: "scene-2", patch: { title: "Light  in the morning" } }]);
    await page.goto(`${app.url}/studio?production=${id}&view=edit`, { waitUntil: "networkidle0" });
    await clickName('[name="Story"][role="tab"]');

    // The story is on the left and the player is the larger part of the row (#499).
    await byName("Scene 1 title");
    const laid = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const [story, player, timeline] = [box('[role="tabpanel"]:not(.invisible)'), box("[data-studio-preview]"), box('section[aria-label="Timeline"]')];
      return { storyLeft: story.right <= player.left + 1, playerLarger: player.width > story.width, timelineBelow: timeline.top >= player.bottom - 1, fits: document.scrollingElement!.scrollWidth <= innerWidth };
    });
    expect(laid).toEqual({ storyLeft: true, playerLarger: true, timelineBelow: true, fits: true });
    // Choosing a scene moves the player to its start, and so does choosing one of its lines.
    await (await page.waitForSelector('button[aria-label^="Go to scene 2, "]', { timeout: 30_000 }))!.click();
    await until("scene 2 in the player", async () => (await frame()) === 90);
    expect(await page.$eval('button[aria-label^="Go to scene 2, "]', (el) => el.getAttribute("aria-current"))).toBe("true");
    await clickName("Scene 1 line 1");
    await until("scene 1 in the player", async () => (await frame()) === 0);

    // Selecting a clip opens its properties, and an unsaved draft is still there after a look at the story.
    await (await timelineClip("Captions: ")).click();
    await page.waitForSelector('[role="tab"][data-tab="properties"][aria-selected="true"]', { timeout: 30_000 });
    const cue = await byName("Cue 1 text");
    expect((await field("Cue 1 text")).value).toBe(TYPED_CAPTION);
    await cue.type(" draft");
    const draft = (await field("Cue 1 text")).value;
    expect(draft).not.toBe(TYPED_CAPTION);
    await clickName('[name="Story"][role="tab"]');
    await byName("Scene 2 line 1");
    await clickName('[name="Properties"][role="tab"]');
    await byName("Cue 1 text");
    expect((await field("Cue 1 text")).value).toBe(draft);
    await clickName('[name="Revert"][role="button"]');
    expect((await field("Cue 1 text")).value).toBe(TYPED_CAPTION);
    await clickName('[name="Story"][role="tab"]');

    // Every change set the page sends is counted, and one can be held in flight.
    let posts = 0;
    const held: { hold: boolean; release?: () => void } = { hold: false };
    const onRequest = (request: HTTPRequest) => {
      if (request.isInterceptResolutionHandled()) return;
      if (request.method() === "POST" && new URL(request.url()).pathname === `/api/video/productions/${id}/changes`) {
        posts += 1;
        if (held.hold) {
          held.release = () => void request.continue();
          return;
        }
      }
      void request.continue();
    };
    const retitle = async (words: string) => {
      const title = await byName("Scene 1 title");
      await title.click({ clickCount: 3 });
      await title.type(words);
      await page.keyboard.press("Enter");
    };
    await page.setRequestInterception(true);
    page.on("request", onRequest);
    try {
      // A field left as it was sends nothing, even when its stored text has spacing it would tidy.
      for (const name of ["Scene 2 title", "Scene 1 title"]) {
        await (await byName(name)).focus();
        await page.keyboard.press("Tab");
      }
      await sleep(1_000);
      expect(posts).toBe(0);

      // Enter sends the edit once. While it is in flight every field is read-only, and a
      // second Enter or leaving the field sends nothing and keeps what the person typed.
      held.hold = true;
      await retitle("Wind down early");
      await until("the held edit", async () => held.release !== undefined);
      expect(await field("Scene 2 title")).toMatchObject({ readOnly: true });
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await sleep(500);
      expect(await field("Scene 1 title")).toMatchObject({ value: "Wind down early" });
      expect(posts).toBe(1);
      held.hold = false;
      held.release!();
      await until("the fields to be editable again", async () => !(await field("Scene 2 title")).readOnly);
      expect((await doc()).production.storyboard.scenes[0].title).toBe("Wind down early");

      // The same field takes a second edit without the page being loaded again, and keeps the keyboard.
      await retitle("Wind down by ten");
      await until("the second edit to be stored", async () => (await doc()).production.storyboard.scenes[0].title === "Wind down by ten");
      await until("the fields to be editable again", async () => !(await field("Scene 2 title")).readOnly);
      expect(posts).toBe(2);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Scene 1 title");

      // A refused edit does not look saved: another change was committed while it was in flight.
      held.hold = true;
      held.release = undefined;
      await retitle("Typed here");
      await until("the held edit", async () => held.release !== undefined);
      await change("Renamed meanwhile", [{ op: "renameProduction", name: "Sleep better tonight" }]);
      held.hold = false;
      held.release!();
      await until("the stored title again", async () => (await field("Scene 1 title")).value === "Wind down by ten");
      expect((await doc()).production.storyboard.scenes[0].title).toBe("Wind down by ten");
    } finally {
      page.off("request", onRequest);
      await page.setRequestInterception(false);
    }
  });
});
