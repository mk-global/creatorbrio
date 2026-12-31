/**
 * Learn from a video end to end in the production build (#529), through the
 * page: a person chooses a video on their computer, has its best graphics
 * found and made, corrects what was read and makes another, asks for one to be
 * closer, studies a moment of their own, and places a graphic in a video, which
 * gives it the brand's look. A script stands in for Claude; it opens the
 * pictures it is given and reads the code on each, and nothing is paid for.
 *
 * Skipped without FFmpeg, Chromium or a production build, as studio-e2e is.
 */
import { execFileSync } from "node:child_process";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { StoredReference } from "@/lib/video/motion/reference-store";
import { STARTERS } from "@/lib/video/motion/starters";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { answerHeld, holdAnswers, letGo, openHolding } from "./helpers/held-answers";
import { chromiumPath } from "./helpers/native-pdf";
import { makeReferenceClip } from "./helpers/reference-clips";
import { builtAppMissing, startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const CHROMIUM = chromiumPath();
const MISSING = FFMPEG_MISSING ?? (CHROMIUM ? null : "Chromium is not installed") ?? builtAppMissing();

/** Stands in for the Claude CLI, and writes down what it was sent. */
const CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
if (process.argv[2] === "auth") {
  if (fs.existsSync(path.join(__dirname, "signed-out"))) {
    console.log(JSON.stringify({ loggedIn: false }));
    process.exit(1);
  }
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
  process.exit(0);
}
console.log(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }));
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", async () => {
  const log = path.join(__dirname, "asked.jsonl");
  // Asked to take its time, it does the first time only.
  const waits = input.includes("take your time") && !(fs.existsSync(log) && fs.readFileSync(log, "utf8").includes("take your time"));
  fs.appendFileSync(log, JSON.stringify(input) + "\\n");
  if (waits) return void setTimeout(() => {}, 600_000);
  const { codeOn } = await import(${JSON.stringify(path.resolve(__dirname, "helpers/sheet-code.mjs"))});
  const sheets = await Promise.all((input.match(/\\/\\S+\\/[\\w-]+\\.jpg/g) ?? []).map((file) => codeOn(fs.readFileSync(file))));
  const design = ${JSON.stringify(STARTERS.find((s) => s.id === "starter-lower-third")!.design)};
  if (input.includes("faster")) design.duration = 3;
  const numbered = (pattern) => [...input.matchAll(pattern)].map((m) => ({ n: Number(m[1]), said: m[2] }));
  const made = { description: "A label appears.", category: "lower-third", tags: ["label"], editorial: { purpose: "Names someone.", useWhen: "They appear.", avoidWhen: "Never.", mood: ["calm"], energy: "calm" }, note: "Made from the technique.", design };
  const told = { summary: "A label appears low on the left and holds.", first: 0.5, last: 2.5, startsBefore: false, endsAfter: false, steps: [{ at: 0.5, what: "The label appears." }, { at: 0.6, what: "It holds for about two seconds." }], look: "A small box low on the left.", over: "footage", notes: ["How it leaves is not certain."], leftOut: { words: [], marks: [] } };
  let answer;
  if (input.startsWith("NOTES ON THE VIDEO")) {
    const groups = {};
    for (const [, n, area, name] of input.split("\\n\\n")[0].matchAll(/^(\\d+)\\. \\[(\\w+)[^\\]]*\\] ([^:\\n]+)/gm)) (groups[name] ??= { area, notes: [] }).notes.push(Number(n));
    answer = { techniques: Object.entries(groups).map(([name, g]) => ({ name, area: g.area, notes: g.notes, best: g.notes[0], for: "Says who is seen.", worth: name === "Red box" ? 3 : 4, have: "" })) };
  } else if (input.startsWith("WHAT THE PERSON WANTS")) answer = { chosen: numbered(/^(\\d+)\\. \\[(\\w+)\\] (?:Name label|Red box)/gm).map((t) => t.n) };
  else if (input.startsWith("MOMENT 1")) answer = { sheets, techniques: numbered(/^MOMENT (\\d+), [\\d.]+ seconds \\[(\\w+)\\]/gm).map(({ n, said }) => ({ n, seen: true, ...told, drawn: false, settings: [{ name: "Length", value: "0.5 s", range: "0.2 to 1 s" }], useWhen: "Someone is seen.", avoidWhen: "Never.", mood: ["calm"], energy: "calm" })) };
  else if (input.includes("ITS DESIGN:")) answer = { graphics: numbered(/^===== GRAPHIC (\\d+): (.+) =====$/gm).map(({ n }) => ({ n, problems: [], edits: [] })) };
  else if (input.includes("===== GRAPHIC")) answer = { graphics: numbered(/^===== GRAPHIC (\\d+): (.+) =====$/gm).map(({ n, said }) => ({ n, name: "Learned " + said.toLowerCase(), ...made })) };
  else if (input.includes("NOTES ON") || /from \\d+ to \\d+ seconds/.test(input)) answer = { sheets, notes: [
    { area: "graphic", first: 6, last: 7.5, again: [30], what: "Name label: a red label that says who is seen", worth: 5 },
    { area: "graphic", first: 18, last: 19.5, again: [], what: "Red box: a box that sits still", worth: 3 },
    { area: "graphic", first: 29, last: 31, again: [], what: "Third label: one nobody asked for", worth: 2 },
    { area: "transition", first: 12, last: 12.5, again: [], what: "Burst zoom: the shot bursts at the viewer", worth: 4 },
    { area: "editing", first: 25, last: 27, again: [], what: "Held breath: a still before a reveal", worth: 3 },
  ] };
  else if (input.includes("YOUR DESIGN:")) answer = { good: true };
  else if (sheets.length > 0) answer = { sheets, verdict: "graphic", why: "A label.", technique: { name: "Label that appears at once", ...told } };
  else answer = { name: "Learned label", ...made };
  process.stdout.write(JSON.stringify({ type: "result", is_error: false, total_cost_usd: 0.25, structured_output: answer }));
});
`;

describe.skipIf(MISSING)(`Learn from a video in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  const problems: string[] = [];

  const press = (name: string, role = "button") => page.locator(`::-p-aria([name="${name}"][role="${role}"])`).setTimeout(30_000).click();
  const shows = (text: string, timeout = 60_000) =>
    page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, text).catch(async () => {
      throw new Error(`"${text}" was not shown; the page says: ${(await page.evaluate(() => document.body.innerText)).slice(0, 2_000)}`);
    });
  const drawn = (text: string) =>
    expect.poll(async () => (await Promise.all(page.frames().map((f) => f.evaluate(() => document.body?.textContent ?? "").catch(() => "")))).slice(1).join(" "), { timeout: 30_000 }).toContain(text);
  const stored = async (file: string) => JSON.parse(await readFile(path.join(app.dataDir, file), "utf8"));
  const reference = async (): Promise<StoredReference> => stored(`motion-references/${(await readdir(path.join(app.dataDir, "motion-references")))[0]}`);
  const asked = async () => (await readFile(path.join(path.dirname(app.scratch), "asked.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as string);
  const done = () => expect.poll(async () => (await stored("motion-jobs.json")).jobs.map((j: { status: string }) => j.status).filter((s: string) => s !== "done"), { timeout: 90_000 }).toEqual([]);

  beforeAll(async () => {
    app = await startBuiltApp({ chromium: CHROMIUM!, claudeScript: CLAUDE });
    await makeReferenceClip(path.join(path.dirname(app.scratch), "home", "Films"), "A long one.mp4", { seconds: 40, at: [6, 18, 30] });
    await makeReferenceClip(path.join(path.dirname(app.scratch), "home", "Films"), "Many.mp4", { seconds: 40, at: [1, 8, 15, 22, 29, 36] });
    browser = await puppeteer.launch({ executablePath: CHROMIUM!, headless: true });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000 });
    page.on("pageerror", (e) => problems.push(String(e)));
    page.on("response", (r) => {
      if (r.url().includes("/api/") && r.status() >= 400) problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await app?.stop();
  });

  it("finds the best graphics of a chosen video, compares, corrects, refines, and studies one the person points at", { timeout: 420_000 }, async () => {
    await page.goto(`${app.url}/studio?section=motion`, { waitUntil: "networkidle0" });
    await page.locator("button ::-p-text(Learn from a video)").setTimeout(30_000).click();
    for (const name of ["Home folder", "Films", "A long one.mp4"]) await press(name);
    await press("Use this video");
    await shows("What do you want to learn from it?");
    await shows("That is done once for each video");
    await page.locator("form textarea").fill("labels");
    await press("Learn it");
    await shows("Name label", 90_000);
    await done();
    await shows("Ready: Learned name label");
    await shows("2 techniques that fit what you asked for: 2 are ready to use.");
    // Before anything else is asked, the page says that pictures go along.
    await shows("Very small grey pictures of the original go to Claude too");
    const first = await reference();
    const named = (r: StoredReference, name: string) => r.animations.find((x) => x.found?.name === name)!;
    // Everything in it is known, and only what was asked for was made.
    expect(first.animations.map((x) => [x.found!.name, x.graphicId !== null]).sort()).toEqual([["Burst zoom", false], ["Held breath", false], ["Name label", true], ["Red box", true], ["Third label", false]]);
    expect((await asked()).filter((i) => i.startsWith("WHAT THE PERSON WANTS"))[0]).toContain("labels");
    expect((await asked()).filter((i) => /from 0 to 40 seconds/.test(i))).toHaveLength(1);

    // The original loops its own seconds beside what was made from it.
    await drawn("Maya");
    const a = named(first, "Name label");
    const at = () => page.$eval("li video", (v) => (v as HTMLVideoElement).currentTime * 1e6);
    await expect.poll(at, { timeout: 30_000 }).toBeGreaterThan(a.startUs);
    const seen: number[] = [];
    for (let i = 0; i < 12; i++) {
      seen.push(await at());
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    expect(new Set(seen).size).toBeGreaterThan(3);
    expect(Math.min(...seen)).toBeGreaterThan(a.startUs - 300_000);
    expect(Math.max(...seen)).toBeLessThan(a.endUs + 300_000);
    // Only the open one holds a connection to the server.
    expect(await page.$$("li video")).toHaveLength(1);

    // A correction is what the next one is made from.
    await press("How it was understood");
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/card.png`, fullPage: true });
    await page.locator('textarea[aria-label="Line 1"]').fill("0.0 s: The label slides in\nfrom the left over half a second.");
    await press("Add a line");
    await page.locator('textarea[aria-label="Line 3"]').fill("It leaves by sliding back.");
    await press("Create it");
    await expect.poll(async () => named(await reference(), "Name label").revision, { timeout: 30_000 }).toBe(2);
    await expect.poll(async () => (await stored("motion-jobs.json")).jobs.length, { timeout: 30_000 }).toBe(2);
    await done();
    const making = (await asked()).filter((i) => i.includes("THE TECHNIQUE") && !i.includes("YOUR DESIGN:")).at(-1)!;
    // Enter in a line of it is a space.
    expect(making).toContain("slides in from the left over half a second");
    expect(making).toContain("It leaves by sliding back.");
    expect(making).not.toContain("A long one");

    // Closer to the original, as a new version of the same graphic.
    const graphicId = named(await reference(), "Name label").graphicId!;
    await page.locator('textarea[placeholder^="The panel should"]').fill("It should be faster");
    await press("Change it");
    await expect.poll(async () => (await stored(`motion-graphics/${graphicId}.json`)).revision, { timeout: 60_000 }).toBe(2);
    await done();
    await shows("/ 3.0 s");

    // A moment of the person's own, by its time.
    await page.evaluate(() => (document.querySelector('form input[type="range"]') as HTMLElement).scrollIntoView());
    const time = 'input[id$="-at"]';
    await page.locator(time).fill("0:31");
    await page.keyboard.press("Enter");
    await shows("0:29.5 to 0:37.5");
    // Two graphics that end together say so one above the other, over the button, for some seconds.
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Study this")!;
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }, { timeout: 30_000 });
    await press("Study this");
    await expect.poll(async () => (await reference()).animations.length, { timeout: 30_000 }).toBe(6);
    await done();
    expect((await reference()).animations.at(-1)).toMatchObject({ startUs: 29_500_000, endUs: 37_500_000, why: null, graphicId: null, technique: { name: "Label that appears at once" } });
    await shows("No graphic made yet");
    // The study of a moment and the making of it are requests of their own; the video was looked through once.
    expect(problems).toEqual([]);
  });

  it("keeps a correction on the page when an older answer arrives after it", { timeout: 120_000 }, async () => {
    const { id, animations } = await reference();
    const [library, video] = ["/api/video/motion/graphics", `/api/video/motion/references/${id}`];
    await openHolding(page, `${app.url}/studio?section=motion&learn=${id}&animation=${animations.at(-1)!.id}`, library);
    await shows("What was found");
    await holdAnswers(page, video);
    await letGo(page, library);
    await answerHeld(page, video);
    const line = 'textarea[aria-label="Line 1"]';
    await page.locator(line).fill("0.0 s: It grows from its middle.");
    await press("Save corrections");
    await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Save corrections"), { timeout: 30_000 });
    await letGo(page, video);
    expect(await page.$eval(line, (e) => (e as HTMLTextAreaElement).value)).toContain("It grows from its middle.");
    expect((await reference()).animations.at(-1)!.technique!.steps[0]).toContain("It grows from its middle.");
  });

  it("says on a graphic where it was learned, and gives it the look of the brand whose video it is placed in", { timeout: 240_000 }, async () => {
    const { animations, id } = await reference();
    const graphicId = animations.find((x) => x.found?.name === "Red box")!.graphicId!;
    const colors = { primary: "#24483e", secondary: "#7fa99b", accent: "#d98e6a", background: "#f6f1e8", surface: "#e9efe6" };
    await page.goto(`${app.url}/studio?section=motion&graphic=${graphicId}`, { waitUntil: "networkidle0" });
    const saved = await page.evaluate(async (body) => (await fetch("/api/brand", { method: "PUT", headers: { "content-type": "application/json" }, body })).status, JSON.stringify({ name: "Still Water", colors }));
    expect(saved).toBe(200);
    await page.reload({ waitUntil: "networkidle0" });
    await shows("Learned from A long one.mp4");
    // Asked from its own page, weeks later perhaps, it is told as well.
    await shows("very small grey pictures of it go to Claude too");
    await press("Make a variation");
    await page.locator('textarea[placeholder^="Softer shapes"]').fill("Warmer");
    await page.waitForFunction(() => document.querySelector('[role="dialog"], dialog')?.textContent?.includes("very small grey pictures of it go to Claude too"), { timeout: 15_000 });
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/variation.png` });
    await press("Cancel");
    await press("Use in a video");
    await press("Reel, 9:16");
    await page.waitForFunction(() => location.search.includes("production="), { timeout: 30_000 });
    const production = new URL(page.url()).searchParams.get("production")!;
    const styles = await page.evaluate(async (p) => {
      const view = (await (await fetch(`/api/video/productions/${p}`, { headers: { "x-creatorbrio-request": "studio" } })).json()) as { production: { timeline: { tracks: { clips: { capability?: { params: { style?: { palette?: Record<string, string> } } } }[] }[] } } };
      return view.production.timeline.tracks.flatMap((t) => t.clips).map((c) => c.capability?.params.style?.palette?.background);
    }, production);
    expect(styles).toEqual(["#f6f1e8"]);
    // The library's own is as it was.
    expect((await stored(`motion-graphics/${graphicId}.json`)).content.style).toEqual({});

    await page.goto(`${app.url}/studio?section=motion&graphic=${graphicId}`, { waitUntil: "networkidle0" });
    await press("A long one.mp4");
    await shows("What was found");
    expect(new URL(page.url()).searchParams.get("learn")).toBe(id);

    // Forgotten, the graphics stay.
    await press("Forget this video");
    await press("Forget it");
    await shows("Choose a video on this computer");
    expect(await readdir(path.join(app.dataDir, "motion-references"))).toEqual([]);
    expect((await stored(`motion-graphics/${graphicId}.json`)).learnedFrom.name).toBe("A long one.mp4");
    expect(problems).toEqual([]);
  });

  it("shows a video the browser cannot play as pictures with its own times", { timeout: 120_000 }, async () => {
    const films = path.join(path.dirname(app.scratch), "home", "Films");
    execFileSync("ffmpeg", ["-v", "error", "-ss", "2", "-t", "12", "-i", path.join(films, "A long one.mp4"), "-c:v", "prores_ks", "-an", path.join(films, "For an editor.mov")]);
    await page.goto(`${app.url}/studio?section=motion&learn=new`, { waitUntil: "networkidle0" });
    for (const name of ["Home folder", "Films", "For an editor.mov"]) await press(name);
    await press("Use this video");
    await shows("This browser cannot play this video");
    expect(await page.$('::-p-aria([name="Play"][role="button"])')).toBeNull();
    await page.locator('input[id$="-at"]').fill("0:03");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => {
      const picture = document.querySelector<HTMLImageElement>('img[alt="The video, as pictures in order"]');
      return !!picture && picture.src.includes("startUs=1500000") && picture.complete && picture.naturalWidth > 1_000;
    }, { timeout: 30_000 });

    // A study that was stopped can be asked for again where it stands.
    // Pictures that cannot be made say so, and the next ones are shown again.
    await page.$eval('img[alt="The video, as pictures in order"]', (picture) => void picture.dispatchEvent(new Event("error")));
    await shows("these seconds could not be shown as pictures.");
    expect(await page.evaluate(() => document.body.innerText)).not.toContain("so these seconds are shown as pictures");
    await page.locator('input[id$="-at"]').fill("0:04");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (document.querySelector<HTMLImageElement>('img[alt="The video, as pictures in order"]')?.naturalWidth ?? 0) > 1_000, { timeout: 30_000 });
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pictures.png`, fullPage: true });
    await page.locator('input[placeholder^="The way the title"]').fill("take your time");
    await press("Study this");
    await shows("Being studied");
    await expect.poll(async () => (await asked()).filter((i) => i.includes("take your time")).length, { timeout: 60_000 }).toBe(1);
    await press("Stop");
    await shows("This was not studied to the end.");
    await press("Study it");
    await shows("Label that appears at once");
    await page.waitForFunction(() => !document.body.innerText.includes("This was not studied to the end."), { timeout: 30_000 });
    // It looked at what was asked for the first time.
    expect((await asked()).filter((i) => i.includes("take your time"))).toHaveLength(2);
    expect(problems).toEqual([]);

    // With its drive away it says so, rather than blaming the browser.
    await rename(path.join(films, "For an editor.mov"), path.join(films, "Elsewhere.mov"));
    await page.reload({ waitUntil: "networkidle0" });
    await shows("The video is not where it was, or it has changed.");
    expect(await page.evaluate(() => document.body.innerText)).not.toContain("This browser cannot play");
    expect(problems.splice(0).filter((p) => !p.startsWith("409 ") || !p.endsWith("/video"))).toEqual([]);
  });

  it("learns everything from a video, tells templates from what is only described, and answers later questions from what it knows (#608)", { timeout: 420_000 }, async () => {
    await page.goto(`${app.url}/studio?section=motion`, { waitUntil: "networkidle0" });
    await page.locator("button ::-p-text(Learn from a video)").setTimeout(30_000).click();
    for (const name of ["Home folder", "Films", "Many.mp4"]) await press(name);
    await press("Use this video");
    await shows("What do you want to learn from it?");
    // With no choice made it is a small number, never everything.
    expect(await page.$eval("form select", (s) => (s as HTMLSelectElement).value)).toBe("5");
    expect(await page.$eval("form select", (s) => [...(s as HTMLSelectElement).options].map((o) => o.value))).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "all"]);
    expect(await page.evaluate(() => document.body.innerText)).not.toContain("There is no total");
    // Words written and taken back leave the first suggestion with its small number, not the "all" of another.
    await press("All transitions");
    await shows("There is no total");
    await page.focus("form textarea");
    await page.keyboard.type("x");
    await page.keyboard.press("Backspace");
    expect(await page.$eval("form select", (s) => (s as HTMLSelectElement).value)).toBe("5");
    expect(await page.$$eval('form [aria-pressed="true"]', (all) => all.map((b) => b.textContent))).toEqual(["The most useful"]);
    await press("Every useful technique");
    await shows("There is no total");
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/all-choose.png`, fullPage: true });
    await press("All motion graphics");
    await press("Learn it");
    await shows("3 techniques: 3 are ready to use.", 120_000);
    expect(await page.$$("li[data-animation]")).toHaveLength(5);
    // One shot has no pace to tell of.
    expect(await page.evaluate(() => document.body.innerText)).not.toContain("Its pace");
    const looks = async () => (await asked()).filter((i) => /from 0 to 40 seconds/.test(i)).length;
    const before = await looks();
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/all-done.png`, fullPage: true });

    // What was asked for can be seen by itself.
    await press("What you asked for 3");
    expect(await page.$$("li[data-animation]")).toHaveLength(3);
    await press("All 5");

    // What else it holds is there to be made, and the video is not looked through again.
    await shows("The video is not looked through again.");
    await shows("Make all 2 that are left");
    // A press that is refused says why, beside the button.
    const many = path.join(path.dirname(app.scratch), "home", "Films", "Many.mp4");
    await rename(many, `${many}.away`);
    await press("Make all 2 that are left");
    await page.waitForSelector('section[aria-labelledby="learned"] [role="alert"]', { timeout: 30_000 });
    await rename(`${many}.away`, many);
    expect(problems.splice(0).filter((p) => !p.startsWith("409 "))).toEqual([]);
    // After a search that failed, what it had chosen and did not make is still counted: the button makes that too.
    const signedOut = path.join(path.dirname(app.scratch), "signed-out");
    await writeFile(signedOut, "");
    await press("Make all 2 that are left");
    await shows("2 are still to be made", 120_000);
    await rm(signedOut);
    await shows("Make all 2 that are left");
    // With one kind shown, it makes what is left of that kind and nothing else.
    await press("Transitions 1");
    await press("Make the one that is left");
    await shows("One technique: 1 is described in your library", 120_000);
    await press("All 5");
    expect(await readdir(path.join(app.dataDir, "creative-techniques"))).toHaveLength(1);
    await press("Make the one that is left");
    await shows("5 techniques: 3 are ready to use and 2 are described in your library (changes to the footage or the edit, which cannot be templates yet).", 120_000);
    expect(await looks()).toBe(before);
    expect(await readdir(path.join(app.dataDir, "creative-techniques"))).toHaveLength(2);

    // What came of it is still told when the request itself is long forgotten.
    await page.reload({ waitUntil: "networkidle0" });
    await shows("2 are described in your library");
    await press("Transitions 1");
    expect(await page.$$("li[data-animation]")).toHaveLength(1);
    expect(problems).toEqual([]);
  });

  it("shows described techniques apart from templates in the library, and lets a person name, star and delete one", { timeout: 120_000 }, async () => {
    await page.goto(`${app.url}/studio?section=motion`, { waitUntil: "load" });
    await shows("Described techniques");
    await shows("there is no template to place in a video yet");
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/library.png`, fullPage: true });
    await press("Editing techniques 1");
    expect(await page.evaluate(() => document.body.innerText)).not.toContain("Burst zoom");
    await page.locator("button ::-p-text(Held breath)").click();
    await shows("Use it when");
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/technique.png` });
    await press("Rename");
    await page.locator('input[aria-label="Name"]').fill("Silence before a reveal");
    await press("Save name");
    await press("Make it a favourite");
    await shows("A favourite");
    await page.waitForFunction(() => document.querySelector('[role="dialog"], dialog')?.textContent?.includes("Silence before a reveal"), { timeout: 15_000 });
    await press("Remove");
    await press("Remove it");
    await shows("Nothing of this kind yet.");
    expect(await readdir(path.join(app.dataDir, "creative-techniques"))).toHaveLength(1);
    expect(problems).toEqual([]);
  });
});
