/**
 * The Studio's edits of held frames (#513), as pure functions of the stored
 * production like those of `edits.ts`: each is one change set and one undo
 * step, or the reason it cannot be made, in the person's words.
 *
 * Whether a clip can be heard decides how a hold is made room for:
 *   - footage nobody hears (muted under narration, or without sound) is frozen
 *     in place. The clip carries on from the held frame and gives up as much
 *     at its end as the hold lasts, so nothing else on the timeline moves and
 *     narration and captions stay where they are;
 *   - a clip whose own sound is heard would lose words that way, so the hold
 *     is inserted and everything after it, on every track, moves later by its
 *     length. A caption over the cut keeps its place and its later cues move
 *     along. It is refused while a voice plays across the cut, because one
 *     half of it would then be out of step.
 * Changing a hold's length and returning it to motion undo the same way.
 */
import { splitFraming } from "@/lib/video/production/framing";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import { framingFor, type PictureSize, type StillMotion } from "@/lib/video/still-motion";
import type { AudioClip, Clip, Keyframe, Production, StillClip, Track, VideoClip } from "@/types/production";
import { captionCues, clipEnd, documentIds, findClip, gainOf, keepGain, neighbours, newClipId, sourceLimits, trimRange, type Edit } from "./edits";
import { looksOnHold, looksWithoutHold } from "./hold-looks";
import { isLaidMusic, mediaLabel, mediaName, musicByHand } from "./media-placement";
import { sceneRanges } from "./story";
import type { MediaView, ProductionOp } from "./types";

/** How long a frame is held when a clip is frozen, and when a frame is placed from Media, in seconds. */
export const FREEZE_SECONDS = 3;
export const USE_FRAME_SECONDS = 4;
/** At or below this level footage counts as silent. */
export const SILENT_DB = -60;
/** Muted, as automatic production mutes footage under narration. */
const MUTED_DB = -96;
/** Motion shorter than this after a hold reads as a glitch, so the hold runs to the clip's end instead. */
const LEAST_MOTION_SECONDS = 0.5;
/** How far a hold may be stepped from where the motion resumes and still belong to it. */
const RESUME_SLACK_US = 500_000;
/** The engine's `MAX_OPS_PER_CHANGE_SET`, stated here so the page does not load the engine. */
const MAX_OPS = 5_000;

const NOT_READ = "This clip's media is still being read. Try again in a moment.";

type Refused = { ok: false; reason: string };
/** One change set, and the clip to select once it is applied. */
export type HoldPlan = { ok: true; edit: Edit; clipId: string } | Refused;

const refuse = (reason: string): Refused => ({ ok: false, reason });
const planned = (summary: string, ops: ProductionOp[], clipId: string): HoldPlan =>
  ops.length > MAX_OPS ? refuse("Too many clips would move in one step. Work on a shorter part of the video.") : { ok: true, edit: { summary, ops }, clipId };

export type HeldClip = StillClip & { frameUs: number };
export const isHeld = (clip: Clip): clip is HeldClip => clip.kind === "still" && clip.frameUs !== undefined;

const mediaOf = (media: readonly MediaView[], mediaId: string) => media.find((m) => m.mediaId === mediaId);

/** Whether nothing of a clip's own sound is heard, or null when that is not known because its media is not read yet. */
export function isSilent(clip: VideoClip | AudioClip, media: readonly MediaView[]): boolean | null {
  const gain = gainOf(clip);
  if (gain.length > 0 && gain.every((k) => k.value <= SILENT_DB)) return true;
  if (clip.kind === "audio") return false;
  const record = mediaOf(media, clip.source.mediaId);
  return record ? !record.facts.audio : null;
}

/** A fresh id for a hold made from `clipId`, which is not `taken` either. */
function newHoldId(production: Production, clipId: string, taken: string): string {
  const ids = documentIds(production);
  const base = `${clipId.replace(/-\d+$/, "").slice(0, 52) || "clip"}-hold`;
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!ids.has(id) && id !== taken) return id;
  }
}

