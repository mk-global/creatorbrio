/**
 * The Motion Graphics Library's storage (#528): one file for each graphic
 * under `data/motion-graphics/`, written through `src/lib/data.ts`, so saving
 * one never rewrites another and a damaged file costs one graphic.
 *
 * A graphic keeps its earlier states (`versions`), the last `KEPT_VERSIONS`,
 * with what was asked for each. A video holds its own copy of a graphic, so
 * nothing here ever changes a video.
 */
import { randomUUID } from "node:crypto";
import { DataFileCorruptError, listData, mutateData, readDataSafe, removeData } from "@/lib/data";
import { forgetAll } from "@/lib/workspace/history";
import { undrawable } from "./capability";
import { readMotionGraphic } from "./design";
import type { GraphicDetails, GraphicSummary, LibraryGraphic, MotionCategory, MotionContent, MotionEditorial, MotionVersion } from "./library-types";
import { STARTERS, STARTERS_VERSION } from "./starters";
import type { MotionDesign } from "./types";

const FOLDER = "motion-graphics";
const SEEDED = "motion-library.json";
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
export const KEPT_VERSIONS = 12;

export class GraphicNotFound extends Error {
  constructor() {
    super("this graphic is not in the library");
  }
}
/** The graphic changed since the person last read it. */
export class GraphicConflict extends Error {
  constructor(readonly revision: number) {
    super("this graphic was changed in the meantime");
  }
}

const fileOf = (id: string): string => {
  if (!ID.test(id)) throw new GraphicNotFound();
  return `${FOLDER}/${id}.json`;
};
const now = () => new Date().toISOString();

/** Which starters were put in the library, and up to which version of their designs. */
interface Seeded {
  starters: string[];
  refreshed?: number;
}

let seeding: Promise<void> | null = null;
/** Puts each starter in the library once; one the person deleted does not come back. */
function seed(): Promise<void> {
  seeding ??= mutateData<Seeded, void>(SEEDED, () => ({ starters: [], refreshed: STARTERS_VERSION }), async (data) => {
    if ((data.refreshed ?? 1) < STARTERS_VERSION) {
      for (const { id, design } of STARTERS) if (data.starters.includes(id)) await refresh(id, design);
      data.refreshed = STARTERS_VERSION;
    }
    for (const { id, design, ...details } of STARTERS) {
      if (data.starters.includes(id)) continue;
      const at = now();
      await mutateData<LibraryGraphic | Record<string, never>, void>(fileOf(id), () => ({}), (file) => {
        if ("id" in file) return;
        Object.assign(file, {
          format: 1, id, ...details, collection: null, favourite: false, brandId: null, parentId: null, origin: "starter", revision: 1,
          content: { design, values: {}, style: {}, speed: 1 }, versions: [], createdAt: at, updatedAt: at,
        });
      });
      data.starters.push(id);
    }
  }).catch((error) => {
    seeding = null;
    throw error;
  });
  return seeding;
}

/** Gives a starter nobody has changed its design as it is now. One that was changed, deleted or damaged stays as it is. */
async function refresh(id: string, design: MotionDesign): Promise<void> {
  try {
    await mutateData<LibraryGraphic, void>(
      fileOf(id),
      () => {
        throw new GraphicNotFound();
      },
      (graphic) => {
        if (graphic.origin === "starter" && graphic.revision === 1 && !graphic.polished) graphic.content.design = design;
      }
    );
  } catch (error) {
    if (!(error instanceof GraphicNotFound || error instanceof DataFileCorruptError)) throw error;
  }
}

/** Every graphic that can be read, and how many cannot. */
async function readAll(): Promise<{ graphics: LibraryGraphic[]; unreadable: number }> {
  // The starters are an addition: a damaged record of them never closes the library.
  await seed().catch(() => console.error("[video motion] starters_unreadable"));
  let unreadable = 0;
  const graphics = await Promise.all(
    (await listData(FOLDER)).map(async (file) => {
      try {
        const graphic = await readDataSafe<LibraryGraphic | null>(file, null);
        if (graphic && !(graphic.content?.design && [graphic.id, graphic.name, graphic.updatedAt].every((v) => typeof v === "string"))) throw new Error("it holds no graphic");
        return graphic;
      } catch {
        // One damaged file hides one graphic; the person is told there is one.
        console.error("[video motion] graphic_unreadable", { file });
        unreadable++;
        return null;
      }
    })
  );
  return { graphics: graphics.filter((g) => g !== null), unreadable };
}

export async function listGraphics(): Promise<{ graphics: GraphicSummary[]; unreadable: number }> {
  const { graphics, unreadable } = await readAll();
  return { graphics: graphics.map(summaryOf).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name)), unreadable };
}

/** The whole library, for automatic production to choose from (#531). */
export const libraryGraphics = async (): Promise<LibraryGraphic[]> => (await readAll()).graphics;

export function summaryOf(g: LibraryGraphic): GraphicSummary {
  const { id, name, description, category, tags, collection, favourite, brandId, parentId, origin, revision, updatedAt, content } = g;
  return { id, name, description, category, tags, collection, favourite, brandId, parentId, origin, revision, updatedAt, durationSeconds: content.design.duration / content.speed };
}

