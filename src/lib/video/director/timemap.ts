/**
 * When each moment of the video is, once its narration takes another time
 * (#622). Only the narration changes its pace; everything else goes along with
 * the moment it is at. Because moments never change their order, clips that
 * met still meet, and no two can come to lie over each other.
 */
import type { ProductionOp } from "@/lib/video/production/changes";
import { captionTexts } from "@/lib/video/production/caption-source";
import type { Clip, JsonValue, Keyframe } from "@/types/production";
import { clipInWords, clipsOf } from "./describe";
import { endOf, type Draft } from "./draft";

export type MomentPair = readonly [was: number, now: number];

/** Values between known pairs, in step with them; outside them as far away as before. */
export function between(pairs: readonly MomentPair[], at: number): number {
  const next = pairs.findIndex(([was]) => was >= at);
  if (next === 0) return pairs[0][1] - (pairs[0][0] - at);
  if (next < 0) return pairs.length === 0 ? at : pairs[pairs.length - 1][1] + at - pairs[pairs.length - 1][0];
  const [[a, x], [b, y]] = [pairs[next - 1], pairs[next]];
  return b === at ? y : x + ((at - a) * (y - x)) / (b - a);
}

/** Pairs in order, without those that would turn time back. */
export function inOrder(pairs: readonly MomentPair[]): MomentPair[] {
  const out: MomentPair[] = [];
  for (const pair of pairs) {
    const last = out[out.length - 1];
    if (!last || (pair[0] > last[0] && pair[1] >= last[1])) out.push(pair);
  }
  return out;
}

export class TimeMap {
  private pairs: MomentPair[] = [[0, 0]];
  /** Moments from which everything is a frame later. */
  private later: number[] = [];

  at(frame: number): number {
    return Math.round(between(this.pairs, frame)) + this.later.filter((from) => from <= frame).length;
  }

  /** Gives a stretch another length, the later ones after the earlier; `inner` are moments inside it, counted from its beginning. */
  stretch(from: number, to: number, length: number, inner: readonly MomentPair[] = []): void {
    const start = this.at(from);
    this.pairs = inOrder([...this.pairs, [from, start], ...inner.filter(([was, now]) => was > 0 && from + was < to && now <= length).map(([was, now]) => [from + was, start + now] as const), [to, start + length]]);
  }

  /** Once every stretch is given: what was at two frames is not at one now, however short it was, so nothing is pressed into what follows it. */
  keepApart(frames: Iterable<number>): void {
    let last = -Infinity;
    for (const frame of [...new Set(frames)].sort((a, b) => a - b)) {
      if (this.at(frame) <= last) this.later.push(frame);
      last = this.at(frame);
    }
  }
}

type Cues = Array<{ start: number; end: number }>;
const cuesOf = (params: JsonValue): Cues | null => {
  const cues = (params as { cues?: unknown } | null)?.cues;
  return Array.isArray(cues) ? (cues as Cues) : null;
};

const QUIETER_DB = -60;
const heard = (clip: Clip) => clip.kind === "video" && (clip.audio?.gainDb ?? []).some((k) => k.value > QUIETER_DB);

/**
 * Takes every clip but `except` to its moment. Film, pictures, sound and
 * captions begin and end at theirs; a graphic that ends by itself, and not
 * with anything else, keeps its length. `lastsUs` is how long a recording is.
 */
