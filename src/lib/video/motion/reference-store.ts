/**
 * What is kept of reference videos (#529): one file for each under
 * `data/motion-references/`, written through `src/lib/data.ts`. It holds where
 * the video lies, what was asked of it and the techniques read from it; never
 * a picture of it.
 */
import { randomUUID } from "node:crypto";
import { listData, mutateData, readDataSafe, removeData } from "@/lib/data";
import { displaySize } from "@/lib/video/render/placement";
import type { Note } from "./catalogue";
import type { ReferenceFile } from "./reference";
import type { Seen } from "./technique";
import type { WebVideo } from "./youtube";
import type { FilmRhythm, LeftOut, ReferenceAnimation, ReferenceSearch, ReferenceView } from "./reference-types";

const FOLDER = "motion-references";
const ID = /^reference-[0-9a-f-]{36}$/;
/** Animations kept of one video, unless graphics were made from more: only those without a graphic are let go, oldest first. */
export const KEPT = 40;

/** `ask` is what the person asked to look at, for when it is studied again. */
export type StoredAnimation = ReferenceAnimation & { leftOut: LeftOut; ask?: string; /** A search for all graphics found it before videos were understood whole (#606). */ ofAll?: true; /** Left by such a search. */ again?: true; /** The person asked for it though the library has it. */ anyway?: true };
/** What was seen in a whole video (#608), kept so that it is never looked through twice. */
export interface StoredFilm {
  /** Null for a video on the web, which is not measured here. */
  rhythm: FilmRhythm | null;
  /** Seconds between the pictures that were looked at. */
  every: number;
  /** In seconds of the video. `notes` is null while a part was not looked at, `missed` when it could not be. */
  parts: { from: number; until: number; notes: Note[] | null; missed?: true }[];
  /** Its notes were sorted into techniques, which are among the animations. */
  sorted?: true;
  /** When what is still to be made was last compared with the library, and for which brand. */
  compared?: { at: string; brandId: string | null };
}
export interface StoredReference {
  format: 1;
  id: string;
  /** The video on this computer. */
  file?: ReferenceFile;
  /** Or the public one on the web (#530). One of the two is there. */
  web?: WebVideo;
  search: ReferenceSearch | null;
  film?: StoredFilm;
  /** Left by a search from before `film` was kept. */
  seen?: Seen[][];
  givenBackUs?: number;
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
export function referenceView({ id, file, web, search, film, animations, createdAt, updatedAt }: StoredReference): ReferenceView {
  return {
    id,
    ...(file ? { name: file.name, web: null, durationUs: file.durationUs, ...displaySize(file.video) } : { name: web!.title, web: { videoId: web!.videoId, channel: web!.channel }, durationUs: web!.durationUs, width: web!.width, height: web!.height }),
    search,
    film: film?.sorted ? { rhythm: film.rhythm } : null,
    animations: animations.map(({ leftOut, ask, ofAll, again, anyway, ...animation }) => {
      void [leftOut, ask, ofAll, again, anyway];
      return animation;
    }),
    createdAt, updatedAt,
  };
}

export async function listReferences(): Promise<ReferenceView[]> {
  const read = await Promise.all((await listData(FOLDER)).map((file) => readDataSafe<StoredReference | null>(file, null).catch(() => (console.error("[video motion] reference_unreadable", { file }), null))));
  return read.filter((r) => r?.file || r?.web).map((r) => r!).map(referenceView).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getReference(id: string): Promise<StoredReference> {
  const reference = await readDataSafe<StoredReference | null>(fileOf(id), null);
  if (!(reference?.file || reference?.web) || !Array.isArray(reference.animations)) throw new ReferenceNotFound();
  return reference;
}

export async function createReference(source: { file: ReferenceFile } | { web: WebVideo }): Promise<StoredReference> {
  const id = `reference-${randomUUID()}`;
  const at = new Date().toISOString();
  const made: StoredReference = { format: 1, id, ...source, search: null, animations: [], createdAt: at, updatedAt: at };
  await mutateData<StoredReference, void>(fileOf(id), () => made, () => undefined);
  return made;
}

/** The reference a public video is already kept as; the one there is, whoever names it again. */
export async function webReference(videoId: string): Promise<string | null> {
  return (await listReferences()).find((r) => r.web?.videoId === videoId)?.id ?? null;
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

export const newAnimation = (stretch: { startUs: number; endUs: number; alsoUs?: number[] }, why: string | null, ask = ""): StoredAnimation => ({
  id: `animation-${randomUUID()}`, startUs: stretch.startUs, endUs: stretch.endUs, why, technique: null, leftOut: { words: [], marks: [] }, revision: 0, problem: null, graphicId: null, ...(ask ? { ask } : {}), ...(stretch.alsoUs?.length ? { alsoUs: stretch.alsoUs } : {}),
});

/**
 * Adds animations, and lets go of the oldest that nothing was made from when
 * there are too many. A graphic never loses what it was learned from. What a
 * look through the whole video found stays altogether and is not counted, so it
 * neither goes nor pushes out what the person studied.
 */
export function addAnimations(reference: StoredReference, added: StoredAnimation[]): void {
  reference.animations.push(...added);
  const coming = new Set(reference.search?.found);
  const whole = (a: StoredAnimation) => Boolean(a.ofAll || a.found);
  for (let over = reference.animations.filter((a) => !whole(a)).length - KEPT; over > 0; over--) {
    const at = reference.animations.findIndex((a) => a.graphicId === null && !added.includes(a) && !whole(a) && (a.problem !== null || !coming.has(a.id)));
    if (at === -1) return;
    reference.animations.splice(at, 1);
  }
}

export async function deleteReference(id: string): Promise<void> {
  if (!(await removeData(fileOf(id)))) throw new ReferenceNotFound();
}
