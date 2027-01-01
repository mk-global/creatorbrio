/**
 * Deterministic materialization (#283, under #278): the brand background,
 * each scene's realization and the layout that keeps scenes contiguous. None
 * of it calls a model; the same inputs always give the same operations.
 *
 * A scene is realized as clips it owns, on the Studio's tracks: the
 * background still, a `graphics.title-card` with the scene's title, a
 * `captions.timed` clip with its script lines and, once it is narrated
 * (#348), its take on the narration track, the scene as long as the take and
 * a short silence, and the captions timed from the take's words exactly as the
 * compiler times them (`wordCues`). Title cards and captions sit on separate
 * graphics tracks because clips on one track cannot overlap.
 * Re-realizing a scene changes only the clips that differ, and keeps the
 * scene where it is; `layout` alone moves whole scenes.
 *
 * In a run made from a source collection (#483) a scene may be given footage
 * from the film (`SceneFootage`): a dialogue scene is then the film itself, one
 * a-roll clip with its own sound and nothing over it, and a narrator scene shows
 * the film on the b-roll track in place of the background and title card, its
 * sound at -96 dB under the narration and captions. A narrator scene with
 * pictures chosen for its lines (#513) shows them there too, among the footage:
 * frames held, and cards as a title over the background.
 *
 * What a plan says about its cut (#554, `Scene.cut` and `StoryStructure.direction`)
 * is realized here too: a take played in pieces with its pauses between them,
 * a moment of film without narration, the film's sound under the narrator,
 * captions of the film's own words and the fade a video ends with. A
 * production without them gets exactly the clips it always got.
 *
 * In a run with a steady sound (#582) one sound of the film's place lies under a
 * whole narrated scene, on a track of its own that the mix lowers under the
 * voice, and the footage above it is silent (`room-tone.ts`).
 *
 * The motion graphics of the plan (#531) lie over a narrator scene, on a track
 * of their own above its captions, where `graphics-layout.ts` places them.
 */
