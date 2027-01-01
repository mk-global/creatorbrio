/**
 * The director's own files (#622), under `data/video-director/<productionId>/`:
 *
 *   director.json     the record (`DirectorRecord`), replaced whole
 *   activity.jsonl    what Claude did, one line each, bounded
 *   parts/<digest>.json  a part as it was written, by the content of its clips
 *   pages/<sha>.json  a page Claude read, for checking what it quotes from it
 *   takes/<fp>.json   a narration take that was paid for, before it is registered
 *   work/             the folder the Claude session runs in; always empty
 *
 * Nothing here is part of the production document, so a video opens, edits and
 * exports without it.
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Mutex } from "async-mutex";

import { ID_PATTERN } from "@/lib/video/production/primitives";
import { DIRECTOR_LIMITS, type DirectorActivity, type DirectorRecord } from "./types";

const DIGEST = /^[0-9a-f]{64}$/;

export class DirectorStore {
  readonly root: string;
  private readonly locks = new Map<string, Mutex>();
  private readonly lines = new Map<string, DirectorActivity[]>();

  constructor(dataDir: string) {
    this.root = path.join(/*turbopackIgnore: true*/ dataDir, "video-director");
  }

  dir(productionId: string, ...rest: string[]): string {
    if (!ID_PATTERN.test(productionId)) throw new Error("not a production id");
    return path.join(/*turbopackIgnore: true*/ this.root, productionId, ...rest);
  }

  /** The record, or null for a video no director works on. A damaged one throws: it is never taken for none. */
  async read(productionId: string): Promise<DirectorRecord | null> {
    const record = (await this.json(this.dir(productionId, "director.json"))) as DirectorRecord | null;
    if (record === null) return null;
    if (record.format !== 1 || record.productionId !== productionId) throw new Error("the director's record cannot be read");
    return record;
  }

  async create(record: DirectorRecord): Promise<void> {
    await this.lock(record.productionId).runExclusive(async () => {
      if (await this.read(record.productionId)) throw new Error("the video has a director already");
      await mkdir(this.dir(record.productionId, "work"), { recursive: true });
      await this.write(this.dir(record.productionId, "director.json"), record);
    });
  }

  /** Changes the record in place, one change at a time; `change` may return false to leave it as it is. */
  async update(productionId: string, change: (record: DirectorRecord) => void | false): Promise<DirectorRecord> {
    return this.lock(productionId).runExclusive(async () => {
      const record = await this.read(productionId);
      if (!record) throw new Error("no director works on this video");
      if (change(record) === false) return record;
      record.updatedAt = new Date().toISOString();
      if (record.messages.length > DIRECTOR_LIMITS.messages) record.messages.splice(0, record.messages.length - DIRECTOR_LIMITS.messages);
      await this.write(this.dir(productionId, "director.json"), record);
      return record;
    });
  }

  async list(): Promise<string[]> {
    return (await readdir(this.root).catch(() => [])).filter((name) => ID_PATTERN.test(name));
  }

  async note(productionId: string, kind: DirectorActivity["kind"], text: string): Promise<void> {
    const line: DirectorActivity = { at: new Date().toISOString(), kind, text: text.slice(0, 1_000) };
    const lines = await this.activity(productionId);
    lines.push(line);
    const file = this.dir(productionId, "activity.jsonl");
    // Written whole again now and then, so it never grows without end.
    if (lines.length > 2 * DIRECTOR_LIMITS.activity) {
      lines.splice(0, lines.length - DIRECTOR_LIMITS.activity);
      await this.replace(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    } else await appendFile(file, `${JSON.stringify(line)}\n`, { mode: 0o600 }).catch(() => undefined);
  }

  /** What Claude did, the oldest first; the array is the store's own. */
  async activity(productionId: string): Promise<DirectorActivity[]> {
    let lines = this.lines.get(productionId);
    if (!lines) {
      const raw = await readFile(this.dir(productionId, "activity.jsonl"), "utf-8").catch(() => "");
      lines = raw.split("\n").flatMap((l): DirectorActivity[] => {
        try {
          return l ? [JSON.parse(l) as DirectorActivity] : [];
        } catch {
          return [];
        }
      });
      this.lines.set(productionId, lines);
    }
    return lines;
  }

  readPart(productionId: string, digest: string): Promise<unknown> {
    return DIGEST.test(digest) ? this.json(this.dir(productionId, "parts", `${digest}.json`)) : Promise.resolve(null);
  }

  writePart(productionId: string, digest: string, part: unknown): Promise<void> {
    return this.write(this.dir(productionId, "parts", `${digest}.json`), part);
  }

  /** A part as it was last written, whatever became of it on the timeline. */
  readLatest(productionId: string, partId: string): Promise<unknown> {
    return ID_PATTERN.test(partId) ? this.json(this.dir(productionId, "parts", "latest", `${partId}.json`)) : Promise.resolve(null);
  }

  writeLatest(productionId: string, partId: string, part: unknown): Promise<void> {
    if (!ID_PATTERN.test(partId)) throw new Error("not a part's id");
    return this.write(this.dir(productionId, "parts", "latest", `${partId}.json`), part);
  }

  readPage(productionId: string, url: string): Promise<unknown> {
    return this.json(this.dir(productionId, "pages", `${createHash("sha256").update(url).digest("hex")}.json`));
  }

  writePage(productionId: string, url: string, page: { title: string; text: string }): Promise<void> {
    return this.write(this.dir(productionId, "pages", `${createHash("sha256").update(url).digest("hex")}.json`), page);
  }

  readTake(productionId: string, fingerprint: string): Promise<unknown> {
    return this.json(this.dir(productionId, "takes", `${fingerprint}.json`));
  }

  writeTake(productionId: string, fingerprint: string, take: unknown): Promise<void> {
    return this.write(this.dir(productionId, "takes", `${fingerprint}.json`), take);
  }

  private lock(productionId: string): Mutex {
    let lock = this.locks.get(productionId);
    if (!lock) this.locks.set(productionId, (lock = new Mutex()));
    return lock;
  }

  private async json(file: string): Promise<unknown> {
    let raw: string;
    try {
      raw = await readFile(file, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    return JSON.parse(raw) as unknown;
  }

  private write(file: string, value: unknown): Promise<void> {
    return this.replace(file, JSON.stringify(value));
  }

  private async replace(file: string, text: string): Promise<void> {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, text, { mode: 0o600 });
      await rename(tmp, file);
    } catch (error) {
      await rm(tmp, { force: true });
      throw error;
    }
  }
}
