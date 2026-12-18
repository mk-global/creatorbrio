/**
 * The overlay browser's deadlines when Chromium stops answering (#472): a
 * browser that launched and then answers no DevTools call during its set-up
 * fails at the load deadline as a transient `timeout`, which the render jobs
 * retry, never earlier as a permanent `tool_failed`; and the error mapping
 * reads Puppeteer's protocol timeout as a timeout.
 *
 * The stall is real: the test wraps Puppeteer's launch to stop the launched
 * Chromium's process group with SIGSTOP, so every call of the set-up hangs.
 * Skipped where Chromium is missing (CI installs it, #142).
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ProtocolError } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { chromeExecutable } from "@/lib/video/render/chrome";
import { RenderFailure } from "@/lib/video/render/execute-types";
import { browserFailure, OverlayBrowser, protocolTimeoutMs } from "@/lib/video/render/overlay-browser";

/** Set by a test: the next launched browser's process group is stopped as soon as the launch returns. */
const stall = { next: false };

vi.mock("puppeteer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("puppeteer")>();
  const original = actual.default;
  const wrapped = new Proxy(original, {
    get(target, property) {
      if (property === "launch") {
        return async (...args: Parameters<typeof original.launch>) => {
          const browser = await original.launch(...args);
          const pid = browser.process()?.pid;
          if (stall.next && pid !== undefined) {
            stall.next = false;
            process.kill(-pid, "SIGSTOP");
          }
          return browser;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { ...actual, default: wrapped };
});

const CHROME_MISSING = chromeExecutable() ? null : "no Chromium is installed for Puppeteer (npx puppeteer browsers install chrome)";

let root: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-overlay-stall-")));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Command lines of the processes whose arguments name `dir` (a browser's profile folder). */
function processesUsing(dir: string): string[] {
  const out = execFileSync("ps", ["-axww", "-o", "command="], { encoding: "utf-8" });
  return out.split("\n").filter((line) => line.includes(dir));
}

describe("the protocol timeout", () => {
  it("is a backstop behind both the load and the frame deadline", () => {
    expect(protocolTimeoutMs({ frameDeadlineMs: 10_000, loadDeadlineMs: 30_000 })).toBeGreaterThan(30_000);
    expect(protocolTimeoutMs({ frameDeadlineMs: 40_000, loadDeadlineMs: 30_000 })).toBeGreaterThan(40_000);
  });

  it("reads Puppeteer's protocol timeout as a transient timeout, and any other protocol error as the browser failing", () => {
    const timedOut = new ProtocolError("Browser.getVersion timed out. Increase the 'protocolTimeout' setting in launch/connect calls for a higher timeout if needed.");
    expect(browserFailure(timedOut)).toMatchObject({ failureClass: "transient", code: "timeout" });
    expect(browserFailure(new ProtocolError("Protocol error (Target.createTarget): Target closed"))).toMatchObject({ failureClass: "permanent", code: "tool_failed", message: "the overlay browser failed (ProtocolError)" });
  });

  it("names the error's class in a browser failure, and never its message, which may hold a path", () => {
    expect(browserFailure(new Error("/private/profile/browser-0 is locked")).message).toBe("the overlay browser failed (Error)");
    expect(browserFailure(Object.assign(new Error("x"), { name: "Weird name: /path" })).message).toBe("the overlay browser failed");
    expect(browserFailure("not an error").message).toBe("the overlay browser failed");
  });
});

describe.skipIf(CHROME_MISSING)(`a browser that stops answering while it sets up${CHROME_MISSING ? ` (skipped: ${CHROME_MISSING})` : ""}`, () => {
  it("fails at the load deadline as a transient timeout, not sooner as a permanent failure, and leaves no browser running", async () => {
    const profileDir = path.join(root, "stalled");
    // With the old protocol timeout (the frame deadline plus 5 s, here 5.5 s) a DevTools call gave up before the 8 s load deadline.
    const settings = {
      signal: new AbortController().signal,
      executablePath: chromeExecutable()!,
      profileDir,
      canvas: { width: 64, height: 64 },
      fps: 30,
      frameDeadlineMs: 500,
      loadDeadlineMs: 8_000,
      served: new Map(),
    };
    stall.next = true;
    const started = Date.now();
    const failure = await OverlayBrowser.launch(0, settings).then(
      () => null,
      (error: unknown) => error
    );
    const elapsed = Date.now() - started;
    expect(failure).toBeInstanceOf(RenderFailure);
    expect(failure).toMatchObject({ failureClass: "transient", code: "timeout", message: "the overlay document did not load within 8 s" });
    expect(elapsed).toBeGreaterThanOrEqual(settings.loadDeadlineMs);
    expect(processesUsing(profileDir)).toEqual([]);
  }, 60_000);
});
