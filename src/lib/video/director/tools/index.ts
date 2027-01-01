/**
 * Everything Claude can do with a video (#622), and how a call is made: what
 * the person said or changed meanwhile comes with the answer and counts as
 * given once Claude has answered after it, changes are made one at a time, and
 * the same question asked over and over is told so.
 */
import { Mutex } from "async-mutex";
import type { Answer, Tool } from "./tool";
import type { Desk } from "../desk";
import { isRecord, ToolRefusal } from "../read";
import type { DirectorMessage } from "../types";
import { CREATOR_TOOLS } from "./creator";
import { CUT_TOOLS } from "./cut";
import { FINISH_TOOLS } from "./finish";
import { FOOTAGE_TOOLS } from "./footage";
import { help } from "./help";
import { LIBRARY_TOOLS } from "./library";
import { overview } from "./overview";

export const TOOLS: readonly Tool[] = [overview, ...FOOTAGE_TOOLS, ...CREATOR_TOOLS, ...LIBRARY_TOOLS, ...CUT_TOOLS, ...FINISH_TOOLS, help];
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
/** These change the video, and wait for one another. */
const CHANGES = new Set([...CUT_TOOLS.map((t) => t.name).filter((n) => n !== "read_video"), "record_final_voice", "finish", "versions", "choose_footage"]);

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

  constructor(
    private readonly desk: Desk,
    private readonly handing: Handing = new Handing(desk)
  ) {}

  async call(name: string, args: unknown): Promise<ToolAnswer> {
    const tool = BY_NAME.get(name);
    if (!tool) return { content: `There is no tool "${name}".`, refused: true };
    const input = isRecord(args) ? args : {};
    const again = await this.repeated(name, input);
    const doing = tool.doing(input);
    if (doing) await this.desk.deps.files.note(this.desk.productionId, "doing", doing);
    const answer = await this.run(tool, input);
    // After the tool: what was said while it ran comes with its answer.
    const meanwhile = await this.handing.take();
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
    // Another render is another thing to look at, also of a video that stayed the same.
    const key = `${(await this.desk.record()).render?.renderId ?? ""} ${name} ${JSON.stringify(input)}`;
    const n = (this.asked.get(key) ?? 0) + 1;
    this.asked.set(key, n);
    if (n >= HELD_AT) throw new Repeating();
    return n;
  }
}

/**
 * What the person said and changed, on its way to Claude. Handed over once in
 * a stretch, and kept as waiting until Claude gave another answer after it: a
 * stretch that is stopped or breaks in between has not lost it, and the next
 * one hands it over again.
 */
export class Handing {
  private readonly handed = new Set<string>();
  private open: Array<{ during: string | null; ids: string[]; generation: number | null; cap: number | null }> = [];
  /** The paid narration the person allows, as this stretch was told it. */
  private cap: number | null = null;
  /** The answer Claude is giving. */
  private current: string | null = null;
  private written: Promise<unknown> = Promise.resolve();
  private readonly taking = new Mutex();

  constructor(private readonly desk: Desk) {}

  /** What Claude has not been given yet, in words. */
  async take({ news = true }: { news?: boolean } = {}): Promise<string[]> {
    return this.taking.runExclusive(async () => {
      const changed = news ? await this.desk.news() : null;
      const { messages, narration } = await this.desk.record();
      const waiting = messages.filter((m) => m.waiting && !this.handed.has(m.id));
      const allowed = narration.unheard && narration.cap !== this.cap ? (this.cap = narration.cap) : null;
      if (!changed && waiting.length === 0 && allowed === null) return [];
      const { format } = await this.desk.doc();
      for (const m of waiting) this.handed.add(m.id);
      this.open.push({ during: this.current, ids: waiting.map((m) => m.id), generation: changed ? this.desk.told : null, cap: allowed });
      return [...(changed ? [changed] : []), ...(allowed === null ? [] : [`The person now allows ${allowed} characters of paid narration for this video.`]), ...waiting.map((m) => messageInWords(m, format.fps))];
    });
  }

  /** Claude gives this answer: what it was handed during an earlier one has reached it. */
  answered(id: string): void {
    if (id === this.current) return;
    this.current = id;
    const reached = this.open.filter((h) => h.during !== id);
    if (reached.length === 0) return;
    this.open = this.open.filter((h) => h.during === id);
    const ids = new Set(reached.flatMap((h) => h.ids));
    const generation = this.open.some((h) => h.generation !== null) ? Math.max(-1, ...reached.map((h) => h.generation ?? -1)) : (this.desk.told ?? -1);
    this.written = this.written
      .then(() =>
        this.desk.deps.files.update(this.desk.productionId, (r) => {
          for (const m of r.messages) if (ids.has(m.id)) delete m.waiting;
          if (reached.some((h) => h.cap === r.narration.cap)) delete r.narration.unheard;
          r.seenGeneration = Math.max(r.seenGeneration, generation);
        })
      )
      .catch(() => undefined);
  }

  /** Until what reached Claude is on record. */
  async settled(): Promise<void> {
    await this.written;
  }
}

export function messageInWords(m: DirectorMessage, fps: number): string {
  const c = m.context;
  const where = [c?.frame !== undefined ? `the player at ${(c.frame / fps).toFixed(1)} s` : "", c?.clipId ? `the clip "${c.clipId}" selected` : "", c?.words ? `the words "${c.words}"` : ""].filter(Boolean).join(", ");
  return `THE PERSON SAYS${where ? ` (with ${where})` : ""}:\n${m.text}`;
}
