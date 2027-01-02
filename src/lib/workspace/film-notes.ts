/**
 * What the library understands of its films, also of those whose drive is away
 * (#630). A film's notes lie beside its footage, often on a drive of its own,
 * so a copy is kept under `data/workspace/films/`: only ever a copy, written
 * from the notes and gone back to when they cannot be read. It is written when
 * a film was watched, and when its notes are read and the copy is not theirs.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import type { ApiContext } from "@/lib/video/production/api/handlers";
import type { MediaRecord } from "@/lib/video/media/registry";
import type { MediaUnderstanding } from "@/types/understanding";

const pack = promisify(gzip);
const unpack = promisify(gunzip);

/** By the film, what was last copied, so the same notes are not looked at twice. */
const copied = new Map<string, MediaUnderstanding>();
const recalled = new Map<string, { name: string; understanding: MediaUnderstanding }>();

const folderOf = (ctx: ApiContext): string => path.join(/*turbopackIgnore: true*/ ctx.dataDir, "workspace", "films");

async function copy(dir: string, had: readonly string[], understanding: MediaUnderstanding): Promise<void> {
  const text = JSON.stringify(understanding);
  const name = `${understanding.mediaId}.${createHash("sha256").update(text).digest("hex").slice(0, 16)}.json.gz`;
  if (!had.includes(name)) {
    await mkdir(dir, { recursive: true });
    const file = path.join(/*turbopackIgnore: true*/ dir, name);
    await writeFile(`${file}.tmp`, await pack(text));
    await rename(`${file}.tmp`, file);
  }
  for (const old of had) if (old !== name && old.startsWith(`${understanding.mediaId}.`)) await rm(path.join(/*turbopackIgnore: true*/ dir, old), { force: true });
  copied.set(understanding.mediaId, understanding);
}

async function recall(dir: string, name: string): Promise<MediaUnderstanding | null> {
  const mediaId = name.split(".")[0];
  const known = recalled.get(mediaId);
  if (known?.name === name) return known.understanding;
  try {
    const understanding = JSON.parse((await unpack(await readFile(path.join(/*turbopackIgnore: true*/ dir, name)))).toString("utf-8")) as MediaUnderstanding;
    if (understanding.mediaId !== mediaId || !Array.isArray(understanding.moments)) return null;
    recalled.set(mediaId, { name, understanding });
    return understanding;
  } catch {
    return null;
  }
}

/** Copies the notes of a film that was just watched, while its drive is there. */
export async function keepNotes(ctx: ApiContext, mediaId: string): Promise<void> {
  const [read] = await ctx.finder.understood([mediaId]);
  const dir = folderOf(ctx);
  if (read) await copy(dir, await readdir(dir).catch(() => []), read);
}

export interface Film {
  record: MediaRecord;
  /** Null when it was not watched, or when its notes cannot be read: then `away`. */
  understanding: MediaUnderstanding | null;
  away: boolean;
}

/** Every film a person keeps in a collection, with what is understood of it, as far as that can be read. */
export async function filmsOf(ctx: ApiContext): Promise<Film[]> {
  const records = (await ctx.media.list()).filter((r) => r.kind === "video" && r.collection);
  const watched = new Map((await ctx.finder.understood(records.map((r) => r.mediaId))).map((u) => [u.mediaId, u]));
  const dir = folderOf(ctx);
  const had = await readdir(dir).catch(() => [] as string[]);
  const films: Film[] = [];
  for (const record of records) {
    const read = watched.get(record.mediaId);
    // The copy is a convenience: a disk that is full never stands in the way of finding something.
    if (read && copied.get(record.mediaId) !== read) await copy(dir, had, read).catch(() => undefined);
    const name = read ? undefined : had.find((n) => n.startsWith(`${record.mediaId}.`) && n.endsWith(".json.gz"));
    const understanding = read ?? (name ? await recall(dir, name) : null);
    films.push({ record, understanding, away: !understanding && (await ctx.media.unreachable([record.mediaId])).has(record.mediaId) });
  }
  return films;
}
