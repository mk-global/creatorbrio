/** Videos with motion graphics chosen for them (#531), and what a person then does to those through the real engine. */
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import type { LibraryGraphic, MotionCategory } from "@/lib/video/motion/library-types";
import { STARTERS } from "@/lib/video/motion/starters";
import type { MotionGraphic } from "@/lib/video/motion/types";
import { admitProduction } from "@/lib/video/production";
import { applyChangeSet } from "@/lib/video/production/changes";
import { newAutopilotProduction, STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { graphicBasis } from "@/lib/video/production/planned-graphics";
import type { GraphicsClip, PlannedGraphic, Production } from "@/types/production";
import type { VideoPlaybook } from "@/types/playbook";

const CONTEXT = { capabilities: DEFAULT_CATALOG };
const provenance = { by: "system", changeSetId: "cs-0" };
/** A label over the film, a number and a quotation that fill the picture. */
export type Chosen = "lower-third" | "statistic" | "quote";

export interface GraphicsVideo {
  id: string;
  name: string;
  brandId: string;
  /** Hours after the first of them: what is newer is made later. */
  hour?: number;
  playbook?: VideoPlaybook;
  /** What was chosen, each on a line of its own; its clip is `<id>-<n>`, counted from 1. */
  graphics: Chosen[];
  /** How the brand's preference left each when it was chosen. */
  speed?: number;
  scale?: number;
}

/** A video of one narrated scene as automatic production leaves it. */
export function graphicsVideo({ id, name, brandId, hour = 0, playbook, graphics, speed = 1, scale = 1 }: GraphicsVideo): Production {
  const at = new Date(Date.UTC(2026, 11, 20, hour)).toISOString();
  const lines = graphics.map((_, i) => ({ id: `line-${i + 1}`, speaker: "narrator", text: `The path turns for the ${i + 1}. time.`, claimIds: [] }));
  const doc = {
    ...newAutopilotProduction({ id, name, at, format: "youtube", brandId, instruction: "Explain the path", ...(playbook ? { playbook } : {}) }),
    script: { origin: "generated", hookOptions: [], selectedHookId: null, status: "draft", sections: [{ id: "sec-1", role: "point", lines }] },
    storyboard: {
      id: "board", status: "draft",
      structure: { pattern: "explainer", hookSceneId: "scene-1", targetDurationMs: 60_000, rationale: "It opens on the turn." },
      scenes: [{ id: "scene-1", title: "The path", purpose: "point", scriptLineIds: lines.map((l) => l.id), durationTargetMs: { min: 10_000, max: 60_000 }, visual: { mode: "title-card", description: "A card", layers: [] }, audio: { sfx: [] }, captions: { emphasisWordIds: [] }, slots: [], status: "proposed", approvals: [], comments: [], frames: [], provenance }],
    },
  } as unknown as Production;
  const planned = graphics.map((starter, i): PlannedGraphic => {
    const { id: from, name: called, category, design } = STARTERS.find((s) => s.id === `starter-${starter}`)!;
    const graphic: MotionGraphic = { design: structuredClone(design), values: {}, style: {}, speed, place: { x: 0, y: 0, scale: starter === "lower-third" ? scale : 1 }, from: { id: from, name: called } };
    return { id: `${id}-${i + 1}`, fromLineId: lines[i].id, toLineId: lines[i].id, basis: graphicBasis(doc, lines[i].id, lines[i].id)!, kind: category as MotionCategory, graphic, why: "It is what the line turns on." };
  });
  doc.storyboard!.structure!.graphics = planned;
  (doc.timeline.tracks.find((t) => t.id === STUDIO_TRACKS.titles)!.clips as unknown[]).push({ kind: "graphics", id: "title", start: 0, duration: 1800, layer: "front", sceneId: "scene-1", provenance, capability: { id: "graphics.title-card", version: "1.0.0", params: { title: name.slice(0, 60), align: "center", scrim: true } } });
  (doc.timeline.tracks as unknown[]).push({ id: STUDIO_TRACKS.motion, kind: "graphics", hidden: false, clips: planned.map((g, i) => ({ kind: "graphics", id: g.id, start: i * 200, duration: 180, layer: "front", sceneId: "scene-1", provenance, plannedAt: i * 200, capability: { id: "graphics.motion", version: "1.0.0", params: g.graphic } })) });
  const read = admitProduction(doc, CONTEXT);
  if (!read.ok) throw new Error(JSON.stringify(read.issues).slice(0, 600));
  return read.production;
}

/** The video after a person's change set. */
export function edited(doc: Production, ...ops: unknown[]): Production {
  const result = applyChangeSet(doc, { id: "cs-test", baseRevision: doc.revision, at: doc.updatedAt, by: "user", summary: "Test", ops }, CONTEXT);
  if (result.status !== "applied") throw new Error(JSON.stringify(result).slice(0, 600));
  return result.production;
}
const clip = (doc: Production, n: number) => doc.timeline.tracks.flatMap((t) => [...t.clips]).find((c) => c.id === `${doc.id}-${n}`) as GraphicsClip;

/** The person sets something of the `n`th graphic. */
export function set(doc: Production, n: number, change: Partial<Pick<MotionGraphic, "speed" | "values" | "style">> & { scale?: number }): Production {
  const { scale, ...own } = change;
  const now = clip(doc, n).capability.params as unknown as MotionGraphic;
  return edited(doc, { op: "setGraphicParams", clipId: `${doc.id}-${n}`, params: { ...now, ...own, ...(scale === undefined ? {} : { place: { ...now.place, scale } }) } });
}
/** The person deletes the `n`th graphic. */
export const remove = (doc: Production, n: number): Production => edited(doc, { op: "removeClip", clipId: `${doc.id}-${n}`, ripple: false });

/** The `n`th library graphic learned from a video called `name`, as its file holds it. */
export function learnedGraphic(n: number, name: string, energy: string, brandId: string | null = null): LibraryGraphic {
  const { design, ...details } = STARTERS[0];
  const at = `2026-12-2${n}T10:00:00.000Z`;
  return {
    ...details, format: 1, id: `graphic-${n}`, name: `Tide ${n}`, editorial: { ...details.editorial, energy }, collection: null, favourite: false, brandId, parentId: null, origin: "created", revision: 1,
    learnedFrom: { referenceId: `ref-${n}`, animationId: "a-1", name, startUs: 0, endUs: 1, technique: "It rises." }, content: { design, values: {}, style: {}, speed: 1 }, versions: [], createdAt: at, updatedAt: at,
  } as LibraryGraphic;
}
