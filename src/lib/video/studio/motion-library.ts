/**
 * What the Studio's Motion Graphics section and the editor work out about a
 * graphic (#528): its words for people, which ones a search shows, and the one
 * change set that puts one in a video. Pure; the store and the capability stay
 * the judges.
 */
import type { LayoutWarning } from "@/lib/video/motion/layout";
import { contentOf, keepValues, imagesOf, NO_PLACEMENT } from "@/lib/video/motion/design";
import type { GraphicSummary, JobStage, LibraryTechnique, MonthUsage, MotionCategory, MotionContent, MotionJob } from "@/lib/video/motion/library-types";
import { clock, REFERENCE_LIMITS, type Area } from "@/lib/video/motion/reference-types";
import { MOTION_LIMITS, OWN_GROUND, type MotionGraphic, type MotionValues } from "@/lib/video/motion/types";
import { TimeMap } from "@/lib/video/motion/timing";
import { LIMITS } from "@/lib/video/production/limits";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { Clip, GraphicsClip, JsonValue, Production, Track } from "@/types/production";
import type { MotionAsk } from "./api";
import { mediaLabel, mediaName } from "./media-placement";
import { plannedRange } from "./edits";
import type { MediaView, ProductionOp } from "./types";

export const MOTION = { id: "graphics.motion", version: "1.0.0" } as const;
export const isMotionClip = (clip: Clip): boolean => clip.kind === "graphics" && clip.capability.id === MOTION.id;

export const CATEGORY_LABELS: Record<MotionCategory, string> = {
  character: "Characters", title: "Titles", "lower-third": "Lower thirds", timeline: "Timelines", comparison: "Comparisons", statistic: "Numbers",
  quote: "Quotes", list: "Lists", explainer: "Explainers", wellness: "Wellness", transition: "Transitions", effect: "Effects", other: "Other",
};

const STAGES: Record<JobStage, string> = {
  waiting: "Waiting for the one before it",
  searching: "Searching the web for channels and videos",
  watching: "Gemini is watching the video, which can take some minutes",
  overloaded: "Gemini is overloaded. Asking again in a few minutes",
  choosing: "Choosing the techniques worth having",
  finding: "Looking through the whole video",
  studying: "Looking closely at how it moves",
  comparing: "Comparing them with what your library has",
  designing: "Designing the animation",
  checking: "Checking that it draws",
  looking: "Watching it back and putting right what is off",
  saving: "Saving",
  applying: "Finding out what the editor can do with each technique",
};
/** What is happening with a request now. Once something is saved it says that it can already be used. */
export const jobStage = ({ stage, resultId, progress }: Pick<MotionJob, "stage" | "resultId" | "progress">): string =>
  resultId
    ? "Ready to use. Taking one more look at it"
    : !progress || progress.done >= progress.total
      ? STAGES[stage]
      : // Several are worked on together, so what is told is how many are done.
        stage === "applying" || progress.of === "techniques" || progress.of === "parts"
        ? `${progress.done} of ${progress.total} ${progress.of ?? "techniques"} done. ${STAGES[stage]}`
        : `${progress.of === "videos" ? "Video" : "Graphic"} ${progress.done + 1} of ${progress.total}. ${STAGES[stage]}`;

/** The request that asks for a job once more: the same, or for a search or a research the rest of it. */
export function againOf({ kind, instruction, brandId, graphicId, reference, researchId }: MotionJob): MotionAsk {
  return {
    kind, instruction,
    // A research goes on for the brand it was begun for, or for every brand when that one is gone.
    brandId: researchId ? null : brandId,
    ...(graphicId ? { graphicId } : {}),
    ...(researchId ? { researchId, resume: true as const } : {}),
    ...(reference && !researchId ? { referenceId: reference.id, ...(reference.animationId ? { animationId: reference.animationId } : {}), ...(kind === "search" ? { resume: true as const } : {}) } : {}),
  };
}

