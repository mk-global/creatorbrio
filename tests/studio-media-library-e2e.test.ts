/**
 * Media Library end to end in the production build (#507): with an empty
 * library a person creates a collection, chooses a folder of synthetic
 * episodes, starts indexing, leaves the page, comes back to the finished
 * series, searches and plays it, and takes it to the footage step of a new
 * video, all through the page. A script stands in for Claude, and summarises
 * and watches each episode without being asked. No video is started, the
 * originals stay byte for byte as they were, and everything made from them is
 * beside their folder.
 *
 * Skipped without FFmpeg, Chromium or a production build, as studio-e2e is.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import puppeteer, { type Browser, type ElementHandle, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { chromiumPath } from "./helpers/native-pdf";
import { spokenClip } from "./helpers/spoken-clip";
import { builtAppMissing, startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const CHROMIUM = chromiumPath();
const MISSING = FFMPEG_MISSING ?? (CHROMIUM ? null : "Chromium is not installed") ?? builtAppMissing();

/** Stands in for the Claude CLI, signed in with a plan: every video is one scene and one moment. */
const CLAUDE = `#!${process.execPath}
if (process.argv[2] === "auth") {
  process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
  process.exit(0);
}
const INIT = JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }) + "\\n";
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", () => {
  if (process.argv.includes("claude-opus-5-6")) {
    const { content } = JSON.parse(input).message;
    const words = content.filter((c) => c.type === "text").map((c) => c.text).join("\\n");
    const part = /shots (\\d+) to (\\d+)\\./.exec(words);
    const seen = content.some((c) => c.type === "image");
    const answer = part
      ? { moments: [{ firstShot: Number(part[1]), lastShot: Number(part[2]), newScene: true, place: "a grey room", seen: "Someone waits at a closed door.", people: [{ who: "a visitor", basis: "unknown" }], kinds: ["silence"], reading: "They may be afraid to go in.", feeling: "tense", told: "remembered", said: ["1 1>all"], pictures: [{ shot: Number(part[1]), picture: 1, shows: "a closed door, wide", use: ["symbol"], means: "nobody is coming" }], printed: [], worth: 3 }], people: [{ who: "a visitor", self: false, look: "a grey coat", known: "not named", face: { shot: Number(part[1]), picture: 1 } }] }
      : { synopsis: "A visitor asks for a door to be opened.", people: [{ name: "a visitor", named: false, notes: [1], evidence: "", look: "a grey coat", role: "waits to be let in", arc: "wants the door opened" }], threads: [{ title: "The locked door", story: "Nobody answers the knock.", moments: [1] }], links: [], relationships: [], themes: [], statements: [{ lines: [1], who: "a visitor", to: "all", kind: "belief", serious: true, says: "The door can be opened." }], corrections: [], doubtful: [] };
    process.stdout.write(INIT + JSON.stringify({ type: "result", is_error: !!part && !seen, total_cost_usd: 0.02, result: JSON.stringify(answer) }) + "\\n");
    return;
  }
  if (process.argv.includes("claude-sonnet-5-6")) {
    const listed = /\\n1\\. /.test(JSON.parse(input).message.content[0].text);
    const answer = listed ? { found: [{ n: 1, picture: 1, why: "They hesitate at the door." }], inOrder: false } : { notes: ["Someone waits at a door, afraid."], words: ["door", "afraid"], printed: false };
    process.stdout.write(INIT + JSON.stringify({ type: "result", is_error: false, total_cost_usd: 0.03, result: JSON.stringify(answer) }) + "\\n");
    return;
  }
  const asked = process.argv.includes("claude-sonnet-5-5") && /Shots \\(\\d+\\):/.test(input) && /Dialogue:/.test(input);
  process.stdout.write(JSON.stringify({ is_error: !asked, total_cost_usd: asked ? 0.01 : 0, ...(asked ? { structured_output: { scenes: [{ firstShot: 1, summary: "Someone asks for the door to be opened.", characters: [] }] } } : {}) }));
});
`;

const print = async (file: string) => `${createHash("sha256").update(await readFile(file)).digest("hex")} ${(await stat(file)).mtimeMs}`;

/** Waits until the page says `text`; a failure tells what it says instead. */
const sees = (page: Page, text: string, timeout = 30_000) =>
  page
    .waitForFunction((t) => document.body.innerText.includes(t), { timeout }, text)
    .catch(async () => {
      throw new Error(`"${text}" was not shown; the page says: ${await page.evaluate(() => document.body.innerText)}`);
    });

