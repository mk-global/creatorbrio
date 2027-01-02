/** What a tool of the director is (#622), and the small pieces they share. */
import { words, type Tool as SessionTool } from "@/lib/claude-session/tool";
import type { Desk } from "../desk";

export { ANSWER_CHARS, bounded, inputOf, picture, said, words, type Answer } from "@/lib/claude-session/tool";

export type Tool = SessionTool<Desk>;

export const TIME = { type: ["string", "number"], description: 'A time in the film: "12:34.5", or seconds.' };
export const ASKED = words("Only for changing something the person made themselves: their own words asking for it, copied exactly.");
