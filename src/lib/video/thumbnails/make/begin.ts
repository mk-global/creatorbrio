/**
 * Beginning a project (#614): from words, a title, a script, a video, a
 * production, or nothing. Also by itself for a finished video, where the
 * person switched that on for its brand: once for each production, ever.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { getBrandById } from "@/lib/brand";
import { apiContext } from "@/lib/video/production/api/handlers";
import { theMaker } from "./maker";
import { keepAsset } from "./pictures";
import { MAKE_LIMITS, withTemplateAssets, type Asset, type Brief } from "./project";
import { createProject, firstPreparation, forgetPreparation, listProjects, listTemplates, newId, removeProject, type StoredProject } from "./store";

export interface Beginning {
  brief: Partial<Brief>;
  brandId: string | null;
  videoPath?: string | null;
  name?: string;
  assets?: Asset[];
}

const NOTHING: Brief = { words: "", title: "", titleLocked: false, script: "", productionId: null, video: null, collectionId: null, patternIds: [], rework: null, templateId: null };

export async function beginProject({ brief, brandId, videoPath = null, name = "", assets = [] }: Beginning): Promise<StoredProject> {
  const at = new Date().toISOString();
  const logo = brandId ? await logoOf(brandId) : null;
  // A template brings its pictures, so that what is made from it can go on showing them.
  const template = brief.templateId ? (await listTemplates()).find((t) => t.id === brief.templateId) : undefined;
  const project: StoredProject = {
    id: newId("thm"),
    name: (name || brief.title || brief.video?.replace(/\.[a-z0-9]{1,5}$/i, "") || "").slice(0, MAKE_LIMITS.name),
    brandId,
    brief: { ...NOTHING, ...brief },
    story: null,
    assets: withTemplateAssets([...assets, ...(logo ? [logo] : [])], template?.assets ?? []),
    frames: [],
    concepts: [],
    talk: [],
    work: null,
    notes: [],
    usage: { calls: 0, estimatedUsd: 0 },
    ms: 0,
    createdAt: at,
    updatedAt: at,
    videoPath,
  };
  await createProject(project);
  return project;
}

/** The brand's own logo, as a picture that is at hand; one that cannot be read is simply not. */
async function logoOf(brandId: string): Promise<Asset | null> {
  const brand = await getBrandById(brandId);
  const file = /^\/uploads\/([\w.-]+)$/.exec(brand?.logoPath ?? "")?.[1];
  if (!brand || !file || file.includes("..")) return null;
  return readFile(path.join(/*turbopackIgnore: true*/ process.cwd(), "public/uploads", file))
    .then((bytes) => keepAsset(bytes, { kind: "logo", name: `The logo of ${brand.name}; used only where it is asked for` }))
    .catch(() => null);
}

/** What a production gives a project: its name, its brand and itself. */
export async function fromProduction(productionId: string): Promise<{ title: string; brandId: string } | null> {
  const loaded = await apiContext().store.load(productionId);
  if (loaded.status !== "ok") return null;
  const { name, brandId } = loaded.state.history.current;
  return { title: name, brandId };
}

const preparing = new Set<string>();
/** A video was finished: prepares its concepts where its brand wants that and it has none yet. */
export async function prepareFor(productionId: string): Promise<void> {
  if (preparing.has(productionId)) return;
  preparing.add(productionId);
  try {
    const from = await fromProduction(productionId);
    if (!from || !(await getBrandById(from.brandId))?.thumbnails?.automatic) return;
    if ((await listProjects()).some((p) => p.productionId === productionId) || !(await firstPreparation(productionId))) return;
    const project = await beginProject({ brief: { productionId, title: from.title }, brandId: from.brandId });
    try {
      await theMaker().start(project.id, { count: MAKE_LIMITS.usual, words: "" });
    } catch (error) {
      // It could not begin, so the video is still to be prepared: nothing of this try stays.
      await removeProject(project.id);
      await forgetPreparation(productionId);
      throw error;
    }
    console.info("[thumbnails] prepared_for_video", { productionId, projectId: project.id });
  } catch (error) {
    console.warn("[thumbnails] preparing_failed", { productionId, name: (error as Error)?.name });
  } finally {
    preparing.delete(productionId);
  }
}
