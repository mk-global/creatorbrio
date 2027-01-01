/**
 * Keeps transitions and effects on their shot when the shot itself is cut
 * (#615). An edit knows its shot by the film it shows, which is how it finds a
 * clip that was made again; a trim or a split changes that film, so what the
 * edit is about is told anew here, by the operation that changes it. Pure.
 */
import type { EffectEdit, EffectRecipe, PictureChannels, PictureEdit, PictureKey } from "@/types/picture";
import type { Production } from "@/types/production";
import { LIMITS } from "@/lib/video/production/limits";
import { channelAt, RECIPE_LIMITS } from "./recipe";
import { anchorOf, findShot, shotsOf, type PictureClip } from "./resolve";

/** The shortest an effect is stored as; the clip it lies on ends it anyway. */
const LEAST_SECONDS = 0.1;

type Doc = Pick<Production, "timeline" | "format">;

/** The edits that lie on one clip and on nothing else, found before the clip is changed. */
export function editsOn(doc: Doc, clipId: string): Set<string> {
  const edits = doc.timeline.picture ?? [];
  if (edits.length === 0) return new Set();
  const shots = shotsOf(doc as Production);
  const about = (e: PictureEdit) => (e.kind === "transition" ? ("clip" in e.into ? e.into.clip : null) : "clip" in e.over ? e.over.clip : null);
  return new Set(edits.flatMap((e) => (about(e) && findShot(shots, about(e)!)?.clip.id === clipId ? [e.id] : [])));
}

/** The frames of its clip an effect has, `to` null when it goes on to the clip's end. */
const framesOf = (over: { from?: number; seconds?: number }, fps: number): { from: number; to: number | null } => {
  const from = Math.round((over.from ?? 0) * fps);
  return { from, to: over.seconds === undefined ? null : from + Math.max(1, Math.round(over.seconds * fps)) };
};
const overOf = (clip: PictureClip, from: number, to: number | null, fps: number): EffectEdit["over"] => ({ clip: anchorOf(clip), ...(from > 0 ? { from: from / fps } : {}), ...(to === null ? {} : { seconds: Math.max(LEAST_SECONDS, (to - from) / fps) }) });

/** After a trim that took `gone` frames from the clip's beginning (fewer than none: gave it more). An effect whose part was cut away goes with it. */
export function followTrim(doc: Doc, on: ReadonlySet<string>, clip: PictureClip, gone: number): void {
  if (on.size === 0) return;
  const { fps } = doc.format;
  doc.timeline.picture = doc.timeline.picture!.flatMap((e): PictureEdit[] => {
    if (!on.has(e.id)) return [e];
    if (e.kind === "transition") return [{ ...e, into: { clip: anchorOf(clip) } }];
    const was = framesOf(e.over as { from?: number }, fps);
    // One from the shot's first frame stays from its first.
    const from = was.from === 0 ? 0 : Math.max(0, was.from - gone);
    const to = was.to === null ? null : Math.min(clip.duration, was.to - gone);
    return from >= clip.duration || (to !== null && to <= from) ? [] : [{ ...e, over: overOf(clip, from, to === clip.duration ? null : to, fps) }];
  });
  if (doc.timeline.picture.length === 0) delete doc.timeline.picture;
}

