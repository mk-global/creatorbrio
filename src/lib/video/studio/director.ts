/**
 * Claude at work on a video, as the page reads it (#622): its calls, how the
 * work stands in words, and what was said and done as one conversation. Pure
 * but for the calls, so what a person is told is tested.
 */
import type { DirectedState, DirectorActivity, DirectorMessage, DirectorView } from "@/lib/video/director/types";
import type { DirectionRule } from "@/types/playbook";
import type { StudioApi } from "./api";
import type { ProductionCard } from "./production-cards";
import type { StartRequest } from "./video-start";

const at = (productionId: string) => `/api/video/productions/${encodeURIComponent(productionId)}/director`;

/** Gives Claude a video to make. */
export const startDirected = (api: StudioApi, request: StartRequest & { rules?: DirectionRule[] }): Promise<{ productionId: string }> => api.call<{ productionId: string }>("POST", "/api/video/director", request);
export const directedStates = async (api: StudioApi): Promise<Record<string, DirectedState>> => (await api.call<{ videos: Record<string, DirectedState> }>("GET", "/api/video/director")).videos;
/** Null for a video Claude does not work on. */
export const readDirected = async (api: StudioApi, productionId: string): Promise<DirectorView | null> => (await api.call<{ director: DirectorView | null }>("GET", at(productionId))).director;
/** Says something to Claude; in a video made by hand, the first thing said also asks it to help. */
export const tellDirected = async (api: StudioApi, productionId: string, text: string, context: DirectorMessage["context"]): Promise<DirectorView | null> =>
  (await api.call<{ director: DirectorView | null }>("POST", at(productionId), { text, ...(context && Object.keys(context).length > 0 ? { context } : {}) })).director;
export type WorkAction = { action: "stop" } | { action: "continue"; allowanceUsd?: number; narrationCharacters?: number };
export const workDirected = async (api: StudioApi, productionId: string, action: WorkAction): Promise<DirectorView | null> => (await api.call<{ director: DirectorView | null }>("POST", `${at(productionId)}/work`, action)).director;

/** The status a video Claude works on has on its card and on its own page; `revision` is the video's now. */
export function directedStatus(d: Pick<DirectedState, "task" | "state" | "working" | "finished">, revision: number | null): ProductionCard["status"] {
  if (d.working) return { label: "Claude is working", tone: "working" };
  if (d.state === "held") return { label: "Needs your attention", tone: "attention" };
  if (d.task === "help") return { label: "Draft", tone: "neutral" };
  if (d.state === "stopped") return { label: "Stopped", tone: "neutral" };
  if (d.finished === null) return { label: "Waiting for you", tone: "decision" };
  return d.finished === revision ? { label: "Ready to review", tone: "ready" } : { label: "Changed since it was finished", tone: "neutral" };
}

/** Claude rests and said nothing to what the person said last, or nothing at all about the video it was to make. */
export function unanswered(view: Pick<DirectorView, "state" | "working" | "brief" | "messages" | "finished">): boolean {
  if (view.working || (view.state !== "waiting" && view.state !== "finished")) return false;
  const last = view.messages.at(-1);
  if (!last) return view.state === "waiting" && view.brief.task === "make";
  return last.from === "person" && !(view.finished && view.finished.at > last.at);
}

/** How the work stands, in a sentence; null when the conversation itself says it. */
export function directedLine(view: Pick<DirectorView, "state" | "held" | "working" | "finished" | "brief" | "activity" | "messages">): string | null {
  if (view.working) return view.activity.findLast((a) => a.kind !== "thought")?.text ?? "Reading what you asked for…";
  if (view.held) return view.held.message;
  if (view.state === "stopped") return "Stopped. Everything made so far is here, and Continue goes on from it.";
  if (unanswered(view)) return "Claude ended without an answer. Continue, or write to it again.";
  return view.finished?.summary ?? null;
}

/** The one control that fits: Stop while it works, Continue when it can go on without an answer. */
export function directedControl(view: Pick<DirectorView, "state" | "held" | "working" | "finished" | "brief" | "messages">): "stop" | "continue" | null {
  if (view.working) return "stop";
  if (view.state === "stopped" || view.state === "held" || unanswered(view)) return "continue";
  return null;
}

export type ConversationEntry = { kind: "message"; id: string; message: DirectorMessage } | { kind: "work"; id: string; items: DirectorActivity[] };

/** What was said and what was done, in the order it happened, what was done between two messages as one. */
export function conversationOf(view: Pick<DirectorView, "messages" | "activity">): ConversationEntry[] {
  const all = [
    ...view.messages.map((message) => ({ at: message.at, order: 1, message })),
    ...view.activity.map((activity) => ({ at: activity.at, order: 0, activity })),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order);
  const entries: ConversationEntry[] = [];
  for (const item of all) {
    if ("message" in item) {
      entries.push({ kind: "message", id: item.message.id, message: item.message });
      continue;
    }
    const last = entries.at(-1);
    if (last?.kind === "work") last.items.push(item.activity);
    else entries.push({ kind: "work", id: `work-${item.activity.at}-${entries.length}`, items: [item.activity] });
  }
  return entries;
}

/** What was done between two messages, in a few words: "14 steps, 3 changes to the video". */
export function workWords(items: readonly DirectorActivity[]): string {
  const changes = items.filter((i) => i.kind === "changed").length;
  const steps = `${items.length} ${items.length === 1 ? "step" : "steps"}`;
  return changes === 0 ? steps : `${steps}, ${changes} ${changes === 1 ? "change" : "changes"} to the video`;
}

/** What has been used of what the video may use, in words; the money is an estimate at API prices, on the person's plan. */
export function spentWords(view: Pick<DirectorView, "spent" | "narration">): string[] {
  const usd = (n: number) => `$${n.toFixed(2)}`;
  const { narration } = view;
  return [
    `Claude: ${usd(view.spent.usd)} of ${usd(view.spent.allowanceUsd)}, counted at API prices. It runs on your Claude plan.`,
    ...(narration && narration.cap === 0 ? ["Narration: no paid voice is used for this video until you allow it characters here, which its voice service charges for. Free voices need none."] : narration ? [`Narration: ${narration.used.toLocaleString("en-US")} of ${narration.cap.toLocaleString("en-US")} characters${narration.uncertain > 0 ? `, and ${narration.uncertain.toLocaleString("en-US")} that may have been charged without an answer` : ""}.`] : []),
  ];
}

/** What to try, for someone who has not asked anything yet of a video they make themselves. */
export const HELP_SUGGESTIONS = ["Find good footage for this and lay it out.", "Write and lay out an opening.", "Add captions to what is said.", "Look at the video and tell me what would make it better."] as const;
