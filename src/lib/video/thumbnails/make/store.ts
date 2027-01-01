/**
 * What making thumbnails keeps (#614), under `data/thumbnail-projects/`:
 * `<project>.json` for each project and `kept/templates.json`, written through
 * `src/lib/data.ts`, and `pictures/`, where every picture is stored once by
 * its content, so a copy of a project or a template costs nothing.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import { listData, mutateData, readDataSafe, removeData } from "@/lib/data";
import { forgetAll } from "@/lib/workspace/history";
import { NotInLibrary } from "../store";
import { picturesIn } from "./design";
import type { Stored } from "./paint";
import { currentOf, type DesignTemplate, type Project, type ProjectCard } from "./project";

const FOLDER = "thumbnail-projects";
const TEMPLATES = `${FOLDER}/kept/templates.json`;
const PREPARED = `${FOLDER}/kept/prepared.json`;
/** The most videos remembered as prepared; the oldest are forgotten first. */
const PREPARED_KEPT = 5_000;
/** Where the person's own files lie: only here, never sent to the page or a model. */
export interface StoredProject extends Project {
  videoPath: string | null;
  /** The sheets of its video's moments, as kept pictures: shown again whenever another moment may be wanted. */
  sheets?: string[];
}

const PROJECT = /^thm-[0-9a-f-]{36}$/;
const fileOf = (id: string): string => {
  if (!PROJECT.test(id)) throw new NotInLibrary();
  return `${FOLDER}/${id}.json`;
};
export const newId = (kind: "thm" | "con" | "ver" | "turn" | "dst"): string => `${kind}-${randomUUID()}`;

export async function readProject(id: string): Promise<StoredProject> {
  const project = await readDataSafe<StoredProject | null>(fileOf(id), null);
  if (!project) throw new NotInLibrary();
  return project;
}

export async function createProject(project: StoredProject): Promise<void> {
  await mutateData<StoredProject, void>(fileOf(project.id), () => project, () => undefined);
}

/** Changes a project under its lock; throws `NotInLibrary` when it is not there any more. */
export function changeProject<R>(id: string, edit: (project: StoredProject) => R): Promise<R> {
  return mutateData<StoredProject | { gone: true }, R>(
    fileOf(id),
    () => ({ gone: true }),
    (project) => {
      if (!("id" in project)) throw new NotInLibrary();
      const result = edit(project);
      project.updatedAt = new Date().toISOString();
      return result;
    }
  );
}