/** The part of a channel from `a` to `b`, moving as it did; a curve that is cut through is followed in short straight steps. */
function partOf(track: number | PictureKey[], a: number, b: number): number | PictureKey[] {
  if (typeof track === "number") return track;
  if (b <= a) return channelAt(track, 0, a);
  const key = (t: number, ease?: PictureKey["ease"]): PictureKey => ({ t: t >= b ? 1 : Math.min(1, (t - a) / (b - a)), v: channelAt(track, 0, t), ...(ease ? { ease } : {}) });
  const stops = [a, ...track.map((k) => k.t).filter((t) => t > a && t < b), b];
  const part = (steps: number) =>
    stops.flatMap((to, i): PictureKey[] => {
      if (i === 0) return [key(a)];
      const from = stops[i - 1];
      const next = track.findIndex((k) => k.t > from);
      // Before the first key and after the last nothing moves.
      const ease = next > 0 ? track[next].ease : undefined;
      if (!ease || ease === "linear" || ease === "hold" || (track[next].t === to && track[next - 1].t === from)) return [key(to, ease)];
      return Array.from({ length: steps }, (_, n) => key(from + ((to - from) * (n + 1)) / steps));
    });
  const close = part(4);
  return close.length <= RECIPE_LIMITS.keys ? close : part(1).slice(0, RECIPE_LIMITS.keys);
}
/** What an effect does from `a` to `b` of its time, as an effect of its own that neither comes nor leaves where it was cut. */
export const recipePart = (recipe: EffectRecipe, a: number, b: number): EffectRecipe => ({
  ...recipe,
  ...(a > 0 ? { comes: 0 } : {}),
  ...(b < 1 ? { leaves: 0 } : {}),
  layer: { ...recipe.layer, channels: Object.fromEntries(Object.entries(recipe.layer.channels).map(([name, track]) => [name, partOf(track, a, b)])) as PictureChannels },
});

/** Two parts of one effect as one again, the first of them `share` of the time. */
export function recipeJoined(first: EffectRecipe, second: EffectRecipe, share: number): EffectRecipe {
  const channel = (a: number | PictureKey[], b: number | PictureKey[] | undefined): number | PictureKey[] => {
    if (b === undefined || (typeof a === "number" && a === b)) return a;
    const keys = (track: number | PictureKey[]): PictureKey[] => (typeof track === "number" ? [{ t: 0, v: track }, { t: 1, v: track }] : track);
    const [left, right] = [keys(a).map((k) => ({ ...k, t: k.t * share })), keys(b).map((k) => ({ ...k, t: Math.min(1, share + k.t * (1 - share)) }))];
    const joined = [...left, ...right.filter((k) => k.t > left[left.length - 1].t)];
    return joined.length <= RECIPE_LIMITS.keys ? joined : a;
  };
  return { ...first, leaves: second.leaves, layer: { ...first.layer, channels: Object.fromEntries(Object.entries(first.layer.channels).map(([name, track]) => [name, channel(track, second.layer.channels[name])])) as PictureChannels } };
}

/** After a clip became two that show the same film: a transition stays on the cut it was put on, and an effect goes on across the new one as if it were not there. */
export function followSplit(doc: Doc, on: ReadonlySet<string>, left: PictureClip, right: PictureClip): void {
  if (on.size === 0) return;
  const { fps } = doc.format;
  const whole = left.duration + right.duration;
  const room = LIMITS.count.pictureEdits - doc.timeline.picture!.length;
  let made = 0;
  doc.timeline.picture = doc.timeline.picture!.flatMap((e): PictureEdit[] => {
    if (!on.has(e.id)) return [e];
    if (e.kind === "transition") return [{ ...e, into: { clip: anchorOf(left) } }];
    const was = framesOf(e.over as { from?: number }, fps);
    const to = Math.min(whole, was.to ?? whole);
    const first = { ...e, over: overOf(left, was.from, to >= left.duration ? null : to, fps) };
    const second = { ...e, over: overOf(right, Math.max(0, was.from - left.duration), to === whole ? null : to - left.duration, fps) };
    if (to <= left.duration) return [first];
    if (was.from >= left.duration) return [second];
    if (made >= room) return [first];
    const [frames, n] = [Math.max(1, to - was.from - 1), left.duration - was.from];
    return [{ ...first, recipe: recipePart(e.recipe, 0, (n - 1) / frames) }, { ...second, id: `look-${right.id.slice(-50)}-${++made}`, recipe: recipePart(e.recipe, n / frames, 1) }];
  });
}
