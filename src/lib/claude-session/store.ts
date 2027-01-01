/**
 * The conversations of one sort, each in a folder of its own under `root`:
 *
 *   <record>.json     the record, replaced whole
 *   earlier.jsonl     the oldest messages, once the record has many
 *   activity.jsonl    what Claude did, one line each, bounded
 *   claims/<n>.json   which server works on it; the highest number holds
 *
 * Whatever else belongs to a conversation lies in the same folder and is its
 * owner's own business.
 */
import { randomUUID } from "node:crypto";
import { appendFile, link, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Mutex } from "async-mutex";

import { purgeQuarantined, QUARANTINE, removeAgentWritable } from "@/lib/agent-workspace";
import { ID_PATTERN } from "@/lib/video/production/primitives";
import { ownerAlive, type ProcessOwner } from "@/lib/video/process-owner";
import { readJson, replaceFile, writeJson } from "./files";
import { SESSION_LIMITS, type SessionActivity, type SessionRecord } from "./types";

export class AlreadyThere extends Error {}

type Owner = ProcessOwner & { instance: string };

/** What was written line by line; one that was cut short is left out. */
const linesOf = <T>(raw: string): T[] =>
  raw.split("\n").flatMap((l): T[] => {
    try {
      return l ? [JSON.parse(l) as T] : [];
    } catch {
      return [];
    }
  });

export class SessionStore<R extends SessionRecord> {
  private readonly locks = new Map<string, Mutex>();
  private readonly lines = new Map<string, SessionActivity[]>();

  constructor(
    readonly root: string,
    /** The name of the record's file, without its ending. */
    private readonly record = "session"
  ) {}

  dir(id: string, ...rest: string[]): string {
    if (!ID_PATTERN.test(id)) throw new Error("not a conversation's id");
    return path.join(/*turbopackIgnore: true*/ this.root, id, ...rest);
  }

  private file = (id: string) => this.dir(id, `${this.record}.json`);

  async read(id: string): Promise<R | null> {
    const record = (await readJson(this.file(id))) as R | null;
    if (record && (record.format !== 1 || record.id !== id)) throw new Error("the conversation's record cannot be read");
    return record;
  }

  async create(record: R): Promise<void> {
    await this.lock(record.id).runExclusive(async () => {
      if (await this.read(record.id)) throw new AlreadyThere();
      await writeJson(this.file(record.id), record);
    });
  }

  /** Changes the record in place, one change at a time; `change` may return false to leave it as it is. */
  async update(id: string, change: (record: R) => void | false): Promise<R> {
    return this.lock(id).runExclusive(async () => {
      const record = await this.read(id);
      if (!record) throw new Error("there is no such conversation");
      if (change(record) === false) return record;
      record.updatedAt = new Date().toISOString();
      // The record is read and written often, so what was said long ago lies beside it. What Claude was not given yet stays.
      const unheard = record.messages.findIndex((m) => m.waiting);
      const over = Math.min(record.messages.length - SESSION_LIMITS.messages, unheard < 0 ? Infinity : unheard);
      if (over > 0) {
        // Each begins a line of its own: one that was cut short before, as by a full disk, takes no other with it.
        await appendFile(this.dir(id, "earlier.jsonl"), record.messages.slice(0, over).map((m) => `\n${JSON.stringify(m)}`).join(""), { mode: 0o600 });
        record.messages.splice(0, over);
        record.earlier = (record.earlier ?? 0) + over;
      }
      await writeJson(this.file(id), record);
      return record;
    });
  }

  /** What was said before the messages the record holds, the oldest first. */
  async earlier(id: string): Promise<R["messages"]> {
    return this.lock(id).runExclusive(async () => {
      const held = new Set((await this.read(id))?.messages.map((m) => m.id));
      const lines = linesOf<R["messages"][number]>(await readFile(this.dir(id, "earlier.jsonl"), "utf-8").catch(() => ""));
      // One that was moved when the server stopped may stand in both, or twice.
      return [...new Map(lines.filter((m) => !held.has(m.id)).map((m) => [m.id, m])).values()];
    });
  }

