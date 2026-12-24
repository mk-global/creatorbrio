/**
 * Where a video's understanding is kept (#534), beside its other analyses:
 *
 *   <files folder>/analysis/creatorbrio.understanding@<version>/understanding.json
 *   <files folder>/analysis/creatorbrio.understanding@<version>/stills/<moment id>.jpg
 *   <files folder>/analysis/.understanding-<version>/part-<first shot>.json   while it is made
 *
 * The version is the method's version and a hash of the models, the effort and
 * the transcript and shots it was made from, so a change to any writes a new
 * folder beside the old one. What an understanding must fit to be read is the
 * video's shots, which its moments are made of: one made by an earlier method
 * or from an earlier transcript stays the video's, and is never made again by
 * itself, so improving any part of the library never costs the whole of it.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { AnalyserIdentity, MediaAnalysis, Shot } from "@/types/source-library";
import type { MediaUnderstanding, Moment, VideoStory } from "@/types/understanding";
import type { MediaLocation, MediaRegistry } from "../../media/registry";
import { analyserKey, analysisDir } from "../analysers";

export const UNDERSTANDING_ID = "creatorbrio.understanding";
export const UNDERSTANDING_FILE = "understanding.json";
export const STILLS = "stills";
/** The method's version: the prompts, what a part shows and how answers are read. A change to any is a new version. */
export const METHOD_VERSION = 1;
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
  /** What its calls cost, those that gave nothing included. */
  costUsd: number;
  /** The names of other videos' people it was told of. */
  told: string[];
  moments: Moment[];
  story: VideoStory;
}

export function understandingIdentity(inputs: Inputs, method = METHOD_VERSION, model = UNDERSTANDING_MODEL, effort = UNDERSTANDING_EFFORT): AnalyserIdentity {
  const made = JSON.stringify([model, effort, inputs.transcript.id, inputs.transcript.version, inputs.shots.id, inputs.shots.version]);
  return { id: UNDERSTANDING_ID, version: `${method}.${createHash("sha256").update(made).digest("hex").slice(0, 12)}` };
}

/** Where the finished parts of one version wait until the whole is made. */
export const partsDir = (registry: MediaRegistry, record: MediaLocation, by: AnalyserIdentity): string => path.join(/*turbopackIgnore: true*/ registry.filesDir(record), "analysis", `.understanding-${by.version}`);

/** Whether stored moments tile exactly these shots, each with an id, what is seen and its still inside it. */
export function momentsFit(moments: unknown, shots: readonly Shot[]): moments is Moment[] {
  if (!Array.isArray(moments) || moments.length === 0) return false;
  const at = new Map(shots.map((s, i) => [s.id, i]));
  let next = 0;
  for (const [i, m] of (moments as Moment[]).entries()) {
    const first = at.get(m?.firstShotId);
    const last = at.get(m?.lastShotId);
    if (first !== next || last === undefined || last < first || m.id !== `m${String(i + 1).padStart(4, "0")}`) return false;
    if (m.startUs !== shots[first].startUs || m.endUs !== shots[last].endUs) return false;
    if (typeof m.seen !== "string" || typeof m.reading !== "string" || !Array.isArray(m.people) || !Array.isArray(m.kinds) || !Array.isArray(m.printed)) return false;
    if (!(m.still?.atUs >= m.startUs && m.still.atUs < m.endUs)) return false;
    next = last + 1;
  }
  return next === shots.length;
}

const isStory = (s: unknown): s is VideoStory => {
  const story = s as VideoStory | null;
  return !!story && typeof story.synopsis === "string" && [story.people, story.threads, story.links, story.relationships, story.themes].every(Array.isArray);
};

/** The video's understanding: of those whose moments are its shots, the newest method's, then the one made from its present transcript; null when there is none. */
export async function readUnderstanding(registry: MediaRegistry, record: MediaLocation, analysis: Pick<MediaAnalysis, "mediaId" | "analysers" | "shots">): Promise<MediaUnderstanding | null> {
  const root = path.join(/*turbopackIgnore: true*/ registry.filesDir(record), "analysis");
  const heard = analyserKey(analysis.analysers.transcript);
  const found: { output: UnderstandingOutput; by: AnalyserIdentity }[] = [];
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const prefix = encodeURIComponent(`${UNDERSTANDING_ID}@`);
    if (!name.startsWith(prefix)) continue;
    const by = { id: UNDERSTANDING_ID, version: decodeURIComponent(name.slice(prefix.length)) };
    const file = path.join(/*turbopackIgnore: true*/ root, name, UNDERSTANDING_FILE);
    const size = await stat(file).then((s) => s.size, () => -1);
    if (size < 0 || size > MAX_FILE_BYTES) continue;
    const output = await readFile(file, "utf-8").then((raw) => JSON.parse(raw) as UnderstandingOutput).catch(() => null);
    if (!output || typeof output.model !== "string" || typeof output.effort !== "string" || !Number.isInteger(output.method)) continue;
    // A file is read only from the folder its own contents name, so a copied or damaged one is passed over.
    if (!output.inputs?.transcript || !output.inputs.shots || understandingIdentity(output.inputs, output.method, output.model, output.effort).version !== by.version) continue;
    if (momentsFit(output.moments, analysis.shots) && isStory(output.story)) found.push({ output, by });
  }
  const fromPresent = (o: UnderstandingOutput) => Number(analyserKey(o.inputs.transcript) === heard);
  const best = found.sort((a, b) => b.output.method - a.output.method || fromPresent(b.output) - fromPresent(a.output) || b.output.writtenAt.localeCompare(a.output.writtenAt))[0];
  return best ? { mediaId: analysis.mediaId, by: best.by, moments: best.output.moments, story: best.output.story } : null;
}

/** The still of a moment. */
export const stillPath = (registry: MediaRegistry, record: MediaLocation, by: AnalyserIdentity, momentId: string): string => path.join(/*turbopackIgnore: true*/ analysisDir(registry, record, analyserKey(by)), STILLS, `${momentId}.jpg`);
