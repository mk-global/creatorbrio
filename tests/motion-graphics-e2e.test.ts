/**
 * Motion Graphics end to end in the production build (#528), through the page:
 * a person describes a graphic, asks for a change, sets its words, makes a
 * variation in a brand's colours, puts it in a new video, gives it other words
 * there, exports the video, and finds the library's graphic unchanged. A
 * script stands in for Claude, so nothing is asked of a model or paid for.
 *
 * Skipped without FFmpeg, Chromium or a production build, as studio-e2e is.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import puppeteer, { type Browser, type ElementHandle, type HTTPRequest, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { STARTERS } from "@/lib/video/motion/starters";
import type { MotionDesign } from "@/lib/video/motion/types";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { answerHeld, holdAnswers, letGo, openHolding } from "./helpers/held-answers";
import { chromiumPath } from "./helpers/native-pdf";
import { builtAppMissing, startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const CHROMIUM = chromiumPath();
const MISSING = FFMPEG_MISSING ?? (CHROMIUM ? null : "Chromium is not installed") ?? builtAppMissing();

/** A lower third of two seconds, so its export is short. */
const DESIGN: MotionDesign = {
  ...STARTERS.find((s) => s.id === "starter-lower-third")!.design,
  duration: 2, intro: 0.5, outro: 0.3, poster: 1,
  layers: [
    { type: "rect", name: "Ground", bleed: true, fill: "$background" },
    { type: "text", name: "Name", text: "{{name}}", box: { x: 80, y: 300, w: 900, h: 300 }, font: "heading", weight: 700, size: 110, color: "$text", maxLines: 2, reveal: { by: "word", effect: "rise", at: 0.1, over: 0.1, duration: 0.3 } },
  ],
};
/** Stands in for the Claude CLI: a new graphic, a slower one when asked, and content with what it sees. */
const CLAUDE = `#!${process.execPath}
if (process.argv[2] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
  process.exit(0);
}
console.log(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }));
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", () => {
  const design = ${JSON.stringify(DESIGN)};
  // It is shown what a graphic says now, and keeps it.
  const shown = /THE EXISTING GRAPHIC, .*\\n(.*)/.exec(input);
  if (shown) design.inputs = JSON.parse(shown[1]).inputs;
  const slower = input.includes("slower");
  if (slower) design.duration = 3;
  const asked = input.includes("THE REQUEST:") && !input.includes("cannot be made");
  const answer = input.includes("YOUR DESIGN:") ? { good: true } : { name: "Harbour name", description: "A name rises.", category: "character", tags: ["name"], editorial: { purpose: "Names someone.", useWhen: "They appear.", avoidWhen: "Never.", mood: ["calm"], energy: "calm" }, note: slower ? "It is slower now." : "A name rises on a dark ground.", design };
  setTimeout(() => process.stdout.write(JSON.stringify({ type: "result", is_error: !asked, total_cost_usd: 0.25, ...(asked ? { structured_output: answer } : {}) })), input.includes("take your time") ? 8000 : 0);
});
`;