import { randomUUID } from "node:crypto";
import { writeFile, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import { STUDIO_TRACKS, BACKGROUND_LABEL } from "@/lib/video/production/new-production";
import { isPlanned, sceneSpan } from "@/lib/video/production/scene-span";
import { isLaidMusic, musicByHand } from "@/lib/video/studio/media-placement";
import type { ProductionOp } from "@/lib/video/production/changes";
import { CAPTION_LIMITS, captionWords, cuesOfText } from "@/lib/video/capabilities/captions";
import { FORBIDDEN_TEXT, textLength } from "@/lib/video/capabilities/params";
import { TITLE_CARD_LIMITS } from "@/lib/video/capabilities/title-card";
import type { AudioClip, Clip, FilmSound, GraphicsClip, JsonValue, Keyframe, Production, Scene, SourceRange, StillClip, VideoClip } from "@/types/production";
import { canonicalJson } from "@/lib/video/production/changes";
import { directsCut, playedWords, type Phrased, sceneCaption, sceneLines, wordCues, type TakeWord } from "@/lib/video/production/narration";
import { framesToSourceSpanUs, MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import { clipSlice, digest } from "./fingerprint";
import { DIALOGUE_MIXED, DIALOGUE_MOVED, DIALOGUE_NOT_REALIZED, MOMENT_NOT_REALIZED, hasQuotedLine, isNarratorLine, NARRATION_TAIL_MS, type SceneNarration } from "./narration";
import type { BesideSound } from "./film-cut";
import { momentOf } from "./scene-cut";
import { SILENT_DB } from "./film-sound";
import { piecesUs } from "./take-pieces";
import type { SceneShot } from "./picture-layout";
import { LABEL_SECONDS, type SceneLabel } from "./episode-labels";
import { brandStyle, contrast } from "@/lib/video/motion/brand";
import type { FilmStyle } from "@/lib/video/motion/film-look";
import type { BrandConfig } from "@/types/brand";
import type { PlacedGraphic } from "./graphics-layout";
import { JOIN_FRAMES, roomPieces, type RoomBed } from "./room-tone";
import type { Finding } from "./types";

export const BACKGROUND_GENERATOR = { generator: "creatorbrio.brand-background", generatorVersion: "1" } as const;
export const TITLE_CARD = { id: "graphics.title-card", version: "1.0.0" } as const;
export const CAPTIONS = { id: "captions.timed", version: "1.0.0" } as const;
export const FADE = { id: "graphics.fade", version: "1.0.0" } as const;
export const EPISODE_LABEL = { id: "graphics.episode-label", version: "1.0.0" } as const;
const MOTION = { id: "graphics.motion", version: "1.0.0" } as const;
export { BACKGROUND_LABEL };

const HEX = /^#[0-9a-fA-F]{6}$/;
const FALLBACK = { primary: "#1a1a2e", secondary: "#16213e" };

export interface BackgroundInput {
  canvas: { width: number; height: number };
  colors: { primary: string; secondary: string };
}

/** The least contrast of the captions' white with the ground they are read on. */
const READS_WHITE = 7;

/**
 * The background's colours in a video whose pictures are motion graphics (#615): the ground those are drawn on in the
 * brand's look, so that the video does not change design each time one ends. The brand's own two colours where that
 * ground is too light for the captions.
 */
export function groundOf(brand: Pick<BrandConfig, "colors" | "fonts">): { primary: string; secondary: string } {
  const { background, surface } = brandStyle(brand).palette;
  return Math.min(contrast(background, "#ffffff"), contrast(surface, "#ffffff")) >= READS_WHITE ? { primary: background, secondary: surface } : brand.colors;
}

/** The background's input, with colours a person typed reduced to safe hex values. */
export function backgroundInput(doc: Production, colors: { primary?: string; secondary?: string } | null): BackgroundInput {
  const primary = colors?.primary && HEX.test(colors.primary) ? colors.primary.toLowerCase() : FALLBACK.primary;
  const secondary = colors?.secondary && HEX.test(colors.secondary) ? colors.secondary.toLowerCase() : FALLBACK.secondary;
  return { canvas: { width: doc.format.width, height: doc.format.height }, colors: { primary, secondary } };
}

/**
 * Writes the background PNG into `generatedDir` and returns its path and the
 * generator's input digest. A diagonal gradient between the brand's primary
 * and secondary colours: dark enough for white text, and nothing but the
 * brand's own material goes into it.
 */
export async function writeBackground(generatedDir: string, input: BackgroundInput): Promise<{ file: string; inputSha256: string }> {
  const inputSha256 = digest({ ...BACKGROUND_GENERATOR, ...input });
  const { width, height } = input.canvas;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${input.colors.primary}"/><stop offset="1" stop-color="${input.colors.secondary}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><rect width="100%" height="100%" fill="#000" fill-opacity="0.25"/></svg>`;
  await mkdir(generatedDir, { recursive: true });
  const file = path.join(/*turbopackIgnore: true*/ generatedDir, `brand-background-${inputSha256.slice(0, 16)}.png`);
  // A temporary name of its own: two productions with the same brand and canvas write the same file.
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer());
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
  return { file, inputSha256 };
}

/** The production's background media, if the service added one. */
export function backgroundMediaId(doc: Production): string | null {
  return doc.media.find((m) => m.role === "image" && m.label === BACKGROUND_LABEL)?.mediaId ?? null;
}

export const framesFor = (doc: Production, ms: number) => Math.max(1, Math.round((ms * doc.format.fps) / 1000));

/**
 * Film footage a scene of a run made from a source collection is realized with (#483): the dialogue it quotes, or the
 * pieces of footage shown one after another under its narration (`footagePieces` gives their lengths), or, when pictures
 * were chosen for its lines (#513), the shots `layoutPictures` made of footage and pictures, as long as the scene; or a
 * moment of film that plays by itself (#554). `words` is what is said in the film it plays, when that is captioned; `still`
 * is the picture the video ends on when its last film stops on its words, with no room to fade after them.
 *
 * In a run with a steady sound (#582) `room` is what lies under a narrated scene's shots, null when none of the film has
 * any, and `edgeMs` how long a moment's sound takes to come in and to go. Without them a scene sounds as it always did.
 *
 * In a run told by the rules of #600 (`source.craft`) film that plays with its own sound has one level, `gainDb`, and
 * edges measured for it, `edges`; one that holds only music is `silent`, with the `room` of a scene under it; and beside
 * it the scenes before and after hold what is heard of it before its picture comes (`lead`) and after it is gone (`trail`).
 * `sound` is a moment turned down or without its own sound, as was asked for it (#603).
 */
export type SceneFootage =
  | { kind: "dialogue" | "moment"; source: SourceRange; words?: TakeWord[]; still?: { frameUs: number; ms: number }; edgeMs?: number; gainDb?: number; edges?: { inMs: number; outMs: number }; silent?: true; room?: RoomBed | null; whole?: true; printed?: true; sound?: Exclude<FilmSound, "present"> }
  | { kind: "footage"; pieces: SourceRange[] }
  | { kind: "shots"; shots: SceneShot[]; room?: RoomBed | null; lead?: BesideSound; trail?: BesideSound };

/** Muted, for footage shown under narration: its own sound is not heard. */
export const FOOTAGE_GAIN_DB = SILENT_DB;
/** A moment of film turned down: still there, and no longer as loud as the voice beside it. */
const QUIET_MOMENT_DB = -9;
/** The longest piece of footage shown under narration before a cut, in milliseconds. */
export const FOOTAGE_PIECE_MS = 6000;

/** The lengths in frames of the pieces of footage a narrator scene of `frames` frames is cut into: as few as keep each at most FOOTAGE_PIECE_MS, as even as whole frames allow. */
export function footagePieces(doc: Production, frames: number): number[] {
  const count = Math.max(1, Math.ceil(frames / framesFor(doc, FOOTAGE_PIECE_MS)));
  return Array.from({ length: count }, (_, i) => Math.floor((frames * (i + 1)) / count) - Math.floor((frames * i) / count));
}

/**
 * The length a scene is realized at, in milliseconds: a dialogue scene's footage (#483), a narrated scene's take and a
 * short silence (#348), else its planned length, which is left as it is.
 */
export function sceneMs(scene: Scene, narration: SceneNarration | null, footage: SceneFootage | null = null): number {
  if (footage?.kind === "dialogue" || footage?.kind === "moment") return Math.max(1, Math.round((footage.source.outUs - footage.source.inUs) / 1000)) + (footage.still?.ms ?? 0);
  return narration ? Math.ceil((narration.pieces ? piecesUs(narration.pieces) : narration.durationUs) / 1000) + (narration.tailMs ?? NARRATION_TAIL_MS) : scene.durationTargetMs.max;
}

/** How long a sound takes to come in or go at a cut of a video with a direction, in seconds: too short to notice, long enough not to click (#554). */
const EDGE_SECONDS = 0.15;

/** How long a moment of film takes to be heard and to go in a run with a steady sound, in milliseconds: it begins and ends in the middle of its own sound, which started abruptly (#582). */
export const MOMENT_EDGE_MS = 500;

/** The video's direction and, for its last scene, how it ends. */
function directionOf(doc: Production, scene: Scene) {
  const direction = doc.storyboard?.structure?.direction;
  const last = doc.storyboard?.scenes.at(-1)?.id === scene.id;
  return { direction, fadeFrames: last && direction?.ending && direction.ending.fadeMs > 0 ? framesFor(doc, direction.ending.fadeMs) : 0 };
}

/** Film as a video clip of `duration` frames from `start`: its source from the range's start, as long as the clip at normal speed, with its own sound, or at `gainDb` under narration. `fades`: its sound comes in and goes gently, over `out` frames when it is the last, and over `edgeMs`, or over `edges` on each side, when that is asked. */
function filmClip(doc: Production, scene: Scene, id: string, range: SourceRange, start: number, duration: number, gainDb: Keyframe<number>[] | null, fades: { out: number; edgeMs?: number; edges?: { inMs: number; outMs: number } } | null = null): Omit<VideoClip, "provenance"> {
  const source = { mediaId: range.mediaId, inUs: range.inUs, outUs: range.inUs + framesToSourceSpanUs(duration, doc.format.fps) };
  const edge = Math.min(Math.round((fades?.edgeMs === undefined ? EDGE_SECONDS : fades.edgeMs / 1000) * doc.format.fps), Math.floor(duration / 3));
  const most = Math.floor(duration / 3);
  const frames = (ms: number) => Math.min(Math.round((ms / 1000) * doc.format.fps), most);
  const audio = fades?.edges ? { gainDb: gainDb ?? [], fadeInFrames: frames(fades.edges.inMs), fadeOutFrames: Math.min(duration - most, Math.max(frames(fades.edges.outMs), fades.out)) } : fades ? { gainDb: gainDb ?? [], fadeInFrames: edge, fadeOutFrames: Math.min(duration - edge, Math.max(edge, fades.out)) } : gainDb ? { gainDb } : null;
  return { kind: "video", id, start, duration, source, ...(audio ? { audio } : {}), sceneId: scene.id };
}

const MUTED: Keyframe<number>[] = [{ frame: 0, value: FOOTAGE_GAIN_DB }];

/** A scene's shots as clips one after another from `start` (#513): footage muted, held frames, and each card as its words over the brand background. */
function shotClips(doc: Production, scene: Scene, shots: readonly SceneShot[], backgroundId: string, start: number, style: FilmStyle | null): Array<{ trackId: string; clip: DesiredClip }> {
  const { fadeFrames } = directionOf(doc, scene);
  let at = start;
  return shots.flatMap((shot, i): Array<{ trackId: string; clip: DesiredClip }> => {
    const id = `${scene.id}-shot-${i + 1}`;
    const place = { start: at, duration: shot.frames, sceneId: scene.id };
    at += shot.frames;
    if (shot.kind === "film") return [{ trackId: STUDIO_TRACKS.images, clip: filmClip(doc, scene, id, shot.source, place.start, shot.frames, shot.gainDb ?? MUTED, shot.gainDb?.some((k) => k.value > FOOTAGE_GAIN_DB) ? { out: i === shots.length - 1 ? fadeFrames : 0 } : null) }];
    if (shot.kind === "hold") return [{ trackId: STUDIO_TRACKS.images, clip: { kind: "still", id, ...place, mediaId: shot.mediaId, frameUs: shot.frameUs, ...(shot.framing ? { framing: shot.framing } : {}) } }];
    return [
      { trackId: STUDIO_TRACKS.images, clip: { kind: "still", id, ...place, mediaId: backgroundId } },
      { trackId: STUDIO_TRACKS.titles, clip: { kind: "graphics", id: `${id}-card`, ...place, capability: { ...TITLE_CARD, params: { title: shot.text, align: "center", scrim: false, ...lookIn(style) } }, layer: "front" } },
    ];
  });
}

/** The steady sound under a scene's shots as clips from `start` (#582): it comes and goes at the scene's edges, with the picture where the video ends, and for a moment where the stretch begins again. */
function roomClips(doc: Production, scene: Scene, bed: RoomBed, start: number, sceneFrames: number): Array<{ trackId: string; clip: DesiredClip }> {
  const { fadeFrames } = directionOf(doc, scene);
  const edge = Math.round(EDGE_SECONDS * doc.format.fps);
  return roomPieces(bed, sceneFrames, doc.format.fps).map(({ at, frames, source }, i, all) => {
    const fadeInFrames = Math.min(i === 0 ? edge : JOIN_FRAMES, Math.floor(frames / 2));
    const fadeOutFrames = Math.min(i === all.length - 1 ? Math.max(edge, fadeFrames) : JOIN_FRAMES, frames - fadeInFrames);
    return { trackId: STUDIO_TRACKS.room, clip: { kind: "audio", id: `${scene.id}-room-${i + 1}`, start: start + at, duration: frames, source, gainDb: [{ frame: 0, value: bed.gainDb }], fadeInFrames, fadeOutFrames, sceneId: scene.id } };
  });
}

/** What is heard of the film beside a scene (#600): at the scene's end before its picture comes, and at the scene's start after it is gone, each fading over its whole length. */
function besideClips(doc: Production, scene: Scene, { lead, trail }: Pick<Extract<SceneFootage, { kind: "shots" }>, "lead" | "trail">, start: number, sceneFrames: number): Array<{ trackId: string; clip: DesiredClip }> {
  const clip = (which: "lead" | "trail", { source, gainDb }: BesideSound): { trackId: string; clip: DesiredClip } => {
    const frames = Math.round(((source.outUs - source.inUs) * doc.format.fps) / MICROSECONDS_PER_SECOND);
    return { trackId: STUDIO_TRACKS.beside, clip: { kind: "audio", id: `${scene.id}-${which}`, start: which === "trail" ? start : start + sceneFrames - frames, duration: frames, source, gainDb: [{ frame: 0, value: gainDb }], fadeInFrames: which === "lead" ? frames : 0, fadeOutFrames: which === "trail" ? frames : 0, sceneId: scene.id } };
  };
  return [...(trail ? [clip("trail", trail)] : []), ...(lead ? [clip("lead", lead)] : [])];
}

/** The narrator's level where the scene's plan asks for another than usual (#556), or the narrator is turned down to stand beside the film's quotations (#600). */
const voiceGain = (scene: Scene, narration: SceneNarration): Keyframe<number>[] => {
  const value = (scene.cut?.voiceDb ?? 0) - (narration.downDb ?? 0);
  return value === 0 ? [] : [{ frame: 0, value, ease: "hold" }];
};

/** A narrated scene's take as a clip from `start`: the whole take, its frames the source span's to the nearest frame. */
function voiceClip(doc: Production, scene: Scene, narration: SceneNarration, start: number, sceneFrames: number): Omit<AudioClip, "provenance"> {
  const fps = doc.format.fps;
  const whole = Math.max(1, Math.round((narration.durationUs * fps) / MICROSECONDS_PER_SECOND));
  const duration = Math.min(whole, sceneFrames);
  const outUs = duration === whole ? narration.durationUs : framesToSourceSpanUs(duration, fps);
  return { kind: "audio", id: `${scene.id}-voice`, start, duration, source: { mediaId: narration.mediaId, inUs: 0, outUs }, gainDb: voiceGain(scene, narration), sceneId: scene.id };
}

/** A narrated scene's take as the clips it plays: the whole take, or its pieces with their silences between them (#554). A piece's frames are rounded down, so it never reaches the word after it. */
function voiceClips(doc: Production, scene: Scene, narration: SceneNarration, start: number, sceneFrames: number): Array<Omit<AudioClip, "provenance">> {
  if (!narration.pieces) return [voiceClip(doc, scene, narration, start, sceneFrames)];
  const { fps } = doc.format;
  let us = 0;
  return narration.pieces.flatMap((piece, i): Array<Omit<AudioClip, "provenance">> => {
    const at = Math.round((us * fps) / MICROSECONDS_PER_SECOND);
    us += piece.outUs - piece.inUs + piece.gapUs;
    const duration = Math.min(Math.max(1, Math.floor(((piece.outUs - piece.inUs) * fps) / MICROSECONDS_PER_SECOND)), sceneFrames - at);
    if (duration < 1) return [];
    const source = { mediaId: narration.mediaId, inUs: piece.inUs, outUs: piece.inUs + framesToSourceSpanUs(duration, fps) };
    return [{ kind: "audio", id: i === 0 ? `${scene.id}-voice` : `${scene.id}-voice-${i + 1}`, start: start + at, duration, source, gainDb: voiceGain(scene, narration), sceneId: scene.id }];
  });
}

/** With a style (#602) its captions say who speaks, and are phrased for it. */
const phrased = (doc: Production, scene: Scene, style: FilmStyle | null): Phrased | null => (directsCut(doc, scene) ? { fps: doc.format.fps, ...(style ? { spoken: true as const } : {}) } : null);

/** A narrated scene's caption cues: the words its take plays, at the frames it says them, as the compiler shows them. Null when they cannot all be shown. */
function narratedCues(doc: Production, scene: Scene, narration: SceneNarration, start: number, duration: number, style: FilmStyle | null = null) {
  const words = voiceClips(doc, scene, narration, start, duration).flatMap((clip) => playedWords(clip, narration.words, doc.format.fps, directsCut(doc, scene) ? "clip" : null));
  return wordCues(words, start, start + duration, phrased(doc, scene, style));
}

/** The captions of the film's own words while they are heard (#554): at the times it says them, or, where a person worded a quoted line otherwise, their words over the scene. */
function filmCues(doc: Production, scene: Scene, source: SourceRange, words: readonly TakeWord[], frames: number, style: FilmStyle | null, whole = false) {
  const caption = sceneCaption(doc, scene);
  const said = words.map((w) => w.text).join(" ");
  // `whole`: all that is said in it (#600), and every line it quotes is still in the film's words.
  if (!whole && scene.scriptLineIds.length > 0 && captionWords(caption) !== captionWords(said)) return caption ? cuesOfText(caption, frames) : [];
  // A word the clip ends in the middle of is not heard as one: its caption would flash for a frame.
  const heard = whole ? words.filter((w) => (w.startUs + w.endUs) / 2 < source.outUs) : words;
  return wordCues(playedWords({ start: 0, source }, heard, doc.format.fps, "word"), 0, frames, phrased(doc, scene, style), true) ?? [];
}

type Cue = { start: number; end: number; text: string };

/**
 * The longest stretch of a scene on the captions track that nothing a person put there covers, and the cues said in it:
 * their clip is never moved or replaced, and the film's words are captioned beside it (#554). Null when none is left.
 */
function besideOthers(doc: Production, start: number, frames: number, cues: readonly Cue[]): { from: number; frames: number; cues: Cue[] } | null {
  const others = (doc.timeline.tracks.find((t) => t.id === STUDIO_TRACKS.captions)?.clips as Clip[] | undefined ?? [])
    .filter((c) => c.sceneId === undefined && c.start < start + frames && start < c.start + c.duration)
    .map((c) => ({ from: Math.max(0, c.start - start), to: Math.min(frames, c.start + c.duration - start) }))
    .sort((a, b) => a.from - b.from);
  if (others.length === 0) return { from: 0, frames, cues: [...cues] };
  const free = [...others, { from: frames, to: frames }].map((o, i) => ({ from: i === 0 ? 0 : others[i - 1].to, to: o.from }));
  const [longest] = free.sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from);
  // Only cues wholly in it: half a phrase would say something else.
  const said = cues.filter((c) => c.start >= longest.from && c.end <= longest.to).map((c) => ({ ...c, start: c.start - longest.from, end: c.end - longest.from }));
  return said.length > 0 ? { from: longest.from, frames: longest.to - longest.from, cues: said } : null;
}

/** The captions clip of a scene, `raised` over words the film itself prints (#602). With a style, who says its words: the film's own are told from the narrator's by their colour. */
function captionClip(doc: Production, scene: Scene, start: number, duration: number, cues: readonly Cue[], style: FilmStyle | null, by: "narrator" | "film", raised = false): { trackId: string; clip: DesiredClip } {
  return {
    trackId: STUDIO_TRACKS.captions,
    clip: { kind: "graphics", id: `${scene.id}-cap`, start, duration, capability: { ...CAPTIONS, params: { preset: "sentence", position: raised ? "raised" : "lower", ...(directsCut(doc, scene) ? { wrap: "balanced", ...(style ? { voice: by, ...(by === "film" ? { accent: style.quoted } : {}) } : {}) } : {}), cues: cues.map((c) => ({ ...c })) } }, layer: "front", sceneId: scene.id },
  };
}

export function ownedClips(doc: Production, sceneId: string): Array<{ trackId: string; clip: Clip }> {
  return doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === sceneId).map((clip) => ({ trackId: t.id, clip })));
}

function timelineEnd(doc: Production): number {
  return Math.max(0, ...doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => c.start + c.duration)));
}

/** What would stop a scene from being realized, as findings. `moved`: the words it quotes are not where they were in its footage's transcript (#544). */
export function realizeBlockers(doc: Production, scene: Scene, narration: SceneNarration | null = null, footage: SceneFootage | null = null, moved = false): Finding[] {
  const findings: Finding[] = [];
  // A dialogue scene is never realized as a title card: it is the film, or it waits until the film can be read (#476, #483).
  if (hasQuotedLine(doc, scene)) {
    // A scene holding narrator lines too is held with its reason (#489): realized as the film, its take and captions would be dropped.
    const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
    const mixed = scene.scriptLineIds.some((id) => { const line = lines.get(id); return line !== undefined && isNarratorLine(line); });
    if (mixed) return [{ code: "dialogue_not_realized", severity: "material", sceneId: scene.id, message: DIALOGUE_MIXED }];
    return footage?.kind === "dialogue" ? [] : [{ code: "dialogue_not_realized", severity: "material", sceneId: scene.id, message: moved ? DIALOGUE_MOVED : DIALOGUE_NOT_REALIZED }];
  }
  // Nor is a moment of film (#554): a card in its place would say nothing went wrong.
  if (momentOf(scene) && footage?.kind !== "moment") return [{ code: "moment_not_realized", severity: "material", sceneId: scene.id, message: MOMENT_NOT_REALIZED }];
  const { shown, held } = sceneLines(doc, scene);
  const caption = shown.join(" ");
  if (scene.title.trim().length === 0 || textLength(scene.title) > TITLE_CARD_LIMITS.title) {
    findings.push({ code: "title_too_long", severity: "material", sceneId: scene.id, message: `the title must be 1 to ${TITLE_CARD_LIMITS.title} characters to fit a title card` });
  }
  const words = caption.split(/\s+/).filter(Boolean).length;
  // A scene whose every line is held has no caption to show, which is not a fault: it keeps its title card until a line is released.
  // Nor is a beat scene's (#460): it has no lines by design, a pause at its planned length, and gets no caption.
  if ((caption.length === 0 && held === 0 && scene.scriptLineIds.length > 0) || words > CAPTION_LIMITS.words) {
    findings.push({ code: "caption_too_long", severity: "material", sceneId: scene.id, message: `the scene's lines must have 1 to ${CAPTION_LIMITS.words} words of captions` });
  }
  if (FORBIDDEN_TEXT.test(scene.title) || FORBIDDEN_TEXT.test(caption)) {
    findings.push({ code: "unusable_text", severity: "material", sceneId: scene.id, message: "the title or caption contains a line break, tab or control character, which title cards and captions cannot show" });
  }
  if (narration && findings.length === 0 && narratedCues(doc, scene, narration, 0, framesFor(doc, sceneMs(scene, narration))) === null) {
    findings.push({ code: "captions_unfit", severity: "material", sceneId: scene.id, message: "the narration's words cannot all be shown as captions within the captions' limits, and a word is never cut; shorten the scene's lines" });
  }
  return findings;
}

export type DesiredClip = Omit<StillClip, "provenance"> | Omit<GraphicsClip, "provenance"> | Omit<AudioClip, "provenance"> | Omit<VideoClip, "provenance">;

/** The clips a scene's realization should have, starting at `start`, with its take when it is narrated, its film footage when it has some (#483) and its motion graphics where they were placed (#531). */
export function desiredClips(doc: Production, scene: Scene, backgroundId: string, start: number, narration: SceneNarration | null = null, footage: SceneFootage | null = null, graphics: readonly PlacedGraphic[] = [], episode: SceneLabel | null = null, style: FilmStyle | null = null): Array<{ trackId: string; clip: DesiredClip }> {
  const duration = framesFor(doc, sceneMs(scene, narration, footage));
  // A dialogue scene is the film saying its words: nothing is laid over it but their captions, in a video that has them (#554). Its whole frames, rounded down, so its source never ends after the snapped range (#489).
  const { direction, fadeFrames } = directionOf(doc, scene);
  /** Where in the series the scene is (#587), from where the film settles there. */
  const label = (frames: number): ReturnType<typeof desiredClips> => {
    if (episode === null) return [];
    const from = labelFrame(doc, episode.at);
    const length = Math.min(framesFor(doc, (episode.seconds ?? LABEL_SECONDS) * 1000), frames - from);
    return [{ trackId: STUDIO_TRACKS.labels, clip: { kind: "graphics", id: `${scene.id}-episode`, start: start + from, duration: length, capability: { ...EPISODE_LABEL, params: { text: episode.text, ...(episode.title ? { title: episode.title } : {}), ...lookIn(style) } }, layer: "front", sceneId: scene.id } }];
  };
  /** The fade the video ends with, over the end of its last scene, on a track of its own above every other. */
  const fade = (frames: number): ReturnType<typeof desiredClips> => {
    if (fadeFrames === 0 || !doc.timeline.tracks.some((t) => t.id === STUDIO_TRACKS.fade)) return [];
    const length = Math.min(fadeFrames, frames);
    return [{ trackId: STUDIO_TRACKS.fade, clip: { kind: "graphics", id: `${scene.id}-fade`, start: start + frames - length, duration: length, capability: { ...FADE, params: { to: "black" } }, layer: "front", sceneId: scene.id } }];
  };
  if (footage?.kind === "dialogue" || footage?.kind === "moment") {
    const frames = Math.max(1, Math.floor(((footage.source.outUs - footage.source.inUs) * doc.format.fps) / MICROSECONDS_PER_SECOND));
    const cues = footage.words && !scene.captions.hidden ? filmCues(doc, scene, footage.source, footage.words, frames, style, footage.whole) : [];
    const still = footage.still ? framesFor(doc, footage.still.ms) : 0;
    const shown = cues.length > 0 ? besideOthers(doc, start, frames, cues) : null;
    return [
      // The film's sound goes with the picture: what the fade takes of it before a held picture, if any.
      { trackId: STUDIO_TRACKS.footage, clip: filmClip(doc, scene, `${scene.id}-${footage.kind}`, footage.source, start, frames, footage.silent || footage.sound === "off" ? MUTED : footage.gainDb || footage.sound ? [{ frame: 0, value: (footage.gainDb ?? 0) + (footage.sound ? QUIET_MOMENT_DB : 0) }] : null, direction || footage.kind === "moment" ? { out: Math.max(0, fadeFrames - still), ...(footage.edgeMs === undefined ? {} : { edgeMs: footage.edgeMs }), ...(footage.edges ? { edges: footage.edges } : {}) } : null) },
      ...(footage.silent && footage.room ? roomClips(doc, scene, footage.room, start, frames) : []),
      ...(footage.still ? [{ trackId: STUDIO_TRACKS.footage, clip: { kind: "still" as const, id: `${scene.id}-last`, start: start + frames, duration: still, mediaId: footage.source.mediaId, frameUs: footage.still.frameUs, sceneId: scene.id } }] : []),
      ...(shown ? [captionClip(doc, scene, start + shown.from, shown.frames, shown.cues, style, "film", footage.printed)] : []),
      ...label(frames),
      ...fade(frames + still),
    ];
  }
  const caption = sceneCaption(doc, scene);
  const cues = narration ? narratedCues(doc, scene, narration, start, duration, style) : cuesOfText(caption, duration);
  const lengths = footagePieces(doc, duration);
  const film = footage?.kind === "footage" && footage.pieces.length === lengths.length ? footage.pieces : null;
  const shots = footage?.kind === "shots" && footage.shots.reduce((sum, s) => sum + s.frames, 0) === duration ? footage.shots : null;
  let at = start;
  const clips: ReturnType<typeof desiredClips> = shots
    ? shotClips(doc, scene, shots, backgroundId, start, style)
    : film
    ? film.map((range, i) => {
        const clip = filmClip(doc, scene, `${scene.id}-footage-${i + 1}`, range, at, lengths[i], MUTED);
        at += lengths[i];
        return { trackId: STUDIO_TRACKS.images, clip };
      })
    : [
        { trackId: STUDIO_TRACKS.images, clip: { kind: "still", id: `${scene.id}-bg`, start, duration, mediaId: backgroundId, sceneId: scene.id } },
        {
          trackId: STUDIO_TRACKS.titles,
          clip: { kind: "graphics", id: `${scene.id}-title`, start, duration, capability: { ...TITLE_CARD, params: { title: scene.title, align: "center", scrim: false, ...lookIn(style) } }, layer: "front", sceneId: scene.id },
        },
      ];
  // With every line held there is nothing to caption: no caption clip, so the held text is shown nowhere.
  if (caption.length > 0 && cues !== null && cues.length > 0 && !scene.captions.hidden) clips.push(captionClip(doc, scene, start, duration, cues, style, "narrator"));
  if (narration) clips.push(...voiceClips(doc, scene, narration, start, duration).map((clip) => ({ trackId: STUDIO_TRACKS.narration, clip })));
  if (shots && footage?.kind === "shots" && footage.room) clips.push(...roomClips(doc, scene, footage.room, start, duration));
  if (shots && footage?.kind === "shots") clips.push(...besideClips(doc, scene, footage, start, duration));
  if (film || shots) clips.push(...label(duration));
  clips.push(...fade(duration));
  for (const g of graphics) {
    clips.push({ trackId: STUDIO_TRACKS.motion, clip: { kind: "graphics", id: g.id, start: start + g.start, duration: g.duration, capability: { ...MOTION, params: g.graphic as unknown as JsonValue }, layer: "front", sceneId: scene.id, plannedAt: g.plannedAt } });
  }
  return clips;
}

/** A label's or a card's look as its parameters; none in a video without a style. */
const lookIn = (style: FilmStyle | null): { look?: { [key: string]: string } } => (style ? { look: { ground: style.ground, text: style.text, accent: style.accent, heading: style.fonts.heading, body: style.fonts.body } } : {});

const labelFrame = (doc: Production, at: number) => Math.round(at * doc.format.fps);

/** The label a scene shows now (#587) and where, or null. */
export function shownLabel(doc: Production, sceneId: string): SceneLabel | null {
  const clip = ownedClips(doc, sceneId).map((o) => o.clip).find((c): c is GraphicsClip => c.kind === "graphics" && c.capability.id === EPISODE_LABEL.id);
  const text = (clip?.capability.params as { text?: unknown } | undefined)?.text;
  return clip && typeof text === "string" ? { text, at: Math.max(0, clip.start - (sceneSpan(doc, sceneId)?.start ?? clip.start)) / doc.format.fps } : null;
}

/**
 * Whether a scene has room for a label (#587), `at` seconds into it, which gives way to every title and graphic shown
 * while it would be: the scene's own, among its `clips` from frame 0, and what a person put where it lies, or will lie
 * once it follows the scene before it.
 */
export function roomForLabel(doc: Production, scene: Scene, clips: ReturnType<typeof desiredClips>, at = 0, seconds = LABEL_SECONDS): boolean {
  const beside = (trackId: string) => trackId === STUDIO_TRACKS.captions || trackId === STUDIO_TRACKS.fade;
  const from = labelFrame(doc, at);
  const length = framesFor(doc, seconds * 1000);
  if (clips.some(({ trackId, clip }) => clip.kind === "graphics" && !beside(trackId) && clip.start < from + length && clip.start + clip.duration > from)) return false;
  const others = doc.timeline.tracks.flatMap((t): Clip[] => (t.kind === "graphics" && !beside(t.id) ? t.clips.filter((c) => c.sceneId !== scene.id) : []));
  const start = sceneSpan(doc, scene.id)?.start ?? null;
  const scenes = doc.storyboard?.scenes ?? [];
  const before = scenes[scenes.findIndex((s) => s.id === scene.id) - 1];
  const follows = before ? (sceneSpan(doc, before.id)?.end ?? null) : null;
  return !others.some((c) => {
    const end = c.start + c.duration;
    const lies = (scene: number) => c.start < scene + from + length && end > scene + from;
    // Before it follows the other, only what is there already counts: what comes after moves with it.
    return (start !== null && lies(start)) || (follows !== null && c.start < follows && lies(follows));
  });
}

/**
 * The operations that realize a scene: only the clips that differ are
 * replaced, stale owned clips are removed, then the realization is recorded
 * and the scene advanced to `realized` under `policy`.
 */
export function realizeOps(doc: Production, scene: Scene, backgroundId: string, advance: { policy: string; evidence: string[] }, narration: SceneNarration | null = null, footage: SceneFootage | null = null, graphics: readonly PlacedGraphic[] = [], episode: SceneLabel | null = null, style: FilmStyle | null = null): ProductionOp[] {
  const owned = ownedClips(doc, scene.id);
  const span = sceneSpan(doc, scene.id);
  const start = span?.start ?? timelineEnd(doc);
  const desired = desiredClips(doc, scene, backgroundId, start, narration, footage, graphics, episode, style);
  const ops: ProductionOp[] = [];
  const wanted = new Set(desired.map((d) => d.clip.id));
  for (const o of owned) if (!wanted.has(o.clip.id)) ops.push({ op: "removeClip", clipId: o.clip.id, ripple: false });
  for (const d of desired) {
    const existing = owned.find((o) => o.clip.id === d.clip.id);
    if (existing && existing.trackId === d.trackId && canonicalJson(clipSlice(existing.clip)) === canonicalJson(d.clip)) continue;
    if (existing) ops.push({ op: "removeClip", clipId: d.clip.id, ripple: false });
    ops.push({ op: "insertClip", trackId: d.trackId, clip: d.clip as never });
  }
  // A scene that changes length moves every later clip by the same amount in
  // the same change set: the one uniform ripple a scene's scope allows, so
  // later scenes never overlap it and keep their scene-relative evidence.
  // The next piece of the plan's music stays where it is when it goes on from
  // one that began earlier, and any music when it would run into one (#559); so
  // does no other clip.
  if (span) {
    const oldEnd = span.end;
    const newEnd = Math.max(start, ...desired.map((d) => d.clip.start + d.clip.duration));
    const delta = newEnd - oldEnd;
    if (delta !== 0) {
      const own = new Set(owned.map((o) => o.clip.id));
      for (const track of doc.timeline.tracks) {
        const others = (track.clips as Clip[]).filter((c) => !own.has(c.id)).sort((a, b) => a.start - b.start);
        let until = Math.max(-1, ...others.filter((c) => c.start < oldEnd).map((c) => c.start + c.duration));
        for (const clip of others.filter((c) => c.start >= oldEnd)) {
          if (track.kind === "audio" && track.role === "music" && clip.sceneId === undefined && ((clip.start === until && isLaidMusic(clip)) || clip.start + delta < until)) until = clip.start + clip.duration;
          else ops.push({ op: "moveClip", clipId: clip.id, start: clip.start + delta });
        }
      }
    }
  }
  // How the take was laid, for the captions that follow it later (#554); only a scene cut the new way records it.
  const pieces = desired.flatMap(({ trackId, clip }) => (trackId === STUDIO_TRACKS.narration && clip.kind === "audio" ? [{ at: clip.start - start, inUs: clip.source.inUs, outUs: clip.source.outUs }] : []));
  const take = narration && pieces.length > 0 && directsCut(doc, scene) ? { mediaId: narration.mediaId, pieces } : null;
  ops.push({ op: "setSceneRealization", sceneId: scene.id, realization: { clipIds: desired.map((d) => d.clip.id), ...(take ? { take } : {}) } });
  const path: Record<string, Array<"producing" | "realized">> = { proposed: ["producing", "realized"], blocked: ["producing", "realized"], realized: ["producing", "realized"], producing: ["realized"] };
  for (const status of path[scene.status] ?? []) ops.push({ op: "setSceneStatus", sceneId: scene.id, status, advance });
  return ops;
}

/** Whether a scene's clips are exactly what realizing it now would give. */
export function realizedAsDesired(doc: Production, scene: Scene, backgroundId: string, narration: SceneNarration | null = null, footage: SceneFootage | null = null, graphics: readonly PlacedGraphic[] = [], episode: SceneLabel | null = null, style: FilmStyle | null = null): boolean {
  if (!scene.realization || scene.status !== "realized") return false;
  const owned = ownedClips(doc, scene.id);
  const span = sceneSpan(doc, scene.id);
  if (!span) return false;
  const desired = desiredClips(doc, scene, backgroundId, span.start, narration, footage, graphics, episode, style);
  const a = owned.map((o) => ({ trackId: o.trackId, clip: clipSlice(o.clip) })).sort((x, y) => canonicalJson(x).localeCompare(canonicalJson(y)));
  const b = desired.map((d) => ({ trackId: d.trackId, clip: d.clip })).sort((x, y) => canonicalJson(x).localeCompare(canonicalJson(y)));
  return canonicalJson(a) === canonicalJson(b);
}

/**
 * The plan's motion graphics that lie out of their scene, or whose lines another scene says now (#531), taken off before
 * any scene is realized so that they are never where another scene's go: each is laid out again with its scene.
 */
export function strayGraphics(doc: Production, { id: sceneId, realization, scriptLineIds }: Scene): ProductionOp[] {
  const span = sceneSpan(doc, sceneId);
  const moved = new Set(doc.storyboard?.structure?.graphics?.filter((g) => !scriptLineIds.includes(g.fromLineId)).map((g) => g.id));
  const stray = ownedClips(doc, sceneId).flatMap(({ clip }) => (isPlanned(clip) && span && (moved.has(clip.id) || clip.start < span.start || clip.start + clip.duration > span.end) ? [clip.id] : []));
  if (stray.length === 0 || !realization) return [];
  const { clipIds, take } = realization;
  return [...stray.map((clipId): ProductionOp => ({ op: "removeClip", clipId, ripple: false })), { op: "setSceneRealization", sceneId, realization: { clipIds: clipIds.filter((id) => !stray.includes(id)), ...(take ? { take } : {}) } }];
}

/**
 * A look's changes as automatic production stores them (#603), one part after the other: a scene that stays and loses a
 * clip it lists, as a graphic taken away, is first recorded without it. The engine does that for a person; automatic
 * production's own record is taken as it is sent, and never together with what is planned.
 */
export function clipsTakenFirst(doc: Production, ops: readonly ProductionOp[]): { taken: ProductionOp[]; planned: ProductionOp[] } {
  const gone = new Set(ops.flatMap((op) => (op.op === "removeClip" ? [op.clipId] : [])));
  const said = new Set(ops.flatMap((op) => (op.op === "setSceneRealization" || op.op === "removeScene" ? [op.sceneId] : [])));
  const records: ProductionOp[] = [];
  const listed = new Set<string>();
  for (const { id, realization } of doc.storyboard?.scenes ?? []) {
    const lost = realization && !said.has(id) ? realization.clipIds.filter((c) => gone.has(c)) : [];
    if (!realization || lost.length === 0) continue;
    for (const c of lost) listed.add(c);
    records.push({ op: "setSceneRealization", sceneId: id, realization: { clipIds: realization.clipIds.filter((c) => !gone.has(c)), ...(realization.take ? { take: realization.take } : {}) } });
  }
  const theirs = (op: ProductionOp) => op.op === "removeClip" && listed.has(op.clipId);
  return { taken: [...ops.filter(theirs), ...records], planned: ops.filter((op) => !theirs(op)) };
}

/**
 * A clip that is not automatic production's to move and would lie on another of its track in `doc`: the engine refuses
 * that, and it is never moved or replaced. One a person placed, or a motion graphic of a scene they keep.
 */
export function inTheWay(doc: Production): Clip | null {
  for (const track of doc.timeline.tracks) {
    const clips = [...(track.clips as Clip[])].sort((a, b) => a.start - b.start);
    for (const [i, clip] of clips.entries()) {
      const on = clips.slice(i + 1).find((c) => c.start < clip.start + clip.duration);
      const placed = on && [clip, on].find((c) => c.provenance.by !== "system" || isPlanned(c));
      if (placed) return placed;
    }
  }
  return null;
}

/** What is said of a scene that waits for the person to move their clip (#556). */
export function inTheWayFinding(doc: Production, clip: Clip, sceneId?: string): Finding {
  const kind = { audio: "a sound", still: "a still", video: "a piece of footage", graphics: clip.kind === "graphics" && clip.capability.id === CAPTIONS.id ? "a caption" : "a title or graphic" }[clip.kind];
  const what = isPlanned(clip) ? "the motion graphic" : `${kind} you placed by hand`;
  const seconds = Math.floor(clip.start / doc.format.fps);
  return {
    code: "clip_in_the_way",
    severity: "material",
    ...(sceneId ? { sceneId } : {}),
    message: `${what} at ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} is where ${sceneId ? "this scene" : "a scene"} has to go now; move it or take it away and automatic production goes on. Until then ${sceneId ? "the scene stays as it was" : "the scenes stay where they are"} and the video is not rendered again`,
  };
}

/** Clips a person put on the timeline outside every scene: nothing in the plan says where they belong. */
const placedApart = (doc: Production): Array<{ trackId: string; clip: Clip }> => doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => !c.sceneId && c.provenance.by !== "system").map((clip) => ({ trackId: t.id, clip })));

