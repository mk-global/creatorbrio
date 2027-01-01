/**
 * What the Studio timeline draws (#150), derived from the stored production
 * on every render: the lanes in display order with their labels, each clip's
 * kind, label and accessible name, and the ruler's zoom steps. Pure, so the
 * names a screen reader hears and the order a keyboard visits are tested.
 */
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { RenderPlan } from "@/lib/video/render/plan";
import type { Clip, Production, Track } from "@/types/production";
import { formatTimecode } from "./frames";
import { clipEnd, laneClips } from "./edits";
import { treatedClips } from "./picture-edits";
import type { MediaView } from "./types";

/** How a clip is drawn and named: one colour per kind. */
export type ClipTone = "video" | "held" | "image" | "audio" | "title" | "captions" | "graphic";

const STUDIO_LABELS: Record<string, string> = {
  [STUDIO_TRACKS.footage]: "Footage",
  [STUDIO_TRACKS.images]: "Images",
  [STUDIO_TRACKS.music]: "Music",
  [STUDIO_TRACKS.titles]: "Titles",
  [STUDIO_TRACKS.labels]: "Episode labels",
  [STUDIO_TRACKS.captions]: "Captions",
  [STUDIO_TRACKS.motion]: "Motion graphics",
  [STUDIO_TRACKS.narration]: "Narration",
  [STUDIO_TRACKS.sounds]: "Sounds",
  [STUDIO_TRACKS.room]: "Film sound",
  [STUDIO_TRACKS.beside]: "Film sound at cuts",
};

const ROLE_LABELS: Record<string, string> = {
  "a-roll": "Footage",
  "b-roll": "B-roll",
  overlay: "Overlay",
  voice: "Voice",
  music: "Music",
  sfx: "Sound effects",
  ambience: "Ambience",
};

/** A lane's name: the Studio track's role, or the track's own role for tracks made elsewhere. */
export function trackLabel(track: Track): string {
  return STUDIO_LABELS[track.id] ?? (track.kind === "graphics" ? "Graphics" : ROLE_LABELS[track.role] ?? track.role);
}

/**
 * Lanes top to bottom as an editor reads a stack: picture and graphics tracks
 * with the frontmost on top (the document lists tracks bottom to top), then
 * sound tracks in document order.
 */
export function displayTracks(production: Production): Track[] {
  const tracks = production.timeline.tracks;
  const picture = tracks.filter((t) => t.kind !== "audio").reverse();
  const sound = tracks.filter((t) => t.kind === "audio");
  return [...picture, ...sound];
}

export function clipTone(clip: Clip): ClipTone {
  if (clip.kind === "video") return "video";
  if (clip.kind === "still") return clip.frameUs === undefined ? "image" : "held";
  if (clip.kind === "audio") return "audio";
  if (clip.capability.id === "captions.timed") return "captions";
  if (clip.capability.id === "graphics.title-card" || clip.capability.id === "graphics.lower-third") return "title";
  return "graphic";
}

export function clipKindName(clip: Clip): string {
  if (clip.kind === "video") return "Video";
  if (clip.kind === "still") return clip.frameUs === undefined ? "Image" : "Held frame";
  if (clip.kind === "audio") return "Audio";
  switch (clip.capability.id) {
    case "captions.timed":
      return "Captions";
    case "graphics.title-card":
      return "Title card";
    case "graphics.lower-third":
      return "Lower third";
    case "graphics.motion":
      return "Motion graphic";
    case "graphics.episode-label":
      return "Episode label";
    case "graphics.fade":
      return "Fade";
    default:
      return "Graphic";
  }
}

function param(params: unknown, key: string): unknown {
  return params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>)[key] : undefined;
}

/**
 * What the preview shows first of each captions clip it draws, by clip id
 * (#348): the compiler's words, which can differ from the stored cues (a
 * narrated scene shows what its take says, and no clip shows a held line);
 * empty for a clip it shows nothing of. Clips that draw nothing because they
 * or their track are hidden are left out, so they keep their stored words.
 */
export function captionLabels(plan: Pick<RenderPlan, "captions">, production: Production): ReadonlyMap<string, string> {
  const first = new Map<string, { frame: number; text: string }>();
  for (const cue of plan.captions) {
    const seen = first.get(cue.clipId);
    if (!seen || cue.startFrame < seen.frame) first.set(cue.clipId, { frame: cue.startFrame, text: cue.text });
  }
  const labels = new Map<string, string>();
  if (production.timeline.captions?.hidden) return labels;
  for (const track of production.timeline.tracks) {
    if (track.kind !== "graphics" || track.hidden) continue;
    for (const clip of track.clips) if (clip.capability.id === "captions.timed") labels.set(clip.id, first.get(clip.id)?.text ?? "");
  }
  return labels;
}

