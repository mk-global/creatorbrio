/**
 * Where a video's transitions and effects lie now (#615). Each is kept with
 * what it is about, a scene, a shot by the film it shows, or the whole video,
 * and found again in the timeline every time it is drawn. So it follows its
 * shot when the cut moves, and one whose shot is gone is drawn on nothing,
 * never on whatever took its place. Pure, for the page too.
 */
import type { Clip, Production, StillClip, VideoClip } from "@/types/production";
import type { ClipAnchor, EffectEdit, PictureEdit, TransitionEdit } from "@/types/picture";
import { BACKGROUND_LABEL } from "@/lib/video/production/new-production";
import { sceneSpan } from "@/lib/video/production/scene-span";

export type PictureClip = VideoClip | StillClip;
export interface Shot {
  clip: PictureClip;
  trackIndex: number;
}

/** How far outside what a clip shows a moment may lie and still be of it: a cut that moved a little is the same shot. */
const NEAR_US = 700_000;

/** The video's picture clips that are drawn, each with its track. */
export function shotsOf(doc: Pick<Production, "timeline">): Shot[] {
  return doc.timeline.tracks.flatMap((track, trackIndex) => (track.kind === "video" && !track.hidden && track.role !== "overlay" ? track.clips.map((clip) => ({ clip, trackIndex })) : [])).sort((a, b) => a.clip.start - b.clip.start || a.trackIndex - b.trackIndex);
}

/** The picture that is seen at a frame: the topmost one. */
export function shownAt(shots: readonly Shot[], frame: number): Shot | null {
  let top: Shot | null = null;
  for (const s of shots) if (s.clip.start <= frame && frame < s.clip.start + s.clip.duration && (!top || s.trackIndex > top.trackIndex)) top = s;
  return top;
}

const filmOf = (clip: PictureClip): { mediaId: string; from: number; to: number } =>
  clip.kind === "video" ? { mediaId: clip.source.mediaId, from: clip.source.inUs, to: clip.source.outUs } : { mediaId: clip.mediaId, from: clip.frameUs ?? 0, to: clip.frameUs ?? 0 };

/** How a clip is found again: by its id, its scene and the middle of the film it shows. */
export function anchorOf(clip: PictureClip): ClipAnchor {
  const film = filmOf(clip);
  return { clipId: clip.id, ...(clip.sceneId ? { sceneId: clip.sceneId } : {}), film: { mediaId: film.mediaId, us: Math.round((film.from + film.to) / 2) } };
}

/** The shot an anchor means, or null when its film is not shown there any more. */
export function findShot(shots: readonly Shot[], anchor: ClipAnchor): Shot | null {
  const own = shots.find((s) => s.clip.id === anchor.clipId) ?? null;
  const { film } = anchor;
  if (!film) return own;
  const far = ({ clip }: Shot) => {
    const f = filmOf(clip);
    return f.mediaId !== film.mediaId ? Infinity : Math.max(0, f.from - film.us, film.us - f.to);
  };
  if (own && far(own) <= NEAR_US) return own;
  const near = shots.filter((s) => s.clip.sceneId === anchor.sceneId && far(s) <= NEAR_US);
  return near.sort((a, b) => far(a) - far(b))[0] ?? null;
}

export interface FoundTransition {
  edit: TransitionEdit;
  into: Shot;
  /** What is seen before it, ending where it begins; null when that is nothing. */
  after: Shot | null;
}
export interface FoundEffect {
  edit: EffectEdit;
  /** Null: every shot in its frames. */
  shot: Shot | null;
  startFrame: number;
  durationFrames: number;
}
export interface FoundEdits {
  transitions: FoundTransition[];
  effects: FoundEffect[];
  /** The edits that are on nothing now, with why in words. */
  idle: Array<{ edit: PictureEdit; why: string }>;
}

/** The track a transition is drawn on, and how many frames it may have there on each side of its cut before it would lie over another shot of that track (#627). */
export function besideCut(shots: readonly Shot[], { into, after }: Pick<FoundTransition, "into" | "after">): { trackIndex: number; before: number; after: number } {
  const trackIndex = Math.max(into.trackIndex, after?.trackIndex ?? 0);
  const cut = into.clip.start;
  const others = shots.filter((s) => s.trackIndex === trackIndex && s.clip.id !== into.clip.id && s.clip.id !== after?.clip.id).map((s) => s.clip);
  return {
    trackIndex,
    before: Math.min(Infinity, ...others.filter((c) => c.start < cut).map((c) => Math.max(0, cut - c.start - c.duration))),
    after: Math.min(Infinity, ...others.filter((c) => c.start >= cut).map((c) => c.start - cut)),
  };
}

export const GONE = "the shot it was made for is not in the video any more";
const DOUBLE = "the same effect is already on this shot";
/** Whether two effects are the same technique, whatever was set on each. */
export const sameLook = (a: EffectEdit, b: EffectEdit): boolean => (a.from?.id ?? a.recipe.name) === (b.from?.id ?? b.recipe.name);
const NO_SCENE = "the scene it was made for is not in the video any more";

