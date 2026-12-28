/**
 * A creator sets up an entertainment brand in the built app (#512): fills its
 * Video Playbook from the starter, compares two voices on the same sample,
 * saves the one they choose, finds it all again after a reload and a restart,
 * and sees it applied in Video Studio. The audition routes are answered here,
 * so no provider is reached, and every request that could be charged is
 * counted.
 */
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import puppeteer, { type Browser, type HTTPRequest, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { writeWav } from "@/lib/video/narration/wav";
import { appBrowser, appBrowserTestMissing, inCi } from "./helpers/app-browser";
import { startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const MISSING = appBrowserTestMissing();
/** Where to keep pictures of the screens, when they are wanted. */
const SHOTS = process.env.CREATORBRIO_TEST_SCREENSHOTS;
const TONE = writeWav(Int16Array.from({ length: 24_000 }, (_, i) => Math.round(Math.sin(i / 12) * 4_000)), 24_000);

describe.skipIf(MISSING !== null && !inCi)(`a brand's voice and playbook in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  const prepared = new Map<string, Record<string, unknown>>();
  /** Requests that could be charged: those that carry the cost the person agreed to. */
  const paid: Array<Record<string, unknown>> = [];
  let listed = 0;
  const problems: string[] = [];

  const answer = (request: HTTPRequest): void => {
    const url = new URL(request.url());
    const json = (body: unknown, status = 200) => void request.respond({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (url.pathname === "/api/status") {
      // As on a computer with both engines set up; the server in this test has no key.
      void fetch(request.url()).then(async (r) => {
        const status = await r.json();
        json({ ...status, narration: { ...status.narration, engines: { elevenlabs: { configured: true }, local: { configured: true, voices: ["af_heart"] } } } });
      });
      return;
    }
    if (url.pathname === "/api/video/narration/voices") {
      listed += 1;
      return json({ local: ["af_heart"], elevenlabs: [{ id: "voice-june", name: "June Hale", about: "british, young" }, { id: "voice-ansel", name: "Ansel", about: "" }], elevenlabsProblem: null });
    }
    if (url.pathname === "/api/video/narration/auditions" && request.method() === "POST") {
      const { agreedCharacters, ...body } = JSON.parse(request.postData() ?? "{}") as Record<string, unknown>;
      const key = JSON.stringify(body);
      const characters = (body.text as string).length;
      if (agreedCharacters === undefined) return json({ plan: { id: "0".repeat(32), characters, prepared: prepared.get(key) ?? null, unsettled: (body.text as string).startsWith("Lost.") ? { at: "2026-12-23T10:00:00.000Z", charged: null } : null } });
      paid.push({ ...body, agreedCharacters });
      const audition = { id: String(paid.length).padStart(32, "0"), engine: body.engine, voiceId: body.voiceId, model: body.model, durationMs: 1000, characters, timed: true, notApplied: [], at: "2026-12-23T10:00:00.000Z" };
      prepared.set(key, audition);
      return json({ audition }, 201);
    }
    if (/^\/api\/video\/narration\/auditions\/\d+\/audio$/.test(url.pathname)) return void request.respond({ status: 200, contentType: "audio/wav", body: TONE });
    void request.continue();
  };

  const open = async (at: string) => page.goto(`${app.url}${at}`, { waitUntil: "networkidle0" });
  const press = (name: string) => page.locator(`::-p-aria([name="${name}"][role="button"])`).setTimeout(20_000).click();
  const pressStarting = async (start: string) => {
    await page.waitForFunction((s) => [...document.querySelectorAll("button")].some((b) => !b.disabled && b.innerText.trim().startsWith(s)), { timeout: 20_000 }, start);
    await page.evaluate((s) => [...document.querySelectorAll("button")].find((b) => b.innerText.trim().startsWith(s))!.click(), start);
  };
  const shows = (text: string) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: 20_000 }, text).catch(async () => {
    throw new Error(`"${text}" was not shown; the page says: ${await page.evaluate(() => document.body.innerText)}`);
  });
  const value = (id: string) => page.$eval(`#${id}`, (e) => (e as HTMLInputElement).value);
  const checked = (kind: string) => page.$eval(`#playbook-graphics-kind-${kind}`, (e) => (e as HTMLInputElement).checked);
  const type = async (id: string, text: string) => page.locator(`#${id}`).fill(text);
  const shot = async (name: string, selector?: string) => {
    if (!SHOTS) return;
    await mkdir(SHOTS, { recursive: true });
    if (selector) await (await page.$(selector))!.screenshot({ path: path.join(SHOTS, `${name}.png`) as `${string}.png` });
    else await page.screenshot({ path: path.join(SHOTS, `${name}.png`) as `${string}.png`, fullPage: true });
  };

  beforeAll(async () => {
    app = await startBuiltApp({ claudeStub: true });
    browser = await puppeteer.launch({ executablePath: appBrowser()!, headless: true, args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000 });
    await page.setRequestInterception(true);
    page.on("request", answer);
    page.on("pageerror", (e) => problems.push(String(e)));
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await app?.stop();
  });

  it("is set up, heard, saved and applied, and only Prepare could ever be charged", { timeout: 180_000 }, async () => {
    await open("/brands/new");
    await type("bname", "Second Look");
    await press("Fill the gaps with the commentary starter");
    expect(await value("playbook-hooks")).toContain("most surprising true thing");
    await shows("255 of narration");
    // The picture shares come with the starter, and say what is left or over (#514).
    await shows("100% in all");
    await type("playbook-pictures-stills", "40");
    await shows("110% in all, 10% over");
    await shows("Fix the playbook to save it: the picture shares add up to 100%, and these add up to 110%.");
    await type("playbook-pictures-moving", "10");
    await shows("95% so far, 5% left");
    await type("playbook-pictures-moving", "15");
    await shows("100% in all");
    await type("playbook-humor", "Bone dry, once a minute.");
    await type("playbook-channel", "Second Look TV");
    // How its motion graphics are (#531): as designed and of every kind until something is chosen, and again once it is put back.
    expect([await value("playbook-graphics-energy"), await value("playbook-graphics-pace"), await value("playbook-graphics-size"), await checked("quote")]).toEqual(["any", "as-designed", "as-designed", true]);
    await page.select("#playbook-graphics-energy", "calm");
    await page.select("#playbook-graphics-pace", "faster");
    for (const kind of ["quote", "list"]) await page.locator(`label:has(#playbook-graphics-kind-${kind})`).click();
    await page.locator("label:has(#playbook-graphics-kind-list)").click();

    // Two of the person's own voices, listed only when asked.
    expect(listed).toBe(0);
    await press("Choose from my voices");
    await page.waitForSelector("select#audition-voice");
    for (const id of ["voice-june", "voice-ansel"]) {
      await page.select("#audition-voice", id);
      await press("Add voice");
      await page.waitForSelector(`[data-voice="${id}"]`);
    }
    await type("voice-voiceId", "");
    await shows("paid characters");
    expect(paid).toHaveLength(0);
    await pressStarting("Prepare: about");
    await shows("Ready, 1 s, billed");
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({ engine: "elevenlabs", voiceId: "voice-june", model: "eleven_v4" });
    // What was agreed to is what the button said.
    expect(paid[0].agreedCharacters).toBe((paid[0].text as string).length);
    await pressStarting("Prepare: about");
    await page.waitForFunction(() => (document.body.innerText.match(/Ready, 1 s, billed/g) ?? []).length === 2, { timeout: 20_000 });
    expect(paid.map((p) => p.voiceId)).toEqual(["voice-june", "voice-ansel"]);
    expect(paid[0].text).toBe(paid[1].text);
    for (let i = 0; i < 2; i++) {
      await press("Play June Hale");
      await page.waitForSelector('::-p-aria([name="Play June Hale"][role="button"])', { timeout: 20_000 });
    }
    await shot("brand-compare-voices", 'section[aria-labelledby="voice"]');
    await pressStarting("Use this voice");
    expect([await value("voice-voiceId"), await value("voice-name"), await value("voice-model")]).toEqual(["voice-june", "June Hale", "eleven_v4"]);
    await shot("brand-playbook", 'section[aria-labelledby="playbook"]');
    await press("Create brand");
    await page.waitForFunction(() => location.pathname === "/brands", { timeout: 20_000 });
    expect(paid).toHaveLength(2);

    const stored = async () => (JSON.parse(await readFile(path.join(app.dataDir, "brands.json"), "utf-8")) as { brands: Array<{ id: string; name: string; narration?: unknown; playbook?: Record<string, unknown> }> }).brands.find((b) => b.name === "Second Look")!;
    const brand = await stored();
    expect(brand.narration).toEqual({ engine: "elevenlabs", voiceId: "voice-june", voiceName: "June Hale", model: "eleven_v4" });
    expect(brand.playbook).toMatchObject({ humor: "Bone dry, once a minute.", channelName: "Second Look TV", graphics: { energy: "calm", pace: "faster", kinds: { quote: "never" } }, mix: { dialogueSeconds: 30, breathingSeconds: 15, pictures: { dialogue: 10, moving: 15, stills: 40, graphics: 20, other: 15 } } });

    // The next day: a new server, a fresh page. Everything is there and nothing was asked for again.
    await app.restart();
    const { status } = await fetch(`${app.url}/api/brands/${brand.id}/lessons`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Name the person before the clip." }) });
    expect(status).toBe(201);
    await open(`/brands/${brand.id}`);
    await shows("Name the person before the clip.");
    expect(await value("playbook-humor")).toBe("Bone dry, once a minute.");
    expect(await value("voice-name")).toBe("June Hale");
    expect([await value("playbook-graphics-energy"), await value("playbook-graphics-pace"), await checked("quote"), await checked("list")]).toEqual(["calm", "faster", false, true]);
    await page.select("#playbook-graphics-energy", "any");
    await shot("brand-graphics", "fieldset:has(> #playbook-graphics-hint)");
    await press("Save brand");
    await page.waitForFunction(() => location.pathname === "/brands", { timeout: 20_000 });
    expect((await stored()).playbook).toMatchObject({ humor: "Bone dry, once a minute.", lessons: [{ text: "Name the person before the clip." }] });
    expect((await stored()).playbook!.graphics).toEqual({ energy: "any", pace: "faster", kinds: { quote: "never" } });
    expect(paid).toHaveLength(2);

    // The voices compared went with the brand, and the next new brand starts with none (#515).
    await open(`/brands/${brand.id}`);
    await page.waitForSelector('[data-voice="voice-ansel"]');
    // A sample whose earlier request may have been charged says so, and offers to pay again, not as if for the first time.
    await type("audition-sample", "Lost. It is mostly labels.");
    await shows("An earlier request for this sample may have been charged; your ElevenLabs usage page shows whether it was.");
    await shows("Prepare again: about");
    await shot("brand-audition-unsettled", 'section[aria-labelledby="voice"]');
    await open("/brands/new");
    await page.waitForSelector("#audition-sample");
    expect(await page.$$("[data-voice]")).toHaveLength(0);
    expect(problems).toEqual([]);

    // Video Studio starts from the brand chosen since the last video, over what this browser remembered from another day.
    await page.evaluate(() => localStorage.setItem("creatorbrio.studio.creation-prefs.v1", JSON.stringify({ format: "youtube", seconds: 300, brandId: "default", chosenBrandId: "default", narration: false, dialogue: "more", localVoice: null, savedAt: "2026-01-01T00:00:00.000Z" })));
    await open("/studio?create=topic");
    await shows("Used for this video");
    await shows("ElevenLabs · June Hale · voice-june · Eleven v4");
    await page.evaluate(() => [...document.querySelectorAll("summary")].find((s) => s.innerText.includes("See what it says"))!.click());
    await shows("Bone dry, once a minute.");
    await shows("Name the person before the clip.");
    await shows("Faster than designed. Never: quotes.");
    await shot("studio-direction-with-playbook");
    // A video from footage starts from the brand's own mix, whatever dialogue this browser remembered.
    await open("/studio?create=library&step=direction");
    await shows("Used for this video");
    expect(await page.$$eval('[role="radiogroup"], fieldset', (groups) => groups.some((g) => /Playbook/.test(g.textContent ?? "")))).toBe(true);
    await shot("studio-direction-from-footage");
    // Numbers for this video only start from the brand's and change nothing in it (#514).
    await press("Set my own numbers");
    expect([await value("video-mix-dialogue-seconds"), await value("video-mix-pictures-stills")]).toEqual(["30", "40"]);
    await type("video-mix-pictures-stills", "50");
    await shows("Fix the numbers: the picture shares add up to 100%, and these add up to 110%.");
    await shot("studio-direction-own-balance");
    expect((await stored()).playbook).toMatchObject({ mix: { pictures: { stills: 40 } } });
    for (const width of [768, 390, 320]) {
      await page.setViewport({ width, height: 900 });
      for (const at of [`/brands/${brand.id}`, "/studio?create=library&step=direction"]) {
        await open(at);
        if (at.startsWith("/brands")) await shot(`brand-graphics-${width}`, "fieldset:has(> #playbook-graphics-hint)");
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${at} at ${width}px`).toBeLessThanOrEqual(width);
      }
    }
    expect(paid).toHaveLength(2);
    expect(problems).toEqual([]);
  });
});
