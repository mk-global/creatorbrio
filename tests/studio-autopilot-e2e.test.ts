/**
 * Automatic production end to end in the production build (#284, under
 * #278; narrated since #345): a person opens the Studio, which needs no
 * pairing (#493), and makes a 30 second Reel from one instruction. Offline,
 * research reads no pages and the run says so; the person adds a source and
 * its claims through the change route (its text written where research keeps
 * page text), resumes, and follows the run
 * through verification and the chaptered script to a verified render. One
 * scene's title edited in the Outline re-runs only that scene's work; the
 * Outline sends an edit once, nothing for a field left as it was, and resets
 * one the store refused. A scene edited by hand whose title then changes
 * leaves a finding that is shown whole, above the steps, without scrolling at
 * 1440x900 (#335). A claim corrected while the run is stopped holds the
 * lines citing it, and the Outline marks them though no pass reported them
 * (#356). A production built through the API with no run shows its held line
 * in the Outline, which releases it, and the Inspector keeps a caption's own
 * words in one step (#357). The Inspector offers a caption's words only when
 * the production's journal says a person wrote them, never for automatic
 * production's, and a locked scene's held line offers nothing the engine
 * refuses (#372). A figure the script says gets a graphic of the motion library,
 * which the finished MP4 shows and which keeps the words a person gives it in
 * the Inspector (#531). The model is a Node script standing in for the Claude CLI, so
 * nothing is spent; the render is real.
 * What the store and the run hold is checked through the API, so a page that
 * merely looks right cannot pass.
 *
 * Skipped without FFmpeg, Chromium or an up-to-date production build (run
 * `npm run build` first).
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import puppeteer, { type Browser, type ElementHandle, type HTTPRequest, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { toolPath } from "@/lib/video/media/tools";
import { newEditProduction } from "@/lib/video/production/new-production";
import { ProductionStore } from "@/lib/video/production/store";
import { planTrim } from "@/lib/video/studio/edits";
import type { Clip, Production } from "@/types/production";

import { NARRATED_PAGE, NARRATED_RESEARCH, NO_FINDINGS, SCRIPT, VERDICT } from "./helpers/autopilot-fixtures";
import { handBuiltProduction, TYPED_CAPTION } from "./helpers/production-fixtures";
import { commitAsEarlierEngine } from "./helpers/journal-fixtures";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { chromiumPath } from "./helpers/native-pdf";
import { builtAppMissing, startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const CHROMIUM = chromiumPath();
const MISSING = FFMPEG_MISSING ?? (CHROMIUM ? null : "Chromium is not installed") ?? builtAppMissing();

// One video with a figure in it, for the graphic automatic production puts on it (#531).
const FORTY = "forty percent of the people who saw morning light fell asleep earlier that night";
const COUNTED = {
  instruction: "How many people sleep better after morning light",
  page: { url: "https://sleep.example/count", title: "Counting sleepers", text: `Counting sleepers. In one study, ${FORTY}.` },
  script: { ...SCRIPT, chapters: SCRIPT.chapters.map((c, i) => (i === 0 ? c : { ...c, sections: c.sections.map((s, j) => (j === 0 ? { ...s, lines: [{ text: `In one study, ${FORTY}.`, claims: ["C1"] }, s.lines[1]] } : s)) })) },
};

// The verifier, the editorial critic and the story director (who writes, revises a line and repairs a chapter) answer as the fixtures do; anything else (research's web
// search among them) gets an answer it cannot use, as a machine with no network would.
// The Assistant (#556) is answered as its call reads an answer: a signed-in subscription, then one result with JSON as its text.
const STAND_IN = `#!/usr/bin/env node
if (process.argv[2] === "auth") {
  process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
  process.exit(0);
}
// The library's counting percentage on the line that says forty percent (#531); every other script gets no graphic.
const counted = (text) => {
  const line = /(L\\d+) \\[choose[^\\]]*\\] narrator[^\\n]*forty percent/.exec(text);
  const graphic = /(\\d+)\\. Counting percentage \\(/.exec(text);
  return line && graphic ? [{ graphic: Number(graphic[1]), from: line[1], to: line[1], lands: "forty percent", values: { value: 40, label: "fell asleep earlier that night" }, why: "It is the one figure of the video." }] : [];
};
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  const argv = process.argv.join(" ");
  if (argv.includes("You are a creative director watching a finished cut")) {
    const idea = (title, change) => ({ title, scene: "S2", problem: "It is over before it is felt.", fix: "Give it time.", changes: [change] });
    const answer = { works: "The opening asks a real question.", ideas: [idea("Let the point land", { do: "pause", line: "L2", seconds: 2 }), idea("A plainer title", { do: "title", scene: "S2", text: "Plainly said" })] };
    process.stdout.write(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }) + "\\n" + JSON.stringify({ type: "result", is_error: false, total_cost_usd: 0.3, result: JSON.stringify(answer) }) + "\\n");
    return;
  }
  // The finished cut is read whole before it is rendered (#615), and stands as it is.
  if (argv.includes("You are the director of a video whose script")) {
    process.stdout.write(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }) + "\\n" + JSON.stringify({ type: "result", is_error: false, total_cost_usd: 0.1, result: JSON.stringify({ works: "It says one thing and says it plainly.", ideas: [] }) }) + "\\n");
    return;
  }
  if (argv.includes("You are the editor sitting beside a video creator")) {
    const calm = !input.includes("Add some music");
    const answer = calm
      ? { reply: "It has room to land now.", question: null, changes: [{ do: "pause", line: "L2", seconds: 1.5 }, { do: "title", scene: "S2", text: "With room" }], lesson: "Leave a silence after the main point." }
      : { reply: "There is no music of yours to add yet.", question: null, changes: [], lesson: null };
    process.stdout.write(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }) + "\\n" + JSON.stringify({ type: "result", is_error: false, total_cost_usd: 0.05, result: JSON.stringify(answer) }) + "\\n");
    return;
  }
  const output = argv.includes("You are the fact verifier")
    ? ${JSON.stringify(VERDICT)}
    : argv.includes("You are the editorial critic")
      ? ${JSON.stringify(NO_FINDINGS)}
      : argv.includes("repairing lines of one chapter")
        ? { lines: [] }
        : argv.includes("revising one line")
          ? { text: "A line that states no fact and can be said in one breath.", claims: [] }
          : argv.includes("You are the story director")
            ? input.includes(${JSON.stringify(COUNTED.instruction)}) ? ${JSON.stringify(COUNTED.script)} : ${JSON.stringify(SCRIPT)}
            : argv.includes("where a narrated video gets a motion graphic")
              ? { graphics: counted(input) }
              : argv.includes("the last reader before motion graphics")
                ? { checks: [{ graphic: 1, ok: input.includes("40%"), problem: "" }] }
                : {};
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.05, structured_output: output }));
});
`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, check: () => Promise<T | null | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

type Step = { kind: string; unit: string; outcome: string };
type Run = { state: string; active: boolean; renderDue?: boolean; passes: number; budget: { spentUsd: number }; report: { pass: number; steps: Step[]; findings: { code: string; severity: string; message: string }[] } | null };

describe.skipIf(MISSING)(`automatic production in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let key = "";

  const api = async <T,>(route: string, body?: unknown): Promise<T> => {
    const init = body === undefined ? {} : { method: "POST", body: JSON.stringify(body) };
    const res = await fetch(`${app.url}${route}`, { ...init, headers: { "x-creatorbrio-human-key": key, "content-type": "application/json" } });
    const json = await res.json();
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${route} answered ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
    return json as T;
  };
  let id = "";
  const run = () => api<{ run: Run & { budget: { capUsd: number } } }>(`/api/video/productions/${id}/autopilot`).then((r) => r.run);
  const settled = (after: number) =>
    until(`a pass after pass ${after}`, async () => {
      const r = await run();
      return r.passes > after && !r.active && r.state !== "running" ? r : null;
    }, 180_000);
  const byName = (name: string) => page.waitForSelector(`::-p-aria(${name})`, { timeout: 30_000 }) as Promise<ElementHandle<Element>>;

  beforeAll(async () => {
    app = await startBuiltApp({ chromium: CHROMIUM!, claudeScript: STAND_IN });
    // The server creates its human key on first use, before it answers; any other answer is reported, not read as a missing file.
    const first = await fetch(`${app.url}/api/video/productions`, { headers: { "x-creatorbrio-human-key": "unknown" } });
    expect(first.status, `the first Production API request answered ${first.status}: ${(await first.text()).slice(0, 200)}`).toBe(401);
    key = (await readFile(path.join(app.dataDir, "video-studio.key"), "utf8")).trim();
    browser = await puppeteer.launch({ executablePath: CHROMIUM!, headless: true });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await app?.stop();
  });

  it("makes a verified video from one instruction, then redoes only the scene a person edits", { timeout: 300_000 }, async () => {
    // The Studio opens straight onto its home: no pairing (#493). A topic video skips footage (#498).
    await page.goto(`${app.url}/studio`, { waitUntil: "networkidle0" });
    await (await byName('[name="From a topic"][role="button"]')).click();

    await (await byName('[name="Creative direction"][role="textbox"]')).type("Explain why morning light helps you sleep");
    await (await byName('[name="Instagram Reel"][role="radio"]')).click();
    await (await byName("Length")).select("30");
    await (await byName('[name="Generate draft"][role="button"]')).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "progress", { timeout: 30_000 });
    id = new URL(page.url()).searchParams.get("production")!;
    type Doc = { revision: number; production: { stage: string; format: { width: number; height: number }; brief: { targetDurationMs: { min: number; max: number } }; script?: { chapters?: { title: string }[] }; storyboard: { scenes: { title: string; status: string }[] } } };
    const production = () => api<Doc>(`/api/video/productions/${id}`);

    // Offline, research reads nothing; the run stops and says what to do.
    const offline = await until("the research attempt", async () => {
      const r = await run();
      return !r.active && r.state !== "running" ? r : null;
    }, 180_000);
    expect(offline.state).toBe("failed");
    expect((await production()).production.brief.targetDurationMs).toEqual({ min: 26_000, max: 35_000 });
    await page.waitForFunction(() => document.body.innerText.includes("Research found no pages to read"), { timeout: 30_000 });

    // The person brings the page: its text where research keeps page text, the source and its claims as their change.
    const blob = createHash("sha256").update(NARRATED_PAGE.text, "utf8").digest("hex");
    await mkdir(path.join(app.dataDir, "video", id, "sources"), { recursive: true });
    await writeFile(path.join(app.dataDir, "video", id, "sources", `${blob}.txt`), NARRATED_PAGE.text);
    const at = new Date().toISOString();
    const source = { id: "src-page", kind: "url", url: NARRATED_PAGE.url, title: NARRATED_PAGE.title, retrievedAt: at, blob, reliability: "primary", retrievedBy: "source-retrieval" };
    const claims = NARRATED_RESEARCH.claims.slice(0, 2).map((c, i) => ({ id: `claim-${i + 1}`, text: c.text, sourceIds: ["src-page"], status: "supported", sensitive: false, evidence: [{ sourceId: "src-page", quote: c.evidence[0].quote }] }));
    await api(`/api/video/productions/${id}/changes`, { baseRevision: (await production()).revision, summary: "Sources", ops: [{ op: "addSource", source }, ...claims.map((claim) => ({ op: "upsertClaim", claim }))] });

    // The editor is open before the run makes anything, so it must show what the run makes without a reload (#392).
    await (await byName('[name="Open editor"][role="button"]')).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "edit", { timeout: 30_000 });
    // The failed run needs the person, so its panel opened by itself; what they type there outlives the pass they start (#499).
    await (await byName("Budget (USD)")).type("7");
    // The address changes before the page does, and the progress view leaving has a Resume of its own: press the editor's.
    await (await page.waitForSelector('section[aria-label="Automatic production"] ::-p-aria([name="Resume"][role="button"])', { timeout: 30_000 }))!.click();
    const first = await settled(offline.passes);
    expect(first.state, JSON.stringify(first)).toBe("idle");
    expect(first.report!.findings.filter((f) => f.severity === "material")).toEqual([]);
    const made = await production();
    expect(made.production.format).toMatchObject({ width: 1080, height: 1920 });
    expect(made.production.stage).toBe("review");
    expect(made.production.script!.chapters!.map((c) => c.title)).toEqual(["Why evenings matter", "What the research found"]);
    expect(made.production.storyboard.scenes.map((s) => s.status)).toEqual(["realized", "realized", "realized", "realized"]);
    const { renders } = await api<{ renders: { state: string; verification?: { ok: boolean }; profile: string }[] }>(`/api/video/productions/${id}/renders`);
    expect(renders[0]).toMatchObject({ state: "succeeded", profile: "instagram", verification: { ok: true } });
    // The Outline shows every spoken line of a scene.
    await byName("Scene 3 line 2");

    expect(await page.$('::-p-aria([name="Automatic production"][role="region"])')).not.toBeNull();
    // The panel says so, and the Outline lists the scenes.
    await page.waitForFunction(() => document.body.innerText.includes("Up to date") && document.body.innerText.includes("Ready for your review"), { timeout: 30_000 });
    // The page was open before the run made the brand background, and shows it without a reload (#392).
    await page.waitForFunction(() => {
      const shown = [...document.querySelectorAll("[data-studio-preview] [data-studio-media]")];
      return shown.length > 0 && shown.every((el) => el instanceof HTMLImageElement && el.naturalWidth > 0);
    }, { timeout: 30_000 });
    // The panel is as the person left it though nothing needs them now: it closes only when they close it (#499).
    const panel = await byName('[name="Automatic production"][role="button"]');
    expect(await panel.evaluate((el) => el.getAttribute("aria-expanded"))).toBe("true");
    const budget = await byName("Budget (USD)");
    expect(await budget.evaluate((el) => (el as HTMLInputElement).value)).toBe("7");
    await budget.click({ clickCount: 3 });
    await page.keyboard.press("Backspace");
    // The story is on the left and the player is the larger part of the row (#499).
    const laid = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const [story, player, timeline] = [box('[role="tabpanel"]:not(.invisible)'), box("[data-studio-preview]"), box('section[aria-label="Timeline"]')];
      return { storyLeft: story.right <= player.left + 1, playerLarger: player.width > story.width, timelineBelow: timeline.top >= player.bottom - 1, fits: document.scrollingElement!.scrollWidth <= innerWidth };
    });
    expect(laid).toEqual({ storyLeft: true, playerLarger: true, timelineBelow: true, fits: true });
    // Choosing a scene moves the player to its start, and choosing a line moves it to that line's scene.
    const frame = () => page.$eval("[data-studio-preview]", (el) => Number((el as HTMLElement).dataset.frame));
    const begins = async (sceneId: string) => {
      const doc = await api<{ production: { timeline: { tracks: { clips: { sceneId?: string; start: number }[] }[] } } }>(`/api/video/productions/${id}`);
      return Math.min(...doc.production.timeline.tracks.flatMap((t) => t.clips).filter((c) => c.sceneId === sceneId).map((c) => c.start));
    };
    await (await page.waitForSelector('button[aria-label^="Go to scene 2, "]', { timeout: 30_000 }))!.click();
    expect(await frame()).toBe(await begins("scene-2"));
    expect(await page.$eval('button[aria-label^="Go to scene 2, "]', (el) => el.getAttribute("aria-current"))).toBe("true");
    await (await byName("Scene 3 line 2")).click();
    expect(await frame()).toBe(await begins("scene-3"));
    // Selecting a clip opens its properties, and the story is a tab away.
    await (await page.waitForSelector('[role="button"][aria-label^="Captions: "]', { timeout: 30_000 }))!.click();
    await page.waitForSelector('[role="tab"][data-tab="properties"][aria-selected="true"]', { timeout: 30_000 });
    await byName('[name="Clip properties"][role="region"]');
    expect(await page.$("::-p-aria(Scene 3 line 2)")).toBeNull();
    // An unsaved draft is still there after a look at the story.
    const cue = await byName("Cue 1 text");
    const cueText = () => page.$eval('[aria-label="Cue 1 text"]', (el) => (el as HTMLInputElement).value);
    const saved = await cueText();
    await cue.type(" draft");
    const draft = await cueText();
    expect(draft).not.toBe(saved);
    await (await byName('[name="Story"][role="tab"]')).click();
    await byName("Scene 3 line 2");
    await (await byName('[name="Properties"][role="tab"]')).click();
    expect(await (await byName("Cue 1 text")).evaluate((el) => (el as HTMLInputElement).value)).toBe(draft);
    await (await byName('[name="Revert"][role="button"]')).click();
    expect(await cueText()).toBe(saved);
    await (await byName('[name="Story"][role="tab"]')).click();
    // Every state the page draws from here on, as the pass's headline and the editor's revision (#368).
    await page.evaluate(() => {
      const drawn: [string, string][] = [];
      (window as unknown as { drawn: typeof drawn }).drawn = drawn;
      const read = () => {
        const headline = [...document.querySelectorAll('section[aria-label="Automatic production"] h3')].map((h) => h.textContent ?? "").find((t) => t.startsWith("Pass ")) ?? "";
        const revision = [...document.querySelectorAll("span")].map((el) => el.textContent ?? "").find((t) => /^Revision \d+$/.test(t)) ?? "";
        drawn.push([headline, revision]);
      };
      new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const title = await byName("Scene 2 title");
    await title.click({ clickCount: 3 });
    await title.type("Sunlight first");
    await page.keyboard.press("Enter");

    const second = await settled(first.passes);
    // The pass's report is drawn together with the production it committed, never over the revision before it, so a line
    // the pass rewrote is never marked as changed since its review while the editor reloads (#368).
    const committed = `Revision ${(await production()).revision}`;
    const heading = `Pass ${second.report!.pass}:`;
    await page.waitForFunction((h, r) => [...document.querySelectorAll("h3")].some((el) => el.textContent?.startsWith(h)) && document.body.innerText.includes(r), { timeout: 30_000 }, heading, committed);
    const drawn = await page.evaluate(() => (window as unknown as { drawn: [string, string][] }).drawn);
    const withReport = drawn.filter(([headline]) => headline.startsWith(heading));
    expect(withReport.length).toBeGreaterThan(0);
    expect([...new Set(withReport.map(([, revision]) => revision))]).toEqual([committed]);
    // Nor is the production the pass committed drawn under the report before it.
    expect([...new Set(drawn.filter(([, revision]) => revision === committed).map(([headline]) => headline.startsWith(heading)))]).toEqual([true]);
    // Exactly that scene's realization and check: nothing else ran.
    const did = (r: Run) => r.report!.steps.filter((x) => x.outcome === "ran").map((x) => `${x.kind}:${x.unit}`).sort();
    expect(did(second)).toEqual(["check-scene:scene-2", "realize:scene-2"]);
    // The finished video follows once editing has stopped, and only it is made (#556).
    expect(second.renderDue).toBe(true);
    const finished = await settled(second.passes);
    expect(did(finished)).toEqual([`check-render:${id}`, `render:${id}`]);
    expect((await production()).production.storyboard.scenes[1]).toMatchObject({ title: "Sunlight first", status: "realized" });
    // The edit cost no model call.
    expect(second.budget.spentUsd).toBeCloseTo(first.budget.spentUsd);
    // The edited field kept keyboard focus through the save and the pass.
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Scene 2 title");
    // The progress view shows every stage done and plays the draft, and Review and edit returns to the editor (#498).
    await page.goto(`${app.url}/studio?production=${id}&view=progress`, { waitUntil: "networkidle0" });
    await page.waitForFunction(() => document.body.innerText.includes("Your draft is ready."), { timeout: 30_000 });
    // Every stage is done, or skipped when the video is silent; none is waiting, under way or stopped.
    const stages = await page.$$eval('ol[aria-label="Progress"] li', (items) => items.map((li) => li.textContent ?? ""));
    expect(stages).toHaveLength(8);
    for (const stage of stages) expect(stage).toMatch(/(done|skipped)\. /);
    await (await byName('[name="Review and edit"][role="button"]')).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "edit", { timeout: 30_000 });
    await byName("Scene 3 line 2");
  });

  it("changes the video from what a person says, shows it, and takes it back in one press (#556)", { timeout: 180_000 }, async () => {
    const tab = await browser.newPage();
    await tab.setViewport({ width: 1440, height: 900 });
    try {
      type Doc = { revision: number; production: { storyboard: { scenes: { id: string; title: string; cut?: { pauses?: { ms: number }[] } }[]; structure: { direction?: object } }; timeline: { tracks: { clips: { start: number; duration: number }[] }[] } } };
      const production = () => api<Doc>(`/api/video/productions/${id}`);
      const before = await production();
      const passes = (await run()).passes;
      const scene = before.production.storyboard.scenes[1];
      const press = async (name: string) => (await tab.waitForSelector(`::-p-aria([name="${name}"][role="button"])`, { timeout: 30_000 }))!.click();
      const shows = (text: string) => tab.waitForFunction((t) => (document.querySelector('[role="tabpanel"]:not(.invisible)') as HTMLElement | null)?.innerText.includes(t), { timeout: 60_000 }, text);

      await tab.goto(`${app.url}/studio?production=${id}&view=edit`, { waitUntil: "networkidle0" });
      // Words highlighted in the second scene take the player there and go along.
      await tab.waitForSelector('[aria-label="Scene 2 line 1"]', { timeout: 30_000 });
      await tab.evaluate(() => {
        const field = document.querySelector<HTMLTextAreaElement>('[aria-label="Scene 2 line 1"]')!;
        field.focus();
        field.setSelectionRange(0, 12);
        field.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      });
      await (await tab.waitForSelector('[role="tab"][data-tab="assistant"]', { timeout: 30_000 }))!.click();
      await shows("What would you like to change?");
      // Beside the field is what leaves the computer, the stills an effect on one thing takes among it (#615).
      await shows("three small still pictures of that shot from your own footage are sent to find it, for at most eight things in a request");
      await shows(scene.title);
      await press("Leave out the highlighted words");
      const field = (await tab.waitForSelector('::-p-aria([name="Ask for a change"][role="textbox"])', { timeout: 30_000 }))!;
      await field.type("Let it breathe");
      await tab.keyboard.press("Enter");
      // It would write over the title typed before, so it says what it would do and waits for a yes.
      await shows("Nothing has changed yet. This would be done:");
      await shows("1.5 seconds of quiet after");
      await shows(scene.title);
      expect((await production()).revision).toBe(before.revision);
      // Whether to do it in every video is not asked beside whether to do it at all.
      expect(await tab.evaluate(() => document.body.innerText)).not.toContain("video from now on?");
      await press("Go ahead");
      await shows("It has room to land now.");
      await until("the change", async () => (await production()).production.storyboard.scenes[1].title === "With room");
      const changed = await settled(passes);
      expect(changed.state, JSON.stringify(changed)).toBe("idle");
      expect(changed.budget.spentUsd).toBeCloseTo((await run()).budget.spentUsd);
      // The page shows the video as it is now, without a reload.
      await tab.waitForFunction(() => [...document.querySelectorAll('button[aria-label^="Go to scene 2, "]')].length > 0, { timeout: 30_000 });
      await tab.waitForFunction((r) => Number(/Revision (\d+)/.exec(document.body.innerText)?.[1]) > r, { timeout: 30_000 }, before.revision);
      // What was said of every video is only offered, and nothing is kept unless it is pressed.
      await shows("video from now on?");

      await press("Take this back");
      await shows("Taken back.");
      const back = await production();
      expect(back.production.storyboard).toEqual(before.production.storyboard);
      expect(back.production.timeline).toEqual(before.production.timeline);

      // Only an answer changes nothing, and the conversation is there after a reload.
      await field.type("Add some music");
      await press("Send");
      await shows("There is no music of yours to add yet.");
      expect((await production()).revision).toBe(back.revision);
      await tab.reload({ waitUntil: "networkidle0" });
      await (await tab.waitForSelector('[role="tab"][data-tab="assistant"]', { timeout: 30_000 }))!.click();
      await shows("Let it breathe");
      await shows("There is no music of yours to add yet.");

      // After an undo automatic production waits for the person; Continue has it on again for what follows.
      const waited = await until("the pause", async () => {
        const r = await run();
        return r.state === "paused_for_history" && !r.active ? r : null;
      });
      await api(`/api/video/productions/${id}/autopilot/resume`, {});
      expect((await settled(waited.passes)).state).toBe("idle");

      // A review of the whole video proposes, and only what is ticked is made (#557).
      const reviewed = await production();
      const kept = (await run()).passes;
      await press("Review my video");
      await shows("The opening asks a real question.");
      await shows("Make all 2 improvements");
      expect((await production()).revision).toBe(reviewed.revision);
      await (await tab.waitForSelector('::-p-aria([name="Let the point land"][role="checkbox"])', { timeout: 30_000 }))!.click();
      await press("Make 1 improvement");
      // The idea is a new title for a scene whose title was typed: chosen or not, that is asked first.
      await shows("Nothing has changed yet. This would be done:");
      expect((await production()).revision).toBe(reviewed.revision);
      await press("Go ahead");
      await until("the improvement", async () => (await production()).production.storyboard.scenes[1].title === "Plainly said");
      expect((await production()).production.storyboard.scenes[1].cut).toEqual(reviewed.production.storyboard.scenes[1].cut);
      expect((await settled(kept)).state).toBe("idle");
      await press("Take this back");
      await shows("Make 1 improvement");
      expect((await production()).production.storyboard).toEqual(reviewed.production.storyboard);
      const again = await until("the pause", async () => {
        const r = await run();
        return r.state === "paused_for_history" && !r.active ? r : null;
      });
      await api(`/api/video/productions/${id}/autopilot/resume`, {});
      expect((await settled(again.passes)).state).toBe("idle");
    } finally {
      await tab.close();
    }
  });

  it("sets the budget, stops a run and resumes it from the panel", { timeout: 300_000 }, async () => {
    expect(id).not.toBe("");
    const before = await run();
    await (await byName('[name="Automatic production"][role="button"]')).click();
    await (await byName("Budget (USD)")).type("3");
    await (await byName('[name="Set budget"][role="button"]')).click();
    await until("the new budget", async () => (await run()).budget.capUsd === 3);
    await page.waitForFunction(() => document.body.innerText.includes("of $3.00"), { timeout: 30_000 });

    // An edit makes the run wait for more; Stop ends that wait or the pass it started.
    const title = await byName("Scene 3 title");
    await title.click({ clickCount: 3 });
    await title.type("Coffee before noon");
    await page.keyboard.press("Enter");
    await (await byName('[name="Stop"][role="button"]')).click();
    const stopped = await until("the stopped run", async () => {
      const r = await run();
      return r.state === "stopped" && !r.active ? r : null;
    });
    await page.waitForFunction(() => document.body.innerText.includes("Stopped"), { timeout: 30_000 });

    await (await byName('[name="Resume"][role="button"]')).click();
    const resumed = await settled(stopped.passes);
    expect(resumed.state, JSON.stringify({ stopped, resumed })).toBe("idle");
    expect(resumed.passes).toBeGreaterThan(before.passes);
    const scenes = (await api<{ production: { storyboard: { scenes: { title: string; status: string }[] } } }>(`/api/video/productions/${id}`)).production.storyboard.scenes;
    expect(scenes[2]).toMatchObject({ title: "Coffee before noon", status: "realized" });
    expect(scenes).toHaveLength(4);
    await page.waitForFunction(() => document.body.innerText.includes("Up to date"), { timeout: 30_000 });
  });

  it("sends an Outline edit once, takes a second, sends nothing for a field left as it was, and resets a refused one", { timeout: 300_000 }, async () => {
    expect(id).not.toBe("");
    type Doc = { revision: number; production: { storyboard: { scenes: { title: string; status: string }[] } } };
    const production = () => api<Doc>(`/api/video/productions/${id}`);
    const change = async (summary: string, ops: unknown[]) => api(`/api/video/productions/${id}/changes`, { baseRevision: (await production()).revision, summary, ops });
    const field = async (name: string) => (await byName(name)).evaluate((el) => ({ value: (el as HTMLInputElement).value, readOnly: (el as HTMLInputElement).readOnly }));

    // Stored text with spacing the field would tidy, made over the API.
    const quiet = await run();
    await change("Spaced title", [{ op: "editScene", sceneId: "scene-3", patch: { title: "Coffee  before noon" } }]);
    const spaced = await settled(quiet.passes);
    await page.reload({ waitUntil: "networkidle0" });
    await until("the spaced title", async () => (await field("Scene 3 title")).value === "Coffee  before noon");

    // Every change set the page sends is counted, and one can be held in flight.
    let posts = 0;
    const held: { hold: boolean; release?: () => void } = { hold: false };
    const onRequest = (request: HTTPRequest) => {
      if (request.isInterceptResolutionHandled()) return;
      if (request.method() === "POST" && new URL(request.url()).pathname === `/api/video/productions/${id}/changes`) {
        posts += 1;
        if (held.hold) {
          held.release = () => void request.continue();
          return;
        }
      }
      void request.continue();
    };
    await page.setRequestInterception(true);
    page.on("request", onRequest);
    try {
      // A field left as it was sends nothing, even when its stored text has spacing it would tidy.
      for (const name of ["Scene 3 title", "Scene 1 title"]) {
        await (await byName(name)).focus();
        await page.keyboard.press("Tab");
      }
      await sleep(1_000);
      expect(posts).toBe(0);

      // Enter sends the edit once. While it is in flight every field is read-only, and a
      // second Enter or leaving the field sends nothing and keeps what the person typed.
      held.hold = true;
      const title = await byName("Scene 1 title");
      await title.click({ clickCount: 3 });
      await title.type("Wind down early");
      await page.keyboard.press("Enter");
      await until("the held edit", async () => held.release !== undefined);
      expect(await field("Scene 2 title")).toMatchObject({ readOnly: true });
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await sleep(500);
      expect(await field("Scene 1 title")).toMatchObject({ value: "Wind down early" });
      expect(posts).toBe(1);
      held.hold = false;
      held.release!();
      await until("the fields to be editable again", async () => !(await field("Scene 2 title")).readOnly);
      expect(posts).toBe(1);
      expect((await production()).production.storyboard.scenes[0].title).toBe("Wind down early");
      const first = await settled(spaced.passes);
      expect((await production()).production.storyboard.scenes[0].status).toBe("realized");

      // The same field takes a second edit without the page being loaded again, once the
      // editor shows the pass's work, so the edit is made on the revision the pass left.
      // What the pass did is part of the edit's own step (#556), so the revision it left is what says it is shown.
      const left = `Revision ${(await production()).revision}`;
      await page.waitForFunction((r) => document.body.innerText.includes(r), { timeout: 30_000 }, left);
      const again = await byName("Scene 1 title");
      await again.click({ clickCount: 3 });
      await again.type("Wind down by ten");
      await page.keyboard.press("Enter");
      await until("the second edit to be stored", async () => (await production()).production.storyboard.scenes[0].title === "Wind down by ten");
      expect(posts).toBe(2);
      const edited = await settled(first.passes);

      // A refused edit does not look saved: the field goes back to the stored title. The engine refuses this one as
      // stale, because another change was committed while it was in flight.
      held.hold = true;
      held.release = undefined;
      const stale = await byName("Scene 1 title");
      await stale.click({ clickCount: 3 });
      await stale.type("Typed here");
      await page.keyboard.press("Enter");
      await until("the held edit", async () => held.release !== undefined);
      await change("Renamed meanwhile", [{ op: "renameProduction", name: "Sleep better tonight" }]);
      held.hold = false;
      held.release!();
      await until("the refused edit to reset", async () => (await field("Scene 1 title")).value === "Wind down by ten");
      expect(posts).toBe(3);
      expect((await production()).production.storyboard.scenes[0].title).toBe("Wind down by ten");
      const renamed = await settled(edited.passes);

      // A locked scene's title cannot change: its field is read-only and says why, and typing in it sends nothing.
      await change("Final", [{ op: "setSceneStatus", sceneId: "scene-1", status: "final" }]);
      await change("Locked", [{ op: "setSceneStatus", sceneId: "scene-1", status: "locked" }]);
      await settled(renamed.passes);
      await page.reload({ waitUntil: "networkidle0" });
      await until("the locked scene's title", async () => (await field("Scene 1 title")).value === "Wind down by ten");
      expect(await field("Scene 1 title")).toMatchObject({ readOnly: true });
      const note = await (await byName("Scene 1 title")).evaluate((el) => document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent);
      expect(note).toBe("This scene is locked, so it cannot change.");
      const locked = await byName("Scene 1 title");
      await locked.click({ clickCount: 3 });
      await locked.type("Typed here");
      await page.keyboard.press("Enter");
      await sleep(500);
      expect(await field("Scene 1 title")).toMatchObject({ value: "Wind down by ten" });
      expect(posts).toBe(3);
      expect((await production()).production.storyboard.scenes[0]).toMatchObject({ title: "Wind down by ten", status: "locked" });
    } finally {
      page.off("request", onRequest);
      await page.setRequestInterception(false);
    }
  });

  it("shows a finding that asks for a decision whole, above the pass's steps, without scrolling at 1440x900 (#335)", { timeout: 300_000 }, async () => {
    expect(id).not.toBe("");
    type Doc = { revision: number; production: { timeline: { tracks: { clips: { id: string; capability?: { params: Record<string, unknown> } }[] }[] } } };
    const production = () => api<Doc>(`/api/video/productions/${id}`);
    const change = async (summary: string, ops: unknown[]) => api(`/api/video/productions/${id}/changes`, { baseRevision: (await production()).revision, summary, ops });

    // From the page as a person opens it: the earlier tests' clicks in the Outline leave its panel scrolled.
    await page.reload({ waitUntil: "networkidle0" });
    // The real run's case: a scene edited by hand whose title then changes, which automatic production will not overwrite.
    const quiet = await run();
    const params = (await production()).production.timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === "scene-2-title")!.capability!.params;
    await change("Title at the top", [{ op: "setGraphicParams", clipId: "scene-2-title", params: { ...params, align: "top" } }]);
    await change("Retitled", [{ op: "editScene", sceneId: "scene-2", patch: { title: "Light before screens" } }]);
    const kept = await until("the pass that keeps the hand edit", async () => {
      const r = await run();
      return r.passes > quiet.passes && !r.active && r.state !== "running" && r.report?.findings.some((f) => f.code === "hand_edit_kept") ? r : null;
    }, 180_000);
    const message = kept.report!.findings.find((f) => f.code === "hand_edit_kept")!.message;

    await page.waitForFunction((text) => document.body.innerText.includes(text) && document.body.innerText.includes("Needs your decision"), { timeout: 30_000 }, message);
    const decisions = await byName('[name="Needs your decision"][role="list"]');
    // Measured, not read: every decision is drawn whole (nothing overflows its item), and this one lies inside the
    // panel's box, clear of the fade at its foot, in the window, and above the first step, with nothing scrolled.
    const seen = await decisions.evaluate((list, text) => {
      const details = list.closest('[id$="-details"]')!;
      const items = [...list.querySelectorAll("li")];
      const item = items.find((li) => li.textContent!.includes(text))!;
      const firstStep = list.nextElementSibling!.querySelector("li")!;
      const [r, box, step, fade] = [item, details, firstStep, details.lastElementChild!].map((e) => e.getBoundingClientRect());
      return {
        text: item.textContent,
        clipped: items.filter((li) => li.scrollHeight > li.clientHeight || li.scrollWidth > li.clientWidth).length,
        scrolled: details.scrollTop,
        inPanel: r.top >= box.top && r.bottom <= box.bottom,
        aboveFade: r.bottom <= fade.top,
        inWindow: r.top >= 0 && r.bottom <= window.innerHeight,
        aboveSteps: r.bottom <= step.top,
      };
    }, message);
    expect(seen).toEqual({ text: `Scene 2: ${message}`, clipped: 0, scrolled: 0, inPanel: true, aboveFade: true, inWindow: true, aboveSteps: true });

    // The steps run past the panel's foot, and macOS hides the scroll bar: a fade says there is more, until the end is reached.
    const details = (await decisions.evaluateHandle((list) => list.closest('[id$="-details"]')!)) as ElementHandle<HTMLElement>;
    const cue = () => details.evaluate((box) => ({ overflows: box.scrollHeight > box.clientHeight, hidden: box.lastElementChild!.getAttribute("aria-hidden"), opacity: getComputedStyle(box.lastElementChild!).opacity }));
    await until("the fade while there is more below", async () => (await cue()).opacity === "1");
    expect(await cue()).toEqual({ overflows: true, hidden: "true", opacity: "1" });
    // STUDIO_E2E_ARTIFACTS names a folder to keep the panel's picture in, for a person to look at.
    const keep = process.env.STUDIO_E2E_ARTIFACTS;
    if (keep) await page.screenshot({ path: path.join(keep, "autopilot-decision.png") as `${string}.png` });
    await details.evaluate((box) => box.scrollTo({ top: box.scrollHeight }));
    await until("the fade to go at the end", async () => (await cue()).opacity === "0");
    await details.evaluate((box) => box.scrollTo({ top: 0 }));
    await until("the fade to come back", async () => (await cue()).opacity === "1");
  });

  it("marks the lines held from narration in the Outline after a claim is corrected while the run is stopped, though no pass reported them (#356)", { timeout: 120_000 }, async () => {
    expect(id).not.toBe("");
    type Line = { id: string; claimIds: string[] };
    type Doc = { revision: number; heldLineIds: string[]; production: { research: { claims: { id: string; text: string; verification?: unknown }[] }; script: { sections: { lines: Line[] }[] }; storyboard: { scenes: { id: string; scriptLineIds: string[] }[] } } };
    const production = () => api<Doc>(`/api/video/productions/${id}`);
    await api(`/api/video/productions/${id}/autopilot/stop`, {});
    await until("the stopped run", async () => {
      const r = await run();
      return r.state === "stopped" && !r.active ? r : null;
    });

    // The person corrects a claim through the API, since the Studio cannot edit claims: its verdict no longer describes it, so every line citing it is held.
    const before = await production();
    const claim = { ...before.production.research.claims.find((c) => c.id === "claim-1")! };
    delete claim.verification;
    await api(`/api/video/productions/${id}/changes`, { baseRevision: before.revision, summary: "Correct a claim", ops: [{ op: "upsertClaim", claim: { ...claim, text: `${claim.text} In adults.` } }] });
    const after = await production();
    const byLine = new Map(after.production.script.sections.flatMap((s) => s.lines).map((l) => [l.id, l]));
    const held = [...byLine.values()].filter((l) => l.claimIds.includes("claim-1")).map((l) => l.id);
    expect(held.length).toBeGreaterThan(0);
    // The Outline labels a line by its scene and its place among the scene's lines.
    const label = (lineId: string) => {
      const scenes = after.production.storyboard.scenes;
      const i = scenes.findIndex((s) => s.scriptLineIds.includes(lineId));
      return `Scene ${i + 1} line ${scenes[i].scriptLineIds.filter((l) => byLine.has(l)).indexOf(lineId) + 1}`;
    };
    // A mark's id names its scene and its line, so a line shown in several scenes has a mark in each.
    const markId = (lineId: string) => `outline-held-${after.production.storyboard.scenes.find((s) => s.scriptLineIds.includes(lineId))!.id}:${lineId}`;
    // The run stays stopped, and its latest pass reported nothing about these lines.
    const stopped = await run();
    expect(stopped.state).toBe("stopped");
    expect(stopped.report!.findings.filter((f) => f.code === "lines_held_from_narration")).toEqual([]);

    // The person opens the Studio: each held line is marked beside its field, and the field is described by the mark.
    await page.reload({ waitUntil: "networkidle0" });
    await page.waitForFunction(() => document.body.innerText.includes("Stopped"), { timeout: 30_000 });
    for (const lineId of held) {
      const describedBy = await (await byName(label(lineId))).evaluate((el) => el.getAttribute("aria-describedby") ?? "");
      expect(describedBy.split(" "), label(lineId)).toContain(markId(lineId));
      expect(await page.$eval(`[id="${markId(lineId)}"]`, (el) => el.textContent)).toContain("Held from narration.");
    }
    expect((await page.$$eval('[id^="outline-held-"]', (els) => els.map((el) => el.id))).sort()).toEqual(held.map(markId).sort());
    // The production's view names exactly those lines, as the compiler holds them.
    expect(after.heldLineIds).toEqual(held);
  });

  it("reads cleanly at the Studio's 768 px minimum: the whole timecode, the revision on one line, the title and a long Outline line readable (#368)", { timeout: 120_000 }, async () => {
    expect(id).not.toBe("");
    type Doc = { revision: number; production: { name: string; script: { sections: { lines: { id: string; text: string }[] }[] }; storyboard: { scenes: { scriptLineIds: string[] }[] } } };
    const production = () => api<Doc>(`/api/video/productions/${id}`);
    const change = async (summary: string, ops: unknown[]) => api(`/api/video/productions/${id}/changes`, { baseRevision: (await production()).revision, summary, ops });
    // The run is stopped, so these edits start no pass.
    expect((await run()).state).toBe("stopped");
    const name = "Why morning light helps you sleep better: a thirty second reel for the evening routine series";
    const long =
      "But the hours before bed set the stage, and light is the loudest signal of all, so dim the lamps after dinner, put the phone in another room, and let the evening wind down slowly enough that your body notices night is coming long before you climb into bed tonight.";
    const lineId = (await production()).production.storyboard.scenes[2].scriptLineIds[0];
    await change("Name", [{ op: "renameProduction", name }]);
    await change("Long line", [{ op: "editScriptLine", lineId, text: long }]);
    const revision = (await production()).revision;

    await page.setViewport({ width: 768, height: 900 });
    try {
      await page.goto(`${app.url}/studio?production=${id}&view=edit`, { waitUntil: "networkidle0" });
      await page.waitForFunction(() => document.body.innerText.includes("Stopped"), { timeout: 30_000 });
      const field = await byName("Scene 3 line 1");
      expect(await field.evaluate((el) => (el as HTMLTextAreaElement).value)).toBe(long);
      const seen = await page.evaluate(() => {
        const box = (el: Element) => el.getBoundingClientRect();
        const meets = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        const toolbar = document.querySelector('[role="toolbar"][aria-label="Playback"]')!;
        const timecode = toolbar.querySelector('[aria-label="Timecode"]')!;
        const t = box(timecode);
        const bar = box(toolbar);
        const h1 = document.querySelector("h1")!;
        const revision = [...document.querySelectorAll("span")].find((el) => /^Revision \d+$/.test(el.textContent ?? ""))!;
        // How many lines of text the element takes, by its height (a range would count the screen reader's hidden words too).
        const lineBoxes = (el: Element) => Math.round(box(el).height / parseFloat(getComputedStyle(el).lineHeight));
        const line = document.querySelector('[aria-label="Scene 3 line 1"]')!;
        return {
          timecodeWhole: timecode.scrollWidth <= timecode.clientWidth && t.left >= bar.left && t.right <= bar.right,
          timecodeLines: lineBoxes(timecode),
          buttonsOverTimecode: [...toolbar.querySelectorAll("button")].filter((b) => meets(box(b), t)).length,
          buttonsWhole: [...toolbar.querySelectorAll("button")].every((b) => box(b).width >= 28),
          toolbarFits: toolbar.scrollWidth <= toolbar.clientWidth,
          revisionLines: lineBoxes(revision),
          title: h1.getAttribute("title"),
          titleReadable: box(h1).width >= 120 && (h1.scrollWidth <= h1.clientWidth || getComputedStyle(h1).textOverflow === "ellipsis"),
          lineWhole: line.scrollWidth <= line.clientWidth && line.scrollHeight <= line.clientHeight + 1,
          pageFits: document.scrollingElement!.scrollWidth <= innerWidth,
        };
      });
      expect(seen).toEqual({ timecodeWhole: true, timecodeLines: 1, buttonsOverTimecode: 0, buttonsWhole: true, toolbarFits: true, revisionLines: 1, title: name, titleReadable: true, lineWhole: true, pageFits: true });
      const keep = process.env.STUDIO_E2E_ARTIFACTS;
      if (keep) await page.screenshot({ path: path.join(keep, "studio-768.png") as `${string}.png` });
      // Reading the line whole sends nothing: focused and left as it was, the field changes nothing.
      await field.focus();
      await page.keyboard.press("Tab");
      await sleep(1_000);
      expect((await production()).revision).toBe(revision);
    } finally {
      await page.setViewport({ width: 1440, height: 900 });
    }
    // At 1440 the transport is one row, as before: 16 px from the last button to the timecode, all of it 44 px high.
    const wide = await page.$eval('[role="toolbar"][aria-label="Playback"]', (toolbar) => {
      const buttons = [...toolbar.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
      const timecode = toolbar.querySelector('[aria-label="Timecode"]')!.getBoundingClientRect();
      return { gap: Math.round(timecode.left - buttons.at(-1)!.right), height: Math.round(toolbar.getBoundingClientRect().height), rows: new Set([...buttons, timecode].map((r) => Math.round(r.top + r.height / 2))).size };
    });
    expect(wide).toEqual({ gap: 16, height: 44, rows: 1 });
  });

  it("shows a figure the script says with a graphic from the library, in the finished video, and keeps what a person changes of it (#531)", { timeout: 300_000 }, async () => {
    type Entry = { id: string; fromLineId: string; landsOn: string; changed?: { graphic?: { values: object } } };
    type Doc = { revision: number; production: Production & { storyboard: { structure: { graphics?: Entry[] } } } };
    const { productionId: video } = await api<{ productionId: string }>("/api/video/autopilot", { instruction: COUNTED.instruction, format: "youtube", durationSeconds: 30 });
    const production = () => api<Doc>(`/api/video/productions/${video}`);
    const change = async (summary: string, ops: unknown[]) => api(`/api/video/productions/${video}/changes`, { baseRevision: (await production()).revision, summary, ops });
    const passed = (after: number) =>
      until(`a pass after pass ${after}`, async () => {
        const { run: r } = await api<{ run: Run }>(`/api/video/productions/${video}/autopilot`);
        return r.passes > after && !r.active && r.state !== "running" ? r : null;
      }, 180_000);
    const graphicOf = (doc: Doc) => doc.production.timeline.tracks.find((t) => t.id === "t-motion")!.clips as Extract<Clip, { kind: "graphics" }>[];

    // Research is offline, so the page and its claim come from the person, as in the first test.
    const offline = await passed(0);
    const blob = createHash("sha256").update(COUNTED.page.text, "utf8").digest("hex");
    await mkdir(path.join(app.dataDir, "video", video, "sources"), { recursive: true });
    await writeFile(path.join(app.dataDir, "video", video, "sources", `${blob}.txt`), COUNTED.page.text);
    const source = { id: "src-page", kind: "url", url: COUNTED.page.url, title: COUNTED.page.title, retrievedAt: new Date().toISOString(), blob, reliability: "primary", retrievedBy: "source-retrieval" };
    const claim = { id: "claim-1", text: `In one study, ${FORTY}.`, sourceIds: ["src-page"], status: "supported", sensitive: false, evidence: [{ sourceId: "src-page", quote: FORTY }] };
    await change("Sources", [{ op: "addSource", source }, { op: "upsertClaim", claim }]);
    await api(`/api/video/productions/${video}/autopilot/resume`, {});
    const made = await passed(offline.passes);
    expect(made.state, JSON.stringify(made)).toBe("idle");
    expect(made.report!.findings.filter((f) => f.severity === "material" || f.code.startsWith("graphic"))).toEqual([]);

    // The starter graphic, filled with what the line says, over that line.
    const doc = await production();
    const { fps, width, height } = doc.production.format;
    const line = doc.production.script!.sections.flatMap((s) => s.lines).find((l) => l.text.includes("forty percent"))!;
    const [entry, ...others] = doc.production.storyboard.structure.graphics!;
    expect(others).toEqual([]);
    expect(entry).toMatchObject({ fromLineId: line.id, landsOn: "forty percent" });
    const [clip] = graphicOf(doc);
    expect(clip).toMatchObject({ id: entry.id, provenance: { by: "system" }, capability: { id: "graphics.motion", params: { from: { id: "starter-statistic", name: "Counting percentage" }, values: { value: 40, label: "fell asleep earlier that night" } } } });
    const scene = doc.production.storyboard.scenes.find((s) => s.scriptLineIds.includes(line.id))!;
    const captions = doc.production.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c): c is typeof clip => c.kind === "graphics" && c.sceneId === scene.id && c.capability.id === "captions.timed")!;
    const { cues } = captions.capability.params as { cues: { start: number; end: number; text: string }[] };
    const said = cues.find((c) => c.text.includes("forty percent"))!;
    const starts = captions.start + cues[0].start;
    // Shown from its line's first frame at the earliest, and complete while the figure is on.
    expect(clip.start).toBeGreaterThanOrEqual(starts);
    expect(clip.start).toBeLessThanOrEqual(captions.start + said.end);
    expect(clip.duration / fps).toBeGreaterThan(2.4);
    expect(clip.start + clip.duration).toBeLessThanOrEqual(captions.start + captions.duration);

    // The finished MP4 shows it: the ring at its middle, and none of it before.
    const { renders } = await api<{ renders: { renderId: string; state: string; revision: number; verification?: { ok: boolean } }[] }>(`/api/video/productions/${video}/renders`);
    expect(renders[0]).toMatchObject({ state: "succeeded", verification: { ok: true } });
    const mp4 = await fetch(`${app.url}/api/video/productions/${video}/renders/${renders[0].renderId}/files/video.mp4`, { headers: { "x-creatorbrio-human-key": key } });
    expect(mp4.status).toBe(200);
    const file = path.join(app.scratch, "graphic.mp4");
    await writeFile(file, Buffer.from(await mp4.arrayBuffer()));
    const keep = process.env.STUDIO_E2E_ARTIFACTS;
    const accents = async (frame: number, name: string) => {
      const png = path.join(keep ?? app.scratch, name);
      await promisify(execFile)(toolPath("ffmpeg")!, ["-nostdin", "-v", "error", "-y", "-ss", String((frame + 0.5) / fps), "-i", file, "-frames:v", "1", "-update", "1", png]);
      const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height]).toEqual([width, height]);
      // The brand has no colours of its own here, so the graphic keeps its design's.
      const { accent } = (clip.capability.params as { design: { style: { palette: { accent: string } } } }).design.style.palette;
      const rgb = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16));
      let near = 0;
      for (let i = 0; i < data.length; i += 3) if (rgb.every((c, k) => Math.abs(data[i + k] - c) < 24)) near += 1;
      return near / (width * height);
    };
    const middle = await accents(clip.start + Math.floor(clip.duration / 2), "e2e-graphic.png");
    const before = await accents(captions.start - 5, "e2e-before.png");
    expect(middle).toBeGreaterThan(0.002);
    expect(before).toBeLessThan(middle / 4);

    // Its words changed in the Inspector are the person's: a later pass over its scene leaves them and buys nothing.
    const tab = await browser.newPage();
    await tab.setViewport({ width: 1440, height: 900 });
    try {
      await tab.goto(`${app.url}/studio?production=${video}&view=edit`, { waitUntil: "networkidle0" });
      await (await tab.waitForSelector('[role="button"][aria-label^="Motion graphic: Counting percentage"]', { timeout: 30_000 }))!.click();
      await tab.locator('::-p-aria([name="What it counts"][role="textbox"])').setTimeout(30_000).fill("were asleep sooner");
      await (await tab.waitForSelector('::-p-aria([name="Save"][role="button"])', { timeout: 30_000 }))!.click();
      await until("the saved words", async () => (graphicOf(await production())[0].capability.params as { values: { label: string } }).values.label === "were asleep sooner");
    } finally {
      await tab.close();
    }
    const kept = await passed(made.passes);
    await change("Title", [{ op: "editScene", sceneId: scene.id, patch: { title: "What was counted" } }]);
    const later = await passed(kept.passes);
    expect(later.report!.steps.filter((s) => s.kind === "realize" && s.outcome === "ran").map((s) => s.unit)).toEqual([scene.id]);
    const after = await production();
    const [shown] = graphicOf(after);
    expect(shown).toMatchObject({ id: clip.id, start: clip.start, duration: clip.duration, capability: { params: { values: { value: 40, label: "were asleep sooner" } } } });
    expect(after.production.storyboard.structure.graphics).toEqual([{ ...entry, changed: { graphic: shown.capability.params } }]);
    expect(later.budget.spentUsd).toBeCloseTo(made.budget.spentUsd);
  });

  it("shows no automatic panel on a production made by hand", { timeout: 120_000 }, async () => {
    const handMade = "hand-made-reel";
    await api(`/api/video/productions`, { production: newEditProduction({ id: handMade, name: "Hand made reel", at: new Date().toISOString() }) });
    expect((await api<{ run: unknown }>(`/api/video/productions/${handMade}/autopilot`)).run).toBeNull();
    await page.goto(`${app.url}/studio?production=${handMade}&view=edit`, { waitUntil: "networkidle0" });
    await page.waitForFunction(() => document.body.innerText.includes("Hand made reel"), { timeout: 30_000 });
    await sleep(2_000);
    expect(await page.$('::-p-aria([name="Automatic production"][role="region"])')).toBeNull();
    // With no line held there is nothing to say about held lines either.
    expect(await page.$('::-p-aria([name="Held lines"][role="region"])')).toBeNull();
  });

  it("shows a production built through the API its held line and releases it from the Outline, and keeps a caption's own words in one step (#357)", { timeout: 120_000 }, async () => {
    const hand = "hand-built-reel";
    type View = { revision: number; heldLineIds: string[]; heldLines: unknown[]; production: { timeline: { tracks: { clips: { id: string; provenance: { by: string } }[] }[] } } };
    type Preview = { preview: { ok: boolean; plan: { captions: { clipId: string; text: string }[] } } };
    const view = () => api<View>(`/api/video/productions/${hand}`);
    const shown = async (clipId: string) => (await api<Preview>(`/api/video/productions/${hand}/preview`)).preview.plan.captions.filter((c) => c.clipId === clipId).map((c) => c.text).join(" ");
    await api(`/api/video/productions`, { production: handBuiltProduction(hand, new Date().toISOString()) });
    expect((await api<{ run: unknown }>(`/api/video/productions/${hand}/autopilot`)).run).toBeNull();
    expect((await view()).heldLines).toEqual([{ lineId: "line-2", claims: [{ claimId: "claim-1", reason: "not_assessed" }] }]);
    // Held, the line keeps scene 2's caption out; scene 1's caption, stamped automatic over typed words, shows the script's line.
    expect(await shown("scene-2-cap")).toBe("");
    expect(await shown("scene-1-cap")).toBe("Start the evening an hour earlier.");

    await page.goto(`${app.url}/studio?production=${hand}&view=edit`, { waitUntil: "networkidle0" });
    const panel = await byName('[name="Held lines"][role="region"]');
    expect(await panel.evaluate((el) => (el as HTMLElement).innerText)).toContain("this production has no automatic run: rewrite a held line in your own words, or make it yours as it is, to release it");
    // The panel's bounded region opens on the held line's release, wherever the line is in the outline: measured
    // against the region that scrolls, not the panel around it, which also holds the explanation.
    const inView = await page.evaluate(() => {
      const region = document.querySelector('section[aria-label="Held lines"] [data-outline-region]')!;
      const box = region.getBoundingClientRect();
      const mine = [...region.querySelectorAll("button")].find((b) => b.textContent === "Make this line mine")!.getBoundingClientRect();
      return { bounded: region.scrollHeight > 0 && box.height > 0, shown: mine.top >= box.top && mine.bottom <= box.bottom };
    });
    expect(inView).toEqual({ bounded: true, shown: true });
    // Only the Outline scrolled: the explanation stays in view above it (#372).
    const explained = await page.evaluate(() => {
      const box = document.querySelector('section[aria-label="Held lines"]')!;
      const text = box.querySelector("p")!.getBoundingClientRect();
      const outer = box.getBoundingClientRect();
      return text.height > 0 && text.top >= outer.top && text.bottom <= outer.bottom && text.top >= 0 && text.bottom <= innerHeight;
    });
    expect(explained).toBe(true);
    const line = await byName("Scene 2 line 1");
    expect((await line.evaluate((el) => el.getAttribute("aria-describedby") ?? "")).split(" ")).toContain("outline-held-scene-2:line-2");

    // The person rewrites the line in the Outline: it is theirs, cites nothing, and is released.
    await line.click({ count: 3 });
    await line.type("A walk in the morning helps me sleep.");
    await page.keyboard.press("Enter");
    await until("the line to be released", async () => ((await view()).heldLineIds.length === 0 ? true : null));
    expect((await view()).heldLines).toEqual([]);
    await page.waitForFunction(() => !document.querySelector('[id^="outline-held-"]') && document.body.innerText.includes("None now"), { timeout: 30_000 });
    // Scene 2's caption is the person's, and shows its own words again now that no line of its scene is held.
    expect(await shown("scene-2-cap")).toBe("Light in the morning.");

    // Scene 1's caption: the Inspector quotes its stored words and keeps them in one step.
    await (await page.waitForSelector('[aria-label^="Captions: Start the evening"]'))!.click();
    const offer = await byName('[name="These words are not shown"][role="group"]');
    // The Inspector's form, under the open panel, scrolls inside the Inspector: the page itself never scrolls.
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight - innerHeight)).toBe(0);
    expect(await offer.evaluate((el) => (el as HTMLElement).innerText)).toContain(TYPED_CAPTION);
    await (await byName('[name="Use these words"][role="button"]')).click();
    await until("the caption to be the person's", async () => ((await view()).production.timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === "scene-1-cap")!.provenance.by === "user" ? true : null));
    expect(await shown("scene-1-cap")).toBe(TYPED_CAPTION);
    await page.waitForFunction(() => !document.body.innerText.includes("These words are not shown"), { timeout: 30_000 });
    // Undo, named for the step, takes it back.
    const before = (await view()).revision;
    await (await page.waitForSelector(`[aria-label="Undo Use the caption's words"]:not([disabled])`, { timeout: 30_000 }))!.click();
    await until("the undo", async () => ((await view()).revision > before ? true : null));
    expect(await shown("scene-1-cap")).toBe("Start the evening an hour earlier.");
  });

  describe("who wrote a caption's words, from the journal, and a locked scene's held line (#372)", () => {
    type View = { revision: number; heldLineIds: string[]; captionAuthors: { clipId: string; writtenBy: string }[]; production: Production };
    const view = (pid: string) => api<View>(`/api/video/productions/${pid}`);
    const change = async (pid: string, ops: unknown[]) => api(`/api/video/productions/${pid}/changes`, { baseRevision: (await view(pid)).revision, summary: "Edit", ops });
    const storeRoot = () => path.join(app.dataDir, "video");
    /** Commits in a run of automatic production's own, beside the server, through the store's cross-process commit. */
    const inServiceRun = async (pid: string, commit: (store: ProductionStore, runId: string) => Promise<unknown>) => {
      const store = new ProductionStore({ root: storeRoot(), capabilities: DEFAULT_CATALOG });
      const runId = `svc-${randomUUID()}`;
      expect((await store.beginRun(pid, { runId })).status).toBe("applied");
      await commit(store, runId);
      expect((await store.endRun(pid, { runId, decision: "keep", changeSetId: `keep-${randomUUID()}`, at: new Date().toISOString() })).status).toBe("applied");
    };
    /** The hand-built production with no captions yet. */
    const bare = (pid: string) => {
      const doc = handBuiltProduction(pid, new Date().toISOString());
      doc.timeline.tracks[0].clips = [];
      return doc;
    };
    const caption = (text: string) => ({ kind: "graphics", id: "scene-1-cap", start: 0, duration: 90, layer: "front", sceneId: "scene-1", capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", cues: [{ start: 0, end: 90, text }] } } });
    /** Opens the production and the Inspector on its one captions clip, once the preview has drawn it. */
    const inspectCaption = async (pid: string) => {
      await page.goto(`${app.url}/studio?production=${pid}&view=edit`, { waitUntil: "networkidle0" });
      await (await page.waitForSelector('[aria-label^="Captions: "]', { timeout: 30_000 }))!.click();
      await page.waitForSelector('form[aria-label="Captions parameters"]', { timeout: 30_000 });
      await sleep(2_000);
    };
    const offer = () => page.$('::-p-aria([name="These words are not shown"][role="group"])');

    it("offers words a person typed, which a pass of the earlier engine stamped automatic, as theirs", { timeout: 120_000 }, async () => {
      const pid = "typed-reel";
      await api(`/api/video/productions`, { production: bare(pid) });
      await change(pid, [{ op: "insertClip", trackId: "t-captions", clip: caption(TYPED_CAPTION) }]);
      await inServiceRun(pid, async () => {
        const changeSetId = `cs-earlier-${randomUUID()}`;
        await commitAsEarlierEngine(storeRoot(), pid, changeSetId, (doc) => {
          const clip = doc.timeline.tracks[0].clips[0] as Clip;
          clip.start += 3;
          clip.provenance = { by: "system", changeSetId };
        });
      });
      await inspectCaption(pid);
      const said = await (await byName('[name="These words are not shown"][role="group"]')).evaluate((el) => (el as HTMLElement).innerText);
      expect(said).toContain(TYPED_CAPTION);
      expect(said).toContain("You wrote these words.");
      expect(said).not.toContain("If you typed these words");
      expect(said).not.toContain("does not say who wrote");
      expect((await view(pid)).captionAuthors).toEqual([{ clipId: "scene-1-cap", writtenBy: "user" }]);
    });

    it("never offers words automatic production wrote, though the line it wrote them from was rewritten in a scene the person trimmed", { timeout: 120_000 }, async () => {
      const pid = "automatic-reel";
      await api(`/api/video/productions`, { production: bare(pid) });
      await inServiceRun(pid, async (store, runId) => {
        const ops = [{ op: "insertClip", trackId: "t-captions", clip: caption("Start the evening an hour earlier.") }];
        const result = await store.apply(pid, { id: `cs-${randomUUID()}`, baseRevision: (await view(pid)).revision, at: new Date().toISOString(), by: "system", runId, summary: "Realize scene 1", ops });
        expect(result.status, JSON.stringify(result)).toBe("applied");
      });
      // The person trims the caption as the Studio does, which leaves it automatic, and rewrites the line.
      await change(pid, planTrim((await view(pid)).production, "scene-1-cap", "out", 80)!.ops);
      await change(pid, [{ op: "editScriptLine", lineId: "line-1", text: "Start the evening two hours earlier." }]);
      expect((await view(pid)).production.timeline.tracks[0].clips[0].provenance.by).toBe("system");
      await inspectCaption(pid);
      expect(await offer()).toBeNull();
      expect((await view(pid)).captionAuthors).toEqual([{ clipId: "scene-1-cap", writtenBy: "system" }]);
    });

    it("offers nothing the engine refuses on a locked scene's held line, says why, and keeps the explanation in view", { timeout: 120_000 }, async () => {
      const pid = "locked-reel";
      const doc = handBuiltProduction(pid, new Date().toISOString());
      doc.storyboard!.scenes[1].status = "locked";
      doc.storyboard!.scenes[1].realization = { clipIds: ["scene-2-cap"], materializedAtRevision: doc.revision, fingerprint: "a".repeat(64), diverged: true };
      await api(`/api/video/productions`, { production: doc });
      expect((await view(pid)).heldLineIds).toEqual(["line-2"]);
      await page.goto(`${app.url}/studio?production=${pid}&view=edit`, { waitUntil: "networkidle0" });
      const panel = await byName('[name="Held lines"][role="region"]');
      const line = await byName("Scene 2 line 1");
      expect(await page.$$eval("button", (buttons) => buttons.filter((b) => b.textContent === "Make this line mine").length)).toBe(0);
      expect(await line.evaluate((el) => (el as HTMLTextAreaElement).readOnly)).toBe(true);
      expect((await line.evaluate((el) => el.getAttribute("aria-describedby") ?? "")).split(" ")).toEqual(expect.arrayContaining(["outline-locked-scene-2", "outline-held-scene-2:line-2"]));
      const said = await panel.evaluate((el) => (el as HTMLElement).innerText);
      expect(said).toContain("A held line in a locked scene cannot change, so it stays held.");
      expect(said).toContain("This scene is locked, so it cannot change.");
      expect(said).toContain("It is in a locked scene, so it cannot be rewritten or made yours, and it stays held.");
      // Its title cannot change either: read-only, described by the same note.
      const title = await byName("Scene 2 title");
      expect(await title.evaluate((el) => [(el as HTMLTextAreaElement).readOnly, el.getAttribute("aria-describedby")])).toEqual([true, "outline-locked-scene-2"]);
      // Typing in the line sends nothing, so nothing is refused.
      const before = (await view(pid)).revision;
      await line.click();
      await page.keyboard.type(" Again.");
      await page.keyboard.press("Enter");
      await sleep(1_000);
      expect((await view(pid)).revision).toBe(before);
      expect(await page.$('[role="alert"]')).toBeNull();
      expect(await line.evaluate((el) => (el as HTMLTextAreaElement).value)).toBe("Morning light helps you fall asleep sooner.");
      // The explanation is in view with the line.
      const explained = await page.evaluate(() => {
        const text = document.querySelector('section[aria-label="Held lines"] p')!.getBoundingClientRect();
        return text.height > 0 && text.top >= 0 && text.bottom <= innerHeight;
      });
      expect(explained).toBe(true);
      const keep = process.env.STUDIO_E2E_ARTIFACTS;
      if (keep) await page.screenshot({ path: path.join(keep, "locked-scene-held-line.png") as `${string}.png` });
    });
  });

  // A local voice for a brand that cannot narrate here (#502), on an installation shaped like a real one: a wellness brand
  // whose ElevenLabs voice is not set up, a commentary brand with no voice, and a local speech server listing its voices.
  // Clicking the open collection keeps its films; the direction screen opens on the commentary brand, narrated, with a
  // local voice to choose, and the start carries it. The start is captured, so nothing starts.
  it("keeps the open collection's films when it is clicked again, and narrates a brand without a working voice with a local voice it sends (#502)", { timeout: 150_000 }, async () => {
    const [dawn, door] = ["c".repeat(64), "d".repeat(64)];
    const at = "2026-12-20T00:00:00.000Z";
    const film = (mediaId: string, originalName: string) => ({ mediaId, kind: "video", originalName, sizeBytes: 1, importedAt: at, facts: { kind: "video", container: "matroska", durationUs: 600_000_000 }, provenance: { source: "local-file", rights: "user-supplied" }, derived: { state: "succeeded", attempts: 1, files: [] } });
    const analyses = [
      { analyser: "creatorbrio.subtitles@1", state: "succeeded", attempts: 1, updatedAt: at, counts: { words: 120, sentences: 10 } },
      { analyser: "creatorbrio.shots@1", state: "succeeded", attempts: 1, updatedAt: at, counts: { shots: 12 } },
    ];
    const real = (await (await fetch(`${app.url}/api/brands`)).json()) as { brands: Array<Record<string, unknown>> };
    const base = { ...real.brands[0] };
    delete base.narration;
    const brands = { brands: [{ ...base, id: "wellness", name: "Wellness", narration: { engine: "elevenlabs", voiceId: "rachel" } }, { ...base, id: "commentary", name: "Commentary" }], defaultBrandId: "wellness" };
    const status = (await (await fetch(`${app.url}/api/status`)).json()) as Record<string, unknown>;
    const starts: Record<string, unknown>[] = [];
    const answer = (request: HTTPRequest) => {
      if (request.isInterceptResolutionHandled()) return;
      const { pathname } = new URL(request.url());
      const json = (body: unknown, code = 200) => void request.respond({ status: code, contentType: "application/json", body: JSON.stringify(body) });
      if (pathname === "/api/brands" && request.method() === "GET") return json(brands);
      if (pathname === "/api/status") return json({ ...status, narration: { engines: { elevenlabs: { configured: false }, local: { configured: true, voices: ["af_heart", "bm_george"] } } } });
      if (pathname === "/api/video/library/collections") return json({ collections: [{ id: "voice-shorts", title: "Voice shorts", mediaIds: [dawn, door], createdAt: at, rights: { use: "publishable" } }] });
      if (pathname === "/api/video/media") return json({ media: [film(dawn, "Voice.Shorts.S01E01.Dawn.mkv"), film(door, "Voice.Shorts.S01E02.Door.mkv")] });
      if (/^\/api\/video\/library\/media\/[0-9a-f]{64}$/.test(pathname)) return json({ analyses });
      if (pathname === "/api/video/library/collections/voice-shorts/scenes") return json({ collectionId: "voice-shorts", media: [dawn, door].map((mediaId) => ({ mediaId, analysed: true, scenes: 3 })) });
      if (pathname === "/api/video/autopilot" && request.method() === "POST") {
        starts.push(JSON.parse(request.postData() ?? "null"));
        return json({ error: { code: "invalid_field", message: "the test keeps this video from starting" } }, 400);
      }
      void request.continue();
    };
    const tab = await browser.newPage();
    try {
      await tab.setViewport({ width: 1440, height: 900 });
      await tab.setRequestInterception(true);
      tab.on("request", answer);
      const named = (name: string) => tab.waitForSelector(`::-p-aria(${name})`, { timeout: 30_000 }) as Promise<ElementHandle<Element>>;
      const chosen = () => tab.$$eval('input[type="checkbox"]', (boxes) => boxes.filter((b) => (b as HTMLInputElement).checked).length);
      await tab.goto(`${app.url}/studio`, { waitUntil: "networkidle0" });
      await tab.evaluate(() => localStorage.clear());
      await (await named('[name="From my library"][role="button"]')).click();
      await tab.waitForFunction(() => [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter((b) => b.checked).length === 2, { timeout: 30_000 });
      // The open collection, clicked again, keeps both films chosen.
      await (await tab.waitForSelector('button[aria-current="true"]', { timeout: 30_000 }))!.click();
      await sleep(500);
      expect(await chosen()).toBe(2);
      await (await named('[name="Continue to story"][role="button"]')).click();

      await (await named('[name="Creative direction"][role="textbox"]')).type("Follow Mara through the night.");
      await tab.waitForSelector("#video-voice", { timeout: 30_000 });
      const panel = () => tab.evaluate(() => ({
        brand: (document.querySelector("#video-brand") as HTMLSelectElement).value,
        voice: (document.querySelector("#video-voice") as HTMLSelectElement).value,
        narrated: (document.querySelector('[aria-label="Production settings"] input[role="switch"]') as HTMLInputElement).checked,
        text: (document.querySelector('[aria-label="Production settings"]') as HTMLElement).innerText,
      }));
      const opened = await panel();
      expect(opened).toMatchObject({ brand: "commentary", voice: "af_heart", narrated: true });
      expect(opened.text).toContain("costs nothing");
      expect(opened.text).not.toContain("ElevenLabs bills");
      await tab.select("#video-voice", "bm_george");
      await (await named('[name="Generate draft"][role="button"]')).click();
      await until("the start request", async () => starts.length === 1);
      expect(starts[0]).toMatchObject({ brandId: "commentary", narration: true, voice: { engine: "local", voiceId: "bm_george" }, collectionId: "voice-shorts" });
      // The wellness brand, chosen by hand, is narrated with the local voice too, never with its paid voice that is not set up.
      await tab.select("#video-brand", "wellness");
      expect(await panel()).toMatchObject({ brand: "wellness", voice: "bm_george", narrated: true });
    } finally {
      await tab.close();
    }
  });

  // The footage path (#498): the films a person keeps chosen reach the start request as the collection and those media,
  // and a footage video whose collection cannot be found offers no Generate at all, so it never researches the web. The
  // library's reads are answered with a synthetic collection and the start is captured, so nothing starts; the server's
  // own handling of the same request (the run's source, research scoped to the media) is tested in autopilot-api.test.ts.
  it("sends the chosen films from the library as the video's collection and media, never starts a footage video without its footage, and says when the brands cannot be read", { timeout: 150_000 }, async () => {
    const [dawn, door] = ["a".repeat(64), "b".repeat(64)];
    const at = "2026-12-20T00:00:00.000Z";
    const film = (mediaId: string, originalName: string) => ({ mediaId, kind: "video", originalName, sizeBytes: 1, importedAt: at, facts: { kind: "video", container: "matroska", durationUs: 600_000_000 }, provenance: { source: "local-file", rights: "user-supplied" }, derived: { state: "succeeded", attempts: 1, files: [] } });
    const analyses = [
      { analyser: "creatorbrio.subtitles@1", state: "succeeded", attempts: 1, updatedAt: at, counts: { words: 120, sentences: 10 } },
      { analyser: "creatorbrio.shots@1", state: "succeeded", attempts: 1, updatedAt: at, counts: { shots: 12 } },
    ];
    const library = (collections: unknown[]) => (request: HTTPRequest) => {
      if (request.isInterceptResolutionHandled()) return;
      const { pathname } = new URL(request.url());
      const json = (body: unknown, status = 200) => void request.respond({ status, contentType: "application/json", body: JSON.stringify(body) });
      if (pathname === "/api/video/library/collections") return json({ collections });
      if (pathname === "/api/video/media") return json({ media: [film(dawn, "Signal.Shorts.S01E01.Dawn.mkv"), film(door, "Signal.Shorts.S01E02.The.Door.mkv")] });
      if (/^\/api\/video\/library\/media\/[0-9a-f]{64}$/.test(pathname)) return json({ analyses });
      if (pathname === "/api/video/library/collections/signal-shorts/scenes") return json({ collectionId: "signal-shorts", media: [dawn, door].map((mediaId) => ({ mediaId, analysed: true, scenes: 3 })) });
      if (pathname === "/api/video/autopilot" && request.method() === "POST") {
        starts.push(JSON.parse(request.postData() ?? "null"));
        return json({ error: { code: "invalid_field", message: "the test keeps this video from starting" } }, 400);
      }
      void request.continue();
    };
    const starts: Record<string, unknown>[] = [];
    const tab = await browser.newPage();
    await tab.setViewport({ width: 1440, height: 900 });
    await tab.setRequestInterception(true);
    const kept = library([{ id: "signal-shorts", title: "Signal shorts", mediaIds: [dawn, door], createdAt: at, rights: { use: "publishable" } }]);
    tab.on("request", kept);
    try {
      const named = (name: string) => tab.waitForSelector(`::-p-aria(${name})`, { timeout: 30_000 }) as Promise<ElementHandle<Element>>;
      await tab.goto(`${app.url}/studio`, { waitUntil: "networkidle0" });
      await (await named('[name="From my library"][role="button"]')).click();
      // Both ready films are chosen when the collection opens; the person keeps only the first.
      await tab.waitForFunction(() => [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter((b) => b.checked).length === 2, { timeout: 30_000 });
      await tab.$$eval('input[type="checkbox"]', (boxes) => (boxes[1] as HTMLInputElement).click());
      await tab.waitForFunction(() => [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter((b) => b.checked).length === 1, { timeout: 30_000 });
      await (await named('[name="Continue to story"][role="button"]')).click();

      await (await named('[name="Creative direction"][role="textbox"]')).type("Follow Mara as she decides to open the door.");
      await tab.waitForFunction(() => document.body.innerText.includes("Signal shorts") && document.body.innerText.includes("1 video"), { timeout: 30_000 });
      await (await named('[name="Generate draft"][role="button"]')).click();
      await until("the start request", async () => starts.length === 1);
      // The platform and length are the remembered preferences, so only what the footage decides is checked.
      expect(starts[0]).toMatchObject({ collectionId: "signal-shorts", mediaIds: [dawn] });
      expect(starts[0].instruction).toEqual(expect.stringContaining("Video type: character analysis."));
      expect(starts[0].instruction).toEqual(expect.stringContaining("Follow Mara as she decides to open the door."));
      await tab.waitForFunction(() => document.body.innerText.includes("the test keeps this video from starting"), { timeout: 30_000 });

      // A fresh tab straight on the direction step, with no footage to be found: nothing can be generated.
      tab.off("request", kept);
      const none = library([]);
      tab.on("request", none);
      const fresh = await browser.newPage();
      await fresh.setRequestInterception(true);
      fresh.on("request", none);
      try {
        await fresh.setViewport({ width: 1440, height: 900 });
        await fresh.goto(`${app.url}/studio?create=library&step=direction`, { waitUntil: "networkidle0" });
        await fresh.waitForFunction(() => document.body.innerText.includes("No footage chosen"), { timeout: 30_000 });
        expect(await fresh.$eval('::-p-aria([name="Generate draft"][role="button"])', (b) => (b as HTMLButtonElement).disabled)).toBe(true);
        expect(await fresh.evaluate(() => document.body.innerText.includes("Research on the web"))).toBe(false);
        expect(starts).toHaveLength(1);
      } finally {
        await fresh.close();
      }

      // Brands that cannot be read leave no endless placeholder: the panel says so and offers to try again.
      const broken = await browser.newPage();
      await broken.setRequestInterception(true);
      let brandReads = 0;
      broken.on("request", (request) => {
        if (request.isInterceptResolutionHandled()) return;
        if (new URL(request.url()).pathname === "/api/brands") {
          brandReads += 1;
          return void request.respond({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "the test keeps the brands from loading" }) });
        }
        none(request);
      });
      try {
        await broken.setViewport({ width: 1440, height: 900 });
        await broken.goto(`${app.url}/studio?create=topic`, { waitUntil: "networkidle0" });
        await broken.waitForFunction(() => document.body.innerText.includes("Your brands could not be read."), { timeout: 30_000 });
        expect(await broken.$('::-p-aria([name="Generate draft"][role="button"])')).toBeNull();
        const before = brandReads;
        await (await broken.waitForSelector('::-p-aria([name="Try again"][role="button"])', { timeout: 30_000 }))!.click();
        await until("the brands read again", async () => brandReads > before);
      } finally {
        await broken.close();
      }
    } finally {
      await tab.close();
    }
  });
});