describe.skipIf(MISSING)(`Motion Graphics in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  const problems: string[] = [];

  const press = (name: string, role = "button") => page.locator(`::-p-aria([name="${name}"][role="${role}"])`).setTimeout(30_000).click();
  /** Dismisses the request that asked for these words and could not be made: a toast has a button of the same name, and can lie over the list. */
  const dismissFailure = async (words: string) => {
    await page.waitForFunction(() => !document.querySelector('[role="status"] button[aria-label="Dismiss"]'), { timeout: 30_000 });
    const row = await page.waitForFunction((t) => [...document.querySelectorAll('ul[aria-label="Being made"] li')].find((li) => (li as HTMLElement).innerText.includes(t)), { timeout: 30_000 }, words);
    await (row as ElementHandle<HTMLLIElement>).$('::-p-aria([name="Dismiss"][role="button"])').then((button) => button!.click());
    // Gone from what is stored as well: a dismissal that was lost is told apart from a press that missed.
    await expect.poll(async () => (await stored("motion-jobs.json")).jobs.some((j: { instruction: string }) => j.instruction === words), { timeout: 30_000 }).toBe(false);
  };
  const fill = (name: string, value: string) => page.locator(`::-p-aria([name="${name}"][role="textbox"])`).setTimeout(30_000).fill(value);
  const shows = (text: string, timeout = 30_000) =>
    page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, text).catch(async () => {
      throw new Error(`"${text}" was not shown; the page says: ${(await page.evaluate(() => document.body.innerText)).slice(0, 1_500)}`);
    });
  /** What the graphic's own frame says, wherever the page shows one. */
  const drawn = (text: string) =>
    expect.poll(async () => (await Promise.all(page.frames().map((f) => f.evaluate(() => document.body?.textContent ?? "").catch(() => "")))).slice(1).join(" "), { timeout: 30_000 }).toContain(text);
  const param = (name: string) => new URL(page.url()).searchParams.get(name);
  const stored = async (file: string) => JSON.parse(await readFile(path.join(app.dataDir, file), "utf8"));

  beforeAll(async () => {
    app = await startBuiltApp({ chromium: CHROMIUM!, claudeScript: CLAUDE });
    browser = await puppeteer.launch({ executablePath: CHROMIUM!, headless: true });
    page = await browser.newPage();
    // Newer browsers answer a scroll with a promise, which an effect must not hand to React.
    await page.evaluateOnNewDocument(() => {
      const scroll = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (options) {
        scroll.call(this, options);
        return Promise.resolve() as unknown as void;
      };
    });
    await page.setViewport({ width: 1440, height: 1000 });
    page.on("pageerror", (e) => problems.push(String(e)));
    page.on("response", (r) => {
      if (r.url().includes("/api/video/") && r.status() >= 400) problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await app?.stop();
  });

  it("makes one from words, changes it, reuses it in a video with other words, and exports that video", { timeout: 420_000 }, async () => {
    await page.goto(`${app.url}/studio`, { waitUntil: "networkidle0" });
    await press("Creative Library", "link");
    await shows("Cinematic character introduction");
    await page.locator("form textarea").fill("Introduce a person by name on a dark ground");
    await press("Create it");
    await shows("Harbour name", 60_000);
    await expect.poll(async () => (await stored("motion-jobs.json")).jobs[0].status, { timeout: 30_000 }).toBe("done");

    // Open what was made and ask for a change in words.
    const id = (await stored("motion-jobs.json")).jobs[0].resultId as string;
    await page.goto(`${app.url}/studio?section=motion&graphic=${id}`, { waitUntil: "networkidle0" });
    await shows("A name rises on a dark ground.");
    await drawn("Maya");
    await page.locator('textarea[placeholder^="Make this"]').fill("Make this animation slower");
    await press("Change it");
    await shows("/ 3.0 s", 60_000);
    // It loops: its clock is still going long after its first time through.
    const clock = () => page.$eval('input[type="range"][aria-label="Moment"]', (e) => (e as HTMLInputElement).value);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const seen = new Set<string>();
    for (let i = 0; i < 6; i++) {
      seen.add(await clock());
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(seen.size).toBeGreaterThan(1);

    // Its words by hand, saved as a version of its own.
    await fill("Name", "Tomas Wren");
    await drawn("Tomas");
    await press("Save");
    await expect.poll(async () => (await stored(`motion-graphics/${id}.json`)).revision, { timeout: 30_000 }).toBe(3);

    // A new vertical video that starts with it, open on the graphic at its fullest.
    await press("Use in a video");
    await press("Reel, 9:16");
    await page.waitForFunction(() => location.search.includes("production="), { timeout: 30_000 });
    const production = param("production")!;
    await shows("Motion graphic");
    await drawn("Wren");

    // Other words in the video only.
    await fill("Name", "Ada Finch");
    await press("Save");
    await shows("Revision 2");
    await drawn("Finch");
    expect((await stored(`motion-graphics/${id}.json`)).content.values).toEqual({ name: "Tomas Wren" });

    await press("Export");
    await page.locator('[role="dialog"] button ::-p-text(Export )').setTimeout(30_000).click();
    await expect
      .poll(async () => {
        const list = await page.evaluate(async (p) => (await fetch(`/api/video/productions/${p}/renders`, { headers: { "x-creatorbrio-request": "studio" } })).json(), production);
        return (list as { renders: { state: string }[] }).renders.map((r) => r.state);
      }, { timeout: 150_000, interval: 1_000 })
      .toEqual(["succeeded"]);

    // Cut on the timeline while its words are being edited here: saving the words keeps the cut.
    const lengths = () =>
      page.evaluate(async (p) => {
        const view = (await (await fetch(`/api/video/productions/${p}`, { headers: { "x-creatorbrio-request": "studio" } })).json()) as { production: { timeline: { tracks: { clips: { duration: number; capability?: { params: { values?: { name?: string } } } }[] }[] } } };
        return view.production.timeline.tracks.flatMap((t) => t.clips).map((c) => ({ name: c.capability?.params.values?.name, duration: c.duration }));
      }, production);
    await page.keyboard.press("Escape");
    const [whole] = await lengths();
    await fill("Name", "Ada Heron");
    await shows("Unsaved changes");
    await press("Split at the playhead");
    await shows("Revision 3");
    await press("Save");
    await shows("Revision 4");
    const parts = await lengths();
    expect(parts.map((p) => p.name).sort()).toEqual(["Ada Finch", "Ada Heron"]);
    expect(parts[0].duration + parts[1].duration).toBe(whole.duration);
    expect(problems).toEqual([]);
  });

  it("keeps what was set by hand and not saved when the person leaves and comes back, and while a change is made", { timeout: 240_000 }, async () => {
    await page.goto(`${app.url}/studio?section=motion&graphic=starter-lower-third`, { waitUntil: "networkidle0" });
    await fill("Name", "Iris Vale");
    await drawn("Iris");
    await press("Creative Library");
    await shows("Your library");
    await page.goBack();
    await drawn("Iris");
    expect(await page.$$eval("input, textarea", (all) => all.map((e) => (e as HTMLInputElement).value))).toContain("Iris Vale");

    // Words set while a change is being made are laid over the change, which stays.
    await page.locator('textarea[placeholder^="Make this"]').fill("Make this animation slower, take your time");
    await press("Change it");
    await shows("Designing the animation");
    await fill("Name", "Noor Lake");
    await shows("/ 3.0 s", 90_000);
    await drawn("Noor");
    await press("Save");
    await expect.poll(async () => (await stored("motion-graphics/starter-lower-third.json")).content.values.name, { timeout: 30_000 }).toBe("Noor Lake");
    expect((await stored("motion-graphics/starter-lower-third.json")).content.design.duration).toBe(3);
  });

  it("says why one could not be made, goes on with the others, and lets it be dismissed", { timeout: 240_000 }, async () => {
    await page.goto(`${app.url}/studio?section=motion`, { waitUntil: "networkidle0" });
    const cards = (await readdir(path.join(app.dataDir, "motion-graphics"))).length;
    for (const words of ["This one cannot be made", "Another name on a dark ground"]) {
      await page.locator("form textarea").fill(words);
      await press("Create it");
      await shows(words);
    }
    await expect.poll(async () => (await stored("motion-jobs.json")).jobs.map((j: { status: string; instruction: string }) => `${j.status}: ${j.instruction}`), { timeout: 120_000 }).toEqual(expect.arrayContaining(["failed: This one cannot be made", "done: Another name on a dark ground"]));
    await page.waitForSelector('[role="alert"]', { timeout: 30_000 });
    expect((await readdir(path.join(app.dataDir, "motion-graphics"))).length).toBe(cards + 1);
    // Asking again that does not arrive leaves the failure, and its words, where they were.
    await page.setRequestInterception(true);
    const refuse = (r: HTTPRequest) => void (r.method() === "POST" && new URL(r.url()).pathname === "/api/video/motion/jobs" ? r.abort() : r.continue());
    page.on("request", refuse);
    const asked = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/video/motion/jobs");
    await press("Try again");
    await asked;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    page.off("request", refuse);
    await page.setRequestInterception(false);
    await shows("This one cannot be made");
    expect((await stored("motion-jobs.json")).jobs.filter((j: { status: string }) => j.status === "failed")).toHaveLength(1);
    // Nor does a dismissal that does not arrive take it away, and the page says so (#531).
    await page.waitForFunction(() => !document.querySelector('[role="status"] button[aria-label="Dismiss"]'), { timeout: 30_000 });
    await page.setRequestInterception(true);
    const lose = (r: HTTPRequest) => void (r.method() === "POST" && new URL(r.url()).pathname.startsWith("/api/video/motion/jobs/") ? r.abort() : r.continue());
    page.on("request", lose);
    await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('ul[aria-label="Being made"] li')].find((li) => li.innerText.includes("This one cannot be made"))!.querySelectorAll("button").forEach((b) => b.innerText === "Dismiss" && b.click()));
    // Any of them: a request still shown as being made is a status too, and stands before the messages.
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('[role="status"]')].some((s) => s.innerText.includes("The app did not answer.")), { timeout: 30_000 });
    page.off("request", lose);
    await page.setRequestInterception(false);
    await shows("This one cannot be made");
    await dismissFailure("This one cannot be made");
    await page.waitForFunction(() => !document.body.innerText.includes("This one cannot be made"), { timeout: 30_000 });
  });

  it("does not bring back a failure that was dismissed when an older answer arrives after it", { timeout: 240_000 }, async () => {
    const library = "/api/video/motion/graphics";
    await page.goto(`${app.url}/studio?section=motion`, { waitUntil: "networkidle0" });
    await page.locator("form textarea").fill("This too cannot be made");
    await press("Create it");
    await page.waitForSelector('[role="alert"]', { timeout: 60_000 });
    // Another request ends, and the library is being read again when the failure is dismissed.
    await holdAnswers(page, library);
    await page.locator("form textarea").fill("One more name on a dark ground");
    await press("Create it");
    await answerHeld(page, library);
    await dismissFailure("This too cannot be made");
    await page.waitForFunction(() => !document.body.innerText.includes("This too cannot be made"), { timeout: 30_000 });
    // Seen even when the next look at the requests takes it away again.
    await page.evaluate(() => {
      const w = window as unknown as { cameBack: boolean };
      w.cameBack = false;
      new MutationObserver(() => (w.cameBack ||= document.body.innerText.includes("This too cannot be made"))).observe(document.body, { childList: true, subtree: true });
    });
    await letGo(page, library);
    expect(await page.evaluate(() => (window as unknown as { cameBack: boolean }).cameBack)).toBe(false);
    await expect.poll(async () => (await stored("motion-jobs.json")).jobs.map((j: { status: string; instruction: string }) => `${j.status}: ${j.instruction}`), { timeout: 60_000 }).toContain("done: One more name on a dark ground");
  });

  it("shows a graphic that was finished while the page was opening", { timeout: 240_000 }, async () => {
    const library = "/api/video/motion/graphics";
    const words = "A patient name, take your time";
    const last = async () => (await stored("motion-jobs.json")).jobs.find((j: { instruction: string }) => j.instruction === words);
    await page.goto(`${app.url}/studio?section=motion`, { waitUntil: "networkidle0" });
    await page.locator("form textarea").fill(words);
    await press("Create it");
    await expect.poll(last, { timeout: 30_000 }).toBeTruthy();
    await openHolding(page, `${app.url}/studio?section=motion`, library);
    await answerHeld(page, library);
    await expect.poll(async () => (await last()).status, { timeout: 90_000 }).toBe("done");
    await letGo(page, library);
    const there = (await readdir(path.join(app.dataDir, "motion-graphics"))).length;
    await expect.poll(() => page.$$eval('button[aria-label^="Open "]', (all) => all.length), { timeout: 15_000 }).toBe(there);
  });

  it("does not undo what was set on a graphic's own page when an older answer arrives after it", { timeout: 120_000 }, async () => {
    const [library, graphic] = ["/api/video/motion/graphics", "/api/video/motion/graphics/starter-quote"];
    await openHolding(page, `${app.url}/studio?section=motion&graphic=starter-quote`, library);
    await page.waitForSelector('button[aria-label="Add to favourites"]', { timeout: 30_000 });
    await holdAnswers(page, graphic);
    await letGo(page, library);
    await answerHeld(page, graphic);
    await holdAnswers(page, library);
    await press("Add to favourites");
    await page.waitForSelector('button[aria-label="Remove from favourites"]', { timeout: 30_000 });
    await letGo(page, graphic);
    expect(await page.$('button[aria-label="Remove from favourites"]')).not.toBeNull();
    await letGo(page, library);
    await press("Remove from favourites");
    await page.waitForSelector('button[aria-label="Add to favourites"]', { timeout: 30_000 });
  });

  it("makes a brand's variation without asking anybody, and says so when a graphic is gone", { timeout: 120_000 }, async () => {
    const jobs = (await stored("motion-jobs.json")).jobs.length;
    await page.goto(`${app.url}/studio?section=motion&graphic=starter-quote`, { waitUntil: "networkidle0" });
    // A quotation pasted in two lines is one paragraph, and can be saved.
    await fill("Words", "Slow is smooth.\nSmooth is fast.");
    await drawn("Smooth");
    await press("Save");
    await expect.poll(async () => (await stored("motion-graphics/starter-quote.json")).content.values.quote, { timeout: 30_000 }).toBe("Slow is smooth. Smooth is fast.");
    await press("Make a variation");
    await press("Make the variation");
    await page.waitForFunction(() => !location.search.includes("starter-quote"), { timeout: 30_000 });
    await shows("Quiet quotation copy");
    expect((await stored("motion-jobs.json")).jobs).toHaveLength(jobs);
    await page.goto(`${app.url}/studio?section=motion&graphic=graphic-nobody`, { waitUntil: "networkidle0" });
    await shows("not in the library");
  });
});