export async function getGraphic(id: string): Promise<LibraryGraphic> {
  await seed().catch(() => undefined);
  const graphic = await readDataSafe<LibraryGraphic | null>(fileOf(id), null);
  if (!graphic?.content?.design || !graphic.versions) throw new GraphicNotFound();
  return graphic;
}

export interface NewGraphic {
  name: string;
  description: string;
  category: MotionCategory;
  tags: string[];
  editorial: MotionEditorial;
  brandId: string | null;
  parentId: string | null;
  origin: "created" | "variation";
  learnedFrom?: LibraryGraphic["learnedFrom"];
  collection?: string | null;
  content: MotionContent;
}

/** Refuses content no video could draw; what is stored is always what the capability accepts. */
function checked(content: MotionContent): MotionContent {
  const read = readMotionGraphic(content);
  if (!read.ok) throw new InvalidGraphic(read.issues);
  const refused = undrawable(read.value);
  if (refused.length > 0) throw new InvalidGraphic(refused);
  const { design, values, style, speed } = read.value;
  return { design, values, style, speed };
}
export class InvalidGraphic extends Error {
  constructor(readonly issues: { path: string; message: string }[]) {
    super("this graphic cannot be drawn as it is");
  }
}

export async function createGraphic(graphic: NewGraphic): Promise<LibraryGraphic> {
  const id = `graphic-${randomUUID()}`;
  const at = now();
  const made: LibraryGraphic = { format: 1, id, collection: null, favourite: false, ...graphic, content: checked(graphic.content), revision: 1, versions: [], createdAt: at, updatedAt: at };
  await mutateData<LibraryGraphic, void>(fileOf(id), () => made, () => undefined);
  return made;
}

/** Changes a stored graphic under its lock. */
async function change(id: string, edit: (graphic: LibraryGraphic) => void): Promise<LibraryGraphic> {
  await seed().catch(() => undefined);
  return mutateData<LibraryGraphic, LibraryGraphic>(
    fileOf(id),
    () => {
      throw new GraphicNotFound();
    },
    (graphic) => {
      edit(graphic);
      graphic.updatedAt = now();
      return structuredClone(graphic);
    }
  );
}

export const updateDetails = (id: string, details: GraphicDetails): Promise<LibraryGraphic> => change(id, (graphic) => void Object.assign(graphic, details));

/** What a version says of itself: how it came to be. */
export interface VersionNote {
  note: string;
  by: MotionVersion["by"];
}

/**
 * Saves new content as the next version, keeping the one before. With
 * `expected`, only if nobody saved in between: a revision, or whether the
 * graphic is still as it is to be. Content worked out from the graphic as it
 * is then takes in whatever was.
 */
export function saveContent(id: string, content: MotionContent | ((now: MotionContent) => MotionContent), made: VersionNote, expected?: number | ((now: LibraryGraphic) => boolean), details: Partial<Pick<LibraryGraphic, "name" | "description" | "category" | "tags" | "editorial">> = {}): Promise<LibraryGraphic> {
  return change(id, (graphic) => {
    if (expected !== undefined && !(typeof expected === "number" ? graphic.revision === expected : expected(graphic))) throw new GraphicConflict(graphic.revision);
    const next = checked(typeof content === "function" ? content(graphic.content) : content);
    graphic.versions = [...graphic.versions, { revision: graphic.revision, ...(graphic.latest ?? { note: graphic.origin === "starter" ? "As it came" : "First version", by: graphic.origin === "starter" ? "starter" : "assistant" }), at: graphic.updatedAt, content: graphic.content } satisfies MotionVersion].slice(-KEPT_VERSIONS);
    graphic.latest = made;
    graphic.content = next;
    graphic.revision += 1;
    Object.assign(graphic, details);
  });
}

/** Puts a better state of the same version in its place, unless the person has saved since: then theirs stands. */
export async function polishContent(id: string, revision: number, content: MotionContent): Promise<LibraryGraphic | null> {
  const next = checked(content);
  try {
    return await change(id, (graphic) => {
      if (graphic.revision !== revision) throw new GraphicConflict(graphic.revision);
      graphic.content = next;
      graphic.polished = (graphic.polished ?? 0) + 1;
    });
  } catch (error) {
    if (error instanceof GraphicConflict || error instanceof GraphicNotFound) return null;
    throw error;
  }
}

/** Makes an earlier version the current one again; the one it replaces is kept. */
export async function restoreVersion(id: string, revision: number): Promise<LibraryGraphic> {
  const version = (await getGraphic(id)).versions.find((v) => v.revision === revision);
  if (!version) throw new GraphicNotFound();
  return saveContent(id, version.content, { note: `Back to version ${revision}`, by: "person" });
}

export async function deleteGraphic(id: string): Promise<void> {
  await seed().catch(() => undefined);
  if (!(await removeData(fileOf(id)))) throw new GraphicNotFound();
  await forgetAll([`graphic:${id}`]);
}
