/** What a tool of the director is (#622), and the small pieces they share. */
import type { ContentBlock } from "@/lib/video/library/understanding/caller";
import type { Desk } from "../desk";
import type { Fields } from "../read";

export type Answer = string | ContentBlock[];

export interface Tool {
  name: string;
  /** What Claude reads to decide whether and how to use it. */
  description: string;
  input: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  /** What the person reads while it runs; null for what is not worth a line. */
  doing(args: Fields): string | null;
  run(desk: Desk, args: Fields): Promise<Answer>;
}

export const inputOf = (properties: Record<string, unknown>, required: string[] = []): Tool["input"] => ({ type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false });
export const words = (description: string) => ({ type: "string", description });
export const TIME = { type: ["string", "number"], description: 'A time in the film: "12:34.5", or seconds.' };
export const ASKED = words("Only for changing something the person made themselves: their own words asking for it, copied exactly.");

/** The most text one answer holds; what is longer is read on from where it ended. */
export const ANSWER_CHARS = 60_000;

export const picture = (bytes: Buffer): ContentBlock => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: bytes.toString("base64") } });
export const said = (v: unknown, most = 80): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, most) : "");

/** Lines up to the most one answer holds, and where to go on. */
export function bounded(lines: readonly string[], more: (shown: number) => string, most = ANSWER_CHARS): string {
  let size = 0;
  const shown = lines.findIndex((l) => (size += l.length + 1) > most);
  return shown < 0 ? lines.join("\n") : [...lines.slice(0, Math.max(1, shown)), more(Math.max(1, shown))].join("\n");
}