export function goAlong(draft: Draft, time: TimeMap, { except, lastsUs, notes }: { except: ReadonlySet<string>; lastsUs: (mediaId: string) => number | undefined; notes: string[] }): void {
  const { fps } = draft.doc.format;
  const all = clipsOf(draft.doc).map(({ track, clip }) => ({ track: track.id, clip: structuredClone(clip) }));
  const edges = new Map<number, number>();
  for (const { clip } of all) for (const edge of [clip.start, endOf(clip)]) edges.set(edge, (edges.get(edge) ?? 0) + 1);
  const partEnds = new Map<string, number>();
  for (const { clip } of all) if (clip.sceneId !== undefined && clip.kind !== "audio") partEnds.set(clip.sceneId, Math.max(partEnds.get(clip.sceneId) ?? 0, endOf(clip)));
  for (const { track, clip } of all) {
    if (except.has(clip.id)) continue;
    const ops: ProductionOp[] = [];
    const start = time.at(clip.start);
    const captions = clip.kind === "graphics" && captionTexts(clip) !== null;
    let end = time.at(endOf(clip));
    if (clip.kind === "graphics" && !captions && edges.get(endOf(clip)) === 1) {
      const next = Math.min(...all.filter((o) => o.track === track && o.clip.start >= endOf(clip)).map((o) => time.at(o.clip.start)));
      end = Math.min(start + clip.duration, next, time.at(Math.max(partEnds.get(clip.sceneId ?? "") ?? Infinity, endOf(clip))));
    }
    let duration = Math.max(1, end - start);
    if (clip.kind === "video" || clip.kind === "audio") {
      const known = lastsUs(clip.source.mediaId);
      const most = known === undefined ? Infinity : Math.floor(((known - clip.source.inUs) * fps) / (1_000_000 * (clip.speed ?? 1)) + 0.01);
      if (duration > most && duration > clip.duration) {
        const has = Math.max(clip.duration, most);
        notes.push(`the recording of "${clip.id}" is over ${((duration - has) / fps).toFixed(2)} s before the place it ended at`);
        duration = has;
      }
    }
    if (duration !== clip.duration) {
      if (heard(clip)) notes.push(`"${clip.id}", film that is heard (${clipInWords(clip, false)}), lasts ${((duration - clip.duration) / fps).toFixed(2)} s ${duration > clip.duration ? "longer" : "less"}, because the narration it lies beside does: listen to its end`);
      ops.push({ op: "trimClip", clipId: clip.id, edge: "out", toFrame: clip.start + duration });
    }
    if (start !== clip.start) ops.push({ op: "moveClip", clipId: clip.id, start });
    const inside = (frame: number) => time.at(clip.start + frame) - start;
    const levels = clip.kind === "audio" ? clip.gainDb : clip.kind === "video" ? (clip.audio?.gainDb ?? []) : [];
    const moved = levels.reduce<Keyframe<number>[]>((out, k) => {
      const frame = inside(k.frame);
      return frame > duration || (out.length > 0 && frame <= out[out.length - 1].frame) ? out : [...out, { ...k, frame }];
    }, []);
    if (levels.length > 1 && moved.some((k, i) => k.frame !== levels[i].frame)) ops.push({ op: "setClipKeyframes", clipId: clip.id, property: "gainDb", keyframes: moved });
    const cues = clip.kind === "graphics" ? cuesOf(clip.capability.params) : null;
    if (captions && cues) {
      let free = 0;
      const timed = cues.flatMap((c) => {
        const from = Math.max(free, inside(c.start));
        const to = Math.max(from + 1, Math.min(duration, inside(c.end)));
        if (to > duration) return [];
        free = to;
        return [{ ...c, start: from, end: to }];
      });
      if (timed.length < cues.length) notes.push(`the captions "${clip.id}" have no room for all of their words any more`);
      if (JSON.stringify(timed) !== JSON.stringify(cues)) ops.push({ op: "setGraphicParams", clipId: clip.id, params: { ...(clip.capability.params as object), cues: timed } as unknown as JsonValue });
    }
    if (ops.length > 0) draft.follow(...ops);
  }
  for (const slot of draft.slots.values()) Object.assign(slot, { start: time.at(slot.start), end: time.at(slot.end) });
}

/** Moves everything that begins at `from` or later, which may also close a gap; a part around that moment gets longer or shorter. */
export function shift(draft: Draft, from: number, by: number): void {
  if (by === 0) return;
  for (const { clip } of clipsOf(draft.doc)) if (clip.start >= from) draft.follow({ op: "moveClip", clipId: clip.id, start: clip.start + by });
  for (const slot of draft.slots.values()) {
    if (slot.end > from) slot.end += by;
    if (slot.start >= from) slot.start += by;
  }
}