export function findEdits(doc: Pick<Production, "timeline" | "storyboard" | "format">, edits: readonly PictureEdit[] = doc.timeline.picture ?? []): FoundEdits {
  const out: FoundEdits = { transitions: [], effects: [], idle: [] };
  if (edits.length === 0) return out;
  const shots = shotsOf(doc);
  const { fps } = doc.format;
  const cuts = new Map<string, FoundTransition>();
  for (const edit of edits) {
    const idle = (why: string) => void out.idle.push({ edit, why });
    if (edit.kind === "transition") {
      const span = "scene" in edit.into ? sceneSpan(doc, edit.into.scene) : null;
      const into = "scene" in edit.into ? span && shownAt(shots, span.start) : findShot(shots, edit.into.clip);
      if (!into) {
        idle("scene" in edit.into ? NO_SCENE : GONE);
        continue;
      }
      const { start, id } = into.clip;
      if (shownAt(shots, start)?.clip.id !== id) {
        idle("another picture lies over the cut");
        continue;
      }
      const before = start > 0 ? shownAt(shots, start - 1) : null;
      // A picture that goes on under or over this one is not cut away from here.
      const after = before && before.clip.start + before.clip.duration === start ? before : null;
      if (before && !after) {
        idle("the picture before it does not end at this cut");
        continue;
      }
      // Two for one cut: the later one stands.
      const other = cuts.get(id);
      if (other) out.idle.push({ edit: other.edit, why: "another transition is on the same cut" });
      cuts.set(id, { edit, into, after });
      continue;
    }
    if ("clip" in edit.over) {
      const shot = findShot(shots, edit.over.clip);
      if (!shot) {
        idle(GONE);
        continue;
      }
      const from = Math.round((edit.over.from ?? 0) * fps);
      if (from >= shot.clip.duration) {
        idle("the part of the shot it was made for is not in the video any more");
        continue;
      }
      const frames = Math.min(shot.clip.duration - from, edit.over.seconds === undefined ? Infinity : Math.max(1, Math.round(edit.over.seconds * fps)));
      // The parts of a shot that was split have one each: where one part is left alone, only its own is drawn.
      const start = shot.clip.start + from;
      const twin = out.effects.findIndex((e) => e.shot?.clip.id === shot.clip.id && sameLook(e.edit, edit) && e.startFrame < start + frames && start < e.startFrame + e.durationFrames);
      if (twin >= 0) {
        const other = out.effects[twin].edit;
        const own = (e: EffectEdit) => "clip" in e.over && e.over.clip.clipId === shot.clip.id;
        if (own(other) || !own(edit)) {
          idle(DOUBLE);
          continue;
        }
        out.effects.splice(twin, 1);
        out.idle.push({ edit: other, why: DOUBLE });
      }
      out.effects.push({ edit, shot, startFrame: shot.clip.start + from, durationFrames: frames });
    } else {
      const ids = (doc.storyboard?.scenes ?? []).map((s) => s.id);
      const range = "scenes" in edit.over ? [ids.indexOf(edit.over.scenes.from), ids.indexOf(edit.over.scenes.to)] : null;
      if (range && (range[0] < 0 || range[1] < range[0])) {
        idle(NO_SCENE);
        continue;
      }
      const spans = range ? ids.slice(range[0], range[1] + 1).flatMap((id) => sceneSpan(doc, id) ?? []) : shots.map((s) => ({ start: s.clip.start, end: s.clip.start + s.clip.duration }));
      if (spans.length === 0) {
        idle("there is no picture there");
        continue;
      }
      const start = Math.min(...spans.map((s) => s.start));
      out.effects.push({ edit, shot: null, startFrame: start, durationFrames: Math.max(...spans.map((s) => s.end)) - start });
    }
  }
  out.transitions = [...cuts.values()].sort((a, b) => a.into.clip.start - b.into.clip.start);
  return out;
}

/** The clip ids of a production that show its plain background, which an effect on a scene or the whole video leaves alone. */
export function backgroundClips(doc: Pick<Production, "timeline" | "media">): Set<string> {
  const plain = new Set(doc.media.filter((m) => m.role === "image" && m.label === BACKGROUND_LABEL).map((m) => m.mediaId));
  return new Set(doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.kind === "still" && c.frameUs === undefined && plain.has(c.mediaId)).map((c) => c.id)));
}

/** How far a video can be shown beyond a cut without meeting another shot, black or its end, in microseconds. */
export type FilmHandles = ReadonlyMap<string, number>;
export const handleKey = (mediaId: string, side: "after" | "before", us: number): string => `${mediaId} ${side} ${us}`;

/** The source times beyond which a video's transitions would show more film. */
export function handlesNeeded(doc: Pick<Production, "timeline" | "storyboard" | "format">): Array<{ key: string; mediaId: string; side: "after" | "before"; us: number }> {
  const need = (clip: PictureClip | undefined, side: "after" | "before") => {
    if (clip?.kind !== "video") return [];
    const us = side === "after" ? clip.source.outUs : clip.source.inUs;
    return [{ key: handleKey(clip.source.mediaId, side, us), mediaId: clip.source.mediaId, side, us }];
  };
  const all = findEdits(doc).transitions.filter((t) => t.edit.recipe.mix.shape !== "cut").flatMap((t) => [...need(t.after?.clip, "after"), ...need(t.into.clip, "before")]);
  return [...new Map(all.map((n) => [n.key, n])).values()];
}
