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
 */
import { randomUUID } from "node:crypto";
import { writeFile, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { ProductionOp } from "@/lib/video/production/changes";
import { CAPTION_LIMITS, cuesOfText } from "@/lib/video/capabilities/captions";
import { FORBIDDEN_TEXT, textLength } from "@/lib/video/capabilities/params";
import { TITLE_CARD_LIMITS } from "@/lib/video/capabilities/title-card";
import type { AudioClip, Clip, GraphicsClip, Production, Scene, SourceRange, StillClip, VideoClip } from "@/types/production";
import { canonicalJson } from "@/lib/video/production/changes";
import { playedWords, sceneCaption, sceneLines, wordCues } from "@/lib/video/production/narration";
import { framesToSourceSpanUs, MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import { clipSlice, digest } from "./fingerprint";
import { DIALOGUE_MIXED, DIALOGUE_MOVED, DIALOGUE_NOT_REALIZED, hasQuotedLine, isNarratorLine, NARRATION_TAIL_MS, type SceneNarration } from "./narration";
import type { SceneShot } from "./picture-layout";
import type { Finding } from "./types";

export const BACKGROUND_GENERATOR = { generator: "creatorbrio.brand-background", generatorVersion: "1" } as const;
export const TITLE_CARD = { id: "graphics.title-card", version: "1.0.0" } as const;
export const CAPTIONS = { id: "captions.timed", version: "1.0.0" } as const;
export const BACKGROUND_LABEL = "Brand background";

const HEX = /^#[0-9a-fA-F]{6}$/;
const FALLBACK = { primary: "#1a1a2e", secondary: "#16213e" };

export interface BackgroundInput {
  canvas: { width: number; height: number };
  colors: { primary: string; secondary: string };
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
 * were chosen for its lines (#513), the shots `layoutPictures` made of footage and pictures, as long as the scene.
 */
export type SceneFootage = { kind: "dialogue"; source: SourceRange } | { kind: "footage"; pieces: SourceRange[] } | { kind: "shots"; shots: SceneShot[] };

/** Muted, for footage shown under narration: its own sound is not heard. */
export const FOOTAGE_GAIN_DB = -96;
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
  if (footage?.kind === "dialogue") return Math.max(1, Math.round((footage.source.outUs - footage.source.inUs) / 1000));
  return narration ? Math.ceil(narration.durationUs / 1000) + (narration.tailMs ?? NARRATION_TAIL_MS) : scene.durationTargetMs.max;
}

/** Film as a video clip of `duration` frames from `start`: its source from the range's start, as long as the clip at normal speed; muted under narration. */
function filmClip(doc: Production, scene: Scene, id: string, range: SourceRange, start: number, duration: number, muted: boolean): Omit<VideoClip, "provenance"> {
  const source = { mediaId: range.mediaId, inUs: range.inUs, outUs: range.inUs + framesToSourceSpanUs(duration, doc.format.fps) };
  return { kind: "video", id, start, duration, source, ...(muted ? { audio: { gainDb: [{ frame: 0, value: FOOTAGE_GAIN_DB }] } } : {}), sceneId: scene.id };
}

/** A scene's shots as clips one after another from `start` (#513): footage muted, held frames, and each card as its words over the brand background. */
function shotClips(doc: Production, scene: Scene, shots: readonly SceneShot[], backgroundId: string, start: number): Array<{ trackId: string; clip: DesiredClip }> {
  let at = start;
  return shots.flatMap((shot, i): Array<{ trackId: string; clip: DesiredClip }> => {
    const id = `${scene.id}-shot-${i + 1}`;
    const place = { start: at, duration: shot.frames, sceneId: scene.id };
    at += shot.frames;
    if (shot.kind === "film") return [{ trackId: STUDIO_TRACKS.images, clip: filmClip(doc, scene, id, shot.source, place.start, shot.frames, true) }];
    if (shot.kind === "hold") return [{ trackId: STUDIO_TRACKS.images, clip: { kind: "still", id, ...place, mediaId: shot.mediaId, frameUs: shot.frameUs, ...(shot.framing ? { framing: shot.framing } : {}) } }];
    return [
      { trackId: STUDIO_TRACKS.images, clip: { kind: "still", id, ...place, mediaId: backgroundId } },
      { trackId: STUDIO_TRACKS.titles, clip: { kind: "graphics", id: `${id}-card`, ...place, capability: { ...TITLE_CARD, params: { title: shot.text, align: "center", scrim: false } }, layer: "front" } },
    ];
  });
}

/** A narrated scene's take as a clip from `start`: the whole take, its frames the source span's to the nearest frame. */
function voiceClip(doc: Production, scene: Scene, narration: SceneNarration, start: number, sceneFrames: number): Omit<AudioClip, "provenance"> {
  const fps = doc.format.fps;
  const whole = Math.max(1, Math.round((narration.durationUs * fps) / MICROSECONDS_PER_SECOND));
  const duration = Math.min(whole, sceneFrames);
  const outUs = duration === whole ? narration.durationUs : framesToSourceSpanUs(duration, fps);
  return { kind: "audio", id: `${scene.id}-voice`, start, duration, source: { mediaId: narration.mediaId, inUs: 0, outUs }, gainDb: [], sceneId: scene.id };
}

/** A narrated scene's caption cues: the words its take plays, at the frames it says them, as the compiler shows them. Null when they cannot all be shown. */
function narratedCues(doc: Production, scene: Scene, narration: SceneNarration, start: number, duration: number) {
  return wordCues(playedWords(voiceClip(doc, scene, narration, start, duration), narration.words, doc.format.fps), start, start + duration);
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

type DesiredClip = Omit<StillClip, "provenance"> | Omit<GraphicsClip, "provenance"> | Omit<AudioClip, "provenance"> | Omit<VideoClip, "provenance">;

/** The clips a scene's realization should have, starting at `start`, with its take when it is narrated and its film footage when it has some (#483). */
export function desiredClips(doc: Production, scene: Scene, backgroundId: string, start: number, narration: SceneNarration | null = null, footage: SceneFootage | null = null): Array<{ trackId: string; clip: DesiredClip }> {
  const duration = framesFor(doc, sceneMs(scene, narration, footage));
  // A dialogue scene is the film saying its words: nothing is laid over it. Its whole frames, rounded down, so its source never ends after the snapped range (#489).
  if (footage?.kind === "dialogue") {
    const frames = Math.max(1, Math.floor(((footage.source.outUs - footage.source.inUs) * doc.format.fps) / MICROSECONDS_PER_SECOND));
    return [{ trackId: STUDIO_TRACKS.footage, clip: filmClip(doc, scene, `${scene.id}-dialogue`, footage.source, start, frames, false) }];
  }
  const caption = sceneCaption(doc, scene);
  const cues = narration ? narratedCues(doc, scene, narration, start, duration) : cuesOfText(caption, duration);
  const lengths = footagePieces(doc, duration);
  const film = footage?.kind === "footage" && footage.pieces.length === lengths.length ? footage.pieces : null;
  const shots = footage?.kind === "shots" && footage.shots.reduce((sum, s) => sum + s.frames, 0) === duration ? footage.shots : null;
  let at = start;
  const clips: ReturnType<typeof desiredClips> = shots
    ? shotClips(doc, scene, shots, backgroundId, start)
    : film
    ? film.map((range, i) => {
        const clip = filmClip(doc, scene, `${scene.id}-footage-${i + 1}`, range, at, lengths[i], true);
        at += lengths[i];
        return { trackId: STUDIO_TRACKS.images, clip };
      })
    : [
        { trackId: STUDIO_TRACKS.images, clip: { kind: "still", id: `${scene.id}-bg`, start, duration, mediaId: backgroundId, sceneId: scene.id } },
        {
          trackId: STUDIO_TRACKS.titles,
          clip: { kind: "graphics", id: `${scene.id}-title`, start, duration, capability: { ...TITLE_CARD, params: { title: scene.title, align: "center", scrim: false } }, layer: "front", sceneId: scene.id },
        },
      ];
  // With every line held there is nothing to caption: no caption clip, so the held text is shown nowhere.
  if (caption.length > 0 && cues !== null && cues.length > 0) {
    clips.push({
      trackId: STUDIO_TRACKS.captions,
      clip: {
        kind: "graphics",
        id: `${scene.id}-cap`,
        start,
        duration,
        capability: { ...CAPTIONS, params: { preset: "sentence", position: "lower", cues } },
        layer: "front",
        sceneId: scene.id,
      },
    });
  }
  if (narration) clips.push({ trackId: STUDIO_TRACKS.narration, clip: voiceClip(doc, scene, narration, start, duration) });
  return clips;
}

/**
 * The operations that realize a scene: only the clips that differ are
 * replaced, stale owned clips are removed, then the realization is recorded
 * and the scene advanced to `realized` under `policy`.
 */
export function realizeOps(doc: Production, scene: Scene, backgroundId: string, advance: { policy: string; evidence: string[] }, narration: SceneNarration | null = null, footage: SceneFootage | null = null): ProductionOp[] {
  const owned = ownedClips(doc, scene.id);
  const start = owned.length > 0 ? Math.min(...owned.map((o) => o.clip.start)) : timelineEnd(doc);
  const desired = desiredClips(doc, scene, backgroundId, start, narration, footage);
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
  if (owned.length > 0) {
    const oldEnd = Math.max(...owned.map((o) => o.clip.start + o.clip.duration));
    const newEnd = Math.max(start, ...desired.map((d) => d.clip.start + d.clip.duration));
    const delta = newEnd - oldEnd;
    if (delta !== 0) {
      const own = new Set(owned.map((o) => o.clip.id));
      for (const track of doc.timeline.tracks) {
        for (const clip of track.clips) if (!own.has(clip.id) && clip.start >= oldEnd) ops.push({ op: "moveClip", clipId: clip.id, start: clip.start + delta });
      }
    }
  }
  ops.push({ op: "setSceneRealization", sceneId: scene.id, realization: { clipIds: desired.map((d) => d.clip.id) } });
  const path: Record<string, Array<"producing" | "realized">> = { proposed: ["producing", "realized"], blocked: ["producing", "realized"], realized: ["producing", "realized"], producing: ["realized"] };
  for (const status of path[scene.status] ?? []) ops.push({ op: "setSceneStatus", sceneId: scene.id, status, advance });
  return ops;
}

/** Whether a scene's clips are exactly what realizing it now would give. */
export function realizedAsDesired(doc: Production, scene: Scene, backgroundId: string, narration: SceneNarration | null = null, footage: SceneFootage | null = null): boolean {
  if (!scene.realization || scene.status !== "realized") return false;
  const owned = ownedClips(doc, scene.id);
  if (owned.length === 0) return false;
  const start = Math.min(...owned.map((o) => o.clip.start));
  const desired = desiredClips(doc, scene, backgroundId, start, narration, footage);
  const a = owned.map((o) => ({ trackId: o.trackId, clip: clipSlice(o.clip) })).sort((x, y) => canonicalJson(x).localeCompare(canonicalJson(y)));
  const b = desired.map((d) => ({ trackId: d.trackId, clip: d.clip })).sort((x, y) => canonicalJson(x).localeCompare(canonicalJson(y)));
  return canonicalJson(a) === canonicalJson(b);
}

/** Moves whole scenes so they follow one another in storyboard order from frame 0; empty when already so. */
export function layoutOps(doc: Production): { ops: ProductionOp[]; moved: string[] } {
  const ops: ProductionOp[] = [];
  const moved: string[] = [];
  let cursor = 0;
  for (const scene of doc.storyboard?.scenes ?? []) {
    const owned = ownedClips(doc, scene.id);
    if (owned.length === 0) continue;
    const start = Math.min(...owned.map((o) => o.clip.start));
    const length = Math.max(...owned.map((o) => o.clip.start + o.clip.duration)) - start;
    if (start !== cursor) {
      moved.push(scene.id);
      for (const o of owned) ops.push({ op: "moveClip", clipId: o.clip.id, start: o.clip.start - start + cursor });
    }
    cursor += length;
  }
  return { ops, moved };
}