/** The text drawn on a clip: the media's label or file name, a title, or the first caption, as the preview shows it when `shown` is given (`captionLabels`). */
export function clipLabel(clip: Clip, production: Production, media: readonly MediaView[], shown?: ReadonlyMap<string, string>): string {
  if (clip.kind !== "graphics") {
    const mediaId = clip.kind === "still" ? clip.mediaId : clip.source.mediaId;
    const ref = production.media.find((m) => m.mediaId === mediaId);
    if (ref?.label.trim()) return ref.label.trim();
    return media.find((m) => m.mediaId === mediaId)?.originalName ?? "Missing media";
  }
  const params = clip.capability.params;
  if (clip.capability.id === "captions.timed") {
    const compiled = shown?.get(clip.id);
    if (compiled !== undefined) return compiled.trim() || "No captions shown";
    const cues = param(params, "cues");
    const first = Array.isArray(cues) ? param(cues[0], "text") : undefined;
    return typeof first === "string" && first.trim() ? first.trim() : "No captions yet";
  }
  const made = param(param(params, "from"), "name");
  if (clip.capability.id === "graphics.motion") return typeof made === "string" && made.trim() ? made.trim() : "Motion graphic";
  if (clip.capability.id === "graphics.fade") return "Fade to black";
  if (clip.capability.id === "graphics.episode-label") return String(param(params, "text") ?? "Episode label");
  const title = param(params, "title");
  if (typeof title === "string" && title.trim()) return title.trim();
  return clip.capability.id;
}

/** The accessible name of a clip's control: kind, label, start and end timecode, and lane. */
export function clipAccessibleName(clip: Clip, label: string, lane: string, fps: number): string {
  return `${clipKindName(clip)}: ${label}, ${formatTimecode(clip.start, fps)} to ${formatTimecode(clipEnd(clip), fps)}, ${lane} track`;
}

export interface LaneClipView {
  clip: Clip;
  tone: ClipTone;
  label: string;
  name: string;
  /** The transition into it and its own effects, in words (#615). */
  treated?: string;
}

export interface LaneView {
  track: Track;
  label: string;
  /** Clips in timeline order, which is also their keyboard order. */
  clips: LaneClipView[];
}

export function laneViews(production: Production, media: readonly MediaView[], shown?: ReadonlyMap<string, string>): LaneView[] {
  const fps = production.format.fps;
  const treated = treatedClips(production);
  return displayTracks(production).map((track) => {
    const label = trackLabel(track);
    return {
      track,
      label,
      clips: laneClips(track).map((clip) => {
        const text = clipLabel(clip, production, media, shown);
        const name = clipAccessibleName(clip, text, label, fps);
        const looks = treated.get(clip.id);
        return { clip, tone: clipTone(clip), label: text, name: looks ? `${name}, with ${looks}` : name, ...(looks ? { treated: looks } : {}) };
      }),
    };
  });
}

// ---------------------------------------------------------------------------
// Zoom

/** Pixels per second of each zoom step, from the widest view to the closest. */
export const ZOOM_STEPS = [8, 16, 32, 64, 128, 256] as const;
export const DEFAULT_ZOOM = 2;

/** Seconds between labelled ruler ticks: the shortest that leaves at least 72 px between labels. */
const TICK_SECONDS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300] as const;

export interface RulerScale {
  /** Seconds per labelled tick (the widget's `scale`). */
  scale: number;
  /** Pixels per labelled tick (the widget's `scaleWidth`). */
  scaleWidth: number;
  /** Unlabelled subdivisions per tick. */
  split: number;
}

export function rulerScale(pixelsPerSecond: number): RulerScale {
  const scale = TICK_SECONDS.find((s) => s * pixelsPerSecond >= 72) ?? TICK_SECONDS[TICK_SECONDS.length - 1];
  const split = scale === 0.5 || scale === 5 || scale === 15 ? 5 : scale === 1 || scale === 10 ? 10 : scale === 2 ? 4 : 6;
  return { scale, scaleWidth: scale * pixelsPerSecond, split };
}

/** A ruler label: `m:ss`, or `m:ss.f` (tenths) between whole seconds. */
export function rulerLabel(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const whole = Math.floor(tenths / 10);
  const tail = tenths % 10 ? `.${tenths % 10}` : "";
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}${tail}`;
}

/** The closest zoom step that shows the whole production in `widthPx`; the default for an empty one. */
export function fitZoomIndex(durationSeconds: number, widthPx: number): number {
  if (!(durationSeconds > 0) || !(widthPx > 0)) return DEFAULT_ZOOM;
  let best = 0;
  ZOOM_STEPS.forEach((pps, i) => {
    if (durationSeconds * pps <= widthPx) best = i;
  });
  return best;
}
