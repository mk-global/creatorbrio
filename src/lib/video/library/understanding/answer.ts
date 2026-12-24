/**
 * Reading a model's JSON answer (#534). The understanding's calls answer in
 * plain JSON rather than through the structured-output tool, which would send
 * every picture a second time; so the server finds the object, and cleans and
 * bounds everything it keeps. A model's words are untrusted text.
 */

/** Why an answer cannot be used. */
export class AnswerRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnswerRefused";
  }
}

/** Where the object that opens at `from` closes, or -1 when it never does. */
function closing(text: string, from: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

/**
 * The JSON object in an answer, whatever is written around it. A model may
 * start over ("here is the complete answer"): then it is the last whole object
 * that opens with `first`, the first field asked for.
 */
export function jsonObject(text: string, first: string): Record<string, unknown> {
  const parsed = (from: number, to: number) => {
    try {
      return JSON.parse(text.slice(from, to + 1)) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  const from = text.indexOf("{");
  const to = text.lastIndexOf("}");
  if (from < 0 || to < from) throw new AnswerRefused("the answer holds no JSON object");
  const whole = parsed(from, to);
  if (whole) return whole;
  for (const { index } of [...text.matchAll(new RegExp(`\\{\\s*"${first}"\\s*:`, "g"))].reverse()) {
    const end = closing(text, index);
    const object = end < 0 ? null : parsed(index, end);
    if (object) return object;
  }
  throw new AnswerRefused("the answer is not valid JSON");
}

/** Text as it is kept: one line, no hidden characters, at most `max` characters, cut at a word. Empty for anything but text. */
export function clean(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, " ").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 3).replace(/[\uD800-\uDBFF]$/, "");
  const space = cut.lastIndexOf(" ");
  return `${space > max / 2 ? cut.slice(0, space) : cut}...`;
}

export const listOf = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)) : []);

export const oneOf = <T extends string>(allowed: readonly T[], value: unknown): T | null => ((allowed as readonly unknown[]).includes(value) ? (value as T) : null);
