/**
 * Where the plan's motion graphics are in a narrated scene (#531): when each
 * is shown, for how long, and clear of what else is on screen. Worked out again
 * by every pass from the plan and the scene's take, so a graphic stays with
 * the words it is about when they are said again. Pure.
 *
 * A graphic is complete on the words it lands on, and shown for long enough
 * to be read. Two never overlap: one ends where the next begins, or begins
 * earlier. One that hides the film hides the captions with it; one over the
 * film moves up from the captions said meanwhile. What a person changed is
 * placed first and as they left it. One there is no place for is left out and
 * said to be; the plan keeps it.
 */
import { captionBox, type TimedCaptions } from "@/lib/video/capabilities/captions";
import { unit } from "@/lib/video/capabilities/emit";
import { coverage } from "@/lib/video/motion/coverage";
import { readMotionGraphic } from "@/lib/video/motion/design";
import { layOut, layoutFor, type LaidNode } from "@/lib/video/motion/layout";
import { drawnBox, fillsCanvas, wordArea } from "@/lib/video/motion/measure";
import { TimeMap } from "@/lib/video/motion/timing";
import { MOTION_LIMITS, type MotionGraphic } from "@/lib/video/motion/types";
import { spokenWords } from "@/lib/video/production/narration";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { entryShown } from "@/lib/video/production/planned-graphics";
import type { OutputFormat, PlannedGraphic, Production, Scene } from "@/types/production";
import type { DesiredClip } from "./materialize";
import { namedBy } from "./people-on-screen";
import type { LineTime } from "./picture-layout";
import type { Finding } from "./types";

/** The least time a text can be read in, and what each of its words takes, in seconds: the narrator is speaking meanwhile. */
export const READ = { least: 0.8, word: 0.3 } as const;
/** How long a graphic stands still at least between its opening and its closing, in seconds. */
const LEAST_STILL = 0.5;
/** The space between a graphic over the film and the captions, on a canvas whose shorter side is 1080. */
export const CLEAR_OF_CAPTIONS = 24;

/** A narrated line of a scene, with the frame each of its words is said at, counted from the scene's start. */
export interface SaidLine extends LineTime {
  lineId: string;
  text: string;
  words: readonly number[];
}

/** A graphic of the plan as it is shown now, with what the person changed of it. */
export interface ShownGraphic {
  entry: PlannedGraphic;
  graphic: MotionGraphic;
}

/** A graphic's clip, in frames from its scene's start. */
export interface PlacedGraphic {
  id: string;
  start: number;
  duration: number;
  plannedAt: number;
  graphic: MotionGraphic;
}

export interface SceneShown {
  format: Pick<OutputFormat, "width" | "height" | "fps">;
  frames: number;
  said: readonly SaidLine[];
  /** What else the scene shows, from frame 0 (`desiredClips`), and the media of the brand background. */
  clips: ReadonlyArray<{ trackId: string; clip: DesiredClip }>;
  backgroundId: string;
  /** Who can be named over the film and when each is seen alone (#602): a label with one of these names goes with the shot that shows them. Absent where names go with their lines. */
  people?: PeopleSeen;
  /** The graphics are the only pictures (#615): one that fills the canvas stays until the next line begins, so that a plain background never shows between two. */
  stay?: true;
}

/** The people of the films a scene shows, by name, and the times one of them is alone on screen. */
export interface PeopleSeen {
  known: readonly string[];
  alone: ReadonlyArray<LineTime & { who: string }>;
}
/** The kinds of graphic that say who is seen, when they leave the film in view. */
const NAMES: readonly string[] = ["lower-third", "character"];
/** A plain background seen for less than this between two graphics reads as a flash, in seconds (#615). */
const FLASH = 3;
/** How long after its lines a name still introduces somebody, in seconds. Later the viewer knows who it is. */
const INTRODUCES = 6;

export interface GraphicsLayout {
  placed: PlacedGraphic[];
  /** Those there is no place for, with why. */
  left: Array<{ name: string; why: string }>;
}

/** The plan's graphics about a scene's lines, in the order chosen. */
export const plannedIn = (doc: Production, scene: Scene): PlannedGraphic[] => (doc.storyboard?.structure?.graphics ?? []).filter((g) => scene.scriptLineIds.includes(g.fromLineId));

/** Those of a scene's graphics that may be shown now, as the person changed them: none they deleted, and none whose lines no longer bear it out. */
export function shownGraphics(doc: Production, scene: Scene, ok: ReadonlySet<string>): ShownGraphic[] {
  return plannedIn(doc, scene).flatMap((entry) => {
    const read = readMotionGraphic(entry.changed?.graphic ?? entry.graphic);
    return !entry.removed && read.ok && entryShown(doc, entry, read.value, ok).shown ? [{ entry, graphic: read.value }] : [];
  });
}