export interface Layout {
  ops: ProductionOp[];
  /** The scenes that move. */
  moved: string[];
  /** The clips a person placed outside the scenes that move with them (#556), each with its new start. */
  apart: Array<{ clip: Clip; start: number }>;
  /** Of those, the ones that would then lie on another clip of their track. */
  blocked: Clip[];
  /** Whether pieces of the plan's music move or are cut short, which no scene's scope covers (#559). */
  music: boolean;
}

/**
 * Moves whole scenes so they follow one another in storyboard order from frame 0; empty when already so.
 *
 * What a person placed outside the scenes keeps its place in the film (#556): it moves with the scene it starts in, or,
 * after the last scene, with the end. Over a scene that is taken out it starts where the film goes on. One that runs
 * over several scenes stays where it is when their order changes, as music under a whole video does.
 *
 * `order` lays them out in another order, or without the scenes it leaves out; `without` are clips about to be removed,
 * whose scene keeps its room; `fresh` are scenes put after everything else a moment ago, which no clip was placed over.
 *
 * The plan's music is laid again by every pass, so it is left alone here, until a person changes a piece of it: then no
 * pass does, and what is left of it keeps its place in the film too (#559).
 */
export function layoutOps(doc: Production, options: { order?: readonly string[]; without?: ReadonlySet<string>; fresh?: ReadonlySet<string> } = {}): Layout {
  const ops: ProductionOp[] = [];
  const moved: string[] = [];
  const order = options.order ?? (doc.storyboard?.scenes ?? []).map((s) => s.id);
  const spans = (doc.storyboard?.scenes ?? []).flatMap(({ id }) => {
    const span = sceneSpan(doc, id);
    return span ? [{ id, owned: ownedClips(doc, id), ...span }] : [];
  });
  const to = new Map<string, number>();
  let cursor = 0;
  for (const id of order) {
    const span = spans.find((s) => s.id === id);
    if (!span) continue;
    to.set(id, cursor);
    if (span.start !== cursor) {
      moved.push(id);
      // A graphic of the plan can start before its scene when it was put there: it goes no earlier than the video does (#531).
      for (const o of span.owned) if (!options.without?.has(o.clip.id)) ops.push({ op: "moveClip", clipId: o.clip.id, start: Math.max(0, o.clip.start - span.start + cursor) });
    }
    cursor += span.end - span.start;
  }
  const settled = spans.filter((s) => !options.fresh?.has(s.id)).sort((a, b) => a.start - b.start);
  const apart: Layout["apart"] = [];
  const last = settled.at(-1);
  for (const { clip } of last ? placedApart(doc) : []) {
    if (options.without?.has(clip.id)) continue;
    const start = placeOf(clip, settled, to, cursor);
    if (start === clip.start) continue;
    apart.push({ clip, start });
    ops.push({ op: "moveClip", clipId: clip.id, start });
  }
  const music = last && musicByHand(doc) ? keptMusic(doc, (clip) => placeOf(clip, settled, to, cursor), cursor, new Map(apart.map((a) => [a.clip.id, a.start])), options.without) : [];
  return { ops: [...ops, ...music], moved, apart, blocked: blockedBy(doc, ops, options), music: music.length > 0 };
}

