/**
 * Automatic production end to end in the production build (#284, under
 * #278): a person pairs a browser, makes a video from one instruction, follows
 * the run to a verified 16:9 render, edits one scene's title in the Outline,
 * and sees only that scene's work run again. The model is a Node script
 * standing in for the Claude CLI, so nothing is spent; the render is real.
 * What the store and the run hold is checked through the API, so a page that
 * merely looks right cannot pass.
 *
 * Skipped without FFmpeg, Chromium or an up-to-date production build (run
 * `npm run build` first).
 */
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import puppeteer, { type Browser, type ElementHandle, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { chromiumPath } from "./helpers/native-pdf";
import { builtAppMissing, startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const ROOT = path.resolve(__dirname, "..");
const PORT = 3191;
const CHROMIUM = chromiumPath();
const MISSING = FFMPEG_MISSING ?? (CHROMIUM ? null : "Chromium is not installed") ?? builtAppMissing();

const STAND_IN = `#!/usr/bin/env node
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  const scenes = [
    { title: "Sleep better tonight", caption: "Three small habits that make evenings calmer." },
    { title: "Morning light", caption: "Get outside within an hour of waking." },
    { title: "Earlier coffee", caption: "Move the last cup before noon." },
  ];
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.05, structured_output: { scenes } }));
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
type Run = { state: string; active: boolean; passes: number; budget: { spentUsd: number }; report: { steps: Step[]; findings: { code: string; severity: string }[] } | null };

describe.skipIf(MISSING)(`automatic production in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let key = "";

  const api = async <T,>(route: string): Promise<T> => {
    const res = await fetch(`${app.url}${route}`, { headers: { "x-creatorbrio-human-key": key } });
    const json = await res.json();
    if (!res.ok) throw new Error(`GET ${route} answered ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
    return json as T;
  };
  const byName = (name: string) => page.waitForSelector(`::-p-aria(${name})`, { timeout: 30_000 }) as Promise<ElementHandle<Element>>;

  beforeAll(async () => {
    app = await startBuiltApp(PORT, { chromium: CHROMIUM!, claudeScript: STAND_IN });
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

  it("makes a verified video from one instruction, then redoes only the scene a person edits", { timeout: 300_000 }, async () => {
    const printed = execFileSync(process.execPath, [path.join(ROOT, "scripts", "studio-pair.mjs"), "--data-dir", app.dataDir, "--no-tty-check"], { encoding: "utf8" });
    const code = /\b([0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5})\b/.exec(printed)![1];
    await page.goto(`${app.url}/studio`, { waitUntil: "networkidle0" });
    await (await byName("Pairing code")).type(code);
    await (await byName('[name="Pair"][role="button"]')).click();

    await (await byName("Instruction")).type("Explain three small habits that help busy people sleep better");
    await (await byName('[name="Make video"][role="button"]')).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.has("production"), { timeout: 30_000 });
    const id = new URL(page.url()).searchParams.get("production")!;
    const run = () => api<{ run: Run }>(`/api/video/productions/${id}/autopilot`).then((r) => r.run);
    const production = () => api<{ revision: number; production: { stage: string; format: { width: number; height: number }; storyboard: { scenes: { title: string; status: string }[] } } }>(`/api/video/productions/${id}`);

    const first = await until("the first pass", async () => {
      const r = await run();
      return !r.active && r.state !== "running" ? r : null;
    }, 180_000);
    expect(first.state).toBe("idle");
    expect(first.report!.findings.filter((f) => f.severity === "material")).toEqual([]);
    const made = await production();
    expect(made.production.format).toMatchObject({ width: 1920, height: 1080 });
    expect(made.production.stage).toBe("review");
    expect(made.production.storyboard.scenes.map((s) => s.status)).toEqual(["realized", "realized", "realized"]);
    const { renders } = await api<{ renders: { state: string; verification?: { ok: boolean }; profile: string }[] }>(`/api/video/productions/${id}/renders`);
    expect(renders[0]).toMatchObject({ state: "succeeded", profile: "youtube", verification: { ok: true } });

    // The panel says so, and the Outline lists the scenes.
    await page.waitForFunction(() => document.body.innerText.includes("Up to date") && document.body.innerText.includes("Ready for your review"), { timeout: 30_000 });
    const title = await byName("Scene 2 title");
    await title.click({ clickCount: 3 });
    await title.type("Sunlight first");
    await page.keyboard.press("Enter");

    const second = await until("the pass after the edit", async () => {
      const r = await run();
      return r.passes > first.passes && !r.active && r.state !== "running" ? r : null;
    }, 180_000);
    const ran = second.report!.steps.filter((s) => s.outcome === "ran").map((s) => `${s.kind}:${s.unit}`);
    expect(ran).toEqual(expect.arrayContaining(["realize:scene-2", "check-scene:scene-2", `render:${id}`, `check-render:${id}`]));
    expect(ran).not.toContain("realize:scene-1");
    expect(ran).not.toContain("realize:scene-3");
    expect(ran).not.toContain(`outline:${id}`);
    expect((await production()).production.storyboard.scenes[1]).toMatchObject({ title: "Sunlight first", status: "realized" });
    expect(second.budget.spentUsd).toBeCloseTo(0.05);
  });
});
