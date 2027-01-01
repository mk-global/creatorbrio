/**
 * A conversation with Claude in the built app (#634), as a person has it: it
 * begins on Home, the work appears beside it as it is saved, the person adds,
 * changes, restores and stops, and everything is there again after the app was
 * started anew. A program stands in for the Claude CLI; nothing is spent.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmod, copyFile, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type ElementHandle, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { appBrowser, appBrowserTestMissing, inCi } from "./helpers/app-browser";
import { startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const MISSING = appBrowserTestMissing();
const WAIT = { timeout: 30_000 };
const slide = (text: string) => `<div style="width:1080px;height:1350px;background:#12344d;color:#fff;font:700 110px sans-serif">${text}</div>`;

describe.skipIf(MISSING !== null && !inCi)(`a conversation with Claude in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let cli: string;
  let address: string;
  const failures: string[] = [];

  const beside = (name: string) => path.join(cli, name);
  const script = async (...stretches: unknown[]) => {
    await writeFile(beside("script.json"), JSON.stringify(stretches));
    for (const name of ["started.jsonl", "answers.jsonl", "saved.json", "go"]) await rm(beside(name), { force: true });
  };
  const press = (name: string, role = "button") => page.locator(`::-p-aria([name="${name}"][role="${role}"])`).setTimeout(WAIT.timeout).click();
  const says = (text: string) => page.waitForFunction((t) => document.body.innerText.includes(t), WAIT, text);
  const write = async (text: string) => {
    await page.type("form textarea", text);
    await press("Send");
  };
  const attach = async (...files: string[]) => ((await page.$("[data-add-files]")) as ElementHandle<HTMLInputElement>).uploadFile(...files);

  beforeAll(async () => {
    cli = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-conversation-")));
    await copyFile(path.join(__dirname, "helpers/fake-session-cli.mjs"), beside("claude.mjs"));
    await chmod(beside("claude.mjs"), 0o755);
    app = await startBuiltApp({ chromium: appBrowser()!, env: { CLAUDE_CLI_PATH: beside("claude.mjs") } });
    browser = await puppeteer.launch({ executablePath: appBrowser()!, headless: true, args: ["--no-sandbox"] });
    page = await browser.newPage();
    page.on("pageerror", (e) => failures.push(String(e)));
    page.on("response", (r) => {
      if (r.status() >= 500) failures.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
    await page.setViewport({ width: 1440, height: 900 });
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
    await app?.stop();
    if (cli) await rm(cli, { recursive: true, force: true });
  });

  it("begins on Home with a large file, and shows each thing beside the conversation as it is saved", async () => {
    await script({
      calls: [
        ["save", { kind: "document", content: { name: "Tides, a script", type: "script", text: "The water leaves twice a day." }, reason: "First draft" }],
        ["save", { kind: "carousel", content: { name: "Why the sea leaves", slides: [{ html: slide("One") }, { html: slide("Two") }] }, reason: "From the script" }],
        ["notebook", { text: "AIM: explain tides.", name: "Tides" }],
        ["until", "go"],
      ],
      text: "There is a **first draft** now.",
    });
    // Larger than what Next keeps of a request it passes through its proxy.
    const film = randomBytes(12 * 1024 * 1024);
    await writeFile(path.join(app.scratch, "beach.mov"), film);
    await page.goto(app.url, { waitUntil: "networkidle0" });
    await attach(path.join(app.scratch, "beach.mov"));
    await write("A script about tides, and a carousel from it.");
    await page.waitForFunction(() => location.pathname.startsWith("/claude/project-"), WAIT);
    address = page.url();

    await page.waitForSelector("[data-writing]", WAIT);
    await says("Claude is working");
    await says("Tides, a script");
    // The carousel as it will look, drawn while Claude is still at work.
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('section[aria-label="Why the sea leaves"] img')].some((i) => i.naturalWidth > 100), { timeout: 60_000 });
    const kept = await readFile(path.join(app.dataDir, "workspace/projects", address.split("/").pop()!, "files/beach.mov"));
    expect(createHash("sha256").update(kept).digest("hex")).toBe(createHash("sha256").update(film).digest("hex"));

    await writeFile(beside("go"), "");
    await says("There is a first draft now.");
    await page.waitForFunction(() => !document.body.innerText.includes("Claude is working"), WAIT);
  }, 180_000);

  it("lets the person write in what Claude made, and go back to how it was", async () => {
    await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((b) => b.textContent?.includes("Tides, a script"))!.click());
    const text = 'textarea[aria-label="The document\'s text"]';
    await page.waitForSelector(text, WAIT);
    await page.click(text);
    await page.type(text, " Mine.");
    await press("Save");
    await says("Saved. You can write here yourself.");
    await press("Versions");
    await page.waitForSelector('ol[aria-label="Versions, the newest first"] li:nth-child(2)', WAIT);
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('ol[aria-label="Versions, the newest first"] li:nth-child(2) button')!.click());
    await page.waitForFunction((at) => document.querySelector<HTMLTextAreaElement>(at)?.value === "The water leaves twice a day.", WAIT, text);
  }, 60_000);

  it("keeps what the person wrote and did not save, whatever Claude saves and wherever they go meanwhile", async () => {
    const text = 'textarea[aria-label="The document\'s text"]';
    const holds = () => page.waitForFunction((at) => document.querySelector<HTMLTextAreaElement>(at)?.value.endsWith(" Not saved."), WAIT, text);
    await page.click(text);
    await page.keyboard.press("End");
    await page.type(text, " Not saved.");
    await script({ calls: [["save", { kind: "document", content: { name: "Another paper", type: "research", text: "Something else." }, reason: "Asked for" }]], text: "There is another paper." });
    await write("Write another paper.");
    await says("There is another paper.");
    await page.waitForFunction(() => [...document.querySelectorAll("button[aria-pressed]")].some((b) => b.textContent?.includes("Another paper")), WAIT);
    await holds();
    // The browser asks before it leaves words that are not saved; they go all the same.
    const asked = new Promise<string>((answer) => page.once("dialog", (dialog) => void dialog.accept().then(() => answer(dialog.type()))));
    await page.goto(`${app.url}/projects`, { waitUntil: "networkidle0" });
    expect(await asked).toBe("beforeunload");
    await page.goto(address, { waitUntil: "networkidle0" });
    await page.locator('button[aria-pressed] ::-p-text(Tides, a script)').setTimeout(WAIT.timeout).click();
    await holds();
    await press("Undo my changes");
    await says("Saved. You can write here yourself.");
  }, 90_000);

  it("is there after the app was started anew; it can be stopped and told to go on", async () => {
    await app.restart();
    await script({ calls: [["until", "go"]], text: "Never said." }, { text: "Went on from there." });
    await page.goto(app.url, { waitUntil: "networkidle0" });
    await page.locator('::-p-aria([role="link"]) ::-p-text(Tides)').setTimeout(WAIT.timeout).click();
    await page.waitForFunction((to) => location.href === to, WAIT, address);
    await says("There is a first draft now.");
    await write("Make it shorter.");
    await page.waitForSelector("[data-writing]", WAIT);
    await press("Stop");
    await press("Continue");
    await says("Went on from there.");
    expect(await page.evaluate(() => document.body.innerText)).not.toContain("Never said.");
  }, 120_000);

  it("begins about something that is open elsewhere", async () => {
    await script({ text: "It is a carousel of two slides." });
    await page.goto(`${app.url}/projects`, { waitUntil: "networkidle0" });
    await page.locator('button[aria-label*="Why the sea leaves"]').setTimeout(WAIT.timeout).click();
    await press("Work on it with Claude", "menuitem");
    await page.waitForSelector('ul[aria-label="Goes along with your message"]', WAIT);
    await write("What is this?");
    await says("It is a carousel of two slides.");
    const [run] = (await readFile(beside("started.jsonl"), "utf-8")).trim().split("\n").map((l) => JSON.parse(l) as { input: string });
    expect(run.input).toContain("Why the sea leaves");
  }, 60_000);

  it("fits every width, with one navigation, and no page failed on the way", async () => {
    const over: string[] = [];
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewport({ width, height: 800 });
      for (const to of [`${app.url}/claude`, address]) {
        await page.goto(to, { waitUntil: "networkidle0" });
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        if (wide > width) over.push(`${new URL(to).pathname} at ${width}px is ${wide}px wide`);
      }
      // No tab's word is cut or runs into the next.
      await page.goto(`${app.url}/claude`, { waitUntil: "networkidle0" });
      over.push(...(await page.$$eval('nav[aria-label="Main"] a', (links, w) => links.filter((a) => a.getClientRects().length > 0 && a.scrollWidth > a.clientWidth + 1).map((a) => `${a.textContent} is cut at ${w}px`), width)));
    }
    expect(over).toEqual([]);
    expect(failures).toEqual([]);
  }, 180_000);
});
