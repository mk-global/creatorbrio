/**
 * Where a video's understanding is kept (#534), beside its other analyses:
 *
 *   <files folder>/analysis/creatorbrio.understanding@<version>/understanding.json
 *   <files folder>/analysis/creatorbrio.understanding@<version>/pictures/<moment id>-<n>.jpg, p<n>.jpg for the face of the story's nth person
 *   <files folder>/analysis/creatorbrio.understanding@<version>/part-<first shot>.json and .txt   each part, and its answer as it was given
 *   <files folder>/analysis/creatorbrio.understanding@<version>/part-<first shot>.refused-<n>.txt, whole.refused-<n>.txt   answers that could not be used, never read again by the server
 *   <files folder>/analysis/.understanding-<version>/   the same folder while it is made
 *
 * The version is the method's version and a hash of the models, the effort and
 * the transcript and shots it was made from, so a change to any writes a new
 * folder beside the old one. What an understanding must fit to be read is the
 * video's cuts: its moments are runs of its own shots, which hold every stored
 * one. One made by an earlier method or from an earlier transcript stays the
 * video's, and is never made again by itself, so improving any part of the
 * library never costs the whole of it.
 * Only one made from a sound track that is not the film's is not read (#544).
 */
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { AnalyserIdentity, MediaAnalysis, Shot } from "@/types/source-library";
import type { MediaUnderstanding, Moment, MomentPicture, StoryPerson, VideoStory } from "@/types/understanding";
import type { MediaLocation, MediaRecord, MediaRegistry } from "../../media/registry";
import { analyserKey, analysisDir, hearsFilm } from "../analysers";
import { shotsFit } from "./cuts";
import { MAX_PICTURES } from "./watch";

export const UNDERSTANDING_ID = "creatorbrio.understanding";
export const UNDERSTANDING_FILE = "understanding.json";
export const PICTURES = "pictures";
/** The method's version: the prompts, the shots and pictures a part shows and how answers are read. A change to any is a new version. */
export const METHOD_VERSION = 2;
/** The model and effort that watch and tell, pinned so a version names what made it. */
export const UNDERSTANDING_MODEL = "claude-opus-5-6";
export const UNDERSTANDING_EFFORT = "medium";
const MAX_FILE_BYTES = 32 * 1024 * 1024;

type Inputs = { transcript: AnalyserIdentity; shots: AnalyserIdentity };

export interface UnderstandingOutput {
  method: number;
  model: string;
  effort: string;
  inputs: Inputs;
  writtenAt: string;
  /** What the calls whose answers are kept here cost; the ledger has every call, those that gave nothing included. */
  costUsd: number;
  /** The names of other videos' people it was told of. */
  told: string[];
  /** The viewing's own shots, which the moments are runs of (`cuts.ts`). */
  shots: Shot[];
  moments: Moment[];
  story: VideoStory;
}

export function understandingIdentity(inputs: Inputs, method = METHOD_VERSION, model = UNDERSTANDING_MODEL, effort = UNDERSTANDING_EFFORT): AnalyserIdentity {
  const made = JSON.stringify([model, effort, inputs.transcript.id, inputs.transcript.version, inputs.shots.id, inputs.shots.version]);
  return { id: UNDERSTANDING_ID, version: `${method}.${createHash("sha256").update(made).digest("hex").slice(0, 12)}` };
}

/** Where the finished parts of one version wait until the whole is made. */
export const partsDir = (registry: MediaRegistry, record: MediaLocation, by: AnalyserIdentity): string => path.join(/*turbopackIgnore: true*/ registry.filesDir(record), "analysis", `.understanding-${by.version}`);

/** Whether stored moments tile exactly these shots, each with an id, what is seen and its pictures inside it. */
export function momentsFit(moments: unknown, shots: readonly Shot[]): moments is Moment[] {
  if (!Array.isArray(moments) || moments.length === 0) return false;
  const at = new Map(shots.map((s, i) => [s.id, i]));
  let next = 0;
  for (const [i, m] of (moments as Moment[]).entries()) {
    const first = at.get(m?.firstShotId);
    const last = at.get(m?.lastShotId);
    if (first !== next || last === undefined || last < first || m.id !== `m${String(i + 1).padStart(4, "0")}`) return false;
    if (m.startUs !== shots[first].startUs || m.endUs !== shots[last].endUs) return false;
    if (typeof m.seen !== "string" || typeof m.reading !== "string" || !Array.isArray(m.people) || !Array.isArray(m.kinds) || !Array.isArray(m.printed) || !Array.isArray(m.said)) return false;
    if (!Array.isArray(m.pictures) || m.pictures.length < 1 || m.pictures.length > MAX_PICTURES || !m.pictures.every((p) => p.atUs >= m.startUs && p.atUs < m.endUs)) return false;
    next = last + 1;
  }
  return next === shots.length;
}

