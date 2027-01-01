/**
 * The director's own files (#622), under `data/video-director/<productionId>/`:
 *
 *   director.json     the record (`DirectorRecord`), replaced whole
 *   activity.jsonl    what Claude did, one line each, bounded
 *   parts/<digest>.json  a part as it was written, by the content of its clips
 *   pages/<sha>.json  a page Claude read, for checking what it quotes from it
 *   takes/<fp>.json   a narration take that was paid for, before it is registered
 *   voices/<media>.json  whose voice a take is in
 *   claims/<n>.json   which server works on it; the highest number holds
 *   work/             the folder the Claude session runs in; always empty
 *
 * Nothing here is part of the production document, so a video opens, edits and
 * exports without it.
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFile, link, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Mutex } from "async-mutex";

import { ID_PATTERN } from "@/lib/video/production/primitives";
import { ownerAlive, type ProcessOwner } from "@/lib/video/process-owner";
import { DIRECTOR_LIMITS, type DirectorActivity, type DirectorRecord } from "./types";

const DIGEST = /^[0-9a-f]{64}$/;
/** So many ways a part was written are told apart when it was changed by hand. */
const PART_VERSIONS = 24;

export class AlreadyDirected extends Error {}

/** What the video has used of the plan, kept whenever a part of it changes. */
export function counted(r: DirectorRecord): void {
  const { usdBefore, usd, cut, running } = r.session;
  r.spent.usd = usdBefore + usd + cut + running;
}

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
      if (await this.read(record.productionId)) throw new AlreadyDirected();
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

  /** The ways a part was last written, the newest last. */
  async readVersions(productionId: string, partId: string): Promise<unknown[]> {
    const kept = ID_PATTERN.test(partId) ? await this.json(this.dir(productionId, "parts", "versions", `${partId}.json`)) : null;
    return Array.isArray(kept) ? kept : [];
  }

  async addVersion(productionId: string, partId: string, part: unknown): Promise<void> {
    if (!ID_PATTERN.test(partId)) throw new Error("not a part's id");
    await this.write(this.dir(productionId, "parts", "versions", `${partId}.json`), [...(await this.readVersions(productionId, partId)), part].slice(-PART_VERSIONS));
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

  readVoice(productionId: string, mediaId: string): Promise<unknown> {
    return DIGEST.test(mediaId) ? this.json(this.dir(productionId, "voices", `${mediaId}.json`)) : Promise.resolve(null);
  }

  writeVoice(productionId: string, mediaId: string, voice: unknown): Promise<void> {
    return this.write(this.dir(productionId, "voices", `${mediaId}.json`), voice);
  }

  /**
   * Takes the video for this server; false while another one that runs has it.
   * Each claim is a new file that only one can make, so two that find the same
   * dead owner cannot both follow it.
   */
  async claim(productionId: string, owner: ProcessOwner & { instance: string }): Promise<boolean> {
    const folder = this.dir(productionId, "claims");
    await mkdir(folder, { recursive: true });
    const held = (await readdir(folder)).flatMap((n) => (/^\d+\.json$/.test(n) ? [parseInt(n, 10)] : [])).sort((a, b) => b - a);
    const last = held.length > 0 ? ((await this.json(path.join(/*turbopackIgnore: true*/ folder, `${held[0]}.json`))) as (ProcessOwner & { instance: string; released?: true }) | null) : null;
    if (last?.instance === owner.instance && !last.released) return true;
    if (last && !last.released && ownerAlive(last) === true) return false;
    const mine = path.join(/*turbopackIgnore: true*/ folder, `${(held[0] ?? 0) + 1}.json`);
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
    for (const n of held) await rm(path.join(/*turbopackIgnore: true*/ folder, `${n}.json`), { force: true });
    return true;
  }

  async release(productionId: string, instance: string): Promise<void> {
    const folder = this.dir(productionId, "claims");
    const last = (await readdir(folder).catch(() => [])).flatMap((n) => (/^\d+\.json$/.test(n) ? [parseInt(n, 10)] : [])).sort((a, b) => b - a)[0];
    if (last === undefined) return;
    const file = path.join(/*turbopackIgnore: true*/ folder, `${last}.json`);
    const owner = (await this.json(file)) as (ProcessOwner & { instance: string }) | null;
    if (owner?.instance === instance) await this.write(file, { ...owner, released: true });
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
