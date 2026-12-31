/**
 * The conversation beside the editor as the page reads it (#556): its calls,
 * and what is said of a request while it is worked on and after.
 */
import type { AssistantContext, AssistantTurn, AssistantView } from "@/lib/video/assistant/types";
import type { StudioApi } from "./api";
import { RENDER_DUE } from "./autopilot-status";
import type { AutopilotRunView } from "./types";

const at = (productionId: string) => `/api/video/productions/${encodeURIComponent(productionId)}/assistant`;

export const readAssistant = async (api: StudioApi, productionId: string): Promise<AssistantView> => (await api.call<{ assistant: AssistantView }>("GET", at(productionId))).assistant;
export const askAssistant = async (api: StudioApi, productionId: string, text: string, context: AssistantContext): Promise<AssistantTurn> =>
  (await api.call<{ turn: AssistantTurn }>("POST", at(productionId), { text, context })).turn;
/** Asks for a review of the whole video (#557), whose improvements are made at once with `improve`. */
export const reviewVideo = async (api: StudioApi, productionId: string, improve: boolean): Promise<AssistantTurn> =>
  (await api.call<{ turn: AssistantTurn }>("POST", at(productionId), { review: improve ? "improve" : "suggest" })).turn;

/** What a person answers to a turn; `apply` makes the ideas of a review named with it. */
export type TurnAction = "agree" | "decline" | "undo" | "stop" | "go_back" | "apply" | "lesson_kept" | "lesson_left";
export const answerAssistant = async (api: StudioApi, productionId: string, turnId: string, action: TurnAction, ideas?: string[]): Promise<AssistantView> =>
  (await api.call<{ assistant: AssistantView }>("POST", `${at(productionId)}/${encodeURIComponent(turnId)}`, { action, ...(ideas ? { ideas } : {}) })).assistant;

/** What to try, for someone who has not asked anything yet. */
export const SUGGESTIONS = [
  "This part feels rushed. Give it more breathing room.",
  "The narrator is explaining something I can already see.",
  "Find a better shot for this line.",
  "Make the ending more powerful.",
] as const;

export const workingLabel = (turn: Pick<AssistantTurn, "stage">): string =>
  turn.stage === "directing" ? "Directing the finished cut…" : turn.stage === "watching" ? "Watching the finished draft…" : turn.stage === "reviewing" ? "Going through the whole video. This takes a minute or two…" : turn.stage === "finding" ? "Looking through the footage…" : turn.stage === "changing" ? "Making the change…" : "Thinking about your video…";

/** What a change costs in narration, said before or after it. */
export function narrationLabel(narration: NonNullable<AssistantTurn["narration"]>, made: boolean): string {
  const scenes = `${narration.scenes} ${narration.scenes === 1 ? "scene" : "scenes"}`;
  // Nothing of a draft another voice speaks (#584) is bought: the video's own voice says all of it afterwards.
  if (narration.standIn) return made ? `A stand-in voice speaks ${scenes} again for now. The video's own voice is made once, when the draft is finished.` : `Would narrate ${scenes} again.`;
  const many = `about ${narration.characters.toLocaleString("en-US")} characters${narration.paid ? " of your narration plan" : ""}`;
  return `${made ? "Narrates" : "Would narrate"} ${scenes} again: ${many}. No other narration is made again.`;
}

/** Where the video stands after a change: what is seen now, and when the finished file follows. `narrates`: whether the change has words to speak. */
export function followLabel(run: Pick<AutopilotRunView, "active" | "state" | "renderDue" | "progress"> | null, narrates: boolean): string | null {
  if (!run) return null;
  if (run.active || run.state === "running") {
    const step = run.progress?.current;
    return step === "narrate" && narrates ? "Speaking the new words…" : step === "render" || step === "check-render" ? "Making the finished video…" : "Fitting the video to the change…";
  }
  if (run.state === "paused_for_history") return "The preview is up to date. The finished video is made again after your next change, or when you press Continue.";
  if (run.renderDue) return `The preview is up to date. ${RENDER_DUE}`;
  return null;
}
