/**
 * What a tool is that Claude can call, and how a call is made. Shared by
 * everything in CreatorBrio that gives Claude tools: `Desk` is whatever those
 * tools work on, such as the workspace or one video.
 */
import { Mutex } from "async-mutex";
import { isRecord, ToolRefusal, type Fields } from "./read";

export type Block = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: "image/jpeg" | "image/png"; data: string } };
export type Answer = string | Block[];

export interface Tool<Desk> {
  name: string;
  /** What Claude reads to decide whether and how to use it. */
  description: string;
  input: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  /** It changes something, and waits for the other changes of its toolbox. */
  changes?: true;
  /** What the person reads while it runs; null for what is not worth a line. */
  doing(args: Fields): string | null;
  run(desk: Desk, args: Fields): Promise<Answer>;
}

export interface ToolAnswer {
  content: Answer;
  refused?: true;
}

export const inputOf = (properties: Record<string, unknown>, required: string[] = []): Tool<unknown>["input"] => ({ type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false });
export const words = (description: string) => ({ type: "string", description });
export const wordList = (description: string) => ({ type: "array", items: { type: "string" }, description });

/** The most text one answer holds; what is longer is read on from where it ended. */
export const ANSWER_CHARS = 60_000;

export const picture = (bytes: Buffer, type: "image/jpeg" | "image/png" = "image/jpeg"): Block => ({ type: "image", source: { type: "base64", media_type: type, data: bytes.toString("base64") } });
export const text = (words: string): Block => ({ type: "text", text: words });
/** A few words of an argument, for the line the person reads. */
export const said = (v: unknown, most = 80): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, most) : "");

export const withText = (content: Answer, more: string): Answer => (typeof content === "string" ? `${content}\n\n---\n${more}` : [...content, text(more)]);

export interface ToolboxOptions<Desk> {
  tools: readonly Tool<Desk>[];
  desk: Desk;
  signal: AbortSignal;
  /** Names what is logged when a tool fails inside CreatorBrio. */
  log: string;
  /** Before a tool runs, with the line the person reads; what it throws ends the call. */
  before?(tool: Tool<Desk>, args: Fields): Promise<void>;
  /** After a tool ran: what else belongs to its answer. */
  after?(tool: Tool<Desk>, answer: ToolAnswer, args: Fields): Promise<ToolAnswer>;
}

/** One caller's tools. Changes are made one at a time, and a failure inside CreatorBrio reaches Claude as a plain sentence. */
export class Toolbox<Desk> {
  private readonly changing = new Mutex();

  constructor(private readonly options: ToolboxOptions<Desk>) {}

  get tools(): readonly Tool<Desk>[] {
    return this.options.tools;
  }

  async call(name: string, args: unknown): Promise<ToolAnswer> {
    const tool = this.options.tools.find((t) => t.name === name);
    if (!tool) return { content: `There is no tool "${name}".`, refused: true };
    const input = isRecord(args) ? args : {};
    await this.options.before?.(tool, input);
    const answer = await this.run(tool, input);
    return (await this.options.after?.(tool, answer, input)) ?? answer;
  }

  private async run(tool: Tool<Desk>, input: Fields): Promise<ToolAnswer> {
    const { desk, signal, log } = this.options;
    const known = Object.keys(tool.input.properties);
    const wrong = [...Object.keys(input).filter((k) => !known.includes(k)).map((k) => `it has no "${k}"`), ...(tool.input.required ?? []).filter((k) => input[k] === undefined).map((k) => `"${k}" is missing`)];
    if (wrong.length > 0) return { content: `Nothing was done: ${wrong.join(", ")}. ${tool.name} takes ${known.length > 0 ? known.join(", ") : "nothing"}.`, refused: true };
    try {
      const run = () => tool.run(desk, input);
      return { content: await (tool.changes ? this.changing.runExclusive(run) : run()) };
    } catch (error) {
      if (error instanceof ToolRefusal) return { content: error.message, refused: true };
      if (signal.aborted) return { content: "The work was stopped.", refused: true };
      // The name alone: a message of the system can hold a path.
      console.error(`[${log}] tool_failed`, { tool: tool.name, error: error instanceof Error ? error.name : "unknown", code: (error as NodeJS.ErrnoException)?.code ?? null });
      return { content: "This did not work, for a reason inside CreatorBrio. Try it another way; if it happens again, go on without it and say so.", refused: true };
    }
  }
}

/** Lines up to the most one answer holds, and where to go on. */
export function bounded(lines: readonly string[], more: (shown: number) => string, most = ANSWER_CHARS): string {
  let size = 0;
  const shown = lines.findIndex((l) => (size += l.length + 1) > most);
  return shown < 0 ? lines.join("\n") : [...lines.slice(0, Math.max(1, shown)), more(Math.max(1, shown))].join("\n");
}