/** Every text and number of a graphic: how many words it has, and between which seconds of the clip they can be read. */
function texts(nodes: readonly LaidNode[], time: TimeMap): Array<{ words: number; from: number; to: number }> {
  const found: Array<{ words: number; from: number; to: number }> = [];
  const walk = (node: LaidNode, shown: number, gone: number) => {
    const { layer, delay } = node;
    let [from, to] = [shown, gone];
    for (const track of layer.tracks ?? []) {
      if ((track.prop !== "opacity" && track.prop !== "reveal") || track.loop) continue;
      // On its way from one key to the next, or, held, all at once at the next.
      const leaves = (i: number) => time.later(track.keys[track.keys[i + 1][2] === "hold" ? i + 1 : i][0], delay);
      const appears = track.keys.findIndex((k) => k[1] > 0);
      if (appears > 0) from = Math.max(from, leaves(appears - 1));
      const last = track.keys.findLastIndex((k) => k[1] > 0);
      if (last >= 0 && last < track.keys.length - 1) to = Math.min(to, leaves(last));
    }
    if (node.text) {
      const motion = layer.type === "text" ? layer : null;
      if (motion?.reveal) from = Math.max(from, time.later(motion.reveal.at, delay));
      const words = node.text.lines.reduce((sum, line) => sum + line.split(" ").filter(Boolean).length, 0);
      if (words > 0) found.push({ words, from, to: Math.min(to, motion?.exit ? time.later(motion.exit.at, delay) : Infinity) });
    }
    for (const child of node.children) walk(child, from, to);
  };
  for (const node of nodes) walk(node, 0, time.at(time.closing));
  return found;
}

/** The shortest a graphic can be shown for its words to be read, each and together, in seconds; Infinity when no length is enough. */
export function shortestSeconds(graphic: MotionGraphic, canvas: { width: number; height: number }): number {
  const { design, speed } = graphic;
  const nodes = layOut(graphic, layoutFor(canvas)).order.map((o) => o.node);
  const least = (design.intro + design.outro) / speed + LEAST_STILL;
  for (let seconds = least; seconds <= Math.max(least, MOTION_LIMITS.duration.max); seconds += 0.1) {
    const all = texts(nodes, new TimeMap(design, seconds, speed));
    const together = Math.max(0, ...all.map((t) => t.to)) - Math.min(Infinity, ...all.map((t) => t.from));
    if (all.every((t) => t.to - t.from >= Math.max(READ.least, READ.word * t.words)) && (all.length === 0 || together >= READ.word * all.reduce((sum, t) => sum + t.words, 0))) return seconds;
  }
  return Infinity;
}

/** A word as it is compared: without case or punctuation. */
const plain = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The frame the words a graphic lands on are said at, or null when its lines do not say them. */
function landing(said: readonly SaidLine[], landsOn: string | undefined): number | null {
  const words = said.flatMap((line) => spokenWords(line.text).map((word, i) => ({ word: plain(word), at: line.words[i] }))).filter((w) => w.word);
  const wanted = spokenWords(landsOn ?? "").map(plain).filter(Boolean);
  if (wanted.length === 0) return null;
  return words.find((_, i) => wanted.every((w, j) => words[i + j]?.word === w))?.at ?? null;
}

interface Wanted {
  shown: ShownGraphic;
  /** Where automatic production would start it, and where it is wanted: moved from there by the person, or there. */
  at: number;
  start: number;
  length: number;
  least: number;
  /** The first frame it may start at. */
  earliest: number;
  theirs: boolean;
}

/** The first and last of a graphic's lines among those the scene says, or null when it does not say them. */
function linesOf({ entry }: ShownGraphic, said: SceneShown["said"]): [number, number] | null {
  const [first, last] = [entry.fromLineId, entry.toLineId].map((id) => said.findIndex((l) => l.lineId === id));
  return first < 0 || last < first ? null : [first, last];
}