/** A clip as an insertion takes it: the engine sets the provenance. */
function bare<C extends Clip>(clip: C): Omit<C, "provenance"> {
  const { provenance: _provenance, ...rest } = clip;
  void _provenance;
  return rest;
}

// ---------------------------------------------------------------------------
// Time opened or closed on every track

/** Why time cannot be opened or closed between `from` and `to` (equal when opening): a voice playing there. */
function voiceOver(production: Production, from: number, to: number, media: readonly MediaView[], own: ReadonlySet<string>): string | null {
  for (const track of production.timeline.tracks) {
    const voice = track.kind === "audio" ? track.role === "voice" && !track.muted : track.kind === "video" && track.role === "a-roll";
    if (!voice) continue;
    for (const clip of track.clips as Clip[]) {
      if (own.has(clip.id) || (clip.kind !== "audio" && clip.kind !== "video")) continue;
      const over = from === to ? clip.start < from && clipEnd(clip) > from : clip.start < to && clipEnd(clip) > from;
      if (over && isSilent(clip, media) !== true) return clip.kind === "audio" ? "Narration" : "Another clip's own sound";
    }
  }
  return null;
}

/** Which clips automatic production fits to the video again by itself, so that an edit leaves them where they are. */
const fittedLater = (production: Production): ((clip: Clip) => boolean) => (musicByHand(production) ? () => false : isLaidMusic);

/**
 * Moves everything that starts at `at` or later, on every track, by `by`
 * frames (negative: earlier, closing the time before `at`), but for `own`. A
 * captions clip over that time keeps its start: it is lengthened or shortened
 * and its later cues move with what they caption. The plan's own music is left
 * for automatic production, which fits it to the video again (#559), unless a
 * piece of it was changed by hand, for then nothing does.
 */
function shiftFrom(production: Production, at: number, by: number, own: ReadonlySet<string>): ProductionOp[] {
  const ops: ProductionOp[] = [];
  const fitted = fittedLater(production);
  const from = Math.min(at, at + by);
  const start = (t: number) => (t >= at ? t + by : Math.min(t, from));
  const end = (t: number) => (by > 0 ? (t > at ? t + by : t) : start(t));
  for (const track of production.timeline.tracks) {
    for (const clip of track.clips as Clip[]) {
      if (own.has(clip.id) || fitted(clip)) continue;
      if (clip.start >= at) ops.push({ op: "moveClip", clipId: clip.id, start: clip.start + by });
      else if (clip.start <= from && (by > 0 ? clipEnd(clip) > at : clipEnd(clip) >= at)) {
        const found = captionCues(clip);
        if (!found) continue;
        const cues = found.cues.map((c) => ({ start: start(clip.start + c.start) - clip.start, end: end(clip.start + c.end) - clip.start, text: c.text })).filter((c) => c.end > c.start);
        ops.push({ op: "trimClip", clipId: clip.id, edge: "out", toFrame: clipEnd(clip) + by }, { op: "setGraphicParams", clipId: clip.id, params: { ...found.params, cues } });
      }
    }
  }
  return ops;
}

