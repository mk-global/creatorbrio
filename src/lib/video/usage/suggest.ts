/**
 * Suggestions (#514): a few places in the video where a concrete change could
 * help, each with what was seen, what could be done and the frame to go to.
 * They are observations about the edit. None is a score or a verdict on
 * rights, and none stops an export.
 */
import { framesToSourceSpanUs, MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import { runningTime } from "@/lib/video/studio/media-labels";
import type { FrameRate } from "@/types/production";
import type { Measured } from "./measure";
import { lengthOf, type Run, type RunPassage } from "./passages";
import type { PictureUseKey, UsageMedia, UsageSuggestion, UsageTargets } from "./types";

const MOST = 6;
/** A quotation longer than this is worth a look, and so is one twice as long as the others once past `NOTABLE_QUOTE_S`. */
const LONG_QUOTE_S = 15;
const NOTABLE_QUOTE_S = 8;
/** A sentence end earlier than this into a quotation leaves too little of it to be the place to stop. */
const SHORTEST_QUOTE_S = 3;
const LONG_STRETCH_S = 60;
const REPEATED_US = 1_000_000;
const SAME_FRAME_US = 500_000;
/** Percentage points a share may be over its target before it is mentioned. */
const WIDE_MARGIN = 10;

interface Context {
  measured: Measured;
  pictures: readonly RunPassage[];
  quotes: readonly RunPassage[];
  media: ReadonlyMap<string, UsageMedia>;
  targets: UsageTargets | null;
  fps: FrameRate;
  durationFrames: number;
}

export function suggestionsFor(c: Context): UsageSuggestion[] {
  if (c.durationFrames === 0) return [];
  return [...longQuotes(c), ...repeats(c), ...longStretch(c), ...overTargets(c)].slice(0, MOST);
}

const time = (frame: number, fps: number) => runningTime(Math.floor(frame / fps) * MICROSECONDS_PER_SECOND);
const seconds = (frames: number, fps: number) => `${Math.round(frames / fps)} s`;

function longQuotes({ quotes, media, fps }: Context): UsageSuggestion[] {
  const longestFirst = [...quotes].sort((a, b) => lengthOf(b) - lengthOf(a));
  return longestFirst.slice(0, 2).flatMap((quote): UsageSuggestion[] => {
    const length = lengthOf(quote) / fps;
    const others = quotes.filter((q) => q !== quote).map((q) => lengthOf(q) / fps).sort((a, b) => a - b);
    const usual = others.length >= 2 ? others[Math.floor(others.length / 2)] : null;
    const stands = usual !== null && length > NOTABLE_QUOTE_S && length > usual * 2;
    if (length <= LONG_QUOTE_S && !stands) return [];
    const stop = sentenceEnd(quote, media, fps);
    return [
      {
        kind: "long_quote",
        text: `The quotation at ${time(quote.startFrame, fps)} runs ${seconds(lengthOf(quote), fps)}${stands ? `, and the others are about ${Math.max(1, Math.round(usual))} s` : ""}.`,
        action: stop
          ? `See whether the point is made sooner: a sentence ends at ${time(stop.frame, fps)}, where it can stop without cutting a line.`
          : "See whether a shorter part of it makes the point, and stop at the end of a line.",
        frame: stop?.frame ?? quote.startFrame,
        clipId: stop?.clipId ?? quote.clipId,
      },
    ];
  });
}

/** The last sentence end inside the length a quotation usually needs, or else the first one after it; never one at its very end. */
function sentenceEnd(quote: RunPassage, media: ReadonlyMap<string, UsageMedia>, fps: FrameRate): { frame: number; clipId: string } | null {
  // Frames are counted at their middle, so a sentence may end up to half a frame after the last one it is heard in.
  const halfFrame = framesToSourceSpanUs(0.5, fps);
  const ends = quote.runs.flatMap((run) =>
    (media.get(run.mediaId)?.speech?.sentenceEndsUs ?? [])
      // A run ends where its words pause, which is often just where a sentence does.
      .filter((at) => at > run.fromUs && at <= run.toUs + halfFrame)
      .map((at) => ({ frame: Math.min(run.endFrame, run.startFrame + Math.ceil(((at - run.fromUs) * fps) / MICROSECONDS_PER_SECOND)), clipId: run.clipId }))
  );
  const usable = ends.filter((e) => e.frame - quote.startFrame >= SHORTEST_QUOTE_S * fps && quote.endFrame - e.frame >= fps);
  return usable.filter((e) => e.frame - quote.startFrame <= LONG_QUOTE_S * fps).at(-1) ?? usable[0] ?? null;
}

function repeats({ pictures, fps }: Context): UsageSuggestion[] {
  const found: UsageSuggestion[] = [];
  for (let later = 1; later < pictures.length && found.length < 2; later++) {
    const again = firstRepeat(pictures.slice(0, later), pictures[later], fps);
    if (!again) continue;
    found.push({
      kind: "repeat",
      text: `The picture at ${time(again.frame, fps)} was already shown at ${time(again.before, fps)}.`,
      action: "Choose another moment here, or keep it if coming back to it is the point.",
      frame: again.frame,
      clipId: again.clipId,
    });
  }
  return found;
}

function firstRepeat(earlier: readonly RunPassage[], passage: RunPassage, fps: FrameRate): { frame: number; before: number; clipId: string } | null {
  const frames = (us: number) => Math.round((us * fps) / MICROSECONDS_PER_SECOND);
  const held = (run: Run) => run.fromUs === run.toUs;
  for (const run of passage.runs) {
    for (const old of earlier) {
      if (old.mediaId !== run.mediaId) continue;
      for (const was of old.runs) {
        if (was.startFrame >= run.startFrame) continue; // A passage that went on after a flash also holds later pictures.
        if (held(run) !== held(was)) continue; // Pausing on a moment already played is a way of looking at it, not a repeat.
        if (held(run)) {
          if (Math.abs(run.fromUs - was.fromUs) <= SAME_FRAME_US) return { frame: run.startFrame, before: was.startFrame, clipId: run.clipId };
          continue;
        }
        const from = Math.max(run.fromUs, was.fromUs);
        if (Math.min(run.toUs, was.toUs) - from >= REPEATED_US) return { frame: run.startFrame + frames(from - run.fromUs), before: was.startFrame + frames(from - was.fromUs), clipId: run.clipId };
      }
    }
  }
  return null;
}

const SOURCE_KINDS: ReadonlySet<PictureUseKey> = new Set(["dialogue", "moving", "stills"]);

/** The longest run of frames `holds` is true for. */
function longestRun(total: number, holds: (frame: number) => boolean): { start: number; end: number } | null {
  let best: { start: number; end: number } | null = null;
  for (let f = 0; f < total; f++) {
    if (!holds(f)) continue;
    let end = f + 1;
    while (end < total && holds(end)) end++;
    if (!best || end - f > best.end - best.start) best = { start: f, end };
    f = end;
  }
  return best;
}

function longStretch({ measured, fps, durationFrames }: Context): UsageSuggestion[] {
  const run = longestRun(durationFrames, (f) => SOURCE_KINDS.has(measured.picture[f]) && measured.graphicAt[f] === 0 && measured.overlaidAt[f] === 0);
  if (!run || run.end - run.start <= LONG_STRETCH_S * fps) return [];
  return [
    {
      kind: "long_stretch",
      text: `From ${time(run.start, fps)} the film is on screen for ${seconds(run.end - run.start, fps)} with no card, graphic or other picture.`,
      action: "Where the narrator makes a point of their own, a card or a picture of yours could carry it.",
      frame: run.start,
      clipId: measured.pictureClip(run.start),
    },
  ];
}

const SOUND_NAMES = { narrator: "The narrator speaks", dialogue: "The film's own words are heard" } as const;
const PICTURE_NAMES = { dialogue: "The film with its own words is", moving: "Moving film without its words is", stills: "Still frames of the film are", graphics: "Original cards and drawings are", other: "Other pictures are" } as const;

/** The kind most over its target, for sound and for picture: what is over is what there is somewhere to go and change. */
function overTargets({ measured, targets, durationFrames, fps }: Context): UsageSuggestion[] {
  if (!targets) return [];
  const share = (count: number) => Math.round((count * 100) / durationFrames);
  const count = (list: readonly string[], key: string) => list.reduce((n, k) => (k === key ? n + 1 : n), 0);
  const most = <K extends string>(list: readonly string[], aims: Record<K, number>, keys: readonly K[]) =>
    keys.map((key) => ({ key, is: share(count(list, key)), aim: aims[key] })).sort((a, b) => b.is - b.aim - (a.is - a.aim)).find((x) => x.is - x.aim >= WIDE_MARGIN);
  const found: UsageSuggestion[] = [];
  const sound = most(measured.sound, targets.sound, ["narrator", "dialogue"]);
  if (sound) {
    const run = longestRun(durationFrames, (f) => measured.sound[f] === sound.key)!;
    found.push({
      kind: "target",
      text: `${SOUND_NAMES[sound.key]} for ${sound.is}% of this video, and its playbook aims for ${sound.aim}%. The longest stretch starts at ${time(run.start, fps)}.`,
      action: sound.key === "narrator" ? "A line the film says better, or room to breathe, could go here." : "Narration could say part of this in fewer words. Keep it if the scene needs it.",
      frame: run.start,
      clipId: sound.key === "dialogue" ? measured.soundClip(run.start) : null,
    });
  }
  const picture = targets.pictures && most(measured.picture, targets.pictures, ["dialogue", "moving", "stills", "graphics", "other"]);
  if (picture) {
    const run = longestRun(durationFrames, (f) => measured.picture[f] === picture.key)!;
    found.push({
      kind: "target",
      text: `${PICTURE_NAMES[picture.key]} on screen for ${picture.is}% of this video, and its playbook aims for ${picture.aim}%. The longest stretch starts at ${time(run.start, fps)}.`,
      action: picture.key === "moving" ? "A held frame or a card could take part of it." : "Another kind of picture could take part of it. Keep it if the scene needs it.",
      frame: run.start,
      clipId: measured.pictureClip(run.start),
    });
  }
  return found;
}
