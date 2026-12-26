/**
 * What is kept of researching a subject (#530): one file for each under
 * `data/motion-research/`, written through `src/lib/data.ts` as every step
 * ends, so what is done is never done again. What was read in a video is kept
 * with the video (`reference-store.ts`), and the graphics are the library's.
 */
import { randomUUID } from "node:crypto";
import { listData, mutateData, readDataSafe, removeData } from "@/lib/data";
import type { ResearchView } from "./research-types";
import type { Seen } from "./technique";

const FOLDER = "motion-research";
const ID = /^research-[0-9a-f-]{36}$/;

export interface StoredResearch extends ResearchView {
  format: 1;
  /** What was seen in each video, by its reference. */
  looks: Record<string, Seen[]>;
}

export class ResearchNotFound extends Error {
  constructor() {
    super("this research is not kept any more");
  }
}

const fileOf = (id: string): string => {
  if (!ID.test(id)) throw new ResearchNotFound();
  return `${FOLDER}/${id}.json`;
};

export function researchView({ id, subject, brandId, count, videos, picks, createdAt, updatedAt }: StoredResearch): ResearchView {
  return { id, subject, brandId, count, videos, picks, createdAt, updatedAt };
}

export async function listResearch(): Promise<ResearchView[]> {
  const read = await Promise.all((await listData(FOLDER)).map((file) => readDataSafe<StoredResearch | null>(file, null).catch(() => (console.error("[video motion] research_unreadable", { file }), null))));
  return read.filter((r) => r !== null).map(researchView).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getResearch(id: string): Promise<StoredResearch> {
  const research = await readDataSafe<StoredResearch | null>(fileOf(id), null);
  if (!research?.looks) throw new ResearchNotFound();
  return research;
}

export const newResearchId = (): string => `research-${randomUUID()}`;

export async function createResearch(id: string, { subject, brandId, count }: Pick<ResearchView, "subject" | "brandId" | "count">): Promise<void> {
  const at = new Date().toISOString();
  const made: StoredResearch = { format: 1, id, subject, brandId, count, videos: null, picks: null, looks: {}, createdAt: at, updatedAt: at };
  await mutateData<StoredResearch, void>(fileOf(id), () => made, () => undefined);
}

/** Changes a research under its lock; what it is then is returned. */
export function changeResearch(id: string, edit: (research: StoredResearch) => void): Promise<StoredResearch> {
  return mutateData<StoredResearch, StoredResearch>(
    fileOf(id),
    () => {
      throw new ResearchNotFound();
    },
    (research) => {
      edit(research);
      research.updatedAt = new Date().toISOString();
      return structuredClone(research);
    }
  );
}

export async function deleteResearch(id: string): Promise<void> {
  if (!(await removeData(fileOf(id)))) throw new ResearchNotFound();
}
