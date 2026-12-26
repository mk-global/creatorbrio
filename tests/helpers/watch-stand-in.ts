/** Answers in the shape Gemini streams them, for tests: nothing here reaches Google (#530). */
import type { Answer } from "@/lib/video/motion/gemini";

export const streamed = (value: unknown, finishReason = "STOP"): Answer => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const half = Math.ceil(text.length / 2);
  const part = (parts: unknown[], more: object = {}) => `data: ${JSON.stringify({ candidates: [{ content: { parts }, ...more }] })}\r\n\r\n`;
  return { status: 200, body: part([{ text: "thinking", thought: true }]) + part([{ text: text.slice(0, half) }]) + part([{ text: text.slice(half) }], { finishReason }) };
};
export const refused = (status: number, error: Record<string, unknown> = {}): Answer => ({ status, body: JSON.stringify({ error: { code: status, message: "refused", ...error } }) });

export const WEB_TECHNIQUE = {
  name: "Ring of labels", summary: "Labels rise one after the other around a ring.",
  first: 0.5, last: 3.5, startsBefore: false, endsAfter: false,
  steps: [{ at: 0.5, what: "About eight thin rings draw back a little, then open." }, { at: 1.4, what: "Six labels rise in no order round the ring." }, { at: 3, what: "All of it is covered from the left." }],
  look: "Thin rings in the middle, small labels round them.", over: "a dark ground", notes: [],
  leftOut: { words: ["the quiet ones are listening"], marks: ["Maya Lindqvist"] },
};
