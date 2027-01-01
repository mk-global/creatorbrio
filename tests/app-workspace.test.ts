/** Connecting the person's own Claude in the built app (#630): the key they are shown works until they end it. No Claude is run. */
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { appBrowser, appBrowserTestMissing, inCi } from "./helpers/app-browser";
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
});
