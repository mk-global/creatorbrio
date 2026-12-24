/**
 * The measurement (#514): what is heard and what is seen at every frame of a
 * compiled plan. Each frame is asked at its middle and gets exactly one kind
 * of sound and one kind of picture, so overlapping clips and cuts cannot make
 * the parts add up to more or less than the video.
 */
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import { gainAt, mergeIntervals, type Interval } from "@/lib/video/render/audio-envelope";
import type { AudioSource, RenderPlan, VideoLayer } from "@/lib/video/render/plan";
import type { Run } from "./passages";
import type { PictureUseKey, SoundKey, UsageMedia } from "./types";

/**
 * A sound is heard while its gain (its own level, fades and ducking together)
 * is at least -50 dB. Film muted under narration is at -96 dB, while music
 * ducked under a voice is rarely below -30 dB, so nothing real sits between.
 */
export const HEARD_DB = -50;
const HEARD_GAIN = 10 ** (HEARD_DB / 20);
/** A gap between two words shorter than this is part of the speech; a longer one is a pause. */
export const WORD_GAP_US = 700_000;
/** How far apart picture and sound of one film may be and still be the film saying its words. */
const IN_STEP_US = 1_000_000;

export type PlanSlice = Pick<RenderPlan, "canvas" | "durationFrames" | "video" | "audio" | "graphics" | "inputs">;

const UNKNOWN: UsageMedia = { origin: "unknown", label: "Media" };

export interface Measured {
  sound: SoundKey[];
  picture: PictureUseKey[];
  overlapFrames: number;
  /** Which kinds rest on something not measured. */
  estimatedSound: ReadonlySet<SoundKey>;
  estimatedPicture: ReadonlySet<PictureUseKey>;
  /** Film on screen, and the film's words heard, as runs in timeline order. */
  sourceRuns: Run[];
  quoteRuns: Run[];
  /** Whether a title or other graphic is drawn at a frame; captions are not one. */
  graphicAt: Uint8Array;
  /** The clip in front at a frame, if any, and the clip whose words are heard. */
  pictureClip(frame: number): string | null;
  soundClip(frame: number): string | null;
  /** Whether a picture that may be see-through lies over film at a frame. */
  overlaidAt: Uint8Array;
  /** The person's own sound heard where neither the narrator nor the film speaks: nothing says whether it holds words. */
  ownSound: ReadonlySet<string>;
  /** Media heard without a transcript, with subtitle times, or see-through over film; and of unknown origin. */
  noTranscript: ReadonlySet<string>;
  subtitleTimes: ReadonlySet<string>;
  seeThrough: ReadonlySet<string>;
  unknown: ReadonlySet<string>;
}

/** Whether any moment of a sound is loud enough to be heard. */
export function everHeard(source: Pick<AudioSource, "envelope">): boolean {
  return source.envelope.some((p) => p.gain >= HEARD_GAIN);
}

/** When someone is speaking in a media: its words, with the short gaps between them. Read in source time, so a cut in a gap changes nothing. */
export function speechSpans(words: ReadonlyArray<{ startUs: number; endUs: number }>): Interval[] {
  const widened = words.map((w) => ({ startUs: w.startUs, endUs: Math.max(w.endUs, w.startUs + 1) + WORD_GAP_US - 1 }));
  return mergeIntervals(widened).map((s) => ({ startUs: s.startUs, endUs: s.endUs - WORD_GAP_US + 1 }));
}

const NARRATOR = 1;
const FILM_WORDS = 2;
const FILM_SOUND = 4;
const OTHER_SOUND = 8;

