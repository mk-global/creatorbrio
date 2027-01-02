/**
 * What a brand's videos taught about its motion graphics, in the built app
 * (#531): a creator who corrected two videos the same way reads on the Brands
 * screen what the next one starts with and from which videos that comes, keeps
 * one, changes one and removes the others, and finds it so after a reload and
 * in the next video. The videos are made through the engine; no model is asked.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ProductionStore } from "@/lib/video/production/store";
import type { Brand } from "@/types/brand";
import type { Production } from "@/types/production";
import { appBrowser, appBrowserTestMissing, inCi } from "./helpers/app-browser";
import { graphicsVideo, learnedGraphic, remove, set } from "./helpers/graphics-videos";
import { startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const MISSING = appBrowserTestMissing();
/** Where to keep pictures of the screens, when they are wanted. */
const SHOTS = process.env.CREATORBRIO_TEST_SCREENSHOTS;
const FIELDS = "fieldset:has(> #playbook-graphics-hint)";
const [ONE, TWO] = ["Why the old lighthouse turns the other way", "The harbour that moved in one night, and who noticed first"];

describe.skipIf(MISSING !== null && !inCi)(`what a brand's videos taught in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let brand: Brand;
  /** One whose videos have names that cannot be broken, and one without videos. */
  let long: Brand;
  let plain: Brand;
  const problems: string[] = [];

  /** Opens the brand's screen; resolves once what was taught is read. */
  const open = async (id: string) => {
    await page.goto(`${app.url}/brands/${id}`, { waitUntil: "networkidle0" });
    await page.waitForSelector(FIELDS);
  };
  /** What is offered from the videos the person studied, apart from what their own taught. */
  const OFFERED = `ul[aria-label="From the videos you studied"] li`;
  /** Each preference that is told, as its sentence and what can be done or was. */
  const LEARNED = 'ul[aria-labelledby="playbook-graphics-learned"] li';
  const told = (rows = LEARNED) => page.$$eval(rows, (rows) => rows.map((row) => [...row.children].map((part) => (part as HTMLElement).innerText.replace(/\s+/g, " ").trim())));
  const press = async (row: string, name: string) => {
    const button = await page.waitForFunction((r, n) => [...document.querySelectorAll('fieldset ul li')].find((li) => li.textContent!.includes(r))?.querySelectorAll("button").values().find((b) => b.innerText === n), { timeout: 20_000 }, row, name);
    await (button.asElement() as unknown as { click(): Promise<void> }).click();
  };
  const value = (key: string) => page.$eval(`#playbook-graphics-${key}`, (e) => (e as HTMLSelectElement).value);
  const checked = (kind: string) => page.$eval(`#playbook-graphics-kind-${kind}`, (e) => (e as HTMLInputElement).checked);
  const focused = () => page.evaluate(() => document.activeElement?.id);
  const save = async () => {
    await page.locator('::-p-aria([name="Save brand"][role="button"])').click();
    await page.waitForFunction(() => location.pathname === "/brands", { timeout: 20_000 });
  };
  const stored = async (id = brand.id) => (JSON.parse(await readFile(path.join(app.dataDir, "brands.json"), "utf-8")) as { brands: Brand[] }).brands.find((b) => b.id === id)!.playbook;
  const shot = async (name: string, part = FIELDS) => {
    if (!SHOTS) return;
    await mkdir(SHOTS, { recursive: true });
    await (await page.$(part))!.screenshot({ path: path.join(SHOTS, `${name}.png`) as `${string}.png` });
  };
  /** Starts a video for the brand as the Studio's page does, and gives the preferences it was made with. */
  const next = () =>
    page.evaluate(async (brandId) => {
      const ask = async (at: string, body?: unknown) => (await fetch(at, { method: body ? "POST" : "GET", headers: { "x-creatorbrio-request": "studio", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
      const { productionId } = await ask("/api/video/autopilot", { instruction: "Where the path ends", format: "youtube", brandId, narration: false });
      return (await ask(`/api/video/productions/${productionId}`)).production.brief.playbook as Production["brief"]["playbook"];
    }, brand.id);

  beforeAll(async () => {
    app = await startBuiltApp({ claudeStub: true });
    const create = async (name: string) => (await (await fetch(`${app.url}/api/brands`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) })).json()) as Brand;
    [brand, long, plain] = [await create("Second Look"), await create("Far Shore"), await create("Plain")];
    const store = new ProductionStore({ root: path.join(app.dataDir, "video") });
    for (const [i, name] of [ONE, TWO].entries()) {
      const video = graphicsVideo({ id: `taught-${i}`, name, brandId: brand.id, hour: i, graphics: ["lower-third", "statistic", "quote"] });
      const { status } = await store.create(remove(set(video, 1, { speed: 1.4, scale: 1.2 }), 3));
      expect(status).toBe("applied");
    }
    for (const [i, name] of ["harbour_", "lighthouse_"].entries()) {
      const video = graphicsVideo({ id: `long-${i}`, name: name.repeat(12).slice(0, 90), brandId: long.id, hour: i, graphics: ["lower-third"] });
      expect((await store.create(set(video, 1, { speed: 1.4 }))).status).toBe("applied");
    }
    await mkdir(path.join(app.dataDir, "motion-graphics"), { recursive: true });
    for (const [i, name] of ["Slow tide.mp4", "Quiet pier.mp4"].entries()) {
      await writeFile(path.join(app.dataDir, "motion-graphics", `graphic-${i}.json`), JSON.stringify(learnedGraphic(i, name, "calm")));
    }
    browser = await puppeteer.launch({ executablePath: appBrowser()!, headless: true, args: ["--no-sandbox"] });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000 });
    page.on("pageerror", (e) => problems.push(String(e)));
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await app?.stop();
  });

  it("is told in sentences, is in use until it is changed, and is stored by the ordinary save", { timeout: 180_000 }, async () => {
    const videos = `“${TWO}” and “${ONE}”`;
    const ways = "Keep Change Remove";
    const sentences = [
      `New videos start with faster graphics, because you sped them up in ${videos}.`,
      `New videos start with larger graphics over the film, because you made them larger in ${videos}.`,
      `Graphics of the kind Quotes are no longer chosen, because you deleted every one in ${videos}.`,
    ];
    await open(brand.id);
    expect(await told()).toEqual(sentences.map((s) => [s, ways]));
    expect(await told(OFFERED)).toEqual([["The last two videos you studied for graphics, “Quiet pier.mp4” and “Slow tide.mp4”, both gave graphics of calm energy. Prefer that for this brand?", "Prefer it No"]]);
    // The fields show what a new video starts with, and nothing is stored for having been learned.
    expect([await value("pace"), await value("size"), await value("energy"), await checked("quote"), await checked("title")]).toEqual(["faster", "larger", "any", false, true]);
    expect(await stored()).toBeUndefined();
    expect(await next()).toEqual({ graphics: { pace: "faster", size: "larger", kinds: { quote: "never" } } });
    await shot("ui-learned-wide");
    for (const width of [768, 390, 320]) {
      await page.setViewport({ width, height: 2_400 });
      await shot(`ui-learned-${width}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `at ${width}px`).toBeLessThanOrEqual(width);
    }
    await page.setViewport({ width: 1440, height: 1000 });

    // By the keyboard, which can be seen where it goes.
    await page.focus(`${LEARNED} button`);
    await page.keyboard.press("Enter");
    await page.waitForFunction((row) => document.activeElement === document.querySelector(row), {}, LEARNED);
    expect(await page.$eval(LEARNED, (row) => getComputedStyle(row).outlineStyle)).toBe("solid");
    await press("larger graphics over the film", "Change");
    expect(await focused()).toBe("playbook-graphics-size");
    await shot("ui-learned-change");
    await page.select("#playbook-graphics-size", "smaller");
    await press("of the kind Quotes", "Remove");
    expect(await checked("quote")).toBe(true);
    await press("calm energy", "No");
    // The keyboard stays with the row its button was in.
    await page.waitForFunction(() => document.activeElement?.textContent?.includes("calm energy"));
    expect([...(await told()), ...(await told(OFFERED))].map((row) => row[1])).toEqual(["Kept when you save the brand.", "Changed when you save the brand.", "Removed when you save the brand.", "Not asked again when you save the brand."]);
    expect([await value("pace"), await value("size"), await value("energy")]).toEqual(["faster", "smaller", "any"]);
    await shot("ui-learned-chosen");
    expect(await stored()).toBeUndefined();
    await save();

    // What was removed stays removed, although the videos still say the same.
    const own = { graphics: { pace: "faster", size: "smaller", energy: "any", kinds: { quote: "allowed" } } };
    expect(await stored()).toEqual(own);
    await open(brand.id);
    await page.waitForFunction((at) => document.querySelector(at)!.textContent!.includes("When you delete every one of a kind chosen for two videos, new videos start that way. What you set here comes first, so your videos no longer change that."), { timeout: 20_000 }, FIELDS);
    expect([...(await told()), ...(await told(OFFERED))]).toEqual([]);
    expect([await value("pace"), await value("size"), await checked("quote")]).toEqual(["faster", "smaller", true]);
    await shot("ui-learned-none");
    expect(await next()).toEqual(own);
    expect(problems).toEqual([]);
  });

  it("fits however long a video's name is, with its buttons in reach", { timeout: 60_000 }, async () => {
    for (const width of [1440, 320]) {
      await page.setViewport({ width, height: 1000 });
      await open(long.id);
      await page.waitForSelector(LEARNED);
      await shot(`ui-learned-long-${width}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `at ${width}px`).toBeLessThanOrEqual(width);
      const covered = await page.$$eval(`${LEARNED} button`, (buttons) =>
        buttons.filter((b) => {
          b.scrollIntoView({ block: "center" });
          const { left, top, width, height } = b.getBoundingClientRect();
          return !b.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        }).length);
      expect(covered, `at ${width}px`).toBe(0);
    }
    await page.setViewport({ width: 1440, height: 1000 });
  });

  it("is not stopped by a setting that was tried and put back", { timeout: 60_000 }, async () => {
    // What is offered of an energy is left alone, and nothing else is told of a brand without videos.
    await open(plain.id);
    const how = "When you change the pace or size of the graphics chosen for two videos the same way, or delete every one of a kind in both, new videos start that way.";
    await page.waitForFunction((at, text) => document.querySelector(at)!.textContent!.includes(text), { timeout: 20_000 }, FIELDS, how);
    expect(await told()).toEqual([]);
    expect(await told(OFFERED)).toHaveLength(1);
    for (const key of ["pace", "size"]) for (const to of [key === "pace" ? "faster" : "larger", "as-designed"]) await page.select(`#playbook-graphics-${key}`, to);
    for (const to of [false, true]) {
      await page.locator("label:has(#playbook-graphics-kind-quote)").click();
      expect(await checked("quote")).toBe(to);
    }
    expect(await page.$eval(FIELDS, (e) => e.textContent)).toContain(how);
    await shot("ui-learned-plain");
    await save();
    expect(await stored(plain.id)).toBeUndefined();
  });

  it("is said where a video is started, also for a brand without a playbook, and can be left out there", { timeout: 90_000 }, async () => {
    const start = async (id: string) => {
      await page.goto(`${app.url}/studio?create=topic`, { waitUntil: "networkidle0" });
      await page.waitForSelector("#video-brand");
      await page.select("#video-brand", id);
    };
    const panel = () => page.$eval('aside[aria-label="Production settings"]', (e) => (e as HTMLElement).innerText);
    await start(plain.id);
    await page.waitForFunction(() => document.body.innerText.includes("None yet. Set one up"), { timeout: 20_000 });
    await page.select("#video-brand", long.id);
    await page.waitForFunction(() => document.body.innerText.includes("Used for this video"), { timeout: 20_000 });
    await page.evaluate(() => [...document.querySelectorAll("summary")].find((s) => s.innerText.includes("See what it says"))!.click());
    expect(await panel()).toMatch(/Motion graphics, learned from your videos\s+Faster than designed\./);
    await shot("ui-learned-studio", 'aside[aria-label="Production settings"]');
    /** Presses Make this video and gives the playbook the video was made with. */
    const generate = async () => {
      await page.locator("textarea").fill("Why the light turns");
      const answer = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/video/director" && r.request().method() === "POST");
      await page.locator('::-p-aria([name="Make this video"][role="button"])').click();
      const { productionId } = (await (await answer).json()) as { productionId: string };
      return page.evaluate(async (id) => (await (await fetch(`/api/video/productions/${id}`, { headers: { "x-creatorbrio-request": "studio" } })).json()).production.brief.playbook, productionId);
    };
    expect(await generate()).toEqual({ graphics: { pace: "faster" } });
    await start(long.id);
    await page.waitForFunction(() => document.body.innerText.includes("Used for this video"), { timeout: 20_000 });
    await page.locator("::-p-xpath(//label[contains(., 'Used for this video')])").click();
    await page.waitForFunction(() => document.body.innerText.includes("Only what you write here is followed."), { timeout: 20_000 });
    expect(await generate()).toBeUndefined();
    expect(problems).toEqual([]);
  });

  it("is one quiet line while the videos are read and when they cannot be, and the rest of the brand is there to edit", { timeout: 60_000 }, async () => {
    await page.setRequestInterception(true);
    // The line may be there before the page has asked, so what is answered is waited for.
    let asked: (answer: () => void) => void = () => {};
    const answer = new Promise<() => void>((resolve) => (asked = resolve));
    page.on("request", (r) => {
      if (/^\/api\/brands\/[^/]+\/graphics$/.test(new URL(r.url()).pathname)) asked(() => void r.respond({ status: 503, contentType: "application/json", body: '{"error":{"code":"videos_unreadable","message":"not now"}}' }));
      else void r.continue();
    });
    await page.goto(`${app.url}/brands/${brand.id}`);
    await page.waitForFunction((at) => document.querySelector(at)?.textContent!.includes("Reading what your videos teach…"), { timeout: 20_000 }, FIELDS);
    (await answer)();
    await page.waitForFunction((at) => document.querySelector(at)!.textContent!.includes("What your videos teach about this could not be read now."), { timeout: 20_000 }, FIELDS);
    expect(await value("pace")).toBe("faster");
    await page.locator("#bname").fill("Second Look Again");
    await save();
    expect(problems).toEqual([]);
  });
});