/**
 * The pieces of the plan's music a person did not change, beside one they did: each moves with the film like theirs, and
 * gives way to what it would then lie on, and to the end of the video, instead of keeping an edit from being made.
 */
function keptMusic(doc: Production, placeIn: (clip: Clip) => number, end: number, moved: ReadonlyMap<string, number>, without?: ReadonlySet<string>): ProductionOp[] {
  const { fps } = doc.format;
  return doc.timeline.tracks.flatMap((track): ProductionOp[] => {
    const clips = (track.clips as Clip[]).filter((c) => !without?.has(c.id));
    const theirs = clips.filter((c) => !isLaidMusic(c)).map((c) => ({ from: moved.get(c.id) ?? c.start, to: (moved.get(c.id) ?? c.start) + c.duration }));
    let free = 0;
    return clips.filter(isLaidMusic).sort((a, b) => a.start - b.start).flatMap((clip): ProductionOp[] => {
      const { provenance: _provenance, ...piece } = clip as AudioClip;
      void _provenance;
      let start = Math.max(placeIn(clip), free);
      for (const t of [...theirs].sort((a, b) => a.from - b.from)) if (t.from <= start && start < t.to) start = t.to;
      const until = Math.min(start + clip.duration, end, ...theirs.filter((t) => t.from >= start).map((t) => t.from));
      const duration = until - start;
      if (start === clip.start && duration === clip.duration) {
        free = until;
        return [];
      }
      const gone: ProductionOp = { op: "removeClip", clipId: clip.id, ripple: false };
      // Less than a second of it is a sound that starts by mistake.
      if (duration < fps) return [gone];
      free = until;
      if (duration === clip.duration) return [{ op: "moveClip", clipId: clip.id, start }];
      const fade = (frames: number | undefined) => Math.min(frames ?? 0, Math.floor(duration / 2));
      const [fadeInFrames, fadeOutFrames] = [fade(piece.fadeInFrames), fade(piece.fadeOutFrames || Math.round(fps * 1.5))];
      const cut = { ...piece, start, duration, source: { ...piece.source, outUs: piece.source.inUs + framesToSourceSpanUs(duration, fps) }, gainDb: piece.gainDb.filter((k) => k.frame < duration), fadeOutFrames, ...(fadeInFrames > 0 ? { fadeInFrames } : {}) };
      return [gone, { op: "insertClip", trackId: track.id, clip: cut }];
    });
  });
}

