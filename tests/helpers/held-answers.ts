/**
 * Holds back in a page what the server already answered, as a slow connection
 * does, so a test can have the person act before an older answer arrives.
 */
import type { Page } from "puppeteer";

interface Holding {
  heldAnswers?: Record<string, (() => void)[] | undefined>;
}

/** Runs in the page. */
function hold(address: string): void {
  const w = window as unknown as Holding;
  if (!w.heldAnswers) {
    const held: NonNullable<Holding["heldAnswers"]> = (w.heldAnswers = {});
    const real = window.fetch;
    window.fetch = async (...request: Parameters<typeof fetch>) => {
      const answer = await real(...request);
      const address = new URL(String(request[0]), location.href).pathname;
      if (held[address] && (request[1]?.method ?? "GET") === "GET") {
        // Read to its end first, so what is held is no request still under way.
        await answer.clone().text();
        // What was held may have been let go meanwhile; waiting in the list from before that would be for ever.
        const waiting = held[address];
        if (waiting) await new Promise<void>((go) => waiting.push(go));
      }
      return answer;
    };
  }
  w.heldAnswers[address] = [];
}

/** From now on, answers to reading `address` do not reach the page. */
export const holdAnswers = (page: Page, address: string): Promise<void> => page.evaluate(hold, address);

/**
 * Opens `url` with the answers to reading `address` held from the start. It
 * does not wait for a silent network, which a page that plays a video may never
 * have: the caller waits for what it needs. The holding ends with this page,
 * also when it could not be opened, or every later page would wait for ever.
 */
export async function openHolding(page: Page, url: string, address: string): Promise<void> {
  const { identifier } = await page.evaluateOnNewDocument(hold, address);
  try {
    await page.goto(url, { waitUntil: "load" });
  } finally {
    await page.removeScriptToEvaluateOnNewDocument(identifier);
  }
}

/** Resolves once an answer from `address` is waiting. */
export const answerHeld = (page: Page, address: string) =>
  page.waitForFunction((a) => ((window as unknown as Holding).heldAnswers?.[a]?.length ?? 0) > 0, { timeout: 60_000 }, address);

/** Hands over what was held, the oldest first, and gives the page time to show it. */
export const letGo = (page: Page, address: string): Promise<void> =>
  page.evaluate(async (a) => {
    const held = (window as unknown as Holding).heldAnswers!;
    const waiting = held[a] ?? [];
    held[a] = undefined;
    for (const go of waiting) go();
    await new Promise((resolve) => setTimeout(resolve, 500));
  }, address);