describe.skipIf(MISSING)(`Media Library in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  const writes: string[] = [];
  const problems: string[] = [];

  const named = (name: string, role = "button") => page.waitForSelector(`::-p-aria([name="${name}"][role="${role}"])`, { timeout: 30_000 }) as Promise<ElementHandle<Element>>;
  // A locator finds the button again when the page redraws between finding and pressing it.
  const press = (name: string, role = "button") => page.locator(`::-p-aria([name="${name}"][role="${role}"])`).setTimeout(30_000).click();
  const shows = (text: string, timeout?: number) => sees(page, text, timeout);
  const text = () => page.evaluate(() => document.body.innerText);
  const query = () => new URL(page.url()).search;
  const chosen = () => page.$$eval('input[type="checkbox"]', (boxes) => boxes.filter((b) => (b as HTMLInputElement).checked).length);

  beforeAll(async () => {
    app = await startBuiltApp({ chromium: CHROMIUM!, claudeScript: CLAUDE, sceneSummaries: true, understanding: true });
    browser = await puppeteer.launch({ executablePath: CHROMIUM!, headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    page.on("request", (r) => {
      if (r.method() !== "GET" && r.url().includes("/api/")) writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
    });
    page.on("pageerror", (e) => problems.push(String(e)));
    page.on("response", (r) => {
      if (r.url().includes("/api/video/") && r.status() >= 400) problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await app?.stop();
  });

  it("creates a collection, indexes a folder while the person is elsewhere, and offers it to a new video", { timeout: 300_000 }, async () => {
    // The server's home folder is the test's own, so the folder is found the way a person finds it.
    const home = path.join(path.dirname(app.scratch), "home");
    const series = path.join(home, "Signal Shorts");
    const first = path.join(series, "Season 1");
    const second = path.join(series, "Season 2");
    await mkdir(first, { recursive: true });
    await mkdir(second, { recursive: true });
    const episodes = [
      await spokenClip(first, "Signal.Shorts.S01E01.Dawn.mkv", { seconds: 4, subtitles: true }),
      await spokenClip(first, "Signal.Shorts.S01E02.The.Door.mkv", { seconds: 5, subtitles: true }),
      await spokenClip(second, "Signal.Shorts.S02E01.Return.mkv", { seconds: 6, subtitles: true }),
    ];
    for (const e of episodes) await rm(`${e}.srt`);
    const before = await Promise.all(episodes.map(print));

    // From the Studio's front page to an empty library, by its own navigation.
    await page.goto(`${app.url}/studio`, { waitUntil: "networkidle0" });
    await press("Media Library", "link");
    await shows("Your library is empty");
    expect(query()).toBe("?section=library");

    // A collection cannot be made until its rights are stated.
    await press("New collection");
    // It opens where it stays: its entrance adds nothing to how it is centred.
    const opening = await page.waitForSelector('[role="dialog"]').then((d) => d!.evaluate((e) => { const b = e.getBoundingClientRect(); return [b.left + b.width / 2 - innerWidth / 2, b.top + b.height / 2 - innerHeight / 2].map(Math.abs); }));
    expect(Math.max(...opening)).toBeLessThan(3);
    await (await named("Name", "textbox")).type("Signal Shorts");
    await press("Create collection");
    await shows("Say why you may use this footage.");
    expect(writes).toEqual([]);
    for (const choice of ["Copyright exception", "No, internal only"]) await (await page.waitForSelector(`[role="dialog"] ::-p-text(${choice})`, { timeout: 30_000 }))!.click();
    await press("Create collection");
    await shows("Add the first footage");
    expect(query()).toBe("?section=library&collection=signal-shorts");

    // The folder is chosen by opening it, and goes to the collection that is open.
    await press("Add footage to Signal Shorts");
    expect(await page.$eval("#add-footage-target", (e) => (e as HTMLSelectElement).value)).toBe("signal-shorts");
    await press("Home folder");
    await press("Signal Shorts");
    await page.waitForFunction((want) => (document.querySelector("#add-footage-path") as HTMLInputElement).value === want, { timeout: 30_000 }, series);
    await press("Index this folder");
    await shows("of 3 videos ready");

    // Leaving does not stop it: the person is on My Videos while the server works.
    await press("My Videos", "link");
    await shows("No videos yet");
    await expect
      .poll(async () => {
        const res = await page.evaluate(async () => (await fetch("/api/video/library/folders", { headers: { "x-creatorbrio-request": "studio" } })).json());
        return (res as { folders: { state: string; ready: number }[] }).folders.map((f) => `${f.state} ${f.ready}`);
      }, { timeout: 150_000, interval: 1_000 })
      .toEqual(["finished 3"]);
    await page.goBack();
    await shows("Every video is ready.");

    // The series by season, with where the originals and the index are.
    await page.waitForFunction(() => /3 videos, 3 ready/.test(document.body.innerText), { timeout: 30_000 });
    const about = await text();
    for (const said of ["Season 1", "Season 2", "S01E02", "Return", series, `${series} - CreatorBrio index`]) expect(about).toContain(said);
    await page.reload({ waitUntil: "networkidle0" });
    await shows("Every video is ready.");

    // What is said can be searched, and an episode played.
    await page.locator('[aria-label="How to search"] ::-p-text(Exact line)').click();
    await page.type("#moment-query", "open the door");
    await press("Search");
    await page.waitForFunction(() => document.querySelectorAll("mark").length === 3, { timeout: 30_000 });
    await press("Play S01E02 The Door");
    await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('[role="dialog"] video')?.readyState ?? 0) >= 2, { timeout: 30_000 });
    await press("Close");
    // Closing the player gives the keyboard back to the episode, a moment later; what is typed before that is lost.
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Play S01E02 The Door", { timeout: 30_000 });

    // Their scenes were summarised without anyone asking, and there is no budget to enter or button to press for it.
    await shows("3 of 3 ready videos summarised", 60_000);
    await shows("Every ready video is summarised.");
    await page.waitForFunction(() => (document.body.innerText.match(/\b1 scene\b/g) ?? []).length === 3, { timeout: 30_000 });
    expect(await page.$("#scenes-cap")).toBeNull();

    // A new episode in the folder is found by Rescan, and the ones done are not done again.
    await spokenClip(second, "Signal.Shorts.S02E02.Night.mkv", { seconds: 3, subtitles: true });
    await rm(path.join(second, "Signal.Shorts.S02E02.Night.mkv.srt"));
    await press("Rescan");
    await shows("4 of 4 videos ready", 90_000);
    await shows("4 of 4 ready videos summarised");
    expect(await text()).toContain("About $0.04 of Claude usage so far");

    // Each was watched too, by itself and once, and says what happens in it apart from what that may mean.
    await shows("4 of 4 ready videos watched", 60_000);
    await shows("Every ready video was watched.");
    expect(await text()).toContain("About $0.16 of Claude usage so far");
    await press("Play S02E01 Return");
    await shows("A visitor asks for a door to be opened.");
    // Who is in it and its storylines are folded under the synopsis.
    for (const summary of ["1 person", "1 storyline", "1 statement that matters later", "Who says what", "1 picture to use"]) await page.locator(`::-p-text(${summary})`).setTimeout(30_000).click();
    for (const said of ["waits to be let in", "wants the door opened", "The locked door", "Nobody answers the knock.", "a visitor to everyone", "The door can be opened.", "a closed door, wide", "nobody is coming"]) await shows(said);
    for (const said of ["1 moment", "Someone waits at a closed door.", "Reading: They may be afraid to go in.", "With a visitor", "Without words", "A memory"]) expect(await text()).toContain(said);
    await page.waitForFunction(() => (document.querySelector<HTMLImageElement>('[aria-label="Moments"] img')?.naturalWidth ?? 0) > 0, { timeout: 30_000 });
    await press("Close");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Play S02E01 Return", { timeout: 30_000 });

    // A moment without a word about it is found by what it means, with the picture that shows it, and played from there.
    await page.locator('[aria-label="How to search"] ::-p-text(Describe it)').click();
    await page.$eval("#moment-query", (e) => (e as HTMLInputElement).select());
    await page.type("#moment-query", "fear before a decision");
    await press("Search");
    for (const said of ["They hesitate at the door.", "Picture: a closed door, wide", "With a visitor", "A memory"]) await shows(said);
    await page.locator('ul[aria-label="1 moment found"] button[aria-label^="Play "]').click();
    await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('video[aria-label^="The moment at"]')?.readyState ?? 0) >= 2, { timeout: 30_000 });

    // The footage step: everything ready is offered, nothing can be added there, and Manage library comes back here.
    await press("Make a video from it");
    await page.waitForFunction(() => document.querySelectorAll('input[type="checkbox"]:checked').length === 4, { timeout: 30_000 });
    expect(await text()).not.toContain("Add footage");
    await page.$$eval('input[type="checkbox"]', (boxes) => (boxes[3] as HTMLInputElement).click());
    await expect.poll(chosen).toBe(3);
    await press("Manage library");
    await shows("4 of 4 videos ready");
    expect(query()).toBe("?section=library&collection=signal-shorts");
    await press("Create video");
    await (await page.waitForSelector('[role="menuitem"] ::-p-text(From my library)', { timeout: 30_000 }))!.click();
    await page.waitForFunction(() => document.querySelectorAll('input[type="checkbox"]').length === 4, { timeout: 30_000 });
    await expect.poll(chosen).toBe(3);

    // The originals are as they were, the index is beside them, and CreatorBrio's own library holds no copy.
    expect(await Promise.all(episodes.map(print))).toEqual(before);
    expect(await readdir(`${series} - CreatorBrio index/objects`)).toHaveLength(4);
    const objects = path.join(app.dataDir, "video-media", "objects");
    const kept = (await readdir(objects, { recursive: true })).filter((f) => /\.(mkv|mp4)$/.test(f));
    expect(kept).toEqual([]);

    // Only what the person asked for was written: no video was started, and the summaries needed no request.
    expect(writes.map((w) => w.replace(/folders\/.+$/, "folders/:id"))).toEqual(["POST /api/video/library/collections", "POST /api/video/library/folders", "POST /api/video/library/folders/:id", "POST /api/video/library/collections/signal-shorts/find"]);
    expect(problems).toEqual([]);
  });

  it("leaves the person where they are when a slow copy ends after its dialog was closed, asks for summaries again only when told to, and keeps a collection on screen while reads fail", { timeout: 120_000 }, async () => {
    const tab = await browser.newPage();
    await tab.setViewport({ width: 1440, height: 900 });
    let finishCopy: ((refuse?: boolean) => void) | null = null;
    let kind = "video";
    const paid: unknown[] = [];
    let joined = false;
    let finishCreate: (() => void) | null = null;
    let made = false;
    let folderState: "running" | "paused" | null = null;
    let broken = false;
    const pressed: unknown[] = [];
    let away = false;
    let failedReads = 0;
    const [id, other] = ["a", "b"].map((c) => c.repeat(64));
    const at = "2026-12-23T00:00:00.000Z";
    const media = (mediaId: string) => ({ mediaId, kind: "video", originalName: "Signal.Shorts.S01E01.Dawn.mkv", sizeBytes: 1, importedAt: at, facts: { durationUs: 4_000_000 }, derived: { state: "running", attempts: 1, files: [] }, inPlace: false });
    const folder = () => ({ id: "f1", collectionId: "dusk", path: "/films/dusk", indexPath: "/films/dusk - CreatorBrio index", state: folderState, message: null, total: 1, ready: 0, failed: [], waiting: [], scenes: { done: 0, left: 0, attention: 0 }, current: null });
    await tab.setRequestInterception(true);
    tab.on("request", (r) => {
      const { pathname } = new URL(r.url());
      const json = (body: unknown, status = 200) => void r.respond({ status, contentType: "application/json", body: JSON.stringify(body) });
      if (!pathname.startsWith("/api/video/")) return void r.continue();
      if (away) {
        failedReads++;
        return void r.abort();
      }
      if (r.method() === "POST" && pathname === "/api/video/media") finishCopy = (refuse) => (refuse ? json({ error: { code: "too_large", message: "too large" } }, 413) : json({ media: { ...media(other), kind }, status: "created" }, 201));
      else if (r.method() === "POST" && pathname.endsWith("/scenes")) {
        paid.push([pathname, JSON.parse(r.postData()!)]);
        json(paid.length === 1 ? { error: { code: "internal_error", message: "it did not answer" } } : { status: "retrying" }, paid.length === 1 ? 500 : 202);
      }
      else if (r.method() === "POST" && pathname === "/api/video/library/collections") {
        finishCreate = () => {
          made = true;
          json({ collection: { id: "made" } }, 201);
        };
      }
      else if (r.method() === "POST" && pathname === "/api/video/library/folders/f1") {
        const { action } = JSON.parse(r.postData()!);
        pressed.push(action);
        folderState = action === "pause" ? "paused" : "running";
        json({ folder: folder() });
      }
      else if (r.method() === "POST" && pathname === `/api/video/library/media/${other}/retry`) {
        pressed.push(JSON.parse(r.postData()!));
        broken = false;
        json({ status: "queued" }, 202);
      }
      else if (r.method() === "POST") {
        joined = true;
        json({ status: "added", mediaId: other, collection: { id: "dawn", at } });
      }
      else if (pathname === "/api/video/library/collections") json({ collections: [{ id: "dawn", title: "Dawn clips", rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Dawn"], use: "publishable", note: null }, createdAt: at, mediaIds: [id] }, { id: "dusk", title: "Dusk clips", rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Dusk"], use: "publishable", note: null }, createdAt: at, mediaIds: [other] }, { id: "late", title: "Late clips", rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Late"], use: "publishable", note: null }, createdAt: at, mediaIds: joined ? [other] : [] }, ...(made ? [{ id: "made", title: "Made clips", rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Made"], use: "publishable", note: null }, createdAt: at, mediaIds: [] }] : [])] });
      else if (pathname === "/api/video/library/browse") json(new URL(r.url()).searchParams.get("path") ? { path: "/films", parent: null, folders: [{ name: "Dusk", path: "/films/dusk" }], videos: [] } : { path: null, parent: null, folders: [{ name: "Films", path: "/films" }], videos: [] });
      else if (pathname === "/api/video/library/collections/dusk/scenes") json({ collectionId: "dusk", enabled: true, ready: true, media: [{ mediaId: other, ...(paid.length < 2 ? { state: "attention", scenes: null, message: "Claude was asked 3 times" } : { state: "summarised", scenes: 2, message: null }) }], trouble: null, spentUsd: 0.1234 });
      else if (pathname === `/api/video/library/media/${other}`) json({ mediaId: other, analyses: [["subtitles", { words: 9 }], ["shots", { shots: 2 }]].map(([a, counts]) => ({ analyser: `creatorbrio.${a}@1`, state: broken && a === "subtitles" ? "failed" : "succeeded", attempts: 1, updatedAt: at, counts: broken && a === "subtitles" ? null : counts })) });
      else if (pathname === "/api/video/media") json({ media: [media(id), { ...media(other), derived: { state: "succeeded", attempts: 1, files: [] } }] });
      else if (pathname === `/api/video/library/media/${id}`) json({ mediaId: id, analyses: [] });
      else if (pathname === "/api/video/library/folders") json({ folders: folderState ? [folder()] : [] });
      else if (pathname === "/api/video/productions") json({ productions: [] });
      else void r.continue();
    });
    const click = (name: string, role = "button") => tab.locator(`::-p-aria([name="${name}"][role="${role}"])`).setTimeout(30_000).click();
    const said = (t: string) => sees(tab, t);

    await tab.goto(`${app.url}/studio?section=library`, { waitUntil: "domcontentloaded" });
    await click("Add footage");
    await tab.select("#add-footage-target", "dawn");
    await click("One video");
    await tab.type("#add-footage-path", "/films/long.mkv");
    await click("Add video");
    await said("You can close this");
    await expect.poll(() => finishCopy !== null).toBe(true);
    await (await tab.waitForSelector('[role="dialog"] form ::-p-text(Close)'))!.click();
    await click("My Videos", "link");
    await said("No videos yet");
    const added = tab.waitForResponse((r) => r.url().endsWith("/collections/dawn/media"), { timeout: 30_000 });
    finishCopy!();
    await added;
    await new Promise((r) => setTimeout(r, 500));
    expect(new URL(tab.url()).search).toBe("?section=videos");

    // Back in the library before a second copy ends: the page open by then shows what it brought.
    joined = false;
    await click("Media Library", "link");
    await click("Open Late clips");
    await click("Add footage to Late clips");
    await click("One video");
    await tab.type("#add-footage-path", "/films/late.mkv");
    finishCopy = null;
    await click("Add video");
    await expect.poll(() => finishCopy !== null).toBe(true);
    await (await tab.waitForSelector('[role="dialog"] form ::-p-text(Close)'))!.click();
    await click("My Videos", "link");
    await said("No videos yet");
    await tab.goBack();
    await said("Add the first footage");
    finishCopy!();
    await said("Season 1");

    // And so does the footage step of a new video.
    joined = false;
    await tab.goto(`${app.url}/studio?section=library&collection=late`, { waitUntil: "domcontentloaded" });
    await click("Add footage to Late clips");
    await click("One video");
    await tab.type("#add-footage-path", "/films/late.mkv");
    finishCopy = null;
    await click("Add video");
    await expect.poll(() => finishCopy !== null).toBe(true);
    await (await tab.waitForSelector('[role="dialog"] form ::-p-text(Close)'))!.click();
    await tab.evaluate(() => window.history.pushState(null, "", "/studio?create=library"));
    await said("Your collections");
    await said("No videos yet");
    finishCopy!();
    await tab.waitForFunction(() => !document.body.innerText.includes("No videos yet"), { timeout: 30_000 });
    await tab.goto(`${app.url}/studio?section=library`, { waitUntil: "domcontentloaded" });

    // A collection cancelled while it was being created exists all the same, and is shown.
    await click("New collection");
    await (await tab.waitForSelector('::-p-aria([name="Name"][role="textbox"])', { timeout: 30_000 }))!.type("Made clips");
    for (const choice of ["Copyright exception", "No, internal only"]) await (await tab.waitForSelector(`[role="dialog"] ::-p-text(${choice})`, { timeout: 30_000 }))!.click();
    await click("Create collection");
    await expect.poll(() => finishCreate !== null).toBe(true);
    await click("Cancel");
    finishCreate!();
    await click("Open Made clips");

    // Opening a folder keeps a keyboard in the listing.
    await click("Add footage to Made clips");
    await click("Films");
    await tab.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Back to the drives", { timeout: 30_000 });
    await click("Cancel");

    // A copy refused after its dialog was closed is told where the person is; what is not a video never joins a collection.
    const addOne = async () => {
      finishCopy = null;
      await click("Media Library", "link");
      // The page left has an Add footage of its own; only the list of collections has this button.
      await tab.waitForSelector('::-p-aria([name="Open Dusk clips"][role="button"])', { timeout: 30_000 });
      await click("Add footage");
      await tab.select("#add-footage-target", "dawn");
      await click("One video");
      await tab.type("#add-footage-path", "/films/long.mkv");
      await click("Add video");
      await expect.poll(() => finishCopy !== null).toBe(true);
    };
    await addOne();
    await (await tab.waitForSelector('[role="dialog"] form ::-p-text(Close)'))!.click();
    await click("My Videos", "link");
    finishCopy!(true);
    await said("The footage was not added");
    await said("larger than CreatorBrio can import");
    await click("Dismiss");
    kind = "audio";
    await addOne();
    finishCopy!();
    await said("That file is not a video, so it was not added");
    await click("Cancel");

    // A dialog left with Back stays closed when its collection is opened again.
    await click("Open Dusk clips");
    await click("Add footage");
    await tab.waitForSelector("#add-footage-target");
    await tab.goBack();
    await tab.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: 30_000 });
    await click("Open Dusk clips");
    await said("1 video could not be summarised");
    expect(await tab.$('[role="dialog"]')).toBeNull();

    // A video that could not be summarised is tried again only when the person says so, and a refusal is said.
    expect(paid).toEqual([]);
    await click("Try now");
    await said("Scene summaries were not tried again: it did not answer");
    await click("Try now");
    await said("1 of 1 ready video summarised");
    expect(paid).toEqual([1, 2].map(() => ["/api/video/library/collections/dusk/scenes", { action: "retry" }]));

    // Pause, Resume and a failed video's Try again each ask for what they say.
    broken = true;
    folderState = "running";
    await tab.goto(`${app.url}/studio?section=library&collection=dusk`, { waitUntil: "domcontentloaded" });
    await click("Pause");
    await said("Paused.");
    await click("Resume");
    await tab.waitForSelector('::-p-aria([name="Pause"][role="button"])', { timeout: 30_000 });
    await click("Try again");
    await tab.waitForFunction(() => !document.body.innerText.includes("Try again"), { timeout: 30_000 });
    expect(pressed).toEqual(["pause", "resume", { analyser: "creatorbrio.subtitles@1" }]);

    // The server goes away while a video is being prepared: what was read stays on screen.
    await tab.goto(`${app.url}/studio?section=library&collection=dawn`, { waitUntil: "domcontentloaded" });
    await said("Season 1");
    away = true;
    await expect.poll(() => failedReads, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 500));
    expect(await tab.evaluate(() => document.body.innerText)).toContain("Season 1");
    expect(await tab.evaluate(() => document.body.innerText)).not.toContain("could not be read");
    await tab.close();
  });
});
