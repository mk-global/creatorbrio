/**
 * Public videos and researching a subject end to end in the production build
 * (#530), through the page: a person names a video on YouTube and has a moment
 * of it studied, then names a subject, follows it, stops and goes on after the
 * server was restarted, and keeps one graphic and discards another. Scripts on
 * this computer stand in for Claude, YouTube and Gemini: nothing leaves it.
 *
 * Skipped without Chromium or a production build, as studio-e2e is.
 */
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { STARTERS } from "@/lib/video/motion/starters";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { answerHeld, holdAnswers, letGo, openHolding } from "./helpers/held-answers";
import { chromiumPath } from "./helpers/native-pdf";
import { builtAppMissing, startBuiltApp, type BuiltApp } from "./helpers/studio-app";
import { streamed, WEB_TECHNIQUE } from "./helpers/watch-stand-in";

const CHROMIUM = chromiumPath();
const MISSING = FFMPEG_MISSING ?? (CHROMIUM ? null : "Chromium is not installed") ?? builtAppMissing();
const video = (n: number) => `video-id-${String(n).padStart(2, "0")}`;

/** Stands in for the Claude CLI, and writes down what it was started with and sent. */
const CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
if (process.argv[2] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
  process.exit(0);
}
console.log(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }));
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", () => {
  fs.appendFileSync(path.join(__dirname, "asked.jsonl"), JSON.stringify({ input, args: process.argv.slice(2), key: process.env.GEMINI_API_KEY ?? null }) + "\\n");
  const design = ${JSON.stringify(STARTERS.find((s) => s.id === "starter-lower-third")!.design)};
  const answer = input.includes("YOUR DESIGN:")
    ? { good: true }
    : input.includes("WHAT WAS SEEN")
      ? { chosen: [{ id: "v1.1", same: ["v2.1"], kind: "route map", why: "Shows where a story goes." }, { id: "v1.2", same: [], kind: "ring of labels", why: "Shows who belongs together." }] }
      : input.includes("THE SUBJECT:")
        ? { searched: true, videos: [1, 2, 3].map((n) => ({ url: "https://www.youtube.com/watch?v=video-id-0" + n, title: "x", channel: "Channel " + n, channelWhy: "Its essays are widely watched.", why: "It likely draws maps." })) }
        : { name: "Learned label", description: "A label appears.", category: "lower-third", tags: ["label"], editorial: { purpose: "Names someone.", useWhen: "They appear.", avoidWhen: "Never.", mood: ["calm"], energy: "calm" }, note: "Made from the technique.", design };
  // The look at a new graphic takes as long as this file is there.
  const wait = path.join(__dirname, "hold-look");
  const say = () => (input.includes("YOUR DESIGN:") && fs.existsSync(wait) ? setTimeout(say, 50) : process.stdout.write(JSON.stringify({ type: "result", is_error: false, total_cost_usd: 0.25, structured_output: answer })));
  say();
});
`;

describe.skipIf(MISSING)(`Researching motion graphics in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let outside: http.Server;
  const watched: { uri: string; stretch: boolean; text: string }[] = [];
  /** Looks at the third video wait here until let go. */
  let holding = true;
  const problems: string[] = [];
  const elsewhere: string[] = [];

  const press = (name: string, role = "button") => page.locator(`::-p-aria([name="${name}"][role="${role}"])`).setTimeout(30_000).click();
  const shows = (text: string, timeout = 60_000) =>
    page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, text).catch(async () => {
      throw new Error(`"${text}" was not shown; the page says: ${(await page.evaluate(() => document.body.innerText)).slice(0, 2_000)}`);
    });
  const shot = async (name: string) => process.env.SHOTS && (await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }));
  const stored = async (file: string) => JSON.parse(await readFile(path.join(app.dataDir, file), "utf8"));
  const graphics = async () => (await Promise.all((await readdir(path.join(app.dataDir, "motion-graphics"))).map((f) => stored(`motion-graphics/${f}`)))).filter((g) => g.origin === "created");
  const listen = async () => {
    browser = await puppeteer.launch({ executablePath: CHROMIUM!, headless: true });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000 });
    page.on("pageerror", (e) => problems.push(String(e)));
    page.on("response", (r) => {
      if (r.url().includes("/api/") && r.status() >= 400) problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
    // Nothing outside is reached from the test: what the page would load there is written down.
    await page.setRequestInterception(true);
    page.on("request", (r) => {
      const { protocol, hostname } = new URL(r.url());
      if (!protocol.startsWith("http") || hostname === "127.0.0.1") return void r.continue();
      elsewhere.push(r.url());
      void r.respond({ status: 200, contentType: "text/html", body: "<body>the player</body>" });
    });
  };

  beforeAll(async () => {
    outside = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d)).on("end", async () => {
        if (req.url!.startsWith("/oembed")) {
          const id = /v%3D([\w-]{11})/.exec(req.url!)![1];
          if (id === video(99)) return void res.writeHead(401).end("Unauthorized");
          return void res.writeHead(200).end(JSON.stringify({ title: `Film number ${Number(id.slice(-2))}`, author_name: `Channel ${Number(id.slice(-2))}`, width: 200, height: 113 }));
        }
        const { contents } = JSON.parse(body);
        const [media, { text }] = contents[0].parts;
        const uri: string = media.fileData.fileUri;
        const stretch = media.videoMetadata.startOffset !== undefined;
        watched.push({ uri, stretch, text });
        while (holding && !stretch && uri.endsWith(video(3)) && !res.destroyed) await new Promise((r) => setTimeout(r, 50));
        const answer = stretch ? { verdict: "graphic", why: "Rings.", technique: { ...WEB_TECHNIQUE, leftOut: { words: [], marks: ["Orla Fennick"] } } } : { found: [{ first: 20, last: 24, kind: "map", why: "A route is drawn.", worth: 5 }, { first: 60, last: 64, kind: "ring", why: "Labels round a ring.", worth: 4 }], length: 600 };
        res.writeHead(200, { "content-type": "text/event-stream" }).end(streamed(answer).body);
      });
    });
    await new Promise<void>((ready) => outside.listen(0, "127.0.0.1", ready));
    app = await startBuiltApp({ chromium: CHROMIUM!, claudeScript: CLAUDE, env: { GEMINI_API_KEY: "stand-in-key-000000", CREATORBRIO_WATCH_STANDIN: `http://127.0.0.1:${(outside.address() as AddressInfo).port}` } });
    await listen();
  }, 120_000);
  afterAll(async () => {
    holding = false;
    await browser?.close();
    await app?.stop();
    outside?.close();
  });

  it("learns from a moment of a public video, which plays from YouTube only when asked", { timeout: 240_000 }, async () => {
    await page.goto(`${app.url}/studio?section=motion`, { waitUntil: "networkidle0" });
    await page.locator("button ::-p-text(Learn from a video)").setTimeout(30_000).click();
    await page.locator("#video-address").fill(`https://www.youtube.com/watch?v=${video(99)}`);
    await press("Use it");
    await shows("This video is private");
    expect(problems.splice(0)).toEqual(["422 /api/video/motion/references"]);
    await shot("choose");
    await page.locator("#video-address").fill(`https://youtu.be/${video(7)}?t=62`);
    await press("Use it");
    await shows("Film number 7");
    await shows("Channel 7");
    await shows("1:00.5 to 1:08.5");
    await shows("Google's Gemini watches these seconds on YouTube");
    await shot("web-video");
    expect(elsewhere).toEqual([]);
    await press("Play These seconds");
    await expect.poll(() => elsewhere.length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(elsewhere[0]).toContain(`https://www.youtube-nocookie.com/embed/${video(7)}?start=60&end=69`);
    await press("Study this");
    await shows("Ring of labels", 60_000);
    expect(watched).toEqual([expect.objectContaining({ uri: `https://www.youtube.com/watch?v=${video(7)}`, stretch: true })]);
    await press("Create it");
    await shows("Yours: Learned label", 60_000);
    // No picture of it goes to Claude, and the page does not say that one does.
    expect(await page.evaluate(() => document.body.innerText)).not.toContain("grey pictures");
    await shot("web-card");
    await press("Open it");
    await shows("Learned from Film number 7 by Channel 7");
    expect(await page.$$eval("a", (links) => links.map((a) => a.href).filter((h) => h.includes("youtube")))).toEqual([`https://www.youtube.com/watch?v=${video(7)}&t=60s`]);
    expect(problems).toEqual([]);
  });

  it("researches a subject, goes on after a restart without repeating, and lets the person decide", { timeout: 300_000 }, async () => {
    watched.length = 0;
    const before = (await graphics()).length;
    await page.goto(`${app.url}/studio?section=motion`, { waitUntil: "networkidle0" });
    await page.locator("button ::-p-text(Research a subject)").setTimeout(30_000).click();
    await page.locator("#research-subject").fill("Film essays");
    await shows("is sent only their addresses");
    await shot("subject");
    await press("Research it");
    await shows("Where it looked", 60_000);
    await shows("Video 3 of 3", 60_000);
    await shows("Its essays are widely watched. It likely draws maps.");
    await shot("under-way");

    // The server ends in the middle of it.
    await browser.close();
    await app.restart();
    holding = false;
    await listen();
    await page.goto(`${app.url}/studio?section=motion&research=new`, { waitUntil: "networkidle0" });
    await page.locator("button ::-p-text(Film essays)").setTimeout(30_000).click();
    const hold = path.join(path.dirname(app.scratch), "hold-look");
    await writeFile(hold, "");
    await press("Go on");
    // A graphic that is looked at once more is there already, to see and to decide about, and is never said to be discarded.
    const said = new Set<string>();
    await expect.poll(async () => {
      if (await page.evaluate(() => document.body.innerText.includes("Discarded"))) said.add("Discarded");
      return (await page.$$('button[aria-label="Keep Learned label"]')).length;
    }, { timeout: 60_000, interval: 25 }).toBe(1);
    expect([...said]).toEqual([]);
    await shot("looking");
    await rm(hold);
    await shows("2 graphics are ready for you to keep or discard.", 90_000);
    // The first two videos were watched once each, the third once more because its answer never came.
    expect(watched.filter((w) => !w.stretch).map((w) => w.uri.slice(-2))).toEqual(["01", "02", "03", "03"]);
    for (const w of watched) expect(w.text).not.toContain("Film essays");
    await shows("Channel 1 at 0:19");
    await shot("done");

    const [one, two] = (await stored(`motion-research/${(await readdir(path.join(app.dataDir, "motion-research")))[0]}`)).picks;
    expect(await graphics()).toHaveLength(before + 2);
    // The original of each is shown with that one open, though both are of one video.
    for (const at of [0, 1]) {
      const pick = [one, two][at];
      await page.evaluate((n) => [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Show the original")[n].click(), at);
      await page.waitForSelector(`[data-animation="${pick.animationId}"] button[aria-expanded="true"]`, { timeout: 15_000 });
      await page.goBack();
      await shows("Where it looked");
    }
    // An answer from before a decision, arriving after it, does not undo it on the page.
    const id = (await readdir(path.join(app.dataDir, "motion-research")))[0].replace(".json", "");
    const [library, research] = ["/api/video/motion/graphics", `/api/video/motion/research/${id}`];
    await openHolding(page, `${app.url}/studio?section=motion&research=${id}`, library);
    await shows("Where it looked");
    await holdAnswers(page, research);
    await letGo(page, library);
    await answerHeld(page, research);
    await page.locator('button[aria-label="Keep Learned label"]').click();
    await shows("Kept");
    await letGo(page, research);
    expect(await page.$$('button[aria-label="Keep Learned label"]')).toHaveLength(1);
    // A kept one is the person's own: only the other can still be discarded here.
    expect(await page.$$('button[aria-label="Discard Learned label"]')).toHaveLength(1);
    await page.locator('button[aria-label="Discard Learned label"]').click();
    await shows("Discarded");
    await expect.poll(async () => (await graphics()).map((g) => g.id)).not.toContain(two.graphicId);
    const kept = (await graphics()).find((g) => g.id === one.graphicId);
    expect(kept).toMatchObject({ brandId: null, collection: "Film essays", learnedFrom: { web: { videoId: video(1), channel: "Channel 1" } } });
    await shot("decided");
    const asked = (await readFile(path.join(path.dirname(app.scratch), "asked.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { input: string; args: string[]; key: string | null });
    expect(asked.filter((a) => a.input.includes("THE SUBJECT:") && !a.input.includes("WHAT WAS SEEN"))).toHaveLength(1);
    // The key never reaches the Claude CLI.
    expect(asked.every((a) => a.key === null)).toBe(true);
    expect(problems).toEqual([]);
  });

  it("fits a narrow window", { timeout: 60_000 }, async () => {
    await page.setViewport({ width: 390, height: 844 });
    for (const [name, place] of [["narrow-new", "research=new"], ["narrow-learn", "learn=new"]]) {
      await page.goto(`${app.url}/studio?section=motion&${place}`, { waitUntil: "networkidle0" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name).toBeLessThanOrEqual(0);
      await shot(name);
    }
  });
});
