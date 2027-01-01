/**
 * What was seen and heard in a video that was looked inside (#613), kept so
 * that the same video is never looked through again: every thumbnail it shows
 * and everything it teaches, whatever the person asked for then. A file is
 * known by what is in it, so it may be moved or renamed; its place is not kept.
 *
 * `viewings/<id>.json` is the record, and `viewings/<id>/` holds the pictures
 * that were cut out (`<n>.jpg`) with the moments they are from (`at-<ms>.jpg`).
 * A video on YouTube has a record and no pictures.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { mutateData, readDataSafe, removeData } from "@/lib/data";
import type { Box } from "@/lib/vision/vision";
import { all, FOLDER, NotInLibrary } from "../store";
import type { Basis, ShownAs } from "../types";
import type { Heard, Sentence } from "./read";

/** One thumbnail the video shows, once however often it is shown. */
export interface Example {
  n: number;
  /** What it is, in a few words that tell it from the others. */
  what: string;
  as: ShownAs;
  set: string | null;
  atUs: number;
  fromUs: number;
  untilUs: number;
  /** null for a video on the web, whose pictures are not taken. */
  box: Box | null;
  covered: string;
  /** Where in that moment the thing that hides it stands. */
  over?: Box | null;
  sure: boolean;
  /** The title and channel that stand beside it, as in a list of search results. */
  title: string | null;
  channel: string | null;
  /** What the presenter says of it, in short. */
  says: string;
  /** The library's reference it was recognised as. */
  known: string | null;
  /** The person removed it: another question does not bring it back. */
  dropped?: true;
}
export interface Taught {
  n: number;
  text: string;
  basis: Basis;
  performance: boolean;
  applies: string;
  atUs: number;
  examples: number[];
  /** Techniques of the library it explains; and in words, the one the library did not have. */
  patterns: string[];
  technique: string;
  dropped?: true;
}
/** What one look brought, before the looks are put together. */
export interface Part {
  about: string;
  examples: Example[];
  lessons: Taught[];
}
export interface Viewing extends Part {
  id: string;
  name: string;
  videoId: string | null;
  durationUs: number;
  heard: Heard | "watched";
  /** What is said in it; null until it was listened to. */
  said: Sentence[] | null;
  /** The words came after the look, because speech could not be heard then: what only they teach is still to be taken from them. */
  late?: true;
  /** The sheets the first look through a long video chose, and what each look brought; gone once all is put together. */
  chosen?: number[];
  parts?: Record<string, Part>;
  complete: boolean;
  createdAt: string;
}

export const viewingId = (key: string): string => `viw-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
export const webKey = (videoId: string): string => `youtube:${videoId}`;
const checked = (id: string): string => {
  if (!/^viw-[0-9a-f]{32}$/.test(id)) throw new NotInLibrary();
  return id;
};
const recordOf = (id: string): string => `${FOLDER}/viewings/${checked(id)}.json`;
const folderOf = (id: string): string => path.join(/*turbopackIgnore: true*/ process.cwd(), "data", FOLDER, "viewings", checked(id));

export const viewing = (id: string): Promise<Viewing | null> => readDataSafe<Viewing | null>(recordOf(id), null);
export async function begun(id: string, first: Pick<Viewing, "name" | "videoId" | "durationUs">): Promise<Viewing> {
  return (await viewing(id)) ?? edited(id, () => undefined, first);
}
export function edited(id: string, edit: (v: Viewing) => void, first?: Pick<Viewing, "name" | "videoId" | "durationUs">): Promise<Viewing> {
  const blank = (): Viewing => {
    if (!first) throw new NotInLibrary();
    return { id, ...first, about: "", heard: "silent", said: null, examples: [], lessons: [], complete: false, createdAt: new Date().toISOString() };
  };
  return mutateData<Viewing, Viewing>(recordOf(id), blank, (v) => (edit(v), structuredClone(v)));
}

export const momentName = (atUs: number): string => `at-${Math.round(atUs / 1000)}`;
const pictureFile = (id: string, name: string): string => {
  if (!/^(?:\d{1,4}|at-\d{1,9})$/.test(name)) throw new NotInLibrary();
  return path.join(/*turbopackIgnore: true*/ folderOf(id), `${name}.jpg`);
};
export async function keepInViewing(id: string, name: string, picture: Buffer): Promise<void> {
  const file = pictureFile(id, name);
  await mkdir(folderOf(id), { recursive: true });
  await writeFile(`${file}.tmp`, picture);
  await rename(`${file}.tmp`, file);
}
export const inViewing = (id: string, name: string): Promise<Buffer> => readFile(pictureFile(id, name));

/** Takes an example out of the record for good, with its picture, and the moment when no other one is from it. */
export async function dropExample(id: string, n: number): Promise<void> {
  const record = await viewing(id);
  const its = record?.examples.find((e) => e.n === n);
  if (!its) return;
  const { examples } = await edited(id, (v) => v.examples.forEach((e) => e.n === n && (e.dropped = true)));
  await rm(pictureFile(id, String(n)), { force: true });
  if (!examples.some((e) => !e.dropped && momentName(e.atUs) === momentName(its.atUs))) await rm(pictureFile(id, momentName(its.atUs)), { force: true });
}
export async function dropLesson(id: string, n: number): Promise<void> {
  if (await viewing(id)) await edited(id, (v) => v.lessons.forEach((l) => l.n === n && (l.dropped = true)));
}

/** Removes a record nothing rests on any more: no reference, no lesson and no collection. */
export async function forgetUnused(id: string): Promise<void> {
  if ((await all("sources")).some((s) => s.viewing === id || s.taught?.some((t) => t.viewing === id)) || (await all("lessons")).some((l) => l.from.viewing === id)) return;
  if ((await all("references")).some((r) => r.shown?.some((s) => s.viewing === id))) return;
  await removeData(recordOf(id));
  await rm(folderOf(id), { recursive: true, force: true });
}
