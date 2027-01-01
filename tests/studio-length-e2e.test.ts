/**
 * Choosing how long a video is, in a browser against the production build
 * (#558): a length and a range typed in the creative direction screen reach
 * the video's brief as its target, the next video starts from that length and
 * not from that range, a length the other platform cannot have is said and
 * held rather than replaced, and a quick choice still works in one step. What
 * was stored is read through the API. The Claude CLI refuses every call, so a
 * started run stops at once and nothing is spent.
 *
 * Skipped without Chromium or an up-to-date production build (run
 * `npm run build` first).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import puppeteer, { type Browser, type ElementHandle, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { chromiumPath } from "./helpers/native-pdf";
import { builtAppMissing, startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const CHROMIUM = chromiumPath();
const MISSING = (CHROMIUM ? null : "Chromium is not installed") ?? builtAppMissing();

describe.skipIf(MISSING)(`how long a video is, in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let key = "";

  const byName = (name: string) => page.waitForSelector(`::-p-aria(${name})`, { timeout: 30_000 }) as Promise<ElementHandle<Element>>;
  const button = async (name: string) => (await byName(`[name="${name}"][role="button"]`)).click();
  const platform = async (name: string) => (await byName(`[name="${name}"][role="radio"]`)).click();
  const type = async (name: string, value: string) => {
    const field = await byName(`[name="${name}"][role="textbox"]`);
    await field.click({ count: 3 });
    await page.keyboard.press("Backspace");
    await field.type(value);
  };
  const value = (selector: string) => page.$eval(selector, (e) => (e as HTMLInputElement | HTMLSelectElement).value);
  const says = (text: string) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: 30_000 }, text);
  const begin = async () => {
    await page.goto(`${app.url}/studio`, { waitUntil: "networkidle0" });
    await button("From a topic");
    await (await byName('[name="Creative direction"][role="textbox"]')).type("Explain why morning light helps you sleep");
  };
  /** Starts the video and gives back the target its brief was stored with. */
  const target = async () => {
    await button("Make this video");
    await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "progress", { timeout: 30_000 });
    const id = new URL(page.url()).searchParams.get("production")!;
    const res = await fetch(`${app.url}/api/video/productions/${id}`, { headers: { "x-creatorbrio-human-key": key } });
    return ((await res.json()) as { production: { brief: { targetDurationMs: unknown } } }).production.brief.targetDurationMs;
  };

  beforeAll(async () => {
    app = await startBuiltApp({ claudeStub: true });
    // The server creates its human key on first use, before it answers.
    await fetch(`${app.url}/api/video/productions`, { headers: { "x-creatorbrio-human-key": "unknown" } });
    key = (await readFile(path.join(app.dataDir, "video-studio.key"), "utf8")).trim();
    browser = await puppeteer.launch({ executablePath: CHROMIUM!, headless: true });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await app?.stop();
  });

  it("keeps a typed length and range to the brief, and starts the next video from the length", { timeout: 120_000 }, async () => {
    await begin();
    await (await byName("Length")).select("custom");
    // The fields open on the length that was chosen, with the keyboard in the first.
    await page.waitForFunction(() => document.activeElement?.id === "video-length-minutes", { timeout: 30_000 });
    expect([await value("#video-length-minutes"), await value("#video-length-seconds")]).toEqual(["10", "0"]);
    await type("Custom length, minutes", "7");
    await type("Custom length, seconds", "30");
    await says("It may run from 6:23 to 8:38");
    await button("Set my own range");
    await page.waitForFunction(() => document.activeElement?.id === "video-at-least-minutes", { timeout: 30_000 });
    await type("At most, minutes", "7");
    await type("At most, seconds", "0");
    await says("The length you chose, 7 minutes 30 seconds, has to be between the shortest and the longest.");
    await type("At most, minutes", "10");
    await says("The script is written for about 8:12, the middle of this range.");
    expect(await target()).toEqual({ min: 383_000, max: 600_000 });

    await begin();
    expect(await value("#video-length")).toBe("custom");
    expect([await value("#video-length-minutes"), await value("#video-length-seconds")]).toEqual(["7", "30"]);
    expect(await page.$("#video-at-least-minutes")).toBeNull();
  });

  it("holds a length the platform cannot have, says what it can, and takes a quick choice in one step", { timeout: 120_000 }, async () => {
    await begin();
    await platform("Instagram Reel");
    const refusal = "7 minutes 30 seconds is too long. An Instagram Reel can be 15 to 90 seconds long.";
    await says(refusal);
    await button("Make this video");
    await page.waitForFunction((t) => document.querySelector('[role="alert"]')?.textContent === t, { timeout: 30_000 }, refusal);
    expect(new URL(page.url()).searchParams.get("view")).not.toBe("progress");
    expect(await value("#video-length-minutes")).toBe("7");

    // Back on the first platform the length is as it was left, and the refusal is gone.
    await platform("YouTube");
    await page.waitForFunction(() => !document.querySelector('aside [role="alert"]'), { timeout: 30_000 });
    await says("It may run from 6:23 to 8:38");

    await platform("Instagram Reel");
    await (await byName("Length")).select("30");
    await page.waitForFunction(() => !document.getElementById("video-length-minutes"), { timeout: 30_000 });
    expect(await target()).toEqual({ min: 26_000, max: 35_000 });
  });

  it("takes the longest quick choice, 30 minutes, with all its room below it", { timeout: 120_000 }, async () => {
    await begin();
    await platform("YouTube");
    await (await byName("Length")).select("1800");
    await says("It may run from 25:30 to 30:00");
    expect(await target()).toEqual({ min: 1_530_000, max: 1_800_000 });
  });
});