export function measure(plan: PlanSlice, media: ReadonlyMap<string, UsageMedia>): Measured {
  const { fps } = plan.canvas;
  const total = plan.durationFrames;
  const us = (frame: number) => framesToSourceSpanUs(frame, fps);
  const of = (mediaId: string) => media.get(mediaId) ?? UNKNOWN;
  const lasts = new Map(plan.inputs.map((i) => [i.mediaId, i.durationUs ?? Infinity]));
  const estimatedSound = new Set<SoundKey>();
  const estimatedPicture = new Set<PictureUseKey>();
  const [noTranscript, subtitleTimes, seeThrough, unknown] = [new Set<string>(), new Set<string>(), new Set<string>(), new Set<string>()];

  // -- sound
  const spansOf = new Map<string, Interval[] | null>();
  const ownHeard: { mediaId: string; from: number; to: number }[] = [];
  const heard = new Uint8Array(total);
  const speaking = new Int32Array(total).fill(-1);
  /** The source time a clip plays or shows at the middle of a frame. */
  const sourceAt = (clip: { sourceInUs?: number; startFrame: number }, frame: number) => (clip.sourceInUs ?? 0) + us(frame + 0.5) - us(clip.startFrame);
  plan.audio.forEach((source, index) => {
    if (!everHeard(source)) return;
    const { origin, speech } = of(source.mediaId);
    if (!spansOf.has(source.mediaId)) spansOf.set(source.mediaId, speech ? speechSpans(speech.words) : null);
    const spans = spansOf.get(source.mediaId)!;
    const speaks = origin === "narration" || origin === "source";
    let span = 0;
    let used = false;
    for (let f = Math.max(0, source.startFrame); f < Math.min(total, source.startFrame + source.durationFrames); f++) {
      const at = sourceAt(source, f);
      if (at >= (lasts.get(source.mediaId) ?? Infinity) || gainAt(source.envelope, us(f + 0.5)) < HEARD_GAIN) continue;
      used = true;
      if (!speaks) {
        heard[f] |= OTHER_SOUND;
        const own = ownHeard.at(-1);
        if (own?.mediaId === source.mediaId && own.to === f) own.to = f + 1;
        else ownHeard.push({ mediaId: source.mediaId, from: f, to: f + 1 });
        continue;
      }
      while (spans && span < spans.length && spans[span].endUs <= at) span++;
      const word = spans !== null && span < spans.length && spans[span].startUs <= at;
      if (origin === "narration") {
        // Between its words a take is a pause, not another sound. A narration with no word times is counted whole.
        if (word || !spans) heard[f] |= NARRATOR;
      } else if (word) {
        heard[f] |= FILM_WORDS;
        if (speaking[f] === -1) speaking[f] = index;
      } else heard[f] |= FILM_SOUND;
    }
    if (!used) return;
    if (origin === "unknown") unknown.add(source.mediaId);
    if (!speaks || (speech?.exact ?? false)) return;
    if (origin === "narration") estimatedSound.add("narrator");
    else {
      // Without word times, words may be counted as other film sound, or the other way round.
      estimatedSound.add("dialogue").add("otherSource");
      (speech ? subtitleTimes : noTranscript).add(source.mediaId);
    }
  });
  let overlapFrames = 0;
  const sound: SoundKey[] = new Array(total);
  for (let f = 0; f < total; f++) {
    const h = heard[f];
    if ((h & NARRATOR) !== 0 && (h & FILM_WORDS) !== 0) overlapFrames++;
    sound[f] = h & NARRATOR ? "narrator" : h & FILM_WORDS ? "dialogue" : h & FILM_SOUND ? "otherSource" : h & OTHER_SOUND ? "otherSound" : "none";
  }

  const wordless = (f: number) => (heard[f] & (NARRATOR | FILM_WORDS)) === 0;
  const ownSound = new Set<string>();
  for (const { mediaId, from, to } of ownHeard) {
    for (let f = from; f < to && !ownSound.has(mediaId); f++) if (wordless(f)) ownSound.add(mediaId);
  }

  // -- picture
  const front = new Int32Array(total).fill(-1);
  const overlaidAt = new Uint8Array(total);
  const layers = [...plan.video].sort((a, b) => a.trackIndex - b.trackIndex);
  const isSource = (index: number) => index !== -1 && of(layers[index].mediaId).origin === "source";
  layers.forEach((layer, index) => {
    const { origin, seeThrough: clear } = of(layer.mediaId);
    for (let f = Math.max(0, layer.startFrame); f < Math.min(total, layer.startFrame + layer.durationFrames); f++) {
      if (clear && origin !== "source" && isSource(front[f])) {
        // Film may show through it, so it never hides film from the count.
        seeThrough.add(layer.mediaId);
        overlaidAt[f] = 1;
        estimatedPicture.add("dialogue").add("moving").add("stills").add(kindOf(origin));
      } else front[f] = index;
    }
  });
  const graphicAt = new Uint8Array(total);
  for (const g of plan.graphics) {
    if (DEFAULT_CATALOG.get(g.capability.id, g.capability.version)?.kind === "captions") continue;
    graphicAt.fill(1, Math.max(0, g.startFrame), Math.min(total, g.startFrame + g.durationFrames));
  }
  // Motion graphics, from the front (#528): one that hides the picture under it is the picture, and one that shows a still of the film counts as that still.
  const covered = new Int32Array(total).fill(-1);
  const showing = new Int32Array(total).fill(-1);
  plan.graphics.forEach((g, index) => {
    if (g.covers) covered.fill(index, Math.max(0, g.covers.startFrame), Math.min(total, g.covers.endFrame));
    if (g.pictures?.some((p) => of(p.mediaId).origin === "source")) showing.fill(index, Math.max(0, g.startFrame), Math.min(total, g.startFrame + g.durationFrames));
    for (const p of g.pictures ?? []) if (of(p.mediaId).origin === "unknown") unknown.add(p.mediaId);
  });
  // The graphic whose still is the picture: not one that a graphic in front hides, nor one with the film itself seen around it.
  const shownAt = (f: number) => (showing[f] !== -1 && showing[f] >= covered[f] && (covered[f] !== -1 || !isSource(front[f])) ? showing[f] : -1);
  const picture: PictureUseKey[] = new Array(total);
  for (let f = 0; f < total; f++) {
    const layer = front[f] === -1 ? null : layers[front[f]];
    if (covered[f] !== -1 || shownAt(f) !== -1) {
      picture[f] = shownAt(f) !== -1 ? "stills" : "graphics";
      continue;
    }
    if (!layer) {
      picture[f] = graphicAt[f] ? "graphics" : "black";
      continue;
    }
    const { origin } = of(layer.mediaId);
    if (origin === "unknown") unknown.add(layer.mediaId);
    if (origin !== "source") picture[f] = kindOf(origin);
    else if (layer.kind === "still") picture[f] = "stills";
    else {
      const voice = sound[f] === "dialogue" ? plan.audio[speaking[f]] : null;
      picture[f] = voice && voice.mediaId === layer.mediaId && Math.abs(sourceAt(voice, f) - sourceAt(layer, f)) <= IN_STEP_US ? "dialogue" : "moving";
    }
  }
  // Whether moving film is saying its words is only as sure as the words are.
  if (estimatedSound.has("dialogue")) estimatedPicture.add("dialogue").add("moving");

  const sourceRuns = [...runs(total, (f) => (isSource(front[f]) && covered[f] === -1 ? front[f] : -1), (index) => layers[index], us), ...stillsIn(plan, shownAt, (id) => of(id).origin === "source", total)].sort((a, b) => a.startFrame - b.startFrame);
  const quoteRuns = runs(total, (f) => (sound[f] === "dialogue" ? speaking[f] : -1), (index) => plan.audio[index], us);
  return {
    sound,
    picture,
    overlapFrames,
    estimatedSound,
    estimatedPicture,
    sourceRuns,
    quoteRuns,
    graphicAt,
    overlaidAt,
    ownSound,
    pictureClip: (f) => (plan.graphics[shownAt(f)] ?? plan.graphics[covered[f]] ?? layers[front[f] ?? -1])?.clipId ?? null,
    soundClip: (f) => plan.audio[speaking[f] ?? -1]?.clipId ?? null,
    noTranscript,
    subtitleTimes,
    seeThrough,
    unknown,
  };
}

