/**
 * What is kept of reference videos (#529): one file for each under
 * `data/motion-references/`, written through `src/lib/data.ts`. It holds where
 * the video lies, what was asked of it and the techniques read from it; never
 * a picture of it.
 */
import { randomUUID } from "node:crypto";
import { listData, mutateData, readDataSafe, removeData } from "@/lib/data";
import { displaySize } from "@/lib/video/render/placement";
import type { ReferenceFile } from "./reference";
import type { Seen } from "./technique";
import type { LeftOut, ReferenceAnimation, ReferenceSearch, ReferenceView } from "./reference-types";

const FOLDER = "motion-references";
const ID = /^reference-[0-9a-f-]{36}$/;
/** Animations kept of one video, unless graphics were made from more: only those without a graphic are let go, oldest first. */
export const KEPT = 40;

/** `ask` is what the person asked to look at, for when it is studied again. */
export type StoredAnimation = ReferenceAnimation & { leftOut: LeftOut; ask?: string };
export interface StoredReference {
  format: 1;
  id: string;
  file: ReferenceFile;
  search: ReferenceSearch | null;
  /** What each part of the video that was already looked at holds, until all of it was: a search that stops pays for none of them twice. */
  seen?: Seen[][];
  animations: StoredAnimation[];
  createdAt: string;
  updatedAt: string;
}

export class ReferenceNotFound extends Error {
  constructor() {
    super("this video is not among the ones studied");
  }
}
/** The description changed since the person last read it. */
export class ReferenceConflict extends Error {
  constructor() {
    super("this description was changed in the meantime");
  }
}

const fileOf = (id: string): string => {
  if (!ID.test(id)) throw new ReferenceNotFound();
  return `${FOLDER}/${id}.json`;
};

/** A reference for the page: without its place on this computer, and without what was left out. */
export function referenceView({ id, file, search, animations, createdAt, updatedAt }: StoredReference): ReferenceView {
  return {
    id, name: file.name, durationUs: file.durationUs, ...displaySize(file.video), search,
    animations: animations.map(({ leftOut, ask, ...animation }) => {
      void [leftOut, ask];
      return animation;
    }),
    createdAt, updatedAt,
  };
}

export async function listReferences(): Promise<ReferenceView[]> {
  const read = await Promise.all((await listData(FOLDER)).map((file) => readDataSafe<StoredReference | null>(file, null).catch(() => (console.error("[video motion] reference_unreadable", { file }), null))));
  return read.filter((r) => r !== null).map(referenceView).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getReference(id: string): Promise<StoredReference> {
  const reference = await readDataSafe<StoredReference | null>(fileOf(id), null);
  if (!reference?.file || !Array.isArray(reference.animations)) throw new ReferenceNotFound();
  return reference;
}

export async function createReference(file: ReferenceFile): Promise<StoredReference> {
  const id = `reference-${randomUUID()}`;
  const at = new Date().toISOString();
  const made: StoredReference = { format: 1, id, file, search: null, animations: [], createdAt: at, updatedAt: at };
  await mutateData<StoredReference, void>(fileOf(id), () => made, () => undefined);
  return made;
}

/** Changes a stored reference under its lock. */
export function changeReference<R>(id: string, edit: (reference: StoredReference) => R): Promise<R> {
  return mutateData<StoredReference, R>(
    fileOf(id),
    () => {
      throw new ReferenceNotFound();
    },
    (reference) => {
      const result = edit(reference);
      reference.updatedAt = new Date().toISOString();
      return result;
    }
  );
}

export function animationOf(reference: StoredReference, animationId: string): StoredAnimation {
  const animation = reference.animations.find((a) => a.id === animationId);
  if (!animation) throw new ReferenceNotFound();
  return animation;
}
export const changeAnimation = (id: string, animationId: string, edit: (animation: StoredAnimation) => void): Promise<StoredAnimation> =>
  changeReference(id, (reference) => {
    const animation = animationOf(reference, animationId);
    edit(animation);
    return structuredClone(animation);
  });

export const newAnimation = (stretch: { startUs: number; endUs: number }, why: string | null, ask = ""): StoredAnimation => ({
  id: `animation-${randomUUID()}`, startUs: stretch.startUs, endUs: stretch.endUs, why, technique: null, leftOut: { words: [], marks: [] }, revision: 0, problem: null, graphicId: null, ...(ask ? { ask } : {}),
});

/** Adds animations, and lets go of the oldest that nothing was made from when there are too many; a graphic never loses what it was learned from. */
export function addAnimations(reference: StoredReference, added: StoredAnimation[]): void {
  reference.animations.push(...added);
  for (let over = reference.animations.length - KEPT; over > 0; over--) {
    const at = reference.animations.findIndex((a) => a.graphicId === null && !added.includes(a));
    if (at === -1) return;
    reference.animations.splice(at, 1);
  }
}

export async function deleteReference(id: string): Promise<void> {
  if (!(await removeData(fileOf(id)))) throw new ReferenceNotFound();
}
