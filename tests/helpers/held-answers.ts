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
      const waiting = held[new URL(String(request[0]), location.href).pathname];
      if (waiting && (request[1]?.method ?? "GET") === "GET") {
        // Read to its end first, so what is held is no request still under way.
        await answer.clone().text();
        await new Promise<void>((go) => waiting.push(go));
      }
      return answer;
    };
  }
  w.heldAnswers[address] = [];
}

/** From now on, answers to reading `address` do not reach the page. */
export const holdAnswers = (page: Page, address: string): Promise<void> => page.evaluate(hold, address);

/** Opens `url` with the answers to reading `address` held from the start. */
export async function openHolding(page: Page, url: string, address: string): Promise<void> {
  const { identifier } = await page.evaluateOnNewDocument(hold, address);
  await page.goto(url, { waitUntil: "networkidle0" });
  await page.removeScriptToEvaluateOnNewDocument(identifier);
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
