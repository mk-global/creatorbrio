/**
 * What the Media Library says about videos being watched and understood
 * (#534), which happens by itself once a video is ready: how many are done
 * and left, what is in hand, and whether anything needs the person. Pure.
 */
import type { Moment, MomentKind, PictureUse, StatementKind, Told } from "@/types/understanding";
import type { CollectionUnderstandingView, MomentView } from "./types";

export function understandingCounts(view: CollectionUnderstandingView) {
  const count = (...states: string[]) => view.media.filter((m) => states.includes(m.state)).length;
  const done = count("understood");
  const left = count("pending", "running");
  const attention = count("attention");
  // What CreatorBrio goes on with by itself: some that need attention are still tried.
  const coming = left + view.media.filter((m) => m.retrying).length;
  return { done, left, attention, coming, ready: done + left + attention };
}

/** Whether the view will change without the person doing anything, so the page reads it again. */
export const understandingMoving = (view: CollectionUnderstandingView): boolean => !view.ready || view.media.some((m) => m.state === "running") || (view.enabled && !view.paused && understandingCounts(view).coming > 0);

/** What is happening, in a sentence. `nameOf` names a video; `held` is true while its folder is paused by the person. */
export function understandingStatus(view: CollectionUnderstandingView, nameOf: (mediaId: string) => string, held: boolean): string {
  if (!view.ready) return "Checking which videos were watched.";
  const { left, attention, coming, ready } = understandingCounts(view);
  if (ready === 0) return "Each video is watched once it is ready.";
  const running = view.media.filter((m) => m.state === "running");
  if (running.length > 0) {
    const names = running.map((m) => `${nameOf(m.mediaId)}${m.watched ? ` (${Math.round(m.watched * 100)}%)` : ""}`).join(" and ");
    return view.paused ? `Pausing. The part of ${names} in hand is finished first.` : `Watching ${names}.`;
  }
  if (coming > 0 && !view.enabled) return "Watching is turned off on this server.";
  if (coming > 0 && view.paused) return "Paused. What was watched is kept.";
  if (coming > 0 && view.trouble) return "Waiting to go on.";
  if (coming > 0 && held) return "Paused with the folder.";
  if (left > 0) return "Waiting for its turn.";
  if (coming > 0) return "Finished for now, except the videos listed below.";
  return attention > 0 ? "Finished, except the videos listed below." : "Every ready video was watched.";
}

/** Why it is waited for and when it goes on, or null. */
export function understandingTrouble(view: CollectionUnderstandingView, now: number = Date.now()): string | null {
  if (!view.trouble || !view.enabled || view.paused || understandingCounts(view).coming === 0) return null;
  const at = Date.parse(view.trouble.nextAttemptAt);
  const when = at <= now ? "now" : `at ${new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
  return `${view.trouble.message.charAt(0).toUpperCase()}${view.trouble.message.slice(1)}. CreatorBrio tries again by itself ${when}.`;
}

export const KIND_LABELS: Record<MomentKind, string> = {
  action: "Action",
  reaction: "Reaction",
  exchange: "Exchange",
  reveal: "Reveal",
  discovery: "Discovery",
  decision: "Decision",
  confrontation: "Confrontation",
  humour: "Humour",
  silence: "Without words",
  procedure: "Procedure",
  montage: "Montage",
  establishing: "Establishing",
  titles: "Titles",
};

/** How a moment is told, when it is not what happens in the story as we watch it. */
export const TOLD_LABELS: Record<Exclude<Told, "now">, string> = {
  recap: "Recap",
  remembered: "A memory",
  dreamed: "A dream",
  imagined: "Imagined",
  shown: "On a screen or as a clip",
  performed: "Performed",
};

export const USE_LABELS: Record<PictureUse, string> = {
  reaction: "Reaction",
  hook: "Opening",
  symbol: "Symbol",
  cutaway: "Cutaway",
  freeze: "Freeze frame",
  transition: "Transition",
  establishing: "Establishing",
};

export const STATEMENT_LABELS: Record<StatementKind, string> = {
  belief: "Belief",
  promise: "Promise",
  refusal: "Refusal",
  lie: "Lie",
  admission: "Admission",
  secret: "Secret",
  decision: "Decision",
  past: "About the past",
};

/** Who speaks to whom, in words. */
export function speakers(by: string, to: string | null): string {
  const speaker = by === "all" ? "Everyone" : by === "viewer" ? "An interviewer" : by;
  return to === null ? speaker : `${speaker} to ${to === "all" ? "everyone" : to === "viewer" ? "the camera" : to}`;
}

/** What is said in a moment where it is sure who says it: neighbouring lines of one speaker to the same listener together. */
export function saidShown(said: MomentView["said"]): { startUs: number; who: string; words: string }[] {
  const shown: { startUs: number; who: string; words: string }[] = [];
  let going = false;
  for (const { startUs, by, to, sure, words } of said) {
    const who = sure && by !== null && words !== "" ? speakers(by, to) : null;
    if (who !== null) {
      const last = shown.at(-1);
      if (going && last?.who === who) last.words += ` ${words}`;
      else shown.push({ startUs, who, words });
    }
    going = who !== null;
  }
  return shown;
}

/** The moments a person asked to see: only those that weigh most in the story, or all, and of one kind or any. */
export function momentsShown<M extends Pick<Moment, "worth" | "kinds">>(moments: readonly M[], { strongest, kind }: { strongest: boolean; kind: MomentKind | "" }): M[] {
  return moments.filter((m) => (!strongest || m.worth === 3) && (kind === "" || m.kinds.includes(kind)));
}

/** The kinds these moments have, in the order they are listed everywhere. */
export const kindsIn = (moments: readonly Pick<Moment, "kinds">[]): MomentKind[] => (Object.keys(KIND_LABELS) as MomentKind[]).filter((k) => moments.some((m) => m.kinds.includes(k)));
