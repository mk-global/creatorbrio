/**
 * Deterministic materialization (#283, under #278): the brand background,
 * each scene's realization and the layout that keeps scenes contiguous. None
 * of it calls a model; the same inputs always give the same operations.
 *
 * A scene is realized as three clips it owns, on the Studio's tracks: the
 * background still, a `graphics.title-card` with the scene's title and a
 * `captions.timed` cue with its script lines. Title cards and captions sit on
 * separate graphics tracks because clips on one track cannot overlap.
 * Re-realizing a scene changes only the clips that differ, and keeps the
 * scene where it is; `layout` alone moves whole scenes.
 */
import { randomUUID } from "node:crypto";
import { writeFile, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { ProductionOp } from "@/lib/video/production/changes";
import { CAPTION_LIMITS } from "@/lib/video/capabilities/captions";
import { FORBIDDEN_TEXT, textLength } from "@/lib/video/capabilities/params";
import { TITLE_CARD_LIMITS } from "@/lib/video/capabilities/title-card";
import type { Clip, GraphicsClip, Production, Scene, StillClip } from "@/types/production";
import { canonicalJson } from "@/lib/video/production/changes";
import { clipSlice, digest } from "./fingerprint";
import { narratableClaims } from "./script";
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
 * A scene's script lines as its caption uses them: those it may show, and how
 * many are held. A held line (it cites a claim that may not be narrated now,
 * #345) stays in the script but is left out of the caption, because until
 * narration exists the caption is what is narrated; releasing it brings it
 * back.
 */
export function sceneLines(doc: Production, scene: Scene): { shown: string[]; held: number } {
  const narratable = new Set(narratableClaims(doc).map((c) => c.id));
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const shown: string[] = [];
  let held = 0;
  for (const id of scene.scriptLineIds) {
    const line = lines.get(id);
    if (!line?.text) continue;
    if (line.claimIds.every((claimId) => narratable.has(claimId))) shown.push(line.text);
    else held += 1;
  }
  return { shown, held };
}

/** The caption a scene shows: the text of its script lines that may be shown, in order. */
export function sceneCaption(doc: Production, scene: Scene): string {
  return sceneLines(doc, scene).shown.join(" ");
}

/** The longest phrase a caption cue shows when a scene's lines are split, in characters. */
export const PHRASE_CHARS = 84;

/**
 * A scene's caption as cues across `duration` frames. Text that fits one cue
 * is one cue for the whole scene, exactly as before narrated scripts (#345);
 * longer text is split into phrases of at most PHRASE_CHARS characters that
 * never cross a sentence, each shown for its share of the words, until
 * narration gives word timings (#348).
 */
export function captionCues(text: string, duration: number): Array<{ start: number; end: number; text: string }> {
  if (textLength(text) <= CAPTION_LIMITS.text) return [{ start: 0, end: duration, text }];
  const phrases: string[] = [];
  for (const sentence of text.split(/(?<=[.!?…])\s+/)) {
    let current = "";
    for (const word of sentence.split(/\s+/).filter(Boolean)) {
      const next = current ? `${current} ${word}` : word;
      if (current && textLength(next) > PHRASE_CHARS) {
        phrases.push(current);
        current = word;
      } else current = next;
    }
    if (current) phrases.push(Array.from(current).slice(0, CAPTION_LIMITS.text).join(""));
  }
  const words = phrases.map((p) => p.split(/\s+/).length);
  const total = words.reduce((a, b) => a + b, 0);
  if (phrases.length > duration) return [{ start: 0, end: duration, text: phrases.join(" ").slice(0, CAPTION_LIMITS.text) }];
  const cues: Array<{ start: number; end: number; text: string }> = [];
  let seen = 0;
  phrases.forEach((phrase, i) => {
    const start = i === 0 ? 0 : cues[i - 1].end;
    seen += words[i];
    const end = i === phrases.length - 1 ? duration : Math.max(start + 1, Math.min(duration - (phrases.length - 1 - i), Math.round((seen / total) * duration)));
    cues.push({ start, end, text: phrase });
  });
  return cues;
}

export function ownedClips(doc: Production, sceneId: string): Array<{ trackId: string; clip: Clip }> {
  return doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === sceneId).map((clip) => ({ trackId: t.id, clip })));
}

