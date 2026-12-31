/**
 * Making a thumbnail in the built app (#614), as a person does it: begun with
 * an empty picture, changed by hand, undone, opened again, compared and
 * downloaded, and the downloaded picture is what the page showed. Claude is a
 * stand-in that refuses, so what a person can do without it is shown to work.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type ElementHandle, type Page } from "puppeteer";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { currentOf, type Project } from "@/lib/video/thumbnails/make/project";
import { appBrowser, appBrowserTestMissing, inCi } from "./helpers/app-browser";
import { startBuiltApp, type BuiltApp } from "./helpers/studio-app";
import { drawn } from "./helpers/thumbnail-stand-ins";

const MISSING = appBrowserTestMissing();
const SHOTS = process.env.CREATORBRIO_TEST_SCREENSHOTS;

describe.skipIf(MISSING !== null && !inCi)(`making a thumbnail in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let files: string;
  const problems: string[] = [];

  const press = (name: string, role = "button") => page.locator(`::-p-aria([name="${name}"][role="${role}"])`).setTimeout(20_000).click();
  /** An entry of the menu that is open, by its label. */
  const choose = async (label: string) => {
    const item = await page.waitForFunction((l) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((e) => e.innerText.startsWith(l)), { timeout: 20_000 }, label);
    await (item.asElement() as ElementHandle<Element>).click();
  };
  const shows = (text: string) =>
    page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: 20_000 }, text).catch(async () => {
      throw new Error(`"${text}" was not shown; the page says: ${await page.evaluate(() => document.body.innerText)}`);
    });
  const project = async (): Promise<Project> => {
    const folder = path.join(app.dataDir, "thumbnail-projects");
    const [file] = (await readdir(folder)).filter((f) => f.startsWith("thm-"));
    return JSON.parse(await readFile(path.join(folder, file), "utf-8")) as Project;
  };
  const design = async () => currentOf((await project()).concepts[0])!.design;
  const eventually = async (check: () => Promise<void>) => {
    for (let i = 0; ; i++) {
      try {
        return await check();
      } catch (error) {
        if (i === 60) throw error;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  };
  const shot = async (name: string) => {
    if (!SHOTS) return;
    await mkdir(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) as `${string}.png` });
  };
  const board = async (): Promise<ElementHandle<Element>> => (await page.waitForSelector('[role="group"][aria-label^="Thumbnail:"]'))!;
  /** Drags from one place of the picture to another, in percent of it. */
  const drag = async (from: [number, number], to: [number, number]) => {
    const box = (await (await board()).boundingBox())!;
    const at = ([x, y]: [number, number]) => [box.x + (box.width * x) / 100, box.y + (box.height * y) / 100] as const;
    await page.mouse.move(...at(from));
    await page.mouse.down();
    await page.mouse.move(...at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]), { steps: 3 });
    await page.mouse.move(...at(to), { steps: 3 });
    await page.mouse.up();
  };

  beforeAll(async () => {
    files = await mkdtemp(path.join(tmpdir(), "thumbnail-making-e2e-"));
    app = await startBuiltApp({ claudeStub: true, chromium: appBrowser() ?? undefined, env: { IMAGE_SERVICE_URL: "http://127.0.0.1:9" } });
    browser = await puppeteer.launch({ executablePath: appBrowser()!, headless: true, args: ["--no-sandbox"] });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000 });
    page.on("pageerror", (e) => problems.push(String(e)));
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await app?.stop();
    if (files) await rm(files, { recursive: true, force: true });
  });

  it("begins with an empty picture, and is made by hand", { timeout: 120_000 }, async () => {
    await page.goto(`${app.url}/studio?section=thumbnails`, { waitUntil: "networkidle2" });
    await shows("What is the video about?");
    expect(await page.$$eval("button", (all) => (all.find((b) => b.textContent?.includes("Make thumbnails")) as HTMLButtonElement).disabled)).toBe(true);
    await page.type('input[aria-label="Title, if you have one"]', "How balls get in");
    await press("Or begin with an empty picture");
    await shows("Nothing on it yet");

    const photo = path.join(files, "bench.jpg");
    await writeFile(photo, await drawn(4, { width: 960, height: 720 }));
    await press("Add a part");
    await choose("A picture");
    await shows("Choose a picture");
    await (await page.$('input[aria-label="Pictures from this computer"]'))!.uploadFile(photo as "x");
    await eventually(async () => expect((await design()).layers).toEqual([expect.objectContaining({ kind: "picture", name: "bench", h: 80 })]));

    await press("Add a part");
    await choose("Words");
    await page.waitForSelector(".panel textarea");
    await page.click(".panel textarea", { count: 3 });
    await page.keyboard.type("TOO BIG TO EVER FIT INSIDE THERE");
    // Words that no longer fit their place are made smaller, not cut off.
    await eventually(async () => {
      const words = (await design()).layers[1];
      expect(words).toMatchObject({ kind: "text", text: "TOO BIG TO EVER FIT INSIDE THERE" });
      expect(words.kind === "text" && words.size).toBeLessThan(150);
    });
  });

  it("is moved by dragging and by keys, locked, undone and done again", { timeout: 120_000 }, async () => {
    const { x, y } = (await design()).layers[1];
    await drag([20, 50], [26, 61]);
    await eventually(async () => {
      const moved = (await design()).layers[1];
      expect(moved.x).toBeCloseTo(x + 6, 0);
      expect(moved.y).toBeCloseTo(y + 11, 0);
    });
    const moved = (await design()).layers[1];
    await page.keyboard.press("ArrowRight");
    await eventually(async () => expect((await design()).layers[1].x).toBeCloseTo(moved.x + 1, 5));
    await press("Undo");
    await eventually(async () => expect((await design()).layers[1].x).toBe(moved.x));
    await press("Do it again");
    await eventually(async () => expect((await design()).layers[1].x).toBeCloseTo(moved.x + 1, 5));

    await press("Lock Words, so nothing changes it");
    await eventually(async () => expect((await design()).layers[1].held).toBe(true));
    const locked = await design();
    await drag([25, 60], [60, 20]);
    await page.keyboard.press("ArrowRight");
    await new Promise((r) => setTimeout(r, 900));
    expect(await design()).toEqual(locked);
  });

  it("says what went wrong when Claude cannot be asked, and changes nothing", { timeout: 120_000 }, async () => {
    const was = await design();
    await page.type("#ask-change", "Make the picture larger");
    await page.keyboard.press("Enter");
    await eventually(async () => expect((await project()).talk).toEqual([expect.objectContaining({ words: "Make the picture larger", state: "failed" })]));
    await shows((await project()).talk[0].said);
    expect(await design()).toEqual(was);
  });

  it("is there when it is opened again, and its download is what the page shows", { timeout: 120_000 }, async () => {
    await page.reload({ waitUntil: "networkidle2" });
    await shows("How balls get in");
    await shot("thumbnail-project");
    await board();
    await page.evaluate(() => document.fonts.ready);
    const { id, concepts } = await project();
    const file = await page.evaluate(async (url) => {
      const response = await fetch(url, { headers: { "x-creatorbrio-request": "studio" } });
      return { status: response.status, bytes: [...new Uint8Array(await response.arrayBuffer())] };
    }, `/api/video/thumbnails/make/${id}/concepts/${concepts[0].id}/picture?width=1280&format=png`);
    expect(file.status).toBe(200);

    // The page's own drawing, photographed where it stands at 1280 real pixels, but for the corner where the page prints the video's length and the edge, which stands on a fraction of a pixel.
    const width = (await (await board()).boundingBox())!.width;
    await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1280 / width });
    await new Promise((r) => setTimeout(r, 600));
    const seen = await (await board()).screenshot();
    const corner = { input: { create: { width: 90, height: 60, channels: 3 as const, background: "#000" } }, left: 550, top: 300 };
    const raw = async (b: Uint8Array) => sharp(await sharp(b).removeAlpha().resize(640, 360, { fit: "fill" }).composite([corner]).png().toBuffer()).extract({ left: 2, top: 2, width: 636, height: 356 }).raw().toBuffer();
    const [mine, theirs] = await Promise.all([raw(seen), raw(new Uint8Array(file.bytes))]);
    let off = 0;
    for (let i = 0; i < mine.length; i++) if (Math.abs(mine[i] - theirs[i]) > 24) off++;
    if (SHOTS) await Promise.all([writeFile(path.join(SHOTS, "parity-page.png"), seen), writeFile(path.join(SHOTS, "parity-file.png"), new Uint8Array(file.bytes))]);
    expect(off / mine.length).toBeLessThan(0.005);
    await page.setViewport({ width: 1440, height: 1000 });
  });

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** A request made by the page itself, as the app's own page may. */
  const send = (method: string, url: string, body?: unknown) =>
    page.evaluate(async (url, method, body) => (await fetch(url, { method, headers: { "x-creatorbrio-request": "studio", ...(body ? { "content-type": "application/json" } : {}) }, body })).status, url, method, body === undefined ? undefined : JSON.stringify(body));
  /** What the page's saves of a design meet on their way. */
  let onSave: () => Promise<"through" | "refused"> = async () => "through";
  const BALL = { id: "ball", kind: "shape", name: "The ball", shape: "ellipse", fill: "#ffffff", x: 30, y: 30, w: 40, h: 40 };
  const ball = async () => (await design()).layers[0];

  it("saves a change made by hand against what it was made from, so that one from elsewhere is not written over", { timeout: 120_000 }, async () => {
    await page.setRequestInterception(true);
    page.on("request", async (r) => {
      if (r.method() !== "PUT" || !r.url().includes("/concepts/")) return void r.continue();
      if ((await onSave()) === "through") return void r.continue();
      await r.respond({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "It could not be written." } }) });
    });
    const { id, concepts } = await project();
    const at = `/api/video/thumbnails/make/${id}/concepts`;
    expect(await send("PUT", `${at}/${concepts[0].id}`, { design: { ground: "#101010", layers: [BALL] }, from: concepts[0].current, said: "A ball" })).toBe(200);
    // Another concept is being changed in words by another server, so the page reads the project again and again.
    expect(await send("POST", at, {})).toBe(201);
    const file = path.join(app.dataDir, "thumbnail-projects", `${id}.json`);
    const stored = JSON.parse(await readFile(file, "utf-8")) as Project;
    await writeFile(file, JSON.stringify({ ...stored, talk: [{ id: "turn-elsewhere", conceptId: stored.concepts[1].id, words: "Larger", state: "working", said: "", touched: [], at: stored.updatedAt, pid: process.pid }] }));
    await page.reload({ waitUntil: "networkidle2" });
    const box = (await (await board()).boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

    // While it is saved it is moved again: both are kept, and nothing is said to have changed meanwhile.
    let release: (() => void) | undefined;
    onSave = () => new Promise((resolve) => void (release = () => resolve("through")));
    await page.keyboard.press("ArrowRight");
    await eventually(async () => expect(release).toBeDefined());
    onSave = async () => "through";
    await page.keyboard.press("ArrowRight");
    release!();
    await eventually(async () => expect((await ball()).x).toBe(32));
    expect(await page.evaluate(() => document.body.innerText)).not.toContain("changed in the meantime");

    // Moved, and before that is saved somebody else changes it, which the page reads: the move is not written over theirs.
    let moving = true;
    const moves = (async () => {
      while (moving) {
        await page.keyboard.press("ArrowRight");
        await sleep(150);
      }
    })();
    await sleep(200);
    const now = (await project()).concepts[0];
    const read = page.waitForResponse(async (r) => r.request().method() === "GET" && r.url().endsWith(`/make/${id}`) && (await r.text()).includes("#aa0000"), { timeout: 30_000 });
    expect(await send("PUT", `${at}/${now.id}`, { design: { ground: "#aa0000", layers: currentOf(now)!.design.layers }, from: now.current, said: "From elsewhere" })).toBe(200);
    await read;
    await sleep(100);
    moving = false;
    await moves;
    await shows("changed in the meantime");
    expect([(await design()).ground, (await ball()).x]).toEqual(["#aa0000", 32]);
    await writeFile(file, JSON.stringify({ ...(await project()), talk: [] }));
    expect(await send("POST", `${at}/${stored.concepts[1].id}`, { action: "remove" })).toBe(200);
  });

  it("draws its download from what was just changed, and says so when that could not be saved", { timeout: 120_000 }, async () => {
    await page.reload({ waitUntil: "networkidle2" });
    const box = (await (await board()).boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const was = (await ball()).x;
    onSave = async () => "refused";
    await page.keyboard.press("ArrowRight");
    await shows("Not saved.");
    await press("Download");
    await press("Download: Small");
    await shows("Your last change could not be saved, so the file would not show it.");
    expect((await ball()).x).toBe(was);
    onSave = async () => "through";
    await press("Download: Small");
    await shows("Downloaded ");
    expect((await ball()).x).toBe(was + 1);
    await page.keyboard.press("Escape");
  });

  it("is kept as a template, copied, shown among others, and removed", { timeout: 120_000 }, async () => {
    await page.goto(`${app.url}/studio?section=thumbnails&project=${(await project()).id}`, { waitUntil: "networkidle2" });
    await press("As viewers see it");
    await shows("Look away, look back");
    await new Promise((r) => setTimeout(r, 400));
    await shot("thumbnail-among-others");
    await page.keyboard.press("Escape");
    await press("More for this thumbnail");
    await choose("Copy it");
    await eventually(async () => expect((await project()).concepts).toHaveLength(2));
    await press("More for this thumbnail");
    await choose("Keep as a template");
    await press("Keep it");
    await shows("Kept.");
    await press("Thumbnails");
    await shows("Designs you kept");
    await shot("thumbnail-make");
    await press("More for How balls get in");
    await choose("Remove it");
    await press("Remove");
    await page.waitForFunction(() => !document.body.innerText.includes("Your thumbnails"));
    await shows("Designs you kept");
    expect(problems).toEqual([]);
  });
});