/** Whether an understanding is of a video with these stored shots: its own shots hold every cut of theirs, and its moments tile its own. */
export const understandingFits = (output: Pick<UnderstandingOutput, "shots" | "moments">, stored: readonly Shot[]): boolean => shotsFit(output.shots, stored) && momentsFit(output.moments, output.shots);

const isStory = (s: unknown): s is VideoStory => {
  const story = s as VideoStory | null;
  return !!story && typeof story.synopsis === "string" && [story.people, story.threads, story.links, story.relationships, story.themes, story.statements].every(Array.isArray);
};

/**
 * A finished understanding's file as it stands: null when there is none, and
 * "damaged" when it cannot be made sense of. Throws when it cannot be read, as
 * on a failing drive: it was paid for, so that is not the same as none.
 */
export async function storedUnderstanding(file: string): Promise<UnderstandingOutput | "damaged" | null> {
  let raw: string;
  try {
    if ((await stat(file)).size > MAX_FILE_BYTES) return "damaged";
    raw = await readFile(file, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const output = JSON.parse(raw) as UnderstandingOutput;
    const whole = typeof output.model === "string" && typeof output.effort === "string" && Number.isInteger(output.method) && output.inputs?.transcript && output.inputs.shots && Array.isArray(output.shots) && Array.isArray(output.moments) && isStory(output.story);
    return whole ? output : "damaged";
  } catch {
    return "damaged";
  }
}

/** The video's finished understandings by version, whatever is in their files. */
async function finished(registry: MediaRegistry, record: MediaLocation): Promise<{ version: string; file: string }[]> {
  const root = path.join(/*turbopackIgnore: true*/ registry.filesDir(record), "analysis");
  const prefix = encodeURIComponent(`${UNDERSTANDING_ID}@`);
  const names = await readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [] as string[];
    throw error;
  });
  return names.filter((name) => name.startsWith(prefix)).map((name) => ({ version: decodeURIComponent(name.slice(prefix.length)), file: path.join(/*turbopackIgnore: true*/ root, name, UNDERSTANDING_FILE) }));
}

/** Whether a finished understanding of the video is damaged; throws when one cannot be read. */
export async function damagedUnderstanding(registry: MediaRegistry, record: MediaLocation): Promise<boolean> {
  const files = await finished(registry, record);
  return (await Promise.all(files.map(({ file }) => storedUnderstanding(file)))).includes("damaged");
}

/** The video's understanding: of those that fit its shots, the newest method's, then the one made from its present transcript; null when there is none. */
export async function readUnderstanding(registry: MediaRegistry, record: MediaRecord, analysis: Pick<MediaAnalysis, "mediaId" | "analysers" | "shots">): Promise<MediaUnderstanding | null> {
  const heard = analyserKey(analysis.analysers.transcript);
  const found: { output: UnderstandingOutput; by: AnalyserIdentity }[] = [];
  for (const { version, file } of await finished(registry, record).catch(() => [])) {
    const by = { id: UNDERSTANDING_ID, version };
    const output = await storedUnderstanding(file).catch(() => null);
    // A file is read only from the folder its own contents name, so a copied or damaged one is passed over.
    if (!output || output === "damaged" || understandingIdentity(output.inputs, output.method, output.model, output.effort).version !== by.version) continue;
    if (hearsFilm(output.inputs.transcript, record) && understandingFits(output, analysis.shots)) found.push({ output, by });
  }
  const fromPresent = (o: UnderstandingOutput) => Number(analyserKey(o.inputs.transcript) === heard);
  const best = found.sort((a, b) => b.output.method - a.output.method || fromPresent(b.output) - fromPresent(a.output) || b.output.writtenAt.localeCompare(a.output.writtenAt))[0];
  return best ? { mediaId: analysis.mediaId, by: best.by, transcript: best.output.inputs.transcript, shots: best.output.shots, moments: best.output.moments, story: best.output.story } : null;
}

/** The names of a moment's pictures, best first, and of the face of a story's person, by their place in it. */
export const pictureName = (momentId: string, index: number): string => `${momentId}-${index + 1}`;
export const faceName = (index: number): string => `p${index + 1}`;
/** What such a name can be, and so what a request may ask for. */
export const PICTURE_NAME = /^(m\d{4,6}-[1-6]|p\d{1,2})$/;

/** Every picture kept of an understanding, by name and time, in order of time. */
export function picturesKept(moments: readonly { id: string; pictures: readonly MomentPicture[] }[], people: readonly StoryPerson[]): { name: string; atUs: number }[] {
  const all = [
    ...moments.flatMap((m) => m.pictures.map((p, i) => ({ name: pictureName(m.id, i), atUs: p.atUs }))),
    ...people.flatMap(({ faceUs }, i) => (faceUs === null ? [] : [{ name: faceName(i), atUs: faceUs }])),
  ];
  return all.sort((a, b) => a.atUs - b.atUs);
}

export const picturePath = (registry: MediaRegistry, record: MediaLocation, by: AnalyserIdentity, name: string): string => path.join(/*turbopackIgnore: true*/ analysisDir(registry, record, analyserKey(by)), PICTURES, `${name}.jpg`);
