/**
 * The Thumbnail Library in the built app (#609): pictures are added in the
 * page, a study that cannot run says so and can go on, and what was learned is
 * browsed, corrected, compared, preferred and opened as a template that keeps
 * its changes. Neither YouTube nor Claude is reached.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Pattern, Template, ThumbnailReference } from "@/lib/video/thumbnails/types";
import { appBrowser, appBrowserTestMissing, inCi } from "./helpers/app-browser";
import { startBuiltApp, type BuiltApp } from "./helpers/studio-app";
import { drawn } from "./helpers/thumbnail-stand-ins";

const MISSING = appBrowserTestMissing();
const SHOTS = process.env.CREATORBRIO_TEST_SCREENSHOTS;
const AT = "2026-12-01T00:00:00.000Z";

const pattern = (id: string, name: string, over: Partial<Pattern> = {}): Pattern => ({
  id, name, family: "Contrast", what: `${name}, for any subject.`, why: "It leaves a question open.", make: "Choose one thing and leave the rest out.", avoid: "When the video does not answer it.", title: "It names what the picture leaves out.", fits: ["explainer"],
  layout: [{ role: "subject", x: 5, y: 10, w: 40, h: 80, note: "One object" }, { role: "headline", x: 50, y: 20, w: 45, h: 30, note: "Two words" }],
  preference: null, createdAt: AT, updatedAt: AT, ...over,
});

describe.skipIf(MISSING !== null && !inCi)(`the Thumbnail Library in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let files: string;
  const problems: string[] = [];

  const open = (query = "") => page.goto(`${app.url}/studio?section=thumbnails${query}`, { waitUntil: "networkidle2" });
  const press = (name: string) => page.locator(`::-p-aria([name="${name}"][role="button"])`).setTimeout(20_000).click();
  const shows = (text: string) =>
    page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: 20_000 }, text).catch(async () => {
      throw new Error(`"${text}" was not shown; the page says: ${await page.evaluate(() => document.body.innerText)}`);
    });
  const at = (name: string) => path.join(app.dataDir, "thumbnail-library", `${name}.json`);
  const read = async <T>(name: string) => (JSON.parse(await readFile(at(name), "utf-8")) as { items: T[] }).items;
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

  beforeAll(async () => {
    files = await mkdtemp(path.join(tmpdir(), "thumbnails-e2e-"));
    app = await startBuiltApp({ claudeStub: true });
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

  it("is a section of its own, says what it understood, and keeps pictures whose study could not run", { timeout: 120_000 }, async () => {
    await page.goto(`${app.url}/studio`, { waitUntil: "networkidle2" });
    await page.locator('::-p-aria([name="Thumbnails"][role="link"])').click();
    await shows("What should it learn from?");
    await page.type("#learn-from", "https://example.com/a.jpg");
    await shows("This is not the address of a YouTube video or channel");
    expect(await page.$eval('form button[type="submit"]', (b) => (b as HTMLButtonElement).disabled)).toBe(true);

    const paths = await Promise.all([1, 2, 3].map(async (n) => {
      const file = path.join(files, `mine-${n}.jpg`);
      await writeFile(file, await drawn(n));
      return file;
    }));
    await (await page.$('input[aria-label="Pictures to study"]'))!.uploadFile(...(paths as [string]));
    await shows("Go on");
    expect(await read<ThumbnailReference>("references")).toHaveLength(3);
  });

  it("is browsed, corrected, compared and preferred", { timeout: 120_000 }, async () => {
    const references = await read<ThumbnailReference>("references");
    references.forEach((r, i) => Object.assign(r, { problem: null, patterns: i < 2 ? ["pat-1"] : ["pat-2"], study: { idea: `Idea ${i + 1}`, promise: "An answer", draws: "It is odd", title: { relation: "completes", how: "Each says half" }, text: { words: i, role: i ? "label" : "none" }, people: i, feeling: "curious", composition: "object_alone", field: "explainer", small: "clear" } }));
    await writeFile(at("references"), JSON.stringify({ items: references }));
    await writeFile(at("patterns"), JSON.stringify({ items: [pattern("pat-1", "One lone object"), pattern("pat-2", "Two rivals", { why: "", make: "", avoid: "", title: "", layout: [] }), pattern("pat-3", "Two opponents")] }));

    await open();
    await shows("Single ideas");
    await shows("Contrast · 2 references");
    await shot("thumbnails-patterns");
    await page.type("#thumbnail-search", "rivals");
    await page.waitForFunction(() => !document.body.innerText.includes("One lone object, for any"));

    await open("&view=references");
    await press("No text");
    await shows("1 picture.");
    await press("No text");
    await press("Compare");
    for (const card of (await page.$$('ul[aria-label="References"] button')).slice(0, 2)) await card.click();
    await press("Compare them");
    await shows("What it promises");
    await shows("Idea 2");
    await shot("thumbnails-compare");

    await open(`&reference=${references[0].id}`);
    await press("Correct: The idea");
    await page.keyboard.type(" put right");
    await press("Save");
    await eventually(async () => expect((await read<ThumbnailReference>("references"))[0]).toMatchObject({ corrected: ["idea"], study: { idea: expect.stringContaining("put right") } }));
    await press("Discard");
    await eventually(async () => expect((await read<ThumbnailReference>("references"))[0].verdict).toBe("discarded"));

    await open("&pattern=pat-1");
    await press("Prefer it");
    await eventually(async () => expect((await read<Pattern>("patterns"))[0].preference).toBe("preferred"));

    // Joined, what a brand thinks of it goes along, and the app knows it at once: an older copy, saved, would undo it.
    await open("&pattern=pat-3");
    const brand = 'section[aria-labelledby="brands-think"] select';
    await page.waitForSelector(brand);
    await page.select(brand, "prefer");
    await eventually(async () => expect(await page.$eval(brand, (s) => (s as HTMLSelectElement).value)).toBe("prefer"));
    await page.select('select[aria-label="It is the same as"]', "pat-2");
    await press("Join them");
    await page.waitForFunction(() => document.querySelector("h1")?.textContent === "Two rivals", { timeout: 20_000 });
    expect(await page.$eval(brand, (s) => (s as HTMLSelectElement).value)).toBe("prefer");
  });

  it("opens a layout as a template that is changed by hand and by keyboard, and stays changed", { timeout: 120_000 }, async () => {
    await open("&pattern=pat-1");
    await press("Open as a template");
    await shows("CreatorBrio does not make a finished thumbnail from it yet.");
    const stored = async () => (await read<Template>("templates"))[0];
    const headline = async () => (await stored()).parts.find((p) => p.role === "headline")!;
    const words = await page.waitForSelector('button[aria-label^="Words"]');
    const box = (await words!.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 20, box.y + 120, { steps: 4 });
    await page.mouse.up();
    await eventually(async () => expect((await headline()).y).toBeGreaterThan(30));
    const y = (await headline()).y;
    await words!.focus();
    await page.keyboard.press("ArrowDown");
    await eventually(async () => expect((await headline()).y).toBeCloseTo(y + 1, 1));
    await page.locator("textarea").fill("It fell");
    await eventually(async () => expect((await headline()).text).toBe("It fell"));
    await shot("thumbnails-template");
    await page.reload({ waitUntil: "networkidle2" });
    await shows("It fell");
  });

  it("fits a narrow window, and never ran into an error", { timeout: 120_000 }, async () => {
    await page.setViewport({ width: 420, height: 900 });
    for (const query of ["", "&view=references", "&view=collections", "&pattern=pat-1", `&reference=${(await read<ThumbnailReference>("references"))[1].id}`]) {
      await open(query);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), query).toBeLessThanOrEqual(0);
    }
    await shot("thumbnails-narrow");
    expect(problems).toEqual([]);
  });
});
