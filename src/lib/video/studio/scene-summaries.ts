/**
 * What the Media Library says about scene summaries (#507, #419): how many
 * videos could be summarised, whether a cap allows a call at all, and how the
 * last run ended. The cap is on everything scene summaries ever spend in this
 * installation, so a cap at or under what is spent buys nothing. Pure; the
 * server enforces the cap.
 */
import type { CollectionScenesView } from "./types";

/** The server's own limits (`scene-run.ts`, `scenes.ts`), which the page cannot import; `tests/studio-media-library.test.ts` holds them equal. */
export const MAX_CAP_USD = 20;
export const CALL_CAP_USD = 1;

export const dollars = (usd: number) => `$${usd.toFixed(2)}`;

export function sceneCounts(view: CollectionScenesView) {
  const indexed = view.media.filter((m) => m.analysed);
  return {
    indexed: indexed.length,
    summarised: indexed.filter((m) => m.scenes !== null).length,
    /** Those a run could still make a call for: one cut short counts, since only another run settles what it may have cost. */
    left: indexed.filter((m) => m.scenes === null).length,
    cutShort: indexed.filter((m) => m.scenes === null && m.callUnsettled).length,
  };
}

/** Why a typed cap cannot start a run, or the cap. */
export function readCap(typed: string, spentUsd: number): { cap: number } | { problem: string } {
  const text = typed.trim().replace(/^\$/, "");
  const cap = Number(text);
  if (text === "" || !Number.isFinite(cap) || cap <= 0) return { problem: "Enter the most scene summaries may ever spend, in US dollars." };
  if (cap > MAX_CAP_USD) return { problem: `The highest limit is ${dollars(MAX_CAP_USD)}.` };
  // The server starts a call only while the cap leaves room for what one is planned at; one can cost more, since its budget is checked only between turns.
  // What is spent has fractions of a cent, so the least that works is named rounded up.
  const least = Math.ceil((spentUsd + CALL_CAP_USD) * 100 - 1e-6) / 100;
  if (cap < spentUsd + CALL_CAP_USD) return { problem: `Enter at least ${dollars(least)}: ${dollars(spentUsd)} is spent already, and a video starts only with ${dollars(CALL_CAP_USD)} left.` };
  return { cap };
}

/** How the last run went, in a sentence; null before any run. */
export function runSummary(view: CollectionScenesView): string | null {
  const run = view.run;
  if (!run) return null;
  const count = (state: string) => run.media.filter((m) => m.state === state).length;
  const done = count("summarised");
  if (run.state === "running") return `Writing summaries: ${done} of ${run.media.length} videos done.`;
  const rest = [
    count("over_cap") > 0 && `${count("over_cap")} left out to stay within ${dollars(run.capUsd)}`,
    count("failed") > 0 && `${count("failed")} failed`,
    count("waiting") > 0 && `${count("waiting")} not indexed yet`,
  ].filter(Boolean);
  return `Last run: ${done} of ${run.media.length} videos have summaries${rest.length > 0 ? `, ${rest.join(", ")}` : ""}.`;
}
