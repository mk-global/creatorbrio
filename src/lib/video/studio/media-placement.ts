/**
 * "Add to timeline" for one library media (#150): the one change set that
 * places it at the end of its Studio track.
 *
 * - The production must reference the media before a clip may use it, so
 *   the change set lists it first (`addMedia`, role by kind: `a-roll` for
 *   video, `image` for stills, `music` for audio) unless it already does.
 * - A sound that cannot carry a video as its music (`usableAsMusic`), such as
 *   an effect or a narration take, goes on a track of its own (#559).
 * - Video and audio clips span the whole media: `source.inUs` is 0 and the
 *   clip lasts the whole frames the media covers, rounded down, with
 *   `outUs` the exact source span of those frames, so the source range
 *   stays inside the media and agrees with the duration as admission
 *   requires (`durationMatchesSourceSpan`). Stills last three seconds.
 * - The clip starts where the last clip on that track ends.
 *
 * Pure: the clip id is an argument; the store and admission stay the judges.
 */
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { LIMITS } from "@/lib/video/production/limits";
import { framesToSourceSpanUs, MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import type { Clip, MediaKind, MediaRole, Production, VideoMusic } from "@/types/production";
import { hasControlCharacter } from "./production-ids";
import type { MediaView, ProductionOp } from "./types";

/** How long a still lasts when it is added, in seconds. */
export const STILL_SECONDS = 3;

type Place = { role: MediaRole; trackId: string; what: string };
const PLACEMENT: Record<MediaKind, Place> = {
  video: { role: "a-roll", trackId: STUDIO_TRACKS.footage, what: "footage" },
  image: { role: "image", trackId: STUDIO_TRACKS.images, what: "images" },
  audio: { role: "music", trackId: STUDIO_TRACKS.music, what: "music" },
};

const SOUND: Place = { role: "sfx", trackId: STUDIO_TRACKS.sounds, what: "sound" };

export type Placement = { ok: true; summary: string; clipId: string; ops: ProductionOp[] } | { ok: false; reason: string };

/**
 * A person's file by its name; a file CreatorBrio made, whose name is an internal identifier, by what it is (#499).
 * It is the label the media gets in the production, so a background is never called what automatic production finds its own
 * by (`BACKGROUND_LABEL` in `src/lib/video/autopilot/materialize.ts`): one a person adds must not become the run's.
 */
export function mediaName(media: MediaView): string {
  if (media.provenance.origin.kind !== "generated") return media.originalName;
  return media.kind === "audio" ? "Narration" : "Background image";
}

/** The media's label in the production: its name, within the document's label limit. */
export function mediaLabel(originalName: string): string {
  const cleaned = Array.from(originalName, (ch) => (hasControlCharacter(ch) ? " " : ch)).join("").trim();
  let label = "";
  for (const ch of Array.from(cleaned)) {
    if (label.length + ch.length > LIMITS.text.label) break;
    label += ch;
  }
  return label.trim() || "Untitled media";
}

/** Whole timeline frames a media of `durationUs` covers, rounded down. */
export function wholeFrames(durationUs: number, fps: number): number {
  return Math.floor((durationUs * fps) / MICROSECONDS_PER_SECOND);
}

/** Where the next clip on a track starts: the end of its last clip. */
export function trackEnd(production: Production, trackId: string): number {
  const track = production.timeline.tracks.find((t) => t.id === trackId);
  let end = 0;
  for (const clip of track?.clips ?? []) end = Math.max(end, clip.start + clip.duration);
  return end;
}

/** True when the production lists this media or a clip uses it. */
export function mediaInProduction(production: Production, mediaId: string): boolean {
  if (production.media.some((m) => m.mediaId === mediaId)) return true;
  return production.timeline.tracks.some((t) =>
    t.clips.some((c) => (c.kind === "still" ? c.mediaId === mediaId : c.kind !== "graphics" && c.source.mediaId === mediaId))
  );
}

/** The change set that adds `media` to the end of its Studio track, or why it cannot be added. */
export function placeMedia(production: Production, media: MediaView, clipId: string): Placement {
  const place = media.kind === "audio" && !usableAsMusic(media) ? SOUND : PLACEMENT[media.kind];
  if (!place) return { ok: false, reason: "This kind of media cannot be placed." };
  const there = production.timeline.tracks.some((t) => t.id === place.trackId);
  if (!there && place !== SOUND) {
    return { ok: false, reason: `This production has no ${place.what} track, so the Studio cannot place it.` };
  }
  const fps = production.format.fps;
  const start = trackEnd(production, place.trackId);
  const label = mediaLabel(mediaName(media));

  let clip: Extract<ProductionOp, { op: "insertClip" }>["clip"];
  if (media.kind === "image") {
    clip = { kind: "still", id: clipId, start, duration: STILL_SECONDS * fps, mediaId: media.mediaId };
  } else {
    const durationUs = media.facts.durationUs;
    const duration = typeof durationUs === "number" ? wholeFrames(durationUs, fps) : 0;
    if (duration < 1) return { ok: false, reason: "This media is shorter than one frame, so it cannot be placed." };
    const source = { mediaId: media.mediaId, inUs: 0, outUs: framesToSourceSpanUs(duration, fps) };
    clip = media.kind === "video" ? { kind: "video", id: clipId, start, duration, source } : { kind: "audio", id: clipId, start, duration, source, gainDb: [] };
  }

  const ops: ProductionOp[] = [];
  if (!production.media.some((m) => m.mediaId === media.mediaId)) ops.push({ op: "addMedia", media: { mediaId: media.mediaId, role: place.role, label } });
  if (!there) ops.push({ op: "addTrack", track: { id: place.trackId, kind: "audio", role: "sfx", muted: false, clips: [] }, index: production.timeline.tracks.length });
  ops.push({ op: "insertClip", trackId: place.trackId, clip });
  return { ok: true, summary: `Add ${label.length > 60 ? `${label.slice(0, 59)}…` : label}`, clipId, ops };
}

/** The shortest sound worth laying under a video as its music (#559), in seconds. */
export const SHORTEST_MUSIC_SECONDS = 15;

/** What the ids of the pieces automatic production lays from the plan's music (#559) begin with. */
export const LAID_MUSIC = "music-";

/** Whether a clip is a piece of the plan's music as automatic production laid it: every pass lays it again to fit, so no edit moves it. */
export const isLaidMusic = (clip: Clip): boolean => clip.kind === "audio" && clip.id.startsWith(LAID_MUSIC) && clip.provenance.by === "system";

/** Whether the person has put music on the timeline, or changed what automatic production put there: all of it is then left as it is, and no pass lays the plan's again. */
export const musicByHand = (doc: Production): boolean => handMusic(doc).length > 0;

/** The clips on the music track that a person placed or changed. */
export const handMusic = (doc: Production): Clip[] => doc.timeline.tracks.filter((t) => t.id === STUDIO_TRACKS.music).flatMap((t) => (t.clips as Clip[]).filter((c) => !isLaidMusic(c)));

/**
 * The plan's music once the clips in `gone` are deleted (#559), so that what the person took away, as it was laid or
 * changed by hand since, is not laid again: the plan can only name scenes, so those it was under for as long as any other
 * piece lose their music, and at least the one it was under longest. Null when none has any left, and undefined when the
 * plan's music is not touched.
 */
export function musicWithout(production: Production, gone: ReadonlySet<string>): VideoMusic | null | undefined {
  const music = production.storyboard?.structure?.music;
  const pieces = production.timeline.tracks.filter((t) => t.id === STUDIO_TRACKS.music).flatMap((t) => t.clips as Clip[]);
  if (!music || !pieces.some((c) => gone.has(c.id) && c.kind === "audio" && c.source.mediaId === music.mediaId)) return undefined;
  const clips = production.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId));
  const heard = production.storyboard!.scenes.flatMap(({ id }) => {
    const own = clips.filter((c) => c.sceneId === id);
    if (own.length === 0 || (music.scenes && !music.scenes.includes(id))) return [];
    const from = Math.min(...own.map((c) => c.start));
    const to = Math.max(...own.map((c) => c.start + c.duration));
    const under = (of: readonly Clip[]) => of.reduce((sum, p) => sum + Math.max(0, Math.min(to, p.start + p.duration) - Math.max(from, p.start)), 0);
    const [taken, left] = [under(pieces.filter((p) => gone.has(p.id))), under(pieces.filter((p) => !gone.has(p.id)))];
    return taken + left > 0 ? [{ id, taken, left }] : [];
  });
  const most = Math.max(...heard.map((s) => s.taken));
  const loses = heard.some((s) => s.taken >= s.left) ? (s: (typeof heard)[number]) => s.taken >= s.left : (s: (typeof heard)[number]) => most > 0 && s.taken === most;
  const scenes = heard.filter((s) => !loses(s)).map((s) => s.id);
  return scenes.length > 0 ? { ...music, scenes } : null;
}

