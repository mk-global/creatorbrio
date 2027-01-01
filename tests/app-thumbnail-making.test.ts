/**
 * Making a thumbnail in the built app (#614), as a person does it: begun with
 * an empty picture, changed by hand, undone, opened again, compared and
 * downloaded, and the downloaded picture is what the page showed. Claude is a
 * stand-in that refuses, so what a person can do without it is shown to work.
 * What goes wrong on the way is put there: a save that is refused, a picture
 * or an answer that arrives late, a picture that cannot be read.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type ElementHandle, type HTTPRequest, type Page } from "puppeteer";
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
  /** A question that was asked over the page has gone, with the veil under it, so a click reaches what it is meant for. */
  const unveiled = () => page.waitForFunction(() => !document.querySelector("[data-oc-overlay], [data-oc-dialog]"));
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
    const cut = async (b: Uint8Array) => sharp(await sharp(b).removeAlpha().resize(640, 360, { fit: "fill" }).composite([corner]).png().toBuffer()).extract({ left: 2, top: 2, width: 636, height: 356 }).png().toBuffer();
    // Softened a little: the two place a letter's edge a fraction of a pixel apart, which is no difference to anybody. A part a pixel out of place still is.
    const raw = async (b: Uint8Array) => sharp(await cut(b)).blur(0.7).raw().toBuffer();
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
  /** What a picture on its way to the project meets, and what the next reading of the project does. */
  let onPicture: () => Promise<void> = async () => {};
  let onRead: ((request: HTTPRequest) => void) | null = null;
  /** What is looked at when the file to download is asked for. */
  let onDownload: () => Promise<void> = async () => {};
  /** A request whose answer is lost on its way: the server does it, and the page hears nothing. */
  let lose: RegExp | null = null;
  const BALL = { id: "ball", kind: "shape", name: "The ball", shape: "ellipse", fill: "#ffffff", x: 30, y: 30, w: 40, h: 40 };
  const ball = async () => (await design()).layers[0];

  it("saves a change made by hand against what it was made from, so that one from elsewhere is not written over", { timeout: 120_000 }, async () => {
    await page.setRequestInterception(true);
    page.on("request", async (r) => {
      if (r.method() === "POST" && r.url().includes("/pictures")) await onPicture();
      if (r.url().includes("/picture?")) await onDownload();
      if (lose && r.method() === "POST" && lose.test(r.url())) {
        lose = null;
        await send("POST", r.url(), JSON.parse(r.postData() ?? "{}"));
        return void r.abort("failed");
      }
      if (onRead && r.method() === "GET" && /\/make\/thm-[\w-]+$/.test(r.url())) return void onRead(r);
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

  const WORDS = { id: "words", kind: "text", name: "The words", text: "WWWWWW", font: "Anton", weight: 400, size: 200, colour: "#ffffff", align: "left", valign: "top", line: 1, x: 0, y: 0, w: 100, h: 28 };
  /** Puts a design on the first concept and opens the page on it. */
  const begin = async (layers: object[]) => {
    const { id, concepts } = await project();
    expect(await send("PUT", `/api/video/thumbnails/make/${id}/concepts/${concepts[0].id}`, { design: { ground: "#101010", layers }, from: concepts[0].current, said: "Set up" })).toBe(200);
    await page.reload({ waitUntil: "networkidle2" });
    await board();
  };
  /** Chooses a part in the list and moves it with the arrow keys. */
  const nudge = async (part: string, times: number) => {
    await press(part);
    await (await board()).focus();
    for (let i = 0; i < times; i++) await page.keyboard.press("ArrowRight");
  };
  /** Where the page draws a layer, from the left. */
  const leftOf = (id: string) =>
    page.evaluate((id) => {
      const root = [...document.querySelector('[role="group"][aria-label^="Thumbnail:"]')!.querySelectorAll("*")].map((e) => e.shadowRoot).find(Boolean)!;
      return (root.querySelector(`[data-layer="${id}"]`) as HTMLElement).style.left;
    }, id);

  it("saves what is changed after words are taken away, and draws neither the old words nor the old place", { timeout: 120_000 }, async () => {
    await begin([BALL, WORDS]);
    await press("WWWWWW");
    await page.click(".panel textarea", { count: 3 });
    await page.keyboard.press("Backspace");
    await shows("The words (empty)");
    await nudge("The ball", 10);
    await eventually(async () => expect((await design()).layers).toMatchObject([{ x: 40 }, { text: "" }]));
    await page.reload({ waitUntil: "networkidle2" });
    await shows("The words (empty)");
    const { id, concepts } = await project();
    const bytes = await page.evaluate(async (url) => [...new Uint8Array(await (await fetch(url, { headers: { "x-creatorbrio-request": "studio" } })).arrayBuffer())], `/api/video/thumbnails/make/${id}/concepts/${concepts[0].id}/picture?width=1280&format=png`);
    const data = await sharp(new Uint8Array(bytes)).resize(320, 180).removeAlpha().raw().toBuffer();
    const at = (x: number, y: number) => data[(Math.round((y / 100) * 180) * 320 + Math.round((x / 100) * 320)) * 3];
    // Nothing of the words, which stood across the top; the ball where it is now, and not where it was.
    expect(Math.max(...data.subarray(0, 40 * 320 * 3))).toBeLessThan(40);
    expect([at(34, 50) < 40, at(75, 50) > 215]).toEqual([true, true]);

    // Words typed into a hidden part are kept too, with nothing to measure them by.
    await press("The words (empty)");
    await press("Hide The words");
    await page.type(".panel textarea", "BACK");
    await eventually(async () => expect((await design()).layers[1]).toMatchObject({ text: "BACK", hidden: true, size: 200 }));
    await press("Show The words");
    await eventually(async () => expect((await design()).layers[1]).not.toHaveProperty("hidden"));
    expect(problems).toEqual([]);
  });

  it("measures words again when their letters are changed by hand", { timeout: 120_000 }, async () => {
    const size = async () => {
      const words = (await design()).layers[0];
      return words.kind === "text" ? words.size : 0;
    };
    await begin([{ ...WORDS, text: "rrrrrrrrrr", w: 50, h: 50 }]);
    await press("rrrrrrrrrr");
    await press("Fill its space");
    await eventually(async () => expect(await size()).not.toBe(200));
    const filled = await size();
    // Capitals are wider than these letters in any font.
    await page.locator("::-p-text(Letters)").click();
    await page.locator('::-p-aria([name="Capitals"][role="checkbox"])').click();
    await eventually(async () => expect(await size()).toBeLessThan(filled));
  });

  it("puts a picture that arrives late into the design as it is by then", { timeout: 120_000 }, async () => {
    await begin([BALL]);
    let release: (() => void) | undefined;
    onPicture = () => new Promise<void>((resolve) => void (release = resolve));
    await press("Add a part");
    await choose("A picture");
    await shows("Choose a picture");
    await (await page.$('input[aria-label="Pictures from this computer"]'))!.uploadFile(path.join(files, "bench.jpg") as "x");
    await eventually(async () => expect(release).toBeDefined());
    onPicture = async () => {};
    // The person goes on with the design meanwhile.
    await page.keyboard.press("Escape");
    await nudge("The ball", 5);
    await eventually(async () => expect((await ball()).x).toBe(35));
    release!();
    await eventually(async () => expect((await design()).layers).toMatchObject([{ id: "ball", x: 35 }, { kind: "picture" }]));
  });

  it("asks for the file only when what the page shows is stored, also what changes while that is being saved", { timeout: 120_000 }, async () => {
    await begin([BALL]);
    let arrive: (() => void) | undefined;
    onPicture = () => new Promise<void>((resolve) => void (arrive = resolve));
    await press("Add a part");
    await choose("A picture");
    await shows("Choose a picture");
    await (await page.$('input[aria-label="Pictures from this computer"]'))!.uploadFile(path.join(files, "bench.jpg") as "x");
    await eventually(async () => expect(arrive).toBeDefined());
    onPicture = async () => {};
    await page.keyboard.press("Escape");
    await unveiled();

    const releases: (() => void)[] = [];
    onSave = () => new Promise((resolve) => void releases.push(() => resolve("through")));
    await nudge("The ball", 1);
    await eventually(async () => expect(releases).toHaveLength(1));
    // Moved once more while the first move is still being saved.
    await page.keyboard.press("ArrowRight");
    await press("Download");
    let asked: number | undefined;
    onDownload = async () => void (asked = (await design()).layers.length);
    await press("Download: Small");
    releases[0]();
    // What the download itself is saving is on its way, and the picture arrives.
    await eventually(async () => expect(releases).toHaveLength(2));
    onSave = async () => "through";
    arrive!();
    await page.waitForFunction(() => [...document.querySelector('[role="group"][aria-label^="Thumbnail:"]')!.querySelectorAll("*")].some((e) => e.shadowRoot?.querySelectorAll("[data-layer]").length === 2));
    releases[1]();
    await shows("Downloaded ");
    expect(asked).toBe(2);
    onDownload = async () => {};
    await page.keyboard.press("Escape");
  });

  it("is not taken back by an answer that was on its way while it was changed", { timeout: 120_000 }, async () => {
    await begin([BALL]);
    const { id } = await project();
    const at = `/api/video/thumbnails/make/${id}`;
    // Something is being worked on elsewhere, so the page reads the project again and again.
    expect(await send("POST", `${at}/concepts`, {})).toBe(201);
    const file = path.join(app.dataDir, "thumbnail-projects", `${id}.json`);
    const stored = JSON.parse(await readFile(file, "utf-8")) as Project;
    await writeFile(file, JSON.stringify({ ...stored, talk: [{ id: "turn-elsewhere", conceptId: stored.concepts[1].id, words: "Larger", state: "working", said: "", touched: [], at: stored.updatedAt, pid: process.pid }] }));
    await page.reload({ waitUntil: "networkidle2" });
    await board();
    const old = await page.evaluate(async (url) => (await fetch(url, { headers: { "x-creatorbrio-request": "studio" } })).text(), at);
    const held: HTTPRequest[] = [];
    onRead = (request) => void held.push(request);
    await eventually(async () => expect(held).toHaveLength(1));
    await nudge("The ball", 5);
    await eventually(async () => expect((await ball()).x).toBe(35));
    await sleep(300);
    // The reading that was asked before the change now answers with what was there then.
    await held[0].respond({ status: 200, contentType: "application/json", body: old });
    await eventually(async () => expect(held).toHaveLength(2));
    expect(await leftOf("ball")).toBe("448px");
    onRead = null;
    await held[1].continue();
    await writeFile(file, JSON.stringify({ ...(await project()), talk: [] }));
    expect(await send("POST", `${at}/concepts/${stored.concepts[1].id}`, { action: "remove" })).toBe(200);
  });

  it("keeps a change that came from elsewhere while a part was being dragged", { timeout: 120_000 }, async () => {
    await begin([BALL]);
    const { id } = await project();
    const at = `/api/video/thumbnails/make/${id}`;
    // Something is being worked on elsewhere, so the page reads the project again and again.
    expect(await send("POST", `${at}/concepts`, {})).toBe(201);
    const file = path.join(app.dataDir, "thumbnail-projects", `${id}.json`);
    const stored = JSON.parse(await readFile(file, "utf-8")) as Project;
    await writeFile(file, JSON.stringify({ ...stored, talk: [{ id: "turn-elsewhere", conceptId: stored.concepts[1].id, words: "Larger", state: "working", said: "", touched: [], at: stored.updatedAt, pid: process.pid }] }));
    await page.reload({ waitUntil: "networkidle2" });
    const box = (await (await board()).boundingBox())!;
    const place = (x: number) => [box.x + (box.width * x) / 100, box.y + box.height / 2] as const;
    // Alt, so that nothing snaps.
    await page.keyboard.down("Alt");
    await page.mouse.move(...place(50));
    await page.mouse.down();
    await page.mouse.move(...place(60), { steps: 3 });
    const now = (await project()).concepts[0];
    const read = page.waitForResponse(async (r) => r.request().method() === "GET" && r.url().endsWith(`/make/${id}`) && (await r.text()).includes("#aa0000"), { timeout: 30_000 });
    expect(await send("PUT", `${at}/concepts/${now.id}`, { design: { ground: "#aa0000", layers: currentOf(now)!.design.layers }, from: now.current, said: "From elsewhere" })).toBe(200);
    await read;
    await sleep(100);
    await page.mouse.move(...place(70), { steps: 3 });
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await eventually(async () => expect((await ball()).x).toBeCloseTo(50, 0));
    expect((await design()).ground).toBe("#aa0000");
    await writeFile(file, JSON.stringify({ ...(await project()), talk: [] }));
    expect(await send("POST", `${at}/concepts/${stored.concepts[1].id}`, { action: "remove" })).toBe(200);
  });

  it("offers to make or add a concept again when the only one was removed", { timeout: 120_000 }, async () => {
    await page.reload({ waitUntil: "networkidle2" });
    await press("More for this thumbnail");
    await choose("Remove it");
    await press("Remove");
    await shows("There is no thumbnail here yet.");
    await unveiled();
    await shot("thumbnail-no-concept");
    await press("Make concepts");
    await shows("Different reasons to click");
    await page.keyboard.press("Escape");
    await press("An empty picture");
    await shows("Nothing on it yet");
    expect((await project()).concepts).toHaveLength(1);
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

  it("keeps what was typed when a template is chosen, and begins one project however often it is tried", { timeout: 120_000 }, async () => {
    const projects = async () => (await readdir(path.join(app.dataDir, "thumbnail-projects"))).filter((f) => f.startsWith("thm-")).length;
    expect(await projects()).toBe(0);
    await unveiled();
    const title = 'input[aria-label="Title, if you have one"]';
    await page.type(title, "Kept while choosing");
    const broken = path.join(files, "broken.png");
    await writeFile(broken, "not a picture");
    await (await page.$('input[aria-label="Pictures"]'))!.uploadFile(broken as "x");
    await shows("broken.png");
    await page.click('section[aria-labelledby="your-templates"] li button');
    await shows("Template ");
    await shows("broken.png");
    expect(await page.$eval(title, (e) => (e as HTMLInputElement).value)).toBe("Kept while choosing");

    for (let i = 0; i < 2; i++) {
      const refused = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/pictures"), { timeout: 20_000 });
      await press("Make thumbnails");
      expect((await refused).ok()).toBe(false);
      await page.waitForSelector('[role="alert"]');
    }
    expect(await projects()).toBe(1);
    await press("Remove broken.png");
    await press("Make thumbnails");
    await page.waitForSelector('[aria-label="Name of the project"]');
    expect(await projects()).toBe(1);
    expect(problems).toEqual([]);
  });

  it("leaves what was made where the answer was lost, and asks nothing twice", { timeout: 120_000 }, async () => {
    const folder = path.join(app.dataDir, "thumbnail-projects");
    const ids = async () => (await readdir(folder)).filter((f) => f.startsWith("thm-") && f.endsWith(".json")).map((f) => f.slice(0, -5));
    const one = async (id: string) => JSON.parse(await readFile(path.join(folder, `${id}.json`), "utf-8")) as Project;
    const title = 'input[aria-label="Title, if you have one"]';
    const asked: string[] = [];
    const note = (r: HTTPRequest) => void (r.method() === "POST" && asked.push(new URL(r.url()).pathname.split("/").at(-1)!));
    page.on("request", note);
    const open = async (words: string) => {
      await page.goto(`${app.url}/studio?section=thumbnails`, { waitUntil: "networkidle2" });
      await page.type(title, words);
      return ids();
    };
    const fresh = async (before: string[]) => (await ids()).filter((id) => !before.includes(id));

    // The empty picture is added, the answer is lost, and one word more is typed.
    let before = await open("Lost on the way");
    lose = /\/concepts$/;
    await press("Or begin with an empty picture");
    await page.waitForSelector('[role="alert"]');
    const [first] = await fresh(before);
    expect((await one(first)).concepts).toHaveLength(1);
    await page.type(title, " again");
    await press("Make thumbnails");
    await page.waitForSelector('[aria-label="Name of the project"]');
    expect((await one(first)).concepts).toHaveLength(1);
    expect(await fresh(before)).toHaveLength(2);

    // The making is begun, the answer is lost, and the same is pressed again: that project is opened.
    before = await open("Lost while making");
    await (await page.$('input[aria-label="Pictures"]'))!.uploadFile(path.join(files, "bench.jpg") as "x");
    await shows("bench.jpg");
    lose = /\/work$/;
    await press("Make thumbnails");
    await page.waitForSelector('[role="alert"]');
    const sent = [...asked];
    await press("Make thumbnails");
    await page.waitForSelector('[aria-label="Name of the project"]');
    expect(asked).toEqual(sent);
    const [second, ...others] = await fresh(before);
    expect(others).toEqual([]);
    expect(page.url()).toContain(second);
    page.off("request", note);
  });
});