  /** Takes the conversation away for good, with everything in its folder. */
  async remove(id: string): Promise<void> {
    // Claude wrote in it, and something of Claude's may still: it is moved away whole, and then deleted whatever its permissions.
    await this.lock(id).runExclusive(() => removeAgentWritable(this.dir(id), this.root));
    this.lines.delete(id);
    await this.sweep();
  }

  /** Tries again what an earlier deletion moved away and could not finish, as when the server ended meanwhile. */
  async sweep(): Promise<void> {
    const gone = path.join(/*turbopackIgnore: true*/ this.root, QUARANTINE);
    for (const name of await readdir(gone).catch(() => [])) await purgeQuarantined(path.join(/*turbopackIgnore: true*/ gone, name));
  }

  async list(): Promise<string[]> {
    return (await readdir(this.root).catch(() => [])).filter((name) => ID_PATTERN.test(name));
  }

  async note(id: string, kind: SessionActivity["kind"], text: string, about?: string): Promise<void> {
    const line: SessionActivity = { at: new Date().toISOString(), kind, text: text.slice(0, SESSION_LIMITS.activityText), ...(about ? { about } : {}) };
    await this.lock(`${id}/activity`).runExclusive(async () => {
      const lines = await this.activity(id);
      lines.push(line);
      const file = this.dir(id, "activity.jsonl");
      // Written whole again now and then, so it never grows without end.
      if (lines.length > 2 * SESSION_LIMITS.activity) {
        lines.splice(0, lines.length - SESSION_LIMITS.activity);
        await replaceFile(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
      } else await appendFile(file, `${JSON.stringify(line)}\n`, { mode: 0o600 }).catch(() => undefined);
    });
  }

  /** What Claude did, the oldest first; the array is the store's own. */
  async activity(id: string): Promise<SessionActivity[]> {
    let lines = this.lines.get(id);
    if (!lines) {
      const raw = await readFile(this.dir(id, "activity.jsonl"), "utf-8").catch(() => "");
      const read = linesOf<SessionActivity>(raw);
      // Another reader may have been first: all share one list.
      lines = this.lines.get(id) ?? read;
      this.lines.set(id, lines);
    }
    return lines;
  }

  /**
   * Takes the conversation for this server; false while another one that runs
   * has it. Each claim is a new file that only one can make, so two that find
   * the same dead owner cannot both follow it.
   */
  async claim(id: string, owner: Owner): Promise<boolean> {
    const folder = this.dir(id, "claims");
    await mkdir(folder, { recursive: true });
    const held = await this.claims(folder);
    const at = (n: number) => path.join(/*turbopackIgnore: true*/ folder, `${n}.json`);
    const last = held.length > 0 ? ((await readJson(at(held[0]))) as (Owner & { released?: true }) | null) : null;
    if (last?.instance === owner.instance && !last.released) return true;
    if (last && !last.released && ownerAlive(last) === true) return false;
    const mine = at((held[0] ?? 0) + 1);
    const tmp = `${mine}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(owner), { mode: 0o600 });
      await link(tmp, mine);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    } finally {
      await rm(tmp, { force: true });
    }
    for (const n of held) await rm(at(n), { force: true });
    return true;
  }

  async release(id: string, instance: string): Promise<void> {
    const folder = this.dir(id, "claims");
    const [last] = await this.claims(folder);
    if (last === undefined) return;
    const file = path.join(/*turbopackIgnore: true*/ folder, `${last}.json`);
    const owner = (await readJson(file)) as Owner | null;
    if (owner?.instance === instance) await writeJson(file, { ...owner, released: true });
  }

  /** The newest first. */
  private async claims(folder: string): Promise<number[]> {
    return (await readdir(folder).catch(() => [])).flatMap((n) => (/^\d+\.json$/.test(n) ? [parseInt(n, 10)] : [])).sort((a, b) => b - a);
  }

  private lock(key: string): Mutex {
    let lock = this.locks.get(key);
    if (!lock) this.locks.set(key, (lock = new Mutex()));
    return lock;
  }
}
