/**
 * Two built apps at once (#538): what lets the browser tests of several
 * checkouts and sessions run on one computer at the same time. Each server has
 * an address and data of its own, also after a restart.
 */
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { builtAppMissing, startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const MISSING = builtAppMissing();

describe.skipIf(MISSING)(`two built apps side by side${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let apps: BuiltApp[] = [];
  const create = async (app: BuiltApp, name: string) => {
    const res = await fetch(`${app.url}/api/carousels`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    expect(res.status).toBeLessThan(300);
  };
  const names = async (app: BuiltApp) => ((await (await fetch(`${app.url}/api/carousels`)).json()) as { carousels: { name: string }[] }).carousels.map((c) => c.name);

  beforeAll(async () => {
    const started = await Promise.allSettled([startBuiltApp(), startBuiltApp()]);
    apps = started.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    for (const s of started) if (s.status === "rejected") throw s.reason;
  }, 120_000);
  afterAll(async () => {
    const stopped = await Promise.allSettled(apps.map((app) => app.stop()));
    for (const s of stopped) if (s.status === "rejected") throw s.reason;
  }, 120_000);

  it("gives each its own address and data, and keeps both through a restart of one", { timeout: 120_000 }, async () => {
    const [one, two] = apps;
    expect(one.url).not.toBe(two.url);
    await create(one, "Made in the first");
    await create(two, "Made in the second");
    const { url } = one;
    await one.restart();
    expect(one.url).toBe(url);
    expect(await names(one)).toEqual(["Made in the first"]);
    expect(await names(two)).toEqual(["Made in the second"]);
    expect(existsSync(path.join(one.dataDir, "carousels.json"))).toBe(true);
    expect(one.dataDir).not.toBe(two.dataDir);
  });

  it("fails with its own server's words when another program has taken its address, and never uses that one", { timeout: 120_000 }, async () => {
    const [one] = apps;
    const port = Number(new URL(one.url).port);
    let asked = 0;
    let other: Server | null = null;
    // Takes the address as soon as the app has left it, and answers everything as if it were the app.
    const take = async () => {
      while (!other?.listening) {
        const server = createServer((_, res) => (asked++, res.end("ok")));
        await new Promise<void>((resolve) => server.once("error", () => setTimeout(resolve, 1)).listen(port, "127.0.0.1", resolve));
        other = server;
      }
    };
    try {
      const [restarted] = await Promise.allSettled([one.restart(), take()]);
      expect(restarted.status).toBe("rejected");
      expect(String((restarted as PromiseRejectedResult).reason)).toContain("EADDRINUSE");
      expect(asked).toBe(0);
    } finally {
      await new Promise((resolve) => (other ? other.close(resolve) : resolve(null)));
    }
  });
});