/** When a graphic is wanted, and how long, as it was chosen: how a person changed its look or words moves nothing. Null when its lines are not narrated in the scene, and for a name nobody is seen alone under for long enough soon after it is said. */
function wantedAt(shown: ShownGraphic, { said, format: { fps, ...canvas }, people, stay, frames }: Pick<SceneShown, "said" | "format" | "people" | "stay"> & { frames?: number }): Wanted | null {
  const { entry } = shown;
  const { graphic } = entry;
  const lines = linesOf(shown, said);
  if (!lines) return null;
  const [first, last] = lines;
  const { design, speed } = graphic;
  const { from } = said[first];
  const lands = landing(said.slice(first, last + 1), entry.landsOn);
  const at = lands === null ? from : Math.max(from, lands - Math.round((design.intro / speed) * fps));
  const { offset, duration } = entry.changed ?? {};
  const shortest = Math.ceil(shortestSeconds(graphic, canvas) * fps - 1e-6);
  const whose = people && entry.changed === undefined && NAMES.includes(entry.kind) && !coverage(graphic, { durationFrames: Math.round((design.duration / speed) * fps), fps, canvas }) ? namedBy(graphic, people.known) : [];
  if (people && whose.length > 0) {
    // It comes with the first shot that shows them, a shot already there when the line begins last, and leaves with it.
    const times = people.alone.filter((t) => whose.includes(t.who)).map((t) => ({ from: Math.max(t.from, from), to: t.to, whole: t.from >= from })).filter((t) => t.to - t.from >= shortest && t.from <= said[last].to + INTRODUCES * fps);
    const shot = times.find((t) => t.whole) ?? times[0];
    return shot ? { shown, at: shot.from, start: shot.from, length: Math.min(shot.to - shot.from, Math.max(shortest, Math.round((design.duration / speed) * fps))), least: shortest, earliest: shot.from, theirs: false } : null;
  }
  // Never too short to be read, unless the person made it so.
  const least = duration === undefined ? shortest : Math.max(Math.ceil(MOTION_LIMITS.duration.min * fps), Math.min(duration, shortest));
  const own = Math.round((design.duration / speed) * fps);
  const stays = stay && coverage(graphic, { durationFrames: own, fps, canvas }) ? Math.min((said[last + 1]?.from ?? frames ?? said[last].to) - at, MOTION_LIMITS.duration.max * fps) : 0;
  return {
    shown,
    at,
    start: Math.max(0, at + (offset ?? 0)),
    length: Math.max(least, duration ?? Math.max(stays, Math.min(said[last].to - from, own))),
    least,
    earliest: offset === undefined ? from : 0,
    theirs: entry.changed !== undefined,
  };
}

/** The frames of its scene a graphic can be on screen in: it may begin earlier or end sooner for the others, never outside these. It may outlast its lines. One a person moved begins where they put it, or as much earlier as it takes to be read before the next. */
export function reachOf(entry: PlannedGraphic, scene: Pick<SceneShown, "said" | "format" | "people">): { from: number; to: number } | null {
  const wanted = wantedAt({ entry, graphic: entry.graphic }, scene);
  return wanted && { from: entry.changed?.offset === undefined ? wanted.earliest : Math.max(0, wanted.start - wanted.least), to: wanted.start + wanted.length };
}

/**
 * By which frame each of these must be over for the next to begin: when that one is wanted, or as much earlier as it has
 * to begin to be read before the one after it.
 */
function endings(wanted: readonly Wanted[], frames: number): Map<Wanted, number> {
  let next = frames;
  return new Map(
    wanted.toReversed().map((w) => {
      const until = next;
      const start = Math.min(w.start, until - w.least);
      next = start >= w.earliest ? start : w.start;
      return [w, until];
    })
  );
}

/** A graphic's place among those already placed, ending by `until`: where it is wanted, or earlier when it is too short there. A person's may also go after what it would lie on. */
function fit(w: Wanted, placed: readonly PlacedGraphic[], until: number): { start: number; duration: number } | null {
  const before = Math.max(w.earliest, ...placed.filter((p) => p.start <= w.start).map((p) => p.start + p.duration));
  if (before > w.start && !w.theirs) return null;
  const end = Math.min(until, ...placed.filter((p) => p.start > w.start).map((p) => p.start));
  const start = Math.max(before, Math.min(w.start, end - w.least));
  const duration = Math.min(w.length, end - start);
  return duration >= w.least ? { start, duration } : null;
}

/** A graphic over the film moved up from the captions said while it is shown; null when there is not the room. */
function clearOfCaptions(graphic: MotionGraphic, { start, duration }: { start: number; duration: number }, { clips, format }: SceneShown): MotionGraphic | null {
  const captions = clips.find((c) => c.trackId === STUDIO_TRACKS.captions)?.clip;
  const drawn = drawnBox(graphic, format);
  if (!drawn || captions?.kind !== "graphics") return graphic;
  const params = captions.capability.params as unknown as Pick<TimedCaptions, "preset" | "position"> & { cues: Array<{ start: number; end: number; text: string }> };
  const [from, to] = [start - captions.start, start + duration - captions.start];
  const box = captionBox(format, params, params.cues.filter((cue) => cue.start < to && cue.end > from));
  const gap = unit(format, CLEAR_OF_CAPTIONS);
  if (!box || drawn.bottom <= box.top - gap || drawn.top >= box.bottom + gap) return graphic;
  // What it lays over the whole film would move with it, and leave an edge of the picture bare.
  if (fillsCanvas(graphic, format)) return null;
  // In tenths of a percent of the canvas's height.
  const up = Math.ceil(((drawn.bottom - box.top + gap) / format.height) * 1000) / 10;
  if (drawn.top - (up / 100) * format.height < wordArea(format, false).top) return null;
  return { ...graphic, place: { ...graphic.place, y: Math.round((graphic.place.y - up) * 10) / 10 } };
}