export async function listProjects(): Promise<ProjectCard[]> {
  const cards: ProjectCard[] = [];
  for (const file of await listData(FOLDER)) {
    const p = await readDataSafe<StoredProject | null>(file, null).catch(() => null);
    if (!p?.id) continue;
    const shown = p.concepts.find((c) => c.current) ?? null;
    cards.push({ id: p.id, name: p.name, brandId: p.brandId, productionId: p.brief.productionId, design: shown ? (currentOf(shown)?.design ?? null) : null, title: shown?.title ?? p.brief.title, concepts: p.concepts.length, work: p.work, updatedAt: p.updatedAt });
  }
  return cards.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function removeProject(id: string): Promise<void> {
  const project = await readDataSafe<StoredProject | null>(fileOf(id), null).catch(() => null);
  if (!(await removeData(fileOf(id)))) throw new NotInLibrary();
  await forgetAll((project?.concepts ?? []).map((c) => `thumbnail:${id}/${c.id}`));
  await sweep();
}

/** True the first time a video is to be prepared by itself, and noted then, apart from its project, which the person may remove. */
export const firstPreparation = (productionId: string): Promise<boolean> =>
  mutateData<{ productions: string[] }, boolean>(PREPARED, () => ({ productions: [] }), (data) => {
    if (data.productions.includes(productionId)) return false;
    data.productions = [...data.productions, productionId].slice(-PREPARED_KEPT);
    return true;
  });

/** Takes the note back, for one whose preparing could not begin. */
export const forgetPreparation = (productionId: string): Promise<void> =>
  mutateData<{ productions: string[] }, void>(PREPARED, () => ({ productions: [] }), (data) => void (data.productions = data.productions.filter((p) => p !== productionId)));

export const listTemplates = async (): Promise<DesignTemplate[]> => (await readDataSafe<{ items: DesignTemplate[] }>(TEMPLATES, { items: [] })).items;
export const changeTemplates = <R>(edit: (items: DesignTemplate[]) => R): Promise<R> => mutateData<{ items: DesignTemplate[] }, R>(TEMPLATES, () => ({ items: [] }), ({ items }) => edit(items));

/* ----------------------------- pictures ----------------------------- */

const folder = (): string => path.join(/*turbopackIgnore: true*/ process.cwd(), "data", FOLDER, "pictures");
const PICTURE = /^a[0-9a-f]{20}$/;
const SMALL = 640;
const at = (name: string): string => path.join(/*turbopackIgnore: true*/ folder(), name);

/** Keeps a picture by its content and answers its id. */
export async function keepBytes({ bytes, type }: Stored): Promise<string> {
  const id = `a${createHash("sha256").update(bytes).digest("hex").slice(0, 20)}`;
  const file = at(`${id}.${type === "image/png" ? "png" : "jpg"}`);
  // One that is there and wanted again counts as just added, so that no sweep takes it before its project holds it.
  const now = new Date();
  const touch = (name: string) => utimes(name, now, now).then(() => true, () => false);
  if (await touch(file)) return (await touch(at(`${id}.small.webp`)), id);
  await mkdir(folder(), { recursive: true });
  // A small one beside it, for cards and lists.
  const small = await sharp(bytes).resize(SMALL, SMALL, { fit: "inside", withoutEnlargement: true }).webp({ quality: 82, alphaQuality: 90 }).toBuffer();
  await writeFile(at(`${id}.small.webp`), small);
  const made = `${file}.${randomUUID()}.tmp`;
  await writeFile(made, bytes);
  await rename(made, file);
  return id;
}

export async function readBytes(id: string): Promise<Stored> {
  if (!PICTURE.test(id)) throw new NotInLibrary();
  const jpeg = await readFile(at(`${id}.jpg`)).catch(() => null);
  if (jpeg) return { bytes: jpeg, type: "image/jpeg" };
  const png = await readFile(at(`${id}.png`)).catch(() => null);
  if (!png) throw new NotInLibrary();
  return { bytes: png, type: "image/png" };
}
export async function readSmall(id: string): Promise<Buffer> {
  if (!PICTURE.test(id)) throw new NotInLibrary();
  return readFile(at(`${id}.small.webp`)).catch(() => {
    throw new NotInLibrary();
  });
}

/** A picture just added may not be in its project yet, so one younger than this stays. */
const FRESH_MS = 3_600_000;
let later: ReturnType<typeof setTimeout> | undefined;

/** Removes what nothing holds, and once more when what is still too young no longer is. One timer at most, set anew by each removal. */
export async function sweep(again = true): Promise<void> {
  // What was asked for is done whether or not the sweep can be.
  await dropUnused().catch((error: unknown) => console.warn("[thumbnails] sweep_failed", { name: (error as Error)?.name }));
  if (!again) return;
  clearTimeout(later);
  later = setTimeout(() => void sweep(false), FRESH_MS + 60_000);
  later.unref?.();
}

/** Once in a server's life: what one before it left to a timer it did not live to see. */
export async function sweepOnce(): Promise<void> {
  const server = globalThis as { __creatorbrioThumbnailsSwept?: true };
  if (server.__creatorbrioThumbnailsSwept) return;
  server.__creatorbrioThumbnailsSwept = true;
  await sweep();
}

/** Removes the pictures that no project and no template holds any more. */
async function dropUnused(): Promise<void> {
  const used = new Set<string>();
  for (const file of await listData(FOLDER)) {
    // One that cannot be read may hold any of them: then nothing is removed.
    const project = await readDataSafe<StoredProject | null>(file, null).catch(() => undefined);
    if (project === undefined) return;
    project?.assets.forEach((a) => used.add(a.id));
    project?.sheets?.forEach((id) => used.add(id));
    // An earlier version may show a picture that is no longer among them.
    project?.concepts.forEach((c) => c.versions.forEach((v) => picturesIn(v.design).forEach((id) => used.add(id))));
  }
  for (const t of await listTemplates()) t.assets.forEach((a) => used.add(a.id));
  const now = Date.now();
  for (const name of await readdir(folder()).catch(() => [])) {
    const [id] = name.split(".");
    if (used.has(id)) continue;
    const { mtimeMs } = await stat(at(name)).catch(() => ({ mtimeMs: now }));
    if (now - mtimeMs > FRESH_MS) await rm(at(name), { force: true });
  }
}
