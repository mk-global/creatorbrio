/**
 * What the Media Library says about scene summaries, which are written by
 * themselves once a video is ready: how many are done and left, what is being
 * summarised, and whether anything needs the person. Pure.
 */
import type { CollectionScenesView } from "./types";

export const dollars = (usd: number) => `$${usd.toFixed(2)}`;

/** Of the collection's videos with a transcript and shots: how many are summarised, being summarised or still to be, and need a look. */
export function sceneCounts(view: CollectionScenesView) {
  const count = (...states: string[]) => view.media.filter((m) => states.includes(m.state)).length;
  const done = count("summarised");
  const left = count("pending", "running");
  const attention = count("attention");
  return { done, left, attention, indexed: done + left + attention };
}

/** Whether the view will change without the person doing anything, so the page reads it again. */
export const scenesMoving = (view: CollectionScenesView): boolean => !view.ready || (view.enabled && sceneCounts(view).left > 0);

/** What is happening with the summaries, in a sentence. `nameOf` names a video; `held` is true while its folder is paused by the person. */
export function scenesStatus(view: CollectionScenesView, nameOf: (mediaId: string) => string, held: boolean): string {
  if (!view.ready) return "Checking which videos are summarised.";
  const { left, attention, indexed } = sceneCounts(view);
  if (indexed === 0) return "Each video is summarised once it is ready.";
  if (left > 0 && !view.enabled) return "Summaries are turned off on this server.";
  const running = view.media.find((m) => m.state === "running");
  if (running) return `Summarising ${nameOf(running.mediaId)}.`;
  if (left > 0) return view.trouble ? "Waiting to go on." : held ? "Paused with the folder." : "Waiting for its turn.";
  return attention > 0 ? "Finished, except the videos listed below." : "Every ready video is summarised.";
}

/** Why summaries are waited for and when they go on, or null. */
export function scenesTrouble(view: CollectionScenesView, now: number = Date.now()): string | null {
  if (!view.trouble || !view.enabled || sceneCounts(view).left === 0) return null;
  const at = Date.parse(view.trouble.nextAttemptAt);
  const when = at <= now ? "now" : `at ${new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
  return `${view.trouble.message.charAt(0).toUpperCase()}${view.trouble.message.slice(1)}. CreatorBrio tries again by itself ${when}.`;
}