/** Why the time from `from` to `to` cannot be closed: a voice there, or a clip there that a later one would land on. */
function closingBlock(production: Production, from: number, to: number, media: readonly MediaView[], own: ReadonlySet<string>): string | null {
  const voice = voiceOver(production, from, to, media, own);
  if (voice) return `${voice} plays during this held frame, and would be out of step. Move or delete it first.`;
  const fitted = fittedLater(production);
  for (const track of production.timeline.tracks) {
    const others = (track.clips as Clip[]).filter((c) => !own.has(c.id) && !fitted(c));
    const next = Math.min(...others.filter((c) => c.start >= to).map((c) => c.start - (to - from)));
    if (others.some((c) => c.start < to && clipEnd(c) > next && !(captionCues(c) && c.start <= from && clipEnd(c) >= to))) return "Something else is placed over this held frame, and what follows would land on it. Move or delete it first.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Freeze frame

export interface FreezeOutcome {
  ok: true;
  /** The timeline frame held, and for how many frames. */
  at: number;
  frames: number;
  /** Everything after it moves later by `frames`; otherwise nothing else moves. */
  moves: boolean;
  /** Motion carries on after the hold; otherwise the hold runs to the clip's end. */
  resumes: boolean;
}

/** What freezing the frame at the playhead would do, or why it cannot be done. Cheap: the page asks on every frame. */
export function freezeOutcome(production: Production, clipId: string | null, playheadFrame: number, media: readonly MediaView[], seconds = FREEZE_SECONDS): FreezeOutcome | Refused {
  const found = clipId ? findClip(production, clipId) : null;
  if (!found || found.clip.kind !== "video") return refuse(found && isHeld(found.clip) ? "This frame is already held." : "Select a moving clip to hold one of its frames.");
  const { clip } = found;
  const at = Math.round(playheadFrame);
  if (at < clip.start || at >= clipEnd(clip)) return refuse("Move the playhead inside this clip to hold one of its frames.");
  const silent = isSilent(clip, media);
  if (silent === null) return refuse(NOT_READ);
  const fps = production.format.fps;
  const frames = Math.max(1, Math.round(seconds * fps));
  if (silent) {
    const left = clipEnd(clip) - at;
    const resumes = left - frames >= LEAST_MOTION_SECONDS * fps;
    return { ok: true, at, frames: resumes ? frames : left, moves: false, resumes };
  }
  const voice = voiceOver(production, at, at, media, new Set([clip.id]));
  if (voice) return refuse(`${voice} plays at this moment, and a hold would put it out of step. Move the playhead to a pause, or place the frame over the clip with "Use a frame" in Media.`);
  return { ok: true, at, frames, moves: true, resumes: true };
}

/** Holds the frame at the playhead, then returns to motion from that frame. */
export function planFreeze(production: Production, clipId: string | null, playheadFrame: number, media: readonly MediaView[], seconds = FREEZE_SECONDS): HoldPlan {
  const outcome = freezeOutcome(production, clipId, playheadFrame, media, seconds);
  if (!outcome.ok) return outcome;
  const { at, frames, moves, resumes } = outcome;
  const { track, clip } = findClip(production, clipId!) as { track: Track; clip: VideoClip };
  const cut = at - clip.start;
  const whole = cut === 0 && !resumes;
  // Motion after the hold is the clip's right half, or the clip itself when its first frame is held.
  const rightId = cut === 0 ? clip.id : newClipId(production, clip.id);
  const holdId = whole ? clip.id : newHoldId(production, clip.id, rightId);
  const ops: ProductionOp[] = looksOnHold(production, clip, holdId, cut, resumes);
  if (whole) ops.push({ op: "removeClip", clipId: clip.id, ripple: false });
  else if (cut > 0) ops.push(resumes ? { op: "splitClip", clipId: clip.id, atFrame: at, newClipId: rightId } : { op: "trimClip", clipId: clip.id, edge: "out", toFrame: at }, ...keepGain(clip, clip.id, 0, cut));
  if (resumes) {
    if (!moves) ops.push({ op: "trimClip", clipId: rightId, edge: "out", toFrame: clipEnd(clip) - frames });
    ops.push(...keepGain(clip, rightId, cut, moves ? clip.duration : clip.duration - frames), { op: "moveClip", clipId: rightId, start: at + frames });
  }
  ops.push({
    op: "insertClip",
    trackId: track.id,
    clip: { kind: "still", id: holdId, start: at, duration: frames, mediaId: clip.source.mediaId, frameUs: clip.source.inUs + framesToSourceSpanUs(cut, production.format.fps, clip.speed ?? 1), ...(clip.sceneId !== undefined ? { sceneId: clip.sceneId } : {}) },
  });
  if (moves) ops.push(...shiftFrom(production, at, frames, new Set([clip.id])));
  return planned("Freeze frame", ops, holdId);
}

// ---------------------------------------------------------------------------
// The motion around a hold

interface Around {
  track: Track;
  hold: HeldClip;
  /** The same footage ending where the hold starts, and starting where it ends. */
  before: VideoClip | null;
  after: VideoClip | null;
  /** `before` and `after` are one clip with the hold between them. */
  joins: boolean;
}

function around(production: Production, clipId: string): Around | null {
  const found = findClip(production, clipId);
  if (!found || !isHeld(found.clip)) return null;
  const { track, clip: hold } = found;
  const { prev, next } = neighbours(track, clipId);
  // Only its own scene's footage. A scene is measured from all its clips, so trading frames with another scene's, or
  // joining it on, would move later scenes and leave narration and captions without a picture.
  const same = (c: Clip | null): c is VideoClip => c?.kind === "video" && c.source.mediaId === hold.mediaId && c.sceneId === hold.sceneId;
  const before = same(prev) && clipEnd(prev) === hold.start ? prev : null;
  const after = same(next) && next.start === clipEnd(hold) ? next : null;
  const frameUs = 1_000_000 / production.format.fps;
  const joins = !!before && !!after && (before.speed ?? 1) === (after.speed ?? 1) && Math.abs(before.source.outUs - after.source.inUs) <= frameUs;
  const near = (us: number) => Math.abs(us - hold.frameUs) <= RESUME_SLACK_US;
  return { track, hold, before: before && (joins || near(before.source.outUs)) ? before : null, after: after && (joins || near(after.source.inUs)) ? after : null, joins };
}

/** The latest frame a clip's source reaches; its own end while the media's length is not known. */
function reach(production: Production, clip: VideoClip, media: readonly MediaView[]): number {
  return sourceLimits(clip, production.format.fps, mediaOf(media, clip.source.mediaId)?.facts.durationUs ?? clip.source.outUs).latestEnd ?? clipEnd(clip);
}

export interface LengthRange {
  /** The shortest and longest the still can be made here, in frames; no longest when nothing follows it closely. */
  min: number;
  max: number | null;
  /** Everything after it moves along with its end. */
  moves: boolean;
  /** Why its length cannot change here. */
  reason?: string;
}

/**
 * How long a still can be made. Where silent footage carries on after a held
 * frame, the two trade frames; where the footage is heard, everything after
 * the hold moves; anywhere else its end is trimmed inside the free space.
 */
export function stillLengthRange(production: Production, clipId: string, media: readonly MediaView[]): LengthRange | null {
  const found = findClip(production, clipId);
  if (!found || found.clip.kind !== "still") return null;
  const { clip } = found;
  const after = around(production, clipId)?.after;
  if (after) {
    const fixed = { min: clip.duration, max: clip.duration, moves: false };
    const silent = isSilent(after, media);
    if (silent === null) return { ...fixed, reason: NOT_READ };
    if (!silent) {
      const voice = voiceOver(production, clipEnd(clip), clipEnd(clip), media, new Set([clip.id, after.id]));
      return voice ? { ...fixed, reason: `${voice} plays across the end of this held frame, so what follows cannot move.` } : { min: 1, max: null, moves: true };
    }
    const spare = Math.max(0, after.duration - Math.round(LEAST_MOTION_SECONDS * production.format.fps));
    return { min: Math.max(1, clip.duration - Math.max(0, reach(production, after, media) - clipEnd(after))), max: clip.duration + spare, moves: false };
  }
  const range = trimRange(production, clipId, "out");
  return range && { min: range.min - clip.start, max: Number.isFinite(range.max) ? range.max - clip.start : null, moves: false };
}

/** Gives a still a length in frames, inside its range. A named motion plays over the new length: the engine stretches it. */
export function planStillLength(production: Production, clipId: string, frames: number, media: readonly MediaView[]): HoldPlan {
  const found = findClip(production, clipId);
  const range = stillLengthRange(production, clipId, media);
  if (!found || !range) return refuse("Only a still has a length of its own.");
  if (range.reason) return refuse(range.reason);
  const { clip } = found;
  const length = Math.min(Math.max(Math.round(frames), range.min), range.max ?? Number.POSITIVE_INFINITY);
  const by = length - clip.duration;
  if (!Number.isFinite(length) || by === 0) return refuse("It already has that length.");
  const end = clipEnd(clip);
  const trim: ProductionOp = { op: "trimClip", clipId, edge: "out", toFrame: end + by };
  const summary = isHeld(clip) ? "Change how long the frame is held" : "Change the still's length";
  if (range.moves) {
    const block = by < 0 ? closingBlock(production, end + by, end, media, new Set([clip.id])) : null;
    return block ? refuse(block) : planned(summary, [trim, ...shiftFrom(production, end, by, new Set([clip.id]))], clipId);
  }
  const after = around(production, clipId)?.after;
  if (!after) return planned(summary, [trim], clipId);
  // The motion after it starts from the same source frame, later or earlier, and ends where it did.
  const move: ProductionOp = { op: "moveClip", clipId: after.id, start: after.start + by };
  const refit: ProductionOp = { op: "trimClip", clipId: after.id, edge: "out", toFrame: by > 0 ? clipEnd(after) - by : clipEnd(after) };
  return planned(summary, by > 0 ? [trim, refit, ...keepGain(after, after.id, 0, after.duration - by), move] : [trim, move, refit], clipId);
}

// ---------------------------------------------------------------------------
// What a still shows

/** Gives a still a named motion over its whole length, or none; null when it has it already. */
export function planStillMotion(production: Production, clipId: string, motion: StillMotion, picture: PictureSize): Edit | null {
  const clip = findClip(production, clipId)?.clip;
  if (clip?.kind !== "still") return null;
  const { width, height } = production.format;
  const keyframes = framingFor(motion, picture, { width, height }, clip.duration);
  if (JSON.stringify(keyframes) === JSON.stringify(clip.framing ?? [])) return null;
  return { summary: motion.move === "none" ? "Remove the still's motion" : "Change the still's motion", ops: [{ op: "setClipKeyframes", clipId, property: "framing", keyframes }] };
}

/** Holds another moment of the same video, keeping the still's place, length, motion and scene; null when nothing changes. */
export function planHoldMoment(production: Production, clipId: string, frameUs: number): Edit | null {
  const found = findClip(production, clipId);
  if (!found || !isHeld(found.clip) || found.clip.frameUs === frameUs) return null;
  return {
    summary: "Hold another moment",
    // No operation changes a still's source, so it is made again under its own id.
    ops: [{ op: "removeClip", clipId, ripple: false }, { op: "insertClip", trackId: found.track.id, clip: { ...bare(found.clip), frameUs } }],
  };
}

// ---------------------------------------------------------------------------
// Return to motion

export interface ReturnPlan {
  plan: HoldPlan;
  /** `join`: the clip around the hold is whole again; `play`: the source plays from the held moment, muted. */
  how: "join" | "play";
  /** Everything after it moves earlier by the hold's length. */
  moves: boolean;
}

const SUMMARY = "Return to motion";

/** Replaces a held frame with moving footage: undoes a freeze where the clip carries on around it, and plays the source from the held moment anywhere else. */
export function planReturnToMotion(production: Production, clipId: string, media: readonly MediaView[]): ReturnPlan {
  const near = around(production, clipId);
  const cannot = (reason: string): ReturnPlan => ({ plan: refuse(reason), how: "play", moves: false });
  if (!near) return cannot("Only a held frame can return to motion.");
  const { hold, before, after, joins } = near;
  if (mediaOf(media, hold.mediaId)?.facts.durationUs === undefined) return cannot(NOT_READ);
  const end = clipEnd(hold);
  const remove: ProductionOp[] = [...looksWithoutHold(production, hold, before, after, joins), { op: "removeClip", clipId: hold.id, ripple: false }];
  const heard = [joins ? before : null, after].some((c) => c && isSilent(c, media) !== true);

  if (after && heard) {
    const own = new Set([hold.id, after.id]);
    const block = closingBlock(production, hold.start, end, media, new Set([...own, ...(before ? [before.id] : [])]));
    if (block) return { plan: refuse(block), how: "join", moves: true };
    const back = shiftFrom(production, end, -hold.duration, own);
    const motion: ProductionOp[] = joins ? merge(before!, after, clipEnd(before!) + after.duration) : [{ op: "moveClip", clipId: after.id, start: hold.start }];
    return { plan: planned(SUMMARY, [...remove, ...motion, ...back], joins ? before!.id : after.id), how: "join", moves: true };
  }
  if (after && joins) return { plan: planned(SUMMARY, [...remove, ...merge(before!, after, Math.min(clipEnd(after), reach(production, before!, media)))], before!.id), how: "join", moves: false };
  if (after) {
    const to = Math.min(clipEnd(after), reach(production, after, media) - hold.duration);
    return { plan: planned(SUMMARY, [...remove, { op: "moveClip", clipId: after.id, start: hold.start }, { op: "trimClip", clipId: after.id, edge: "out", toFrame: to }], after.id), how: "join", moves: false };
  }
  if (before && isSilent(before, media) === true && reach(production, before, media) >= end) {
    return { plan: planned(SUMMARY, [...remove, { op: "trimClip", clipId: before.id, edge: "out", toFrame: end }], before.id), how: "join", moves: false };
  }
  return { plan: playFrom(production, near.track, hold, media), how: "play", moves: false };
}

/** Makes `before` run on over `after`, which it takes the gain and the exit fade of, up to `end`. */
function merge(before: VideoClip, after: VideoClip, end: number): ProductionOp[] {
  const ops: ProductionOp[] = [{ op: "removeClip", clipId: after.id, ripple: false }, { op: "trimClip", clipId: before.id, edge: "out", toFrame: end }];
  const [first, second] = [gainOf(before), gainOf(after)].map((g): readonly Keyframe<number>[] => (g.length > 0 ? g : [{ frame: 0, value: 0 }]));
  if (![...first, ...second].every((k) => k.value === first[0].value)) {
    const cut = before.duration;
    const joined = [...first.filter((k) => k.frame < cut), ...second.map((k) => ({ ...k, frame: k.frame + cut }))].filter((k) => k.frame <= end - before.start);
    ops.push({ op: "setClipKeyframes", clipId: before.id, property: "gainDb", keyframes: joined });
  }
  if (after.audio?.fadeOutFrames) ops.push({ op: "setClipFades", clipId: before.id, fadeInFrames: before.audio?.fadeInFrames ?? 0, fadeOutFrames: after.audio.fadeOutFrames });
  return ops;
}

/** Muted footage of `mediaId` from a source time, in place of a clip. */
function mutedFootage(hold: HeldClip, inUs: number, duration: number, fps: Production["format"]["fps"]): Omit<VideoClip, "provenance"> {
  const source = { mediaId: hold.mediaId, inUs, outUs: inUs + framesToSourceSpanUs(duration, fps) };
  return { kind: "video", id: hold.id, start: hold.start, duration, source, audio: { gainDb: [{ frame: 0, value: MUTED_DB }] }, ...(hold.sceneId !== undefined ? { sceneId: hold.sceneId } : {}) };
}

/** The source playing from the held moment, muted, for the hold's length or as long as the source lasts. */
function playFrom(production: Production, track: Track, hold: HeldClip, media: readonly MediaView[]): HoldPlan {
  const fps = production.format.fps;
  const probe = { ...mutedFootage(hold, hold.frameUs, hold.duration, fps), provenance: hold.provenance };
  const frames = Math.min(hold.duration, reach(production, probe, media) - hold.start);
  if (frames < 1) return refuse("The source ends at this frame, so there is no motion after it. Choose an earlier moment.");
  return planned(SUMMARY, [{ op: "removeClip", clipId: hold.id, ripple: false }, { op: "insertClip", trackId: track.id, clip: mutedFootage(hold, hold.frameUs, frames, fps) }], hold.id);
}

// ---------------------------------------------------------------------------
// A frame from Media

/** The picture on screen at a frame: the clip of the topmost visible picture track there. */
export function pictureAt(production: Production, frame: number): VideoClip | StillClip | null {
  for (const track of [...production.timeline.tracks].reverse()) {
    if (track.kind !== "video" || track.hidden) continue;
    const clip = track.clips.find((c) => c.start <= frame && clipEnd(c) > frame);
    if (clip) return clip;
  }
  return null;
}

/** The moment of `mediaId` on screen at a frame, where the picker opens; its start when it is not on screen. */
export function momentOnScreen(production: Production, mediaId: string, frame: number): number {
  const clip = pictureAt(production, frame);
  if (clip?.kind === "video" && clip.source.mediaId === mediaId) return clip.source.inUs + framesToSourceSpanUs(frame - clip.start, production.format.fps, clip.speed ?? 1);
  return clip && isHeld(clip) && clip.mediaId === mediaId ? clip.frameUs : 0;
}

/** What `clipId` keeps of `clip` over its frames `from` to `to`, where the engine's own trims and splits would lose it: its gain, or a still's place in its motion. */
function keepLooks(clip: Clip, clipId: string, from: number, to: number): ProductionOp[] {
  if (clip.kind !== "still" || !clip.framing || clip.framing.length === 0) return keepGain(clip, clipId, from, to);
  const tail = from > 0 ? splitFraming(clip.framing, from).right : clip.framing;
  return [{ op: "setClipKeyframes", clipId, property: "framing", keyframes: to < clip.duration ? splitFraming(tail, to - from).left : [...tail] }];
}

/**
 * Places a frame of a library video at the playhead on the images track, over
 * whatever is there for its length and nothing else: clips under it are cut
 * back, and one that runs on past it continues as if it had kept playing.
 * Over a scene's picture it is that scene's, and ends where the scene does at
 * the latest: a scene's length is measured from all its clips, so running past
 * it would move every later scene when automatic production next lays them out.
 */
export function planUseFrame(production: Production, media: MediaView, frameUs: number, playheadFrame: number, clipId: string, seconds = USE_FRAME_SECONDS): HoldPlan {
  const track = production.timeline.tracks.find((t) => t.id === STUDIO_TRACKS.images);
  if (!track || track.kind !== "video") return refuse("This production has no images track, so the Studio cannot place it.");
  if (media.kind !== "video") return refuse("Only a video has frames to hold.");
  if (media.facts.durationUs !== undefined && frameUs >= media.facts.durationUs) return refuse("The video ends before this moment.");
  const start = Math.max(0, Math.round(playheadFrame));
  const lane = [...track.clips].sort((a, b) => a.start - b.start);
  const sceneId = pictureAt(production, start)?.sceneId;
  const sceneEnd = sceneId === undefined ? Number.POSITIVE_INFINITY : sceneRanges(production).get(sceneId)!.end;
  const end = Math.min(start + Math.max(1, Math.round(seconds * production.format.fps)), sceneEnd);

  const ops: ProductionOp[] = [];
  if (!production.media.some((m) => m.mediaId === media.mediaId)) ops.push({ op: "addMedia", media: { mediaId: media.mediaId, role: "b-roll", label: mediaLabel(mediaName(media)) } });
  for (const clip of lane) {
    if (clip.start >= end || clipEnd(clip) <= start) continue;
    const [starts, runsOn] = [clip.start < start, clipEnd(clip) > end];
    if (!starts && !runsOn) ops.push({ op: "removeClip", clipId: clip.id, ripple: false });
    else if (!runsOn) ops.push({ op: "trimClip", clipId: clip.id, edge: "out", toFrame: start }, ...keepLooks(clip, clip.id, 0, start - clip.start));
    else {
      const rightId = starts ? newClipId(production, clip.id) : clip.id;
      if (starts) ops.push({ op: "splitClip", clipId: clip.id, atFrame: start, newClipId: rightId }, ...keepLooks(clip, clip.id, 0, start - clip.start));
      ops.push({ op: "trimClip", clipId: rightId, edge: "in", toFrame: end }, ...keepLooks(clip, rightId, end - clip.start, clip.duration));
    }
  }
  ops.push({ op: "insertClip", trackId: track.id, clip: { kind: "still", id: clipId, start, duration: end - start, mediaId: media.mediaId, frameUs, ...(sceneId !== undefined ? { sceneId } : {}) } });
  return planned("Use a frame", ops, clipId);
}