/** Where a clip outside the scenes starts once they are laid out at `to`, ending at `end`. */
function placeOf(clip: Clip, settled: ReadonlyArray<{ id: string; start: number; end: number }>, to: ReadonlyMap<string, number>, end: number): number {
  const shift = (s: { id: string; start: number }) => to.get(s.id)! - s.start;
  const under = settled.filter((s) => s.start < clip.start + clip.duration && s.end > clip.start);
  const kept = under.filter((s) => to.has(s.id));
  if (kept.length > 1 && kept.some((s, i) => i > 0 && to.get(s.id)! < to.get(kept[i - 1].id)!)) return clip.start;
  const over = settled.find((s) => clip.start >= s.start && clip.start < s.end);
  if (over && to.has(over.id)) return Math.max(0, clip.start + shift(over));
  if (over) {
    const next = settled.find((s) => s.start >= over.end && to.has(s.id));
    return next ? to.get(next.id)! : end;
  }
  const before = settled.findLast((s) => s.end <= clip.start);
  if (!before) return clip.start;
  // After every scene it belongs to the end of the video, whichever scene is last now.
  if (before === settled.at(-1)) return Math.max(0, clip.start + end - before.end);
  return to.has(before.id) ? Math.max(0, clip.start + shift(before)) : clip.start;
}

/** The clips a person placed outside the scenes that would lie on another clip of their track after `ops`, but for the plan's music, which gives way. */
function blockedBy(doc: Production, ops: readonly ProductionOp[], options: { order?: readonly string[]; without?: ReadonlySet<string> }): Clip[] {
  const starts = new Map(ops.flatMap((op) => (op.op === "moveClip" ? [[op.clipId, op.start] as const] : [])));
  const kept = options.order && new Set(options.order);
  const mine = new Set(placedApart(doc).map((o) => o.clip.id));
  return doc.timeline.tracks.flatMap((t) => {
    const clips = (t.clips as Clip[]).filter((c) => !isLaidMusic(c) && !options.without?.has(c.id) && (!c.sceneId || !kept || kept.has(c.sceneId)));
    const at = (c: Clip) => starts.get(c.id) ?? c.start;
    return clips.filter((c) => mine.has(c.id) && clips.some((o) => o !== c && at(o) < at(c) + c.duration && at(c) < at(o) + o.duration));
  });
}