/** Whether a media is music a video or a brand can have (#559): a sound the person brought, long enough to carry one. */
export const usableAsMusic = (media: MediaView): boolean =>
  media.kind === "audio" && media.provenance.origin.kind === "local-file" && media.provenance.rights.status === "usable" && (media.facts.durationUs ?? 0) >= SHORTEST_MUSIC_SECONDS * MICROSECONDS_PER_SECOND;

/**
 * "Use as music" (#559): the plan's music, which automatic production lays under the narrator and keeps fitting the
 * video. Music already on the timeline by hand gives way. Null in a video without a plan, where music is a clip.
 */
export function planMusic(production: Production, media: MediaView): { summary: string; ops: ProductionOp[] } | null {
  const structure = production.storyboard?.structure;
  if (!structure || !usableAsMusic(media)) return null;
  const label = mediaLabel(media.originalName);
  const laid = production.timeline.tracks.filter((t) => t.id === STUDIO_TRACKS.music).flatMap((t): readonly Clip[] => t.clips);
  const byHand = laid.some((c) => c.provenance.by !== "system");
  return {
    summary: byHand ? "Use as music, in place of the music there" : "Use as music",
    ops: [
      ...(production.media.some((m) => m.mediaId === media.mediaId) ? [] : [{ op: "addMedia" as const, media: { mediaId: media.mediaId, role: "music" as const, label } }]),
      ...(byHand ? laid.map((c) => ({ op: "removeClip" as const, clipId: c.id, ripple: false })) : []),
      { op: "setStoryStructure", structure: { ...structure, music: { mediaId: media.mediaId, level: structure.music?.level ?? "quiet", scenes: null } } },
    ],
  };
}