/** The kind of picture a media that is not film is. A narration take has no picture. */
function kindOf(origin: UsageMedia["origin"]): PictureUseKey {
  return origin === "graphic" ? "graphics" : origin === "unknown" ? "unknown" : "other";
}

/** The stills of the film shown inside graphics (#528), as passages of no length: one for each still while its graphic is shown. */
function stillsIn(plan: PlanSlice, shownAt: (frame: number) => number, isSource: (mediaId: string) => boolean, total: number): Run[] {
  return plan.graphics.flatMap((g, index) => {
    const pictures = (g.pictures ?? []).filter((p) => isSource(p.mediaId));
    if (pictures.length === 0) return [];
    let [from, to] = [-1, -1];
    for (let f = Math.max(0, g.startFrame); f < Math.min(total, g.startFrame + g.durationFrames); f++) {
      if (shownAt(f) !== index) continue;
      if (from === -1) from = f;
      to = f + 1;
    }
    return from === -1 ? [] : pictures.map((p) => ({ startFrame: from, endFrame: to, mediaId: p.mediaId, clipId: g.clipId, fromUs: p.frameUs ?? 0, toUs: p.frameUs ?? 0 }));
  });
}

/** Consecutive frames that show, or let speak, the same clip. */
function runs(total: number, clipAt: (frame: number) => number, clip: (index: number) => VideoLayer | AudioSource, us: (frame: number) => number): Run[] {
  const found: Run[] = [];
  for (let f = 0; f < total; ) {
    const index = clipAt(f);
    let end = f + 1;
    while (end < total && clipAt(end) === index) end++;
    if (index !== -1) {
      const c = clip(index);
      const held = "kind" in c && c.kind === "still";
      const from = (c.sourceInUs ?? 0) + (held ? 0 : us(f) - us(c.startFrame));
      found.push({ startFrame: f, endFrame: end, mediaId: c.mediaId, clipId: c.clipId, fromUs: from, toUs: held ? from : from + us(end) - us(f) });
    }
    f = end;
  }
  return found;
}
