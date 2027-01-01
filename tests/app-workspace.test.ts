/** The workspace in the built app (#630): the key the person is shown works until they end it, and what their Claude saves is theirs to read, change and delete. No Claude is run. */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { appBrowser, appBrowserTestMissing, inCi } from "./helpers/app-browser";
import { mcpClient } from "./helpers/mcp-client";
import { startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const MISSING = appBrowserTestMissing();

describe.skipIf(MISSING !== null && !inCi)(`the workspace in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;

  const press = (name: string) => page.locator(`::-p-aria([name="${name}"][role="button"])`).setTimeout(20_000).click();
  const tools = (key: string) => fetch(`${app.url}/api/workspace/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });

  beforeAll(async () => {
    app = await startBuiltApp({ claudeStub: true });
    browser = await puppeteer.launch({ executablePath: appBrowser()!, headless: true, args: ["--no-sandbox"] });
    page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
    await app?.stop();
  });

  it("connects the person's own Claude, shows the key once, and ends it", async () => {
    await page.goto(`${app.url}/settings`, { waitUntil: "networkidle0" });
    await press("Connect your Claude");
    const command = await page.waitForSelector("[data-connect-command] code", { timeout: 20_000 }).then((e) => e!.evaluate((n) => n.textContent ?? ""));
    expect(command).toContain(`claude mcp add --transport http --scope user creatorbrio ${app.url}/api/workspace/mcp`);
    const key = /Bearer (cbws_[0-9a-f]{64})/.exec(command)![1];
    expect((await tools(key)).status).toBe(200);

    await page.reload({ waitUntil: "networkidle0" });
    await page.waitForFunction(() => document.querySelector("#connect-claude")?.textContent?.includes("Last used"), { timeout: 20_000 });
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(key);

    await press("Disconnect");
    await page.locator("[data-oc-dialog] ::-p-text(Disconnect)").setTimeout(10_000).wait();
    await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>("[data-oc-dialog] button")].find((b) => b.textContent === "Disconnect")!.click());
    await page.waitForFunction(() => document.querySelector("#connect-claude")?.textContent?.includes("Connect your Claude"), { timeout: 20_000 });
    expect((await tools(key)).status).toBe(401);
  }, 120_000);

  it("shows what Claude saved, and lets the person read, change, go back and delete", async () => {
    await page.goto(`${app.url}/projects`, { waitUntil: "networkidle0" });
    await page.locator('::-p-aria([name="Documents and pictures"][role="link"])').setTimeout(20_000).click();
    await page.locator("::-p-text(Nothing here yet)").setTimeout(20_000).wait();

    const made = (await (await page.evaluate(() => fetch("/api/workspace/connection", { method: "POST", headers: { "x-creatorbrio-request": "studio" } }).then((r) => r.json()))) ) as { command: string };
    const claude = mcpClient((request) => fetch(request), `${app.url}/api/workspace/mcp`, /Bearer (cbws_[0-9a-f]{64})/.exec(made.command)![1]);
    const saved = await claude.call("save", { kind: "document", content: { name: "Opening of the tide film", type: "script", text: "The tide waits." }, reason: "First draft" });
    expect(saved.text).toContain("under Projects, Documents and pictures");
    const file = path.join(app.dataDir, "shore.png");
    await writeFile(file, await sharp({ create: { width: 400, height: 300, channels: 3, background: "#336699" } }).png().toBuffer());
    await claude.call("save", { kind: "picture", content: { name: "The shore", note: "calm water", file }, reason: "For covers" });

    // It appears while the page is open.
    const row = (name: string) => page.locator(`main a ::-p-text(${name})`).setTimeout(20_000);
    await row("The shore").wait();
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>("main li img")].some((i) => i.complete && i.naturalWidth > 0), { timeout: 20_000 });
    await page.locator('input[type="search"]').fill("waits");
    await page.waitForFunction(() => document.querySelectorAll("main li").length === 1, { timeout: 20_000 });
    await row("Opening of the tide film").click();

    const words = () => page.$eval("textarea", (t) => (t as HTMLTextAreaElement).value);
    const until = (text: string) => page.waitForFunction((t) => document.querySelector("textarea")?.value === t, { timeout: 20_000 }, text);
    await until("The tide waits.");
    expect(await page.$eval("h1", (h) => h.textContent)).toBe("Opening of the tide film");
    await page.type("textarea", "Slowly, ");
    const mine = await words();
    // Claude saves meanwhile: what the person writes stays, and they choose.
    const id = /^Saved (\S+)/.exec(saved.text)![1];
    const version = /version (\S+)\./.exec(saved.text)![1];
    await claude.call("save", { id, base: version, content: { text: "The tide is late." }, reason: "Another way" });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await press("Show the other");
    await until("The tide is late.");
    await press("Bring mine back");
    await until(mine);
    await press("Save");

    await page.locator("::-p-text(Saved. You can write here yourself.)").setTimeout(20_000).wait();
    expect(await words()).toBe(mine);
    await press("Versions");
    await page.waitForFunction(() => document.querySelectorAll('ol[aria-label^="Versions"] li').length === 3, { timeout: 20_000 });
    await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('ol[aria-label^="Versions"] li')].find((li) => li.innerText.includes("Another way"))!.querySelector("button")!.click());
    await until("The tide is late.");

    await press("Delete");
    await page.locator("[data-oc-dialog] ::-p-text(This can't be undone)").setTimeout(10_000).wait();
    await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>("[data-oc-dialog] button")].find((b) => b.textContent === "Delete")!.click());
    await row("The shore").wait();
    expect(await page.evaluate(() => document.querySelector("main")!.textContent)).not.toContain("Opening of the tide film");
    expect((await claude.call("open", { id })).refused).toBe(true);
    await page.setViewport({ width: 390, height: 844 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth, { timeout: 10_000 });
    await page.setViewport({ width: 1280, height: 900 });
  }, 180_000);
});
