/**
 * The techniques the library describes and has no template of (#608): one file
 * for each under `data/creative-techniques/`, written through `src/lib/data.ts`.
 * They hold no picture and none of the words of the video they were read in,
 * and stay when that video is forgotten.
 */
import { randomUUID } from "node:crypto";
import { listData, mutateData, readDataSafe, removeData } from "@/lib/data";
import { forgetAll } from "@/lib/workspace/history";
import type { LibraryTechnique } from "./library-types";
import type { LearnedFrom } from "./reference-types";

const FOLDER = "creative-techniques";
const ID = /^technique-[0-9a-f-]{36}$/;
/** Places a technique remembers it was seen in. */
const SEEN_IN = 24;

export class TechniqueNotFound extends Error {
  constructor() {
    super("this technique is not in the library");
  }
}
const fileOf = (id: string): string => {
  if (!ID.test(id)) throw new TechniqueNotFound();
  return `${FOLDER}/${id}.json`;
};

/** Every technique that can be read, the newest first; a damaged file hides one. */
export async function listTechniques(): Promise<LibraryTechnique[]> {
  const read = await Promise.all((await listData(FOLDER)).map((file) => readDataSafe<LibraryTechnique | null>(file, null).catch(() => (console.error("[video motion] technique_unreadable", { file }), null))));
  return read.filter((t): t is LibraryTechnique => Boolean(t?.id && t.name && Array.isArray(t.steps) && Array.isArray(t.seenIn) && t.use)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name));
}

export async function createTechnique(technique: Omit<LibraryTechnique, "format" | "id" | "favourite" | "createdAt" | "updatedAt">): Promise<LibraryTechnique> {
  const at = new Date().toISOString();
  const made: LibraryTechnique = { format: 1, id: `technique-${randomUUID()}`, ...technique, favourite: false, createdAt: at, updatedAt: at };
  await mutateData<LibraryTechnique, void>(fileOf(made.id), () => made, () => undefined);
  return made;
}

/** Changes a stored technique under its lock. */
export function changeTechnique(id: string, edit: (technique: LibraryTechnique) => void): Promise<LibraryTechnique> {
  return mutateData<LibraryTechnique, LibraryTechnique>(
    fileOf(id),
    () => {
      throw new TechniqueNotFound();
    },
    (technique) => {
      edit(technique);
      technique.updatedAt = new Date().toISOString();
      return structuredClone(technique);
    }
  );
}

/** Notes one more place it was seen in. */
export const alsoSeenIn = (id: string, from: LearnedFrom): Promise<unknown> =>
  changeTechnique(id, (t) => {
    if (!t.seenIn.some((s) => s.referenceId === from.referenceId && s.animationId === from.animationId) && t.seenIn.length < SEEN_IN) t.seenIn.push(from);
  }).catch((error: unknown) => {
    if (!(error instanceof TechniqueNotFound)) throw error;
  });

export async function deleteTechnique(id: string): Promise<void> {
  if (!(await removeData(fileOf(id)))) throw new TechniqueNotFound();
  await forgetAll([`technique:${id}`]);
}
