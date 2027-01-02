/**
 * Making a video with Claude in the built app (#622), as a person does it:
 * footage, what the video should be, a rule of their own, and then the
 * conversation, in which they write while Claude works and after it. The
 * Claude CLI is a script that calls the real tools over the app's own
 * connection, so what the page shows is what the production really holds.
 * The film is flat colours and a tone; nothing is spent and nothing leaves
 * the machine.
 *
 * Skipped without FFmpeg, Chromium or an up-to-date production build (run
 * `npm run build` first).
 */
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import puppeteer, { type Browser, type ElementHandle, type HTTPRequest, type Page } from "puppeteer";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { DirectorView } from "@/lib/video/director/types";
import { toolPath } from "@/lib/video/media/tools";
import { newEditProduction } from "@/lib/video/production/new-production";
import type { Clip, Production } from "@/types/production";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { chromiumPath } from "./helpers/native-pdf";
import { buildFixtureClip } from "./helpers/source-library-fixture";
import { builtAppMissing, startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const CHROMIUM = chromiumPath();
const MISSING = FFMPEG_MISSING ?? (CHROMIUM ? null : "Chromium is not installed") ?? builtAppMissing();
/** Where a developer looks at what the person sees; nothing is kept without it. */
const SHOTS = process.env.CREATORBRIO_TEST_SHOTS;

const SRT = `1
00:00:01,000 --> 00:00:03,500
The signal came back at dawn.

2
00:00:09,000 --> 00:00:11,000
Nobody had answered it.

3
00:00:20,300 --> 00:00:21,800
Then we leave it open.
`;

describe.skipIf(MISSING)(`making a video with Claude in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let dir: string;
  let film: string;
  const problems: string[] = [];

  const api = async <T,>(route: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${app.url}${route}`, { ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }), headers: { "x-creatorbrio-request": "studio", "sec-fetch-site": "same-origin", origin: app.url, "content-type": "application/json" } });
    const json = await res.json();
    if (!res.ok) throw new Error(`${route} answered ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
    return json as T;
  };
  const until = async <T,>(what: string, check: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> => {
    for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 200))) {
      const value = await check();
      if (value) return value;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    }
  };
  const named = (name: string, role: string) => page.waitForSelector(`::-p-aria([name="${name}"][role="${role}"])`, { timeout: 30_000 }) as Promise<ElementHandle<Element>>;
  const press = async (name: string) => (await named(name, "button")).click();
  const says = (text: string) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: 30_000 }, text);
  const shot = async (name: string) => void (SHOTS && (await page.screenshot({ path: path.join(SHOTS, `${name}.png`) as `${string}.png` })));
  const director = (id: string) => api<{ director: DirectorView }>(`/api/video/productions/${id}/director`).then((r) => r.director);
  const production = (id: string) => api<{ production: Production }>(`/api/video/productions/${id}`).then((r) => r.production);
  const go = (name: string) => writeFile(path.join(dir, name), "");
  const script = (stretches: unknown[]) => writeFile(path.join(dir, "script.json"), JSON.stringify(stretches));
  const part = (id: string, title: string, from: number, subtitle: string) => ({ part: { id, title, beats: [{ film: film.slice(0, 8), from, to: from + 2.5 }, { card: title, subtitle, seconds: 2 }] } });

  beforeAll(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-app-director-")));
    await copyFile(path.join(__dirname, "helpers/fake-director-cli.mjs"), path.join(dir, "cli.mjs"));
    app = await startBuiltApp({ chromium: CHROMIUM!, claudeScript: `#!/usr/bin/env node\nimport(${JSON.stringify(path.join(dir, "cli.mjs"))}).catch((e) => { console.error(e); process.exit(1); });\n` });
    const clip = await buildFixtureClip(path.join(app.scratch, "clip"));
    await mkdir(app.scratch, { recursive: true });
    const srt = path.join(app.scratch, "words.srt");
    await writeFile(srt, SRT);
    const file = path.join(app.scratch, "Signal.Shorts.S01E01.mkv");
    await promisify(execFile)(toolPath("ffmpeg")!, ["-nostdin", "-v", "error", "-y", "-i", clip.file, "-i", srt, "-map", "0", "-map", "1", "-c", "copy", "-c:s", "srt", file]);
    await api("/api/video/library/collections", { id: "signal-shorts", title: "Signal shorts", rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["A test"], use: "publishable" } });
    film = (await api<{ media: { mediaId: string } }>("/api/video/media", { path: file })).media.mediaId;
    await api("/api/video/library/collections/signal-shorts/media", { mediaId: film });
    await until("the film's words and shots", async () => {
      const { analyses } = await api<{ analyses: { state: string }[] }>(`/api/video/library/media/${film}`);
      return analyses.length >= 2 && analyses.every((a) => a.state === "succeeded");
    });
    browser = await puppeteer.launch({ executablePath: CHROMIUM!, headless: true });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    page.on("pageerror", (e) => problems.push(String(e)));
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  }, 180_000);

  // What the page showed when a step did not come, for a developer.
  afterEach(async ({ task }) => void (task.result?.state === "fail" && (await shot("failed"))));

  afterAll(async () => {
    if (SHOTS) await copyFile(path.join(dir, "answers.jsonl"), path.join(SHOTS, "answers.jsonl")).catch(() => undefined);
    await browser?.close();
    await app?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("gives Claude the footage and the wish, talks while it works, and edits what it made", { timeout: 240_000 }, async () => {
    const clipId = "open-p1";
    await script([
      {
        calls: [
          ["studio_overview", {}],
          ["read_film", { film: film.slice(0, 8) }],
          ["notes", { text: "The idea: an answer that came too late." }],
          ["write_part", part("open", "The signal", 1, "It came back at dawn")],
          ["until", "said"],
          ["write_part", { ...part("end", "Left open", 20, "On purpose"), after: "open" }],
          ["render", {}],
          ["watch", {}],
          ["check", {}],
        ],
        text: "Here is a first version: it opens on the signal and ends on the door. Shall the ending stay this short?",
        usd: 1.25,
      },
      // Asked once whether anything can go on without the answer; nothing can.
      { calls: [], text: "WAIT", usd: 1.3 },
      { calls: [["until", "more"], ["write_part", part("end", "Left open", 18, "Longer, as you asked")]], text: "WAIT", usd: 1.75 },
    ]);

    await page.goto(`${app.url}/studio`, { waitUntil: "networkidle0" });
    await shot("home");
    await press("From my library");
    await says("Signal shorts");
    await press("Continue to story");
    await (await named("Creative direction", "textbox")).type("Tell why the signal was never answered.");
    await press("Add a rule");
    await (await named("Rule 1", "textbox")).type("No music.");
    await page.select('select[aria-label="How binding rule 1 is"]', "must");
    await page.select("#video-length", "open");
    await says("As long as the story holds.");
    await shot("direction");
    await press("Make this video");

    await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "progress", { timeout: 30_000 });
    const id = new URL(page.url()).searchParams.get("production")!;
    await says("Claude is working");
    await until("the first part", async () => (await production(id)).storyboard?.scenes.length === 1);
    expect((await director(id)).brief).toMatchObject({ length: null, rules: [{ text: "No music.", strength: "must" }], source: { mediaIds: [film] } });
    await shot("working");

    // Said while it works: kept, shown as not read yet, and read at the next step.
    await (await named("Write to Claude", "textbox")).type("Please end on the open door.");
    await press("Send");
    await says("Claude reads this at its next step.");
    await go("said");
    await until("the message to be read", async () => (await director(id)).messages.every((m) => !m.waiting));
    await says("Shall the ending stay this short?");
    await says("Waiting for you");
    await page.waitForFunction(() => document.querySelector("video")?.getAttribute("src")?.includes("video.mp4"), { timeout: 30_000 });
    await shot("waiting");
    const answers = (await readFile(path.join(dir, "answers.jsonl"), "utf-8")).trim().split("\n").map((l) => JSON.parse(l) as { name: string; refused: boolean; kinds: string[]; text: string });
    expect(answers.filter((a) => a.refused)).toEqual([]);
    expect(answers.find((a) => a.name === "watch")!.kinds).toContain("image");
    expect(answers.some((a) => a.text.includes("Please end on the open door."))).toBe(true);

    // A person's own edit in the editor stays theirs while Claude goes on, and the editor follows what Claude changes.
    // Whether the video also has an automatic run is not answered yet, and its conversation is there all the same.
    const waiting: HTTPRequest[] = [];
    const hold = (r: HTTPRequest) => void (new URL(r.url()).pathname.endsWith("/autopilot") ? waiting.push(r) : r.continue());
    await page.setRequestInterception(true);
    page.on("request", hold);
    await press("Open editor");
    await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-tab="assistant"]')?.innerText === "Claude", { timeout: 30_000 });
    await page.click('[data-tab="assistant"]');
    await says("Shall the ending stay this short?");
    expect(waiting.length).toBeGreaterThan(0);
    page.off("request", hold);
    for (const r of waiting) await r.continue();
    await page.setRequestInterception(false);
    const before = await production(id);
    const clip = before.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === clipId)!;
    await api(`/api/video/productions/${id}/changes`, { baseRevision: before.revision, summary: "Shorter", ops: [{ op: "trimClip", clipId, edge: "out", toFrame: clip.start + 30 }] });
    await (await named("Write to Claude", "textbox")).type("A little longer.");
    await page.keyboard.press("Enter");
    await says("Claude is working. You can edit and write meanwhile.");
    await shot("editor");
    await go("more");
    await until("the longer ending", async () => JSON.stringify(await production(id)).includes("Longer, as you asked"));
    await page.waitForFunction((r) => document.body.innerText.includes(`Revision ${r}`), { timeout: 30_000 }, (await production(id)).revision);
    const now = (await production(id)).timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === clipId)!;
    expect(now).toMatchObject({ duration: 30, provenance: { by: "user" } });
    await until("its turn to end", async () => !(await director(id)).working);

    // One undo takes one step of Claude's back.
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.title === "Undo Claude's change" && !b.disabled), { timeout: 30_000 });
    await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.title === "Undo Claude's change")!.click());
    await until("the undo", async () => !JSON.stringify(await production(id)).includes("Longer, as you asked"));

    // And the list of videos says how it stands.
    await page.goto(`${app.url}/studio?section=videos`, { waitUntil: "networkidle0" });
    await says("Waiting for you");
    await shot("videos");
    expect(problems).toEqual([]);
  });

  it("stops, is there after a restart, and goes on", { timeout: 120_000 }, async () => {
    await rm(path.join(dir, "started.jsonl"), { force: true });
    await script([{ calls: [["write_part", part("one", "One", 1, "First")], ["until", "never"]], text: "", usd: 1 }, { calls: [["write_part", part("two", "Two", 9, "Second")]], text: "That is all I need from you: does it work?", usd: 2 }]);
    const { productionId: id } = await api<{ productionId: string }>("/api/video/director", { instruction: "Two parts.", format: "youtube", collectionId: "signal-shorts", mediaIds: [film], narration: false });
    await until("the first part", async () => (await production(id)).storyboard?.scenes.length === 1);
    await app.restart();
    await page.goto(`${app.url}/studio?production=${id}`, { waitUntil: "networkidle0" });
    await says("CreatorBrio was closed while Claude worked.");
    await shot("interrupted");
    await press("Continue");
    await says("does it work?");
    expect((await production(id)).storyboard?.scenes.map((s) => s.id)).toEqual(["one", "two"]);
    // It is reminded that the video is not finished and has nothing more to do: at rest before another video begins.
    await until("its turn to end", async () => !(await director(id)).working);
  });

  it("leads to the allowance when it is used up, and goes on once it is given more", { timeout: 120_000 }, async () => {
    await rm(path.join(dir, "started.jsonl"), { force: true });
    await script([{ calls: [["write_part", part("one", "One", 1, "First")]], text: "", usd: 1.2 }, { calls: [["write_part", part("two", "Two", 9, "Second")]], text: "Both are there. Shall I end it here?", usd: 1.3 }]);
    const { productionId: id } = await api<{ productionId: string }>("/api/video/director", { instruction: "Two parts.", format: "youtube", collectionId: "signal-shorts", mediaIds: [film], narration: false, budgetUsd: 1 });
    await until("its allowance to be used up", async () => (await director(id)).held?.code === "allowance");
    await page.setViewport({ width: 390, height: 844 });
    await page.goto(`${app.url}/studio?production=${id}`, { waitUntil: "networkidle0" });
    await says("Allow it more to go on.");
    await press("Continue");
    await page.waitForFunction(() => document.activeElement?.matches("[data-allowance]") && document.activeElement.getBoundingClientRect().bottom < innerHeight, { timeout: 30_000 });
    await page.keyboard.type("3");
    await page.keyboard.press("Enter");
    await says("Shall I end it here?");
    await until("its turn to end", async () => !(await director(id)).working);
    expect((await director(id)).spent.allowanceUsd).toBe(3);
    await page.setViewport({ width: 1440, height: 900 });
  });

  it("helps with a video made by hand once it is asked", { timeout: 120_000 }, async () => {
    await rm(path.join(dir, "started.jsonl"), { force: true });
    await script([{ calls: [["write_part", { part: { id: "card", title: "Opening", beats: [{ card: "Mine", subtitle: "By hand", seconds: 3 }] } }]], text: "There is an opening card now.", usd: 1 }]);
    await api("/api/video/productions", { production: newEditProduction({ id: "by-hand", name: "By hand", at: new Date().toISOString(), format: "youtube" }) });
    await page.goto(`${app.url}/studio?production=by-hand&view=edit`, { waitUntil: "networkidle0" });
    await page.click('[data-tab="assistant"]');
    await says("Ask Claude for anything in this video");
    await shot("by-hand");
    await (await named("Write to Claude", "textbox")).type("Make an opening card.");
    await page.keyboard.press("Enter");
    await says("There is an opening card now.");
    expect((await production("by-hand")).storyboard?.scenes.map((s) => s.title)).toEqual(["Opening"]);
    // A voice that costs money is not used until the person allows it here.
    await page.evaluate(() => [...document.querySelectorAll("summary")].find((e) => e.textContent === "What Claude may use")!.click());
    await page.waitForFunction(() => document.body.innerText.includes("no paid voice is used for this video until you allow it"));
    await shot("by-hand-may-use");

    // A turn that ends without a word is told, and can be gone on with.
    await (await named("Write to Claude", "textbox")).type("And another.");
    await page.keyboard.press("Enter");
    await says("Claude ended without an answer.");
    await named("Continue", "button");
  });
});
