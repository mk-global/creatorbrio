/**
 * Everything Claude can do with a video (#622), and how a call is made: what
 * the person said or changed meanwhile comes with the answer, changes are
 * made one at a time, and the same question asked over and over is told so.
 */
import { Mutex } from "async-mutex";
import type { Answer, Tool } from "./tool";
import type { Desk } from "../desk";
import { isRecord, ToolRefusal } from "../read";
import type { DirectorMessage } from "../types";
import { CUT_TOOLS } from "./cut";
import { FINISH_TOOLS } from "./finish";
import { FOOTAGE_TOOLS } from "./footage";
import { help } from "./help";
import { LIBRARY_TOOLS } from "./library";
import { overview } from "./overview";

export const TOOLS: readonly Tool[] = [overview, ...FOOTAGE_TOOLS, ...LIBRARY_TOOLS, ...CUT_TOOLS, ...FINISH_TOOLS, help];
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
/** These change the video, and wait for one another. */
const CHANGES = new Set([...CUT_TOOLS.map((t) => t.name).filter((n) => n !== "read_video"), "record_final_voice", "finish"]);

/** The same call on the same video: told at the third, and the work is held at the last. */
const TOLD_AT = 3;
const HELD_AT = 8;

export class Repeating extends Error {}

export interface ToolAnswer {
  content: Answer;
  refused?: true;
}

export class Toolbox {
  private readonly changing = new Mutex();
  private asked = new Map<string, number>();
  private at = -1;

  constructor(private readonly desk: Desk) {}

  async call(name: string, args: unknown): Promise<ToolAnswer> {
    const tool = BY_NAME.get(name);
    if (!tool) return { content: `There is no tool "${name}".`, refused: true };
    const input = isRecord(args) ? args : {};
    const again = await this.repeated(name, input);
    const doing = tool.doing(input);
    if (doing) await this.desk.deps.files.note(this.desk.productionId, "doing", doing);
    const meanwhile = await this.meanwhile();
    const answer = await this.run(tool, input);
    const extra = [...meanwhile, ...(again >= TOLD_AT ? [`You have asked exactly this ${again} times and nothing changed in between. Do something else.`] : [])];
    if (extra.length === 0) return answer;
    const text = extra.join("\n\n");
    return { ...answer, content: typeof answer.content === "string" ? `${answer.content}\n\n---\n${text}` : [...answer.content, { type: "text", text }] };
  }

  private async run(tool: Tool, input: Record<string, unknown>): Promise<ToolAnswer> {
    const known = Object.keys(tool.input.properties);
    const wrong = [...Object.keys(input).filter((k) => !known.includes(k)).map((k) => `it has no "${k}"`), ...(tool.input.required ?? []).filter((k) => input[k] === undefined).map((k) => `"${k}" is missing`)];
    if (wrong.length > 0) return { content: `Nothing was done: ${wrong.join(", ")}. ${tool.name} takes ${known.length > 0 ? known.join(", ") : "nothing"}.`, refused: true };
    try {
      const run = () => tool.run(this.desk, input);
      return { content: await (CHANGES.has(tool.name) ? this.changing.runExclusive(run) : run()) };
    } catch (error) {
      if (error instanceof ToolRefusal) return { content: error.message, refused: true };
      if (this.desk.signal.aborted) return { content: "The work was stopped.", refused: true };
      // The name alone: a message of the system can hold a path.
      console.error("[video director] tool_failed", { productionId: this.desk.productionId, tool: tool.name, error: error instanceof Error ? error.name : "unknown", code: (error as NodeJS.ErrnoException)?.code ?? null });
      return { content: "This did not work, for a reason inside CreatorBrio. Try it another way; if it happens again, go on without it and tell the person.", refused: true };
    }
  }

  /** How often exactly this was asked while the video stayed the same. */
  private async repeated(name: string, input: Record<string, unknown>): Promise<number> {
    const { generation } = await this.desk.loaded();
    if (generation !== this.at) {
      this.at = generation;
      this.asked = new Map();
    }
    const key = `${name} ${JSON.stringify(input)}`;
    const n = (this.asked.get(key) ?? 0) + 1;
    this.asked.set(key, n);
    if (n >= HELD_AT) throw new Repeating();
    return n;
  }

  /** What the person changed or said since Claude last heard of them. */
  private async meanwhile(): Promise<string[]> {
    const news = await this.desk.news();
    const said = await takeMessages(this.desk);
    return [...(news ? [news] : []), ...(said ? [said.text] : [])];
  }
}

/** Messages nobody gave Claude yet, in words, and marks them as given; null when there are none. */
export async function takeMessages(desk: Desk): Promise<{ text: string; ids: ReadonlySet<string> } | null> {
  const waiting = (await desk.record()).messages.filter((m) => m.waiting);
  if (waiting.length === 0) return null;
  const ids = new Set(waiting.map((m) => m.id));
  const { format } = await desk.doc();
  await desk.deps.files.update(desk.productionId, (r) => {
    for (const m of r.messages) if (ids.has(m.id)) delete m.waiting;
  });
  return { text: waiting.map((m) => messageInWords(m, format.fps)).join("\n\n"), ids };
}

export function messageInWords(m: DirectorMessage, fps: number): string {
  const c = m.context;
  const where = [c?.frame !== undefined ? `the player at ${(c.frame / fps).toFixed(1)} s` : "", c?.clipId ? `the clip "${c.clipId}" selected` : "", c?.words ? `the words "${c.words}"` : ""].filter(Boolean).join(", ");
  return `THE PERSON SAYS${where ? ` (with ${where})` : ""}:\n${m.text}`;
}