/** The graphic as it can be shown at its place, or why it cannot be. */
function overWhatIsShown({ entry, graphic }: ShownGraphic, at: { start: number; duration: number }, scene: SceneShown): { graphic: MotionGraphic } | { why: string } {
  const { fps, ...canvas } = scene.format;
  if (coverage(graphic, { durationFrames: at.duration, fps, canvas })) return { graphic };
  // Where the person put it, it stays.
  if (entry.changed?.placed) return { graphic };
  const bare = scene.clips.some(({ trackId, clip }) => trackId === STUDIO_TRACKS.images && clip.kind === "still" && clip.mediaId === scene.backgroundId && clip.start < at.start + at.duration && clip.start + clip.duration > at.start);
  if (bare) return { why: "there is no film behind it when its lines are said" };
  const clear = clearOfCaptions(graphic, at, scene);
  return clear ? { graphic: clear } : { why: "it would lie over the captions" };
}

/** Lays a scene's graphics out: the person's first, then the others in the order they are wanted; of two that need the same time, the later is left out. */
export function placeGraphics(shown: readonly ShownGraphic[], scene: SceneShown): GraphicsLayout {
  const wanted = shown.flatMap((s) => wantedAt(s, scene) ?? []).sort((a, b) => a.start - b.start);
  const theirs = wanted.filter((w) => w.theirs);
  const [amongAll, amongTheirs] = [endings(wanted, scene.frames), endings(theirs, scene.frames)];
  const placed: PlacedGraphic[] = [];
  const left: GraphicsLayout["left"] = scene.people ? shown.filter((s) => !wanted.some((w) => w.shown === s) && linesOf(s, scene.said) !== null).map((s) => ({ name: s.graphic.from?.name ?? "without a name", why: "nobody of that name is seen alone for long enough to read it" })) : [];
  for (const group of [theirs, wanted.filter((w) => !w.theirs)]) {
    for (const w of group) {
      const { entry, graphic } = w.shown;
      // One the person moved or gave a length is not moved or cut for one that is not theirs; any other is, so that changing how one looks takes no other away.
      const timed = entry.changed?.offset !== undefined || entry.changed?.duration !== undefined;
      const ends = [timed ? undefined : amongAll.get(w), amongTheirs.get(w), scene.frames];
      const at = ends.reduce<ReturnType<typeof fit>>((found, until) => found ?? (until === undefined ? null : fit(w, placed, until)), null);
      const over = at ? overWhatIsShown(w.shown, at, scene) : { why: "there is not enough time for it to be read where its lines are said" };
      // What a person changed is never taken away for how it looks: they saw it there.
      const drawn = "graphic" in over ? over.graphic : at && w.theirs ? graphic : null;
      if (at && drawn) placed.push({ id: entry.id, ...at, plannedAt: w.at, graphic: drawn });
      else if ("why" in over) left.push({ name: graphic.from?.name ?? "without a name", why: over.why });
    }
  }
  placed.sort((a, b) => a.start - b.start);
  if (scene.stay) {
    // One that begins a little into its line follows the one before it directly.
    for (const [i, next] of placed.slice(1).entries()) {
      const gap = next.start - placed[i].start - placed[i].duration;
      const untouched = wanted.some((w) => w.shown.entry.id === placed[i].id && !w.theirs);
      if (untouched && gap > 0 && gap <= FLASH * scene.format.fps && coverage(placed[i].graphic, { durationFrames: placed[i].duration, fps: scene.format.fps, canvas: scene.format })) placed[i].duration += gap;
    }
  }
  return { placed, left };
}

/** What is said of a graphic that has no place in its scene now. */
export const notShownFinding = (sceneId: string, { name, why }: GraphicsLayout["left"][number]): Finding => ({
  code: "graphic_not_shown",
  severity: "info",
  sceneId,
  message: `the motion graphic "${name}" is not shown, because ${why}; it stays in the plan and is shown once it has a place`,
});