export { clock };
/** A moment as typed: seconds, 1:23 or 1:02:03.5; null when it is none. */
export function momentOf(text: string): number | null {
  if (!/^\s*(\d{1,3}:){0,2}\d{1,5}(\.\d{1,3})?\s*$/.test(text)) return null;
  return Math.round(text.trim().split(":").reduce((sum, part) => sum * 60 + Number(part), 0) * 1e6);
}
/** The stretch around a chosen moment: a little before it, where something may begin, and as much after as one study takes. */
export function stretchAt(atUs: number, durationUs: number): { startUs: number; endUs: number } {
  const startUs = Math.max(0, Math.min(atUs - 1_500_000, durationUs - REFERENCE_LIMITS.shortestUs));
  return { startUs, endUs: Math.min(durationUs, startUs + REFERENCE_LIMITS.stretchUs) };
}

/** What this month's requests used, in a sentence; null while nothing was asked for. */
export function usageSaid({ requests, calls, estimatedUsd, unpriced, outside = 0, watched = 0 }: MonthUsage): string | null {
  if (calls === 0 && watched === 0) return null;
  const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
  return `This month: ${n(requests, "request")}, ${n(calls, "call")} to Claude on your subscription${outside > 0 ? "" : ", not billed separately"}. At list prices that is about $${estimatedUsd.toFixed(2)}${unpriced > 0 ? `, without ${n(unpriced, "stopped call")}` : ""}.${watched > 0 ? ` Gemini was asked to watch ${watched === 1 ? "once" : `${watched} times`}.` : ""}${outside > 0 ? ` ${n(outside, "call")} did not run on your plan alone and ${outside === 1 ? "was" : "were"} stopped: look at Usage in your claude.ai settings.` : ""}`;
}

/** What a described technique came to in the editor (#615), in a word for its card and a sentence for its page. */
export function usableAs({ works }: Pick<LibraryTechnique, "works">): { label: string; said: string } {
  if (works?.recipe) return { label: "Ready to use", said: `The editor can put this on your footage. Ask the assistant for it by name, or choose it at a shot. ${works.misses ?? ""}`.trim() };
  if (works?.how) return { label: "Used by the assistant", said: `A way of cutting, which the assistant can use in your videos. ${works.how}` };
  if (works?.cannot) return { label: "Described only", said: `The editor cannot make this yet. ${works.cannot}` };
  return { label: "Not looked at yet", said: "Nobody has looked at whether the editor can make this." };
}

/** The four parts of the creative library (#608), as people read them. */
export const AREA_LABELS: Record<Area, string> = { graphic: "Motion graphics", transition: "Transitions", effect: "Visual effects", editing: "Editing techniques" };
/** Where in the library a graphic is: a transition or an effect that can be drawn is a graphic too. */
export const areaOf = (g: Pick<GraphicSummary, "category">): Area => (g.category === "transition" || g.category === "effect" ? g.category : "graphic");

export interface LibraryFilter {
  area: Area | null;
  query: string;
  category: MotionCategory | null;
  collection: string | null;
  favourites: boolean;
  brandId: string | null;
}
export const NO_FILTER: LibraryFilter = { area: null, query: "", category: null, collection: null, favourites: false, brandId: null };