function timelineEnd(doc: Production): number {
  return Math.max(0, ...doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => c.start + c.duration)));
}

/** What would stop a scene from being realized, as findings. */
export function realizeBlockers(doc: Production, scene: Scene): Finding[] {
  const findings: Finding[] = [];
  const { shown, held } = sceneLines(doc, scene);
  const caption = shown.join(" ");
  if (scene.title.trim().length === 0 || textLength(scene.title) > TITLE_CARD_LIMITS.title) {
    findings.push({ code: "title_too_long", severity: "material", sceneId: scene.id, message: `the title must be 1 to ${TITLE_CARD_LIMITS.title} characters to fit a title card` });
  }
  const words = caption.split(/\s+/).filter(Boolean).length;
  // A scene whose every line is held has no caption to show, which is not a fault: it keeps its title card until a line is released.
  if ((caption.length === 0 && held === 0) || words > CAPTION_LIMITS.words) {
    findings.push({ code: "caption_too_long", severity: "material", sceneId: scene.id, message: `the scene's lines must have 1 to ${CAPTION_LIMITS.words} words of captions` });
  }
  if (FORBIDDEN_TEXT.test(scene.title) || FORBIDDEN_TEXT.test(caption)) {
    findings.push({ code: "unusable_text", severity: "material", sceneId: scene.id, message: "the title or caption contains a line break, tab or control character, which title cards and captions cannot show" });
  }
  return findings;
}

/** The clips a scene's realization should have, starting at `start`. */
export function desiredClips(doc: Production, scene: Scene, backgroundId: string, start: number): Array<{ trackId: string; clip: Omit<StillClip, "provenance"> | Omit<GraphicsClip, "provenance"> }> {
  const duration = framesFor(doc, scene.durationTargetMs.max);
  const caption = sceneCaption(doc, scene);
  const clips: ReturnType<typeof desiredClips> = [
    { trackId: STUDIO_TRACKS.images, clip: { kind: "still", id: `${scene.id}-bg`, start, duration, mediaId: backgroundId, sceneId: scene.id } },
    {
      trackId: STUDIO_TRACKS.titles,
      clip: { kind: "graphics", id: `${scene.id}-title`, start, duration, capability: { ...TITLE_CARD, params: { title: scene.title, align: "center", scrim: false } }, layer: "front", sceneId: scene.id },
    },
  ];
  // With every line held there is nothing to caption: no caption clip, so the held text is shown nowhere.
  if (caption.length > 0) {
    clips.push({
      trackId: STUDIO_TRACKS.captions,
      clip: {
        kind: "graphics",
        id: `${scene.id}-cap`,
        start,
        duration,
        capability: { ...CAPTIONS, params: { preset: "sentence", position: "lower", cues: captionCues(caption, duration) } },
        layer: "front",
        sceneId: scene.id,
      },
    });
  }
  return clips;
}

/**
 * The operations that realize a scene: only the clips that differ are
 * replaced, stale owned clips are removed, then the realization is recorded
 * and the scene advanced to `realized` under `policy`.
 */
export function realizeOps(doc: Production, scene: Scene, backgroundId: string, advance: { policy: string; evidence: string[] }): ProductionOp[] {
  const owned = ownedClips(doc, scene.id);
  const start = owned.length > 0 ? Math.min(...owned.map((o) => o.clip.start)) : timelineEnd(doc);
  const desired = desiredClips(doc, scene, backgroundId, start);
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
export function realizedAsDesired(doc: Production, scene: Scene, backgroundId: string): boolean {
  if (!scene.realization || scene.status !== "realized") return false;
  const owned = ownedClips(doc, scene.id);
  if (owned.length === 0) return false;
  const start = Math.min(...owned.map((o) => o.clip.start));
  const desired = desiredClips(doc, scene, backgroundId, start);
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
