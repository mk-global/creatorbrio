/**
 * What a brand's videos teach about its motion graphics (#531): two videos in
 * which the person did the same to the graphics chosen for them say how the
 * next one should start. It is worked out from the videos each time and stored
 * nowhere, so an edit that is undone, or a video that is gone, teaches
 * nothing. Pure.
 *
 * A video has one say in each thing, however often the person changed it
 * there, and none when they changed it both ways. A say is a step from what
 * the video was made with, or as far from the design as they went, so two
 * videos that are put back where they were take a preference away again. What
 * a graphic says and when it is shown teach nothing, nor do those a person
 * placed, except that a kind they put their own in place of is not unwanted.
 */
import { GRAPHIC_KINDS, GRAPHIC_PACES, GRAPHIC_SIZES, type GraphicKind, type LearnedPreference } from "@/types/playbook";
import type { Clip, PlannedGraphic, Production } from "@/types/production";
import { PACE_SPEED } from "@/lib/video-playbook";
import { isPlanned, sceneSpan } from "@/lib/video/production/scene-span";
import { MOTION } from "./capability";
import { covers } from "./coverage";
import type { LibraryGraphic } from "./library-types";

type Video = Pick<Production, "id" | "name" | "createdAt" | "format" | "brief" | "storyboard" | "timeline">;

/** A smaller change of a speed or a size is a correction of that one graphic, not a preference. */
const LEAST = 0.05;
type Way = -1 | 0 | 1;
const wayOf = (was: number, now: number): Way => (now / was >= 1 + LEAST - 1e-9 ? 1 : now / was <= 1 - LEAST + 1e-9 ? -1 : 0);

/** A speed or a size as it was designed, as it was chosen for the video and as the person left it. */
interface Change {
  designed: number;
  was: number;
  now: number;
}

/**
 * The choice a video's changes ask for: at least the one next to `made`, which
 * the video was made with, and as far as every one of them went. Null when
 * there were none or they went both ways.
 */
function stepped<T extends string>(choices: readonly [T, T, T], made: T | undefined, changes: readonly Change[]): T | null {
  const own = changes.filter(({ was, now }) => wayOf(was, now) !== 0);
  const [way, other] = new Set(own.map(({ was, now }) => wayOf(was, now)));
  if (way === undefined || other !== undefined) return null;
  const next = (made === undefined ? 0 : choices.indexOf(made) - 1) + way;
  const left = own.map(({ designed, now }) => wayOf(designed, now));
  const at = way > 0 ? Math.max(next, Math.min(...left)) : Math.min(next, Math.max(...left));
  return choices[Math.min(2, Math.max(0, at + 1))];
}

const chosen = (video: Video): PlannedGraphic[] => video.storyboard?.structure?.graphics ?? [];
/** The graphics the person changed and kept, as they were chosen and as they are now. */
const changed = (video: Video) => chosen(video).flatMap(({ graphic, changed, removed }) => (changed?.graphic && !removed ? [{ was: graphic, now: changed.graphic }] : []));

function paceOf(video: Video) {
  const made = video.brief.playbook?.graphics?.pace;
  return stepped(GRAPHIC_PACES, made, changed(video).map(({ was, now }) => ({ designed: was.speed / PACE_SPEED[made ?? "as-designed"], was: was.speed, now: now.speed })));
}
/** One that fills the picture has no size to prefer. */
const sizeOf = (video: Video) =>
  stepped(GRAPHIC_SIZES, video.brief.playbook?.graphics?.size, changed(video).flatMap(({ was, now }) => (covers(was, video.format) ? [] : [{ designed: 1, was: was.place.scale, now: now.place.scale }])));

const clipsOf = (video: Video): Clip[] => video.timeline.tracks.flatMap((t) => [...t.clips]);
/** Whether the person put a graphic of their own where a deleted one was: in its scene, or anywhere once that is gone. */
function replaced(video: Video, { fromLineId }: PlannedGraphic): boolean {
  const scene = video.storyboard?.scenes.find((s) => s.scriptLineIds.includes(fromLineId));
  const span = scene ? sceneSpan(video, scene.id) : null;
  return clipsOf(video).some((c) => c.kind === "graphics" && c.capability.id === MOTION.id && !isPlanned(c) && (!span || (c.start < span.end && c.start + c.duration > span.start)));
}
/** Whether the person deleted every graphic of a kind the video showed; null when it showed none, or when they put their own in place of one. */
function deletedAll(video: Video, kind: GraphicKind): boolean | null {
  const shown = new Set(clipsOf(video).map((c) => c.id));
  const own = chosen(video).filter((g) => g.kind === kind && (g.removed || shown.has(g.id)));
  if (own.some((g) => !g.removed)) return false;
  return own.length === 0 || own.some((g) => replaced(video, g)) ? null : true;
}

/** What the newest two that have a say agree on, with their names. */
function agreed<S, T>(sources: readonly S[], sayOf: (source: S) => T | null, nameOf: (source: S) => string): { value: T; from: [string, string] } | null {
  const said: Array<{ value: T; name: string }> = [];
  for (const source of sources) {
    try {
      const value = sayOf(source);
      if (value !== null) said.push({ value, name: nameOf(source) });
    } catch {
      // A damaged one says nothing, and stops no other.
    }
    if (said.length === 2) return said[0].value === said[1].value ? { value: said[0].value, from: [said[0].name, said[1].name] } : null;
  }
  return null;
}

const newestFirst = <T extends { createdAt: string; id: string }>(all: readonly T[]): T[] => [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));

/** What `videos`, all of one brand, and the library's graphics that brand can use teach. */
export function learnedGraphics(videos: readonly Video[], library: readonly LibraryGraphic[] = []): LearnedPreference[] {
  const newest = newestFirst(videos);
  const nameOf = (video: Video) => video.name;
  const learned: LearnedPreference[] = [];
  const [pace, size] = [agreed(newest, paceOf, nameOf), agreed(newest, sizeOf, nameOf)];
  // Two videos put back to how graphics are designed ask for nothing.
  if (pace && pace.value !== "as-designed") learned.push({ setting: "pace", ...pace });
  if (size && size.value !== "as-designed") learned.push({ setting: "size", ...size });
  for (const kind of GRAPHIC_KINDS) {
    const deleted = agreed(newest, (video) => deletedAll(video, kind), nameOf);
    if (deleted?.value) learned.push({ setting: "kinds", kind, value: "never", from: deleted.from });
  }
  // The newest graphic of each video something was learned from.
  const references = new Set<string>();
  const studied = newestFirst(library).filter(({ learnedFrom: from }) => from && !references.has(from.referenceId) && references.add(from.referenceId));
  const energy = agreed(studied, (g) => g.editorial.energy, (g) => g.learnedFrom!.name);
  if (energy) learned.push({ setting: "energy", ...energy });
  return learned;
}