/** Every word of the search must be somewhere in the graphic's own words. A brand shows its graphics and those for every brand. */
export function matching(graphics: readonly GraphicSummary[], filter: LibraryFilter): GraphicSummary[] {
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  return graphics.filter((g) => {
    if (filter.area && areaOf(g) !== filter.area) return false;
    if (filter.category && g.category !== filter.category) return false;
    if (filter.collection && g.collection !== filter.collection) return false;
    if (filter.favourites && !g.favourite) return false;
    if (filter.brandId && g.brandId !== null && g.brandId !== filter.brandId) return false;
    const text = [g.name, g.description, CATEGORY_LABELS[g.category], g.collection ?? "", ...g.tags].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The described techniques a search shows. They are for every brand, and have no kind or collection, so a filter on one of those leaves them out. */
export function matchingTechniques(techniques: readonly LibraryTechnique[], filter: LibraryFilter): LibraryTechnique[] {
  if (filter.category || filter.collection) return [];
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  return techniques.filter((t) => {
    if ((filter.area && t.area !== filter.area) || (filter.favourites && !t.favourite)) return false;
    const text = [t.name, t.summary, t.purpose, AREA_LABELS[t.area], t.use.useWhen, ...t.use.mood].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export const collectionsOf = (graphics: readonly GraphicSummary[]): string[] => [...new Set(graphics.flatMap((g) => (g.collection ? [g.collection] : [])))].sort((a, b) => a.localeCompare(b));

const PROBLEMS: Record<LayoutWarning["problem"], string> = {
  cut: "has more words than fit, so some are cut",
  small: "is very small, because its words are long",
  outside: "reaches outside the picture",
  crowded: "does not have room for everything in it",
};
/** What does not fit, in words. */
export const warningText = ({ layer, problem }: LayoutWarning): string => `\u201c${layer}\u201d ${PROBLEMS[problem]}.`;

export const secondsLabel = (seconds: number): string => `${Math.round(seconds * 10) / 10} s`;

// -- in a video -----------------------------------------------------------------

const EXTRA_TRACK = "t-graphics";
const free = (track: Track, start: number, duration: number) => track.clips.every((c) => c.start >= start + duration || c.start + c.duration <= start);

/** The operations that list the pictures a graphic shows in the production, when it does not list them yet. */
export function pictureOps(production: Production, graphic: Pick<MotionGraphic, "design" | "values">, media: readonly MediaView[]): ProductionOp[] {
  const listed = new Set(production.media.map((m) => m.mediaId));
  const ops: ProductionOp[] = [];
  for (const { mediaId, frameUs } of imagesOf(graphic)) {
    if (listed.has(mediaId)) continue;
    listed.add(mediaId);
    const view = media.find((m) => m.mediaId === mediaId);
    ops.push({ op: "addMedia", media: { mediaId, role: frameUs === undefined ? "image" : "b-roll", label: view ? mediaLabel(mediaName(view)) : "Picture in a graphic" } });
  }
  return ops;
}

export type GraphicPlan = { ok: true; summary: string; clipId: string; ops: ProductionOp[] } | { ok: false; reason: string };

/**
 * Puts a graphic on the timeline at a frame, exactly there: on the titles track
 * when it has room, else on a graphics track of its own above it, so it never
 * lands somewhere else than the person chose.
 */
export function placeGraphic(production: Production, from: { id: string; name: string }, content: MotionContent, frame: number, clipId: string, media: readonly MediaView[]): GraphicPlan {
  const { tracks } = production.timeline;
  const start = Math.max(0, Math.floor(frame));
  const duration = Math.max(1, Math.round((content.design.duration / content.speed) * production.format.fps));
  const graphic: MotionGraphic = { ...content, place: NO_PLACEMENT, from: { id: from.id, name: from.name } };
  const own = (t: Track) => t.kind === "graphics" && (t.id === STUDIO_TRACKS.titles || t.id.startsWith(EXTRA_TRACK));
  const ops = pictureOps(production, graphic, media);
  let trackId = tracks.find((t) => own(t) && !(t.kind === "graphics" && t.hidden) && free(t, start, duration))?.id;
  if (!trackId) {
    if (tracks.length >= LIMITS.count.tracks) return { ok: false, reason: "This video has as many tracks as it can hold. Move something out of the way on the titles track first." };
    const taken = new Set(tracks.map((t) => t.id));
    for (let n = 1; !trackId; n++) if (!taken.has(n === 1 ? EXTRA_TRACK : `${EXTRA_TRACK}-${n}`)) trackId = n === 1 ? EXTRA_TRACK : `${EXTRA_TRACK}-${n}`;
    // Above everything but the captions, which stay readable over it.
    const captions = tracks.findIndex((t) => t.id === STUDIO_TRACKS.captions);
    ops.push({ op: "addTrack", index: captions === -1 ? tracks.length : captions, track: { id: trackId, kind: "graphics", hidden: false, clips: [] } });
  }
  ops.push({ op: "insertClip", trackId, clip: { kind: "graphics", id: clipId, start, duration, layer: "front", capability: { ...MOTION, params: graphic as unknown as JsonValue } } });
  return { ok: true, summary: `Add ${short(from.name)}`, clipId, ops };
}

const short = (name: string) => (Array.from(name).length > 50 ? `${Array.from(name).slice(0, 49).join("")}…` : name);

/** The graphic a clip holds, or null when its parameters are not one. */
export function motionOf(clip: GraphicsClip): MotionGraphic | null {
  const params = clip.capability.params as unknown as Partial<MotionGraphic> | null;
  if (clip.capability.id !== MOTION.id || clip.capability.version !== MOTION.version || !params?.design?.inputs) return null;
  return { design: params.design, values: params.values ?? {}, style: params.style ?? {}, speed: params.speed ?? 1, place: { ...NO_PLACEMENT, ...params.place }, ...(params.from ? { from: params.from } : {}) };
}

/** The frame that shows a placed graphic at its fullest, or null when the clip holds none. */
export function fullestFrame(production: Production, clipId: string): number | null {
  const clip = production.timeline.tracks.flatMap((t): Clip[] => t.clips).find((c) => c.id === clipId);
  const graphic = clip?.kind === "graphics" ? motionOf(clip) : null;
  if (!clip || !graphic) return null;
  const { fps } = production.format;
  const seconds = new TimeMap(graphic.design, clip.duration / fps, graphic.speed).at(graphic.design.poster);
  return clip.start + Math.min(clip.duration - 1, Math.floor(seconds * fps));
}

/** Saves what the person set in a clip, listing any picture that is new to the video. */
export const setGraphicOps = (production: Production, clipId: string, graphic: MotionGraphic, media: readonly MediaView[]): ProductionOp[] => [
  ...pictureOps(production, graphic, media),
  { op: "setGraphicParams", clipId, params: graphic as unknown as JsonValue },
];

/** Whether the library's design is another than the one in the video, which may stand on a ground of its own there. */
export function isNewer({ design }: MotionGraphic, latest: MotionContent): boolean {
  const layers = design.layers[0]?.name === OWN_GROUND ? design.layers.slice(1) : design.layers;
  return JSON.stringify(latest.design) !== JSON.stringify({ ...design, layers });
}

/** The library's current design in the place of a clip's, with what the video says and shows kept wherever the design still has a place for it. */
export function refreshed(graphic: MotionGraphic, latest: MotionContent): MotionGraphic {
  // All it says, also what it never had to set because its design said so already.
  const says = Object.fromEntries(Object.entries(contentOf(graphic.design, graphic.values)).filter(([id, value]) => value !== null || Object.hasOwn(graphic.values, id)));
  return { ...graphic, design: latest.design, values: { ...latest.values, ...keepValues(latest.design, says, latest.values) } };
}

/** How long a clip on its track may be, in frames: up to the clip after it, and for one from the plan up to the end of its scene. */
export function lengthRange(production: Production, clip: GraphicsClip): { min: number; max: number } {
  const { fps } = production.format;
  const track = production.timeline.tracks.find((t) => (t.clips as { id: string }[]).some((c) => c.id === clip.id));
  const next = Math.min(...(track?.clips ?? []).filter((c) => c.start >= clip.start + clip.duration).map((c) => c.start), Infinity);
  const end = Math.min(next, plannedRange(production, clip)?.end ?? Infinity);
  return { min: Math.round(MOTION_LIMITS.duration.min * fps), max: end === Infinity ? 600 * fps : Math.max(1, end - clip.start) };
}

/** Values with one input changed; back to the design's own when `value` is undefined. */
export function withValue(values: MotionValues, id: string, value: MotionValues[string] | undefined): MotionValues {
  const next = { ...values };
  if (value === undefined) delete next[id];
  else next[id] = value;
  return next;
}
