/**
 * What the Thumbnail Library keeps (#609), under `data/thumbnail-library/`,
 * written through `src/lib/data.ts`:
 *
 * - `references.json`, `patterns.json`, `sources.json`, `lessons.json`, `templates.json`;
 * - `pictures/`: the pictures a person gave. One from YouTube is never here;
 * - `viewings/`: what was seen in each video that was looked inside (`inside/viewings.ts`).
 *
 * Views, dates and lengths that YouTube's Data API gave are dropped once they
 * are 30 days old, wherever they are read, whether or not they can be asked
 * for again.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { mutateData, readDataSafe } from "@/lib/data";
import type { Meant } from "./inside/choose";
import type { Lesson, Pattern, Source, Template, ThumbnailReference } from "./types";
import { FACTS_DAYS } from "./youtube";

export const FOLDER = "thumbnail-library";
const DAY_MS = 86_400_000;

/** Something still to be taken in, by a source that was stopped on the way. Never with what YouTube's Data API said, which may not be kept for long. `of`: only when one of these channels put it up, which could not be asked yet. */
export type Candidate = { videoId: string; of?: string[] } | { path: string } | { referenceId: string } | { viewing: string; n: number };
export type StoredSource = Source & { pid: number; /** When its study first began: patterns made before were met, not found, by it. */ began?: string; /** What the wish means, once that was asked. */ meant?: Meant; /** null before anything was looked for. */ todo: Candidate[] | null; /** Lessons of kept records to be taken in once the references they are about are there. */ taught?: { viewing: string; lessons: number[] }[] };
/** `unplaced`: it explains a technique the library did not know when it was heard, so the next new ones are held against it. */
export type StoredLesson = Lesson & { unplaced?: string };

interface Files {
  references: ThumbnailReference;
  patterns: Pattern;
  sources: StoredSource;
  lessons: StoredLesson;
  templates: Template;
}
const fileOf = (kind: keyof Files): string => `${FOLDER}/${kind}.json`;

export const newId = (kind: "ref" | "pat" | "src" | "tpl" | "les"): string => `${kind}-${randomUUID()}`;
export const daysOld = (at: string): number => (Date.now() - Date.parse(at)) / DAY_MS;

/** Everything of one kind, in the order it was added. */
export async function all<K extends keyof Files>(kind: K): Promise<Files[K][]> {
  const { items } = await readDataSafe<{ items: Files[K][] }>(fileOf(kind), { items: [] });
  if (kind !== "references") return items;
  const references = items as ThumbnailReference[];
  if (references.some(stale)) {
    await change("references", (kept) => kept.forEach(forget));
    references.forEach(forget);
  }
  return items;
}
const stale = (r: ThumbnailReference): boolean => r.facts !== undefined && !(daysOld(r.facts.readAt) < FACTS_DAYS);
const forget = (r: ThumbnailReference): void => void (stale(r) && delete r.facts);

/** Changes the items of one kind under their lock. */
export function change<K extends keyof Files, R>(kind: K, edit: (items: Files[K][]) => R): Promise<R> {
  return mutateData<{ items: Files[K][] }, R>(fileOf(kind), () => ({ items: [] }), (data) => edit(data.items));
}

export class NotInLibrary extends Error {}

/** Changes one item; throws `NotInLibrary` when it is not there. */
export function changeOne<K extends keyof Files>(kind: K, id: string, edit: (item: Files[K]) => void): Promise<Files[K]> {
  return change(kind, (items) => {
    const item = items.find((i) => i.id === id);
    if (!item) throw new NotInLibrary();
    edit(item);
    if ("updatedAt" in item) item.updatedAt = new Date().toISOString();
    return structuredClone(item);
  });
}

const folder = (): string => path.join(/*turbopackIgnore: true*/ process.cwd(), "data", FOLDER, "pictures");
const pictureFile = (id: string): string => {
  if (!/^ref-[0-9a-f-]{36}$/.test(id)) throw new NotInLibrary();
  return path.join(/*turbopackIgnore: true*/ folder(), `${id}.jpg`);
};
export async function keepPicture(id: string, picture: Buffer): Promise<void> {
  const file = pictureFile(id);
  await mkdir(folder(), { recursive: true });
  await writeFile(`${file}.tmp`, picture);
  await rename(`${file}.tmp`, file);
}
export const dropPicture = (id: string): Promise<void> => rm(pictureFile(id), { force: true });
export const keptPicture = (id: string): Promise<Buffer> => readFile(pictureFile(id));

/** Takes a reference and the picture kept of it away. One that looks the same and shared its study has it from then on. */
export async function removeReference(id: string): Promise<void> {
  await change("references", (items) => {
    const at = items.findIndex((r) => r.id === id);
    if (at === -1) throw new NotInLibrary();
    const [gone] = items.splice(at, 1);
    const [heir, ...others] = items.filter((r) => r.sameAs === id);
    if (!heir) return;
    delete heir.sameAs;
    Object.assign(heir, { study: gone.study, patterns: gone.patterns, corrected: gone.corrected, studiedBy: gone.studiedBy, drafts: gone.drafts });
    for (const r of others) r.sameAs = heir.id;
  });
  await dropPicture(id);
}

/** A reference as it is shown: one that is the same picture as another has the other's study, in its own place. */
export function resolved(references: readonly ThumbnailReference[]): ThumbnailReference[] {
  const byId = new Map(references.map((r) => [r.id, r]));
  return references.map((r) => {
    const first = r.sameAs ? byId.get(r.sameAs) : undefined;
    return first ? { ...r, study: first.study && { ...first.study, title: r.title === first.title ? first.study.title : null }, patterns: first.patterns, corrected: first.corrected } : r;
  });
}

