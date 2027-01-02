/**
 * About what an answer costs, for as long as the session has not said it
 * itself. The Claude CLI says what it used when a stretch of work ends; one
 * that is stopped before never says it, and its allowance must hold anyway.
 */
import { isRecord } from "./read";

/** US dollars for a million tokens, as published by Anthropic (read 2027-01-01): new input, output and input read again. */
const PRICES: ReadonlyArray<[model: RegExp, input: number, output: number, read: number]> = [
  [/haiku/, 0.5, 2.5, 0.05],
  [/sonnet/, 2, 10, 0.1],
  [/opus/, 4, 20, 0.2],
];
/** Any other model is counted as the dearest. */
const DEAREST = [/./, 8, 40, 0.2] as const;
/** What is thought before an answer is paid for and not shown: about so many tokens. */
const THOUGHT_TOKENS = 1_000;

const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** Its output is counted from what it wrote, because the CLI gives the count from before it was written. */
export function estimatedUsd(message: unknown, model: string): number {
  const { usage, content } = (isRecord(message) ? message : {}) as { usage?: unknown; content?: unknown };
  const u = isRecord(usage) ? usage : {};
  const [, input, output, read] = PRICES.find(([name]) => name.test(model)) ?? DEAREST;
  const hour = n((isRecord(u.cache_creation) ? u.cache_creation : {}).ephemeral_1h_input_tokens);
  const fiveMinutes = Math.max(0, n(u.cache_creation_input_tokens) - hour);
  const written = Math.max(n(u.output_tokens), Math.ceil(JSON.stringify(content ?? "").length / 3.5)) + THOUGHT_TOKENS;
  // Input that is kept to be read again costs a quarter more for five minutes, and twice as much for an hour.
  return (n(u.input_tokens) * input + n(u.cache_read_input_tokens) * read + hour * 2 * input + fiveMinutes * 1.25 * input + written * output) / 1_000_000;
}
