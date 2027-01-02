/**
 * Verification steps (#283, under #278). They produce findings and never
 * change the production.
 *
 * - `check-scene` reads one scene and the clips it owns.
 * - `check-render` reads the rendered file itself: the render job's own
 *   profile verification, the canvas and duration ffprobe reports, and its
 *   picture. Wherever the plan shows film, every frame is read once, without
 *   what lies under a caption, and no stretch of it may be without a picture
 *   (#581, `blank-picture.ts`). Where the middle of a scene shows no film,
 *   that one frame must not be black (dark, with almost no bright pixels: a
 *   dark brand background with white text is not black, and a stray bright
 *   pixel or faint noise does not make black visible). Neither is asked of a
 *   frame whose picture a transition hides on purpose (#615).
 *   Where the plan places a narration take, the video's sound must be heard
 *   (#366), expected as much quieter as the person turned the take down: a
 *   take left out of the mix is silence where the person expects speech. Any
 *   sound there passes, so music under a missing take would hide it.
 *
 * Each names its validator and version and the policy version; both are part
 * of its fingerprint, so changing a check invalidates exactly the evidence it
 * produced and no other.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";

import { captionBox, CAPTION_LIMITS, type TimedCaptions } from "@/lib/video/capabilities/captions";
import { isCaptionsClip } from "@/lib/video/capabilities/catalog";
import { textLength } from "@/lib/video/capabilities/params";
import { TITLE_CARD_LIMITS } from "@/lib/video/capabilities/title-card";
import { blankStretches, gridFor, leastBlank, looksOf, readGrey, type Cells, type Grid, type GreyFrame, type Look } from "@/lib/video/media/blank-picture";
import { toolPath } from "@/lib/video/media/tools";
import { LAYER_CHANNELS, LAYER_ORDER, MIX_CHANNELS, MIX_ORDER, type ChannelRule, type LayerChannel, type MixChannel } from "@/lib/video/picture/channels";
import { drawingAt } from "@/lib/video/picture/drawing";
import { heldBy } from "@/lib/video/production/changes";
import { sceneSpan } from "@/lib/video/production/scene-span";
import type { RenderPlan } from "@/lib/video/render/plan";
import type { Clip, GraphicsClip, Production, Scene } from "@/types/production";
import { FADE, ownedClips } from "./materialize";
import { hasQuotedLine } from "./narration";
import { momentOf } from "./scene-cut";
import type { Finding } from "./types";

const run = promisify(execFile);

export const SCENE_VALIDATOR = { id: "autopilot.check-scene", version: 1 } as const;
export const RENDER_VALIDATOR = { id: "autopilot.check-render", version: 3 } as const;
/** The version before the whole picture was read (#581): what it found of a video still stands, so no finished video is checked again. */
export const RENDER_VERSION_ACCEPTED = 2;
export const CHECK_POLICY = "autopilot.checks@1";
/** A sampled frame counts as black when its mean luminance (0 to 255) is below this... */
export const BLACK_FRAME_LUMA = 6;
/** ...and fewer than this share of its pixels are brighter than `BRIGHT_LUMA`: text covers far more. */
export const BLACK_FRAME_BRIGHT_SHARE = 0.001;
const BRIGHT_LUMA = 48;
/**
 * A narration take at its full gain is heard where the video's loudest sample
 * over its span reaches this, in dBFS; one the person turned down is expected
 * that much lower. Digital silence reads about -91 and the stand-in's tone
 * about -29 before the profile's loudness normalisation; speech peaks far
 * above it.
 */
export const NARRATION_HEARD_DBFS = -50;

/** How long reading the whole picture of a video may take: this, and twice as long as the video lasts. */
const PICTURE_READ_MS = 60_000;
/** The longest part of a clip judged at once, so its black bars are told from its picture without keeping all of a long one. */
const PART_SECONDS = 60;

export function checkScene(doc: Production, scene: Scene): Finding[] {
  const findings: Finding[] = [];
  const f = (code: string, severity: Finding["severity"], message: string) => findings.push({ code, severity, message, sceneId: scene.id });
  if (scene.status === "blocked") f("scene_blocked", "material", "the scene is blocked");
  if (!scene.realization) {
    f("not_realized", "material", "the scene has no realization yet");
    return findings;
  }
  if (scene.realization.diverged) f("hand_edited", "info", "the scene's clips were edited by hand; automatic production leaves them as they are");
  const owned = ownedClips(doc, scene.id).map((o) => o.clip as Clip);
  const missing = scene.realization.clipIds.filter((id) => !owned.some((c) => c.id === id));
  if (missing.length > 0) f("clips_missing", "material", "clips the realization lists are missing from the timeline");
  for (const clip of owned) {
    if (clip.kind !== "graphics") continue;
    const params = (clip as GraphicsClip).capability.params as Record<string, unknown>;
    if (typeof params.title === "string" && textLength(params.title) > TITLE_CARD_LIMITS.title) f("title_too_long", "material", "the title is longer than a title card holds");
    const cues = Array.isArray(params.cues) ? (params.cues as Array<{ start: number; end: number; text: string }>) : [];
    for (const cue of cues) {
      if (cue.end > clip.duration || cue.start < 0) f("caption_outside_scene", "material", "a caption cue runs outside its clip");
      if (typeof cue.text === "string" && textLength(cue.text) > CAPTION_LIMITS.text) f("caption_too_long", "material", "a caption cue is too long");
    }
  }
  return findings;
}

export interface RenderEvidence {
  state: string;
  verificationOk: boolean;
  videoPath: string;
  canvas: { width: number; height: number; fps: number };
  durationFrames: number;
  /** The frame at the middle of each realized scene. */
  sceneFrames: Array<{ sceneId: string; frame: number }>;
  /** Where the plan mixes a narration take in, in frames, and its loudest gain there in dB: its sound must be heard there (#366). */
  narration?: Array<{ sceneId?: string; startFrame: number; durationFrames: number; gainDb: number }>;
  /** Where the picture is film, or nothing at all, in order and never two at once (#581): it must have a picture there. */
  film?: FilmSpan[];
  /** Where captions are drawn, and when: what lies under them is not the film's picture. */
  captions?: CaptionSpan[];
}

/** Some frames of the video, `[startFrame, endFrame)`, whose picture is one clip's film, or none where there is no clip. */
export interface FilmSpan {
  startFrame: number;
  endFrame: number;
  clipId?: string;
  sceneId?: string;
  /** What the film is there for, which says what clears a finding about it. */
  plays?: "footage" | "dialogue" | "moment";
}

export interface CaptionSpan {
  startFrame: number;
  endFrame: number;
  /** In pixels of the canvas, without its right and bottom edges. */
  box: Cells;
}

/** What of a transition can take the picture away (#615): of the two pictures together, and of one of them by itself. */
const HIDES_BOTH: readonly MixChannel[] = ["dark", "flash", "leak"];
const HIDES_ONE: readonly LayerChannel[] = ["exposure", "contrast", "blur", "tint", "bars", "dim", "x", "y", "zoom"];
const away = (value: number, { neutral }: ChannelRule) => Math.abs(value - neutral) > 1e-6;

/**
 * The frames whose picture a transition itself hides, as its recipe asks (#615): a dip to black, a bloom to white, a whip
 * past the frame. Read from the numbers each of its frames is drawn with, so a learned look counts as a built-in one does.
 * Where no picture goes before it, as into the first shot, what has not come yet is black, as in a fade.
 * An effect excuses nothing, a plain dissolve or wipe hides nothing, and neither does a transition under another picture.
 */
export function hiddenByTransitions(plan: RenderPlan): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  for (const { trackIndex, startFrame, durationFrames, from } of plan.picture?.transitions ?? []) {
    for (let frame = startFrame; frame < startFrame + durationFrames; frame++) {
      if (plan.video.some((v) => v.trackIndex > trackIndex && v.startFrame <= frame && frame < v.startFrame + v.durationFrames)) continue;
      const { layers, mix } = drawingAt(plan, trackIndex, frame)!;
      const hides =
        (!from && mix !== null && mix.c[MIX_ORDER.indexOf("mix")] < 1) ||
        (mix !== null && HIDES_BOTH.some((name) => away(mix.c[MIX_ORDER.indexOf(name)], MIX_CHANNELS[name]))) ||
        // The transition's own pass is a picture's last; those before it are the picture's effects.
        layers.some((l) => l !== null && HIDES_ONE.some((name) => away(l.passes.at(-1)!.c[LAYER_ORDER.indexOf(name)], LAYER_CHANNELS[name])));
      if (!hides) continue;
      const last = out.at(-1);
      if (last?.to === frame) last.to++;
      else out.push({ from: frame, to: frame + 1 });
    }
  }
  return out;
}

/** The frame at the middle of each scene's clips as they are (a scene the person kept may not be its target length); where a transition hides its picture, the nearest one of the scene that it does not (#627). */
export function sceneMiddles(doc: Production, plan: RenderPlan): RenderEvidence["sceneFrames"] {
  const hidden = hiddenByTransitions(plan);
  return (doc.storyboard?.scenes ?? []).flatMap((s) => {
    const span = sceneSpan(doc, s.id);
    if (!span) return [];
    const middle = span.start + Math.floor((span.end - span.start) / 2);
    const seen = (frame: number) => frame >= span.start && frame < span.end && !hidden.some((h) => h.from <= frame && frame < h.to);
    const nearest = [middle, ...hidden.flatMap((h) => [h.from - 1, h.to])].filter(seen).sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0];
    return nearest === undefined ? [] : [{ sceneId: s.id, frame: nearest }];
  });
}

/**
 * Where the video's picture is film (#581), read from its plan: moving, or a frame of it held. Left out are the frames
 * where something else is the picture: an image, a graphic that hides what is under it, a fade the video asks for, and
 * what a transition hides (`hiddenByTransitions`). Where nothing is drawn at all the picture is black, so those frames are in it too.
 */
export function filmSpans(doc: Production, plan: RenderPlan): FilmSpan[] {
  const clips = new Map(doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => [c.id, c] as const)));
  const spans = plan.graphics.filter((g) => !isCaptionsClip(g)).map((g) => ({ from: g.startFrame, to: g.startFrame + g.durationFrames, g }));
  const hidden = [...hiddenByTransitions(plan), ...spans.flatMap(({ from, to, g }) => (g.capability.id === FADE.id ? [{ from, to }] : g.covers ? [{ from: g.covers.startFrame, to: g.covers.endFrame }] : []))];
  const layers = plan.video.map((v) => ({ from: v.startFrame, to: v.startFrame + v.durationFrames, v }));
  const edges = [...new Set([0, plan.durationFrames, ...[...hidden, ...layers, ...spans].flatMap(({ from, to }) => [from, to])])].filter((e) => e >= 0 && e <= plan.durationFrames).sort((a, b) => a - b);
  const out: FilmSpan[] = [];
  edges.slice(1).forEach((endFrame, i) => {
    const startFrame = edges[i];
    const on = ({ from, to }: { from: number; to: number }) => from <= startFrame && endFrame <= to;
    if (hidden.some(on)) return;
    const front = layers.filter(on).sort((a, b) => b.v.trackIndex - a.v.trackIndex)[0]?.v;
    // An image is its maker's, and words drawn on nothing are the picture.
    if (front ? front.sourceInUs === undefined : spans.some(on)) return;
    const last = out.at(-1);
    if (last && last.endFrame === startFrame && last.clipId === front?.clipId) {
      last.endFrame = endFrame;
      return;
    }
    const sceneId = front ? clips.get(front.clipId)?.sceneId : sceneAt(doc, startFrame);
    const scene = doc.storyboard?.scenes.find((s) => s.id === sceneId);
    out.push({ startFrame, endFrame, ...(front ? { clipId: front.clipId } : {}), ...(sceneId ? { sceneId } : {}), ...(front && scene ? { plays: hasQuotedLine(doc, scene) ? "dialogue" : momentOf(scene) ? "moment" : "footage" } : {}) });
  });
  return out;
}

/** The scene whose clips are around a frame, where one is. */
function sceneAt(doc: Production, frame: number): string | undefined {
  return doc.storyboard?.scenes.find((s) => {
    const owned = ownedClips(doc, s.id).map((o) => o.clip);
    return Math.min(...owned.map((c) => c.start)) <= frame && frame < Math.max(...owned.map((c) => c.start + c.duration));
  })?.id;
}

/** Where a plan's captions are drawn while each cue is shown (#581). */
export function captionSpans(plan: RenderPlan): CaptionSpan[] {
  const shapes = new Map(plan.graphics.filter((g) => isCaptionsClip(g)).map((g) => [g.clipId, g.capability.params as unknown as TimedCaptions]));
  return plan.captions.flatMap(({ clipId, startFrame, endFrame, text }) => {
    const shape = shapes.get(clipId);
    const box = shape && captionBox(plan.canvas, shape, [{ text }]);
    return box ? [{ startFrame, endFrame, box }] : [];
  });
}

/**
 * A finding of the render check as it stands now (#581): a picture that is missing where a person put the clip there, or
 * holds its scene, is theirs to keep, so it is told and holds nothing. Decided whenever the finding is read, so approving a
 * scene, or handing it back, counts for a video that has not changed.
 */
export function settledByPerson(doc: Production, finding: Finding): Finding {
  if (finding.code !== "black_frame") return finding;
  const scene = doc.storyboard?.scenes.find((s) => s.id === finding.sceneId);
  const clip = finding.clipId === undefined ? undefined : doc.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === finding.clipId);
  // Outside every scene there is only what a person placed, or left empty.
  const theirs = !scene || clip?.provenance?.by === "user" || heldBy(doc, scene) !== null;
  return theirs ? { ...finding, severity: "info" } : finding;
}

/** Checks the actual rendered file. Missing tools are a finding, never a pass. */
export async function checkRender(evidence: RenderEvidence, signal?: AbortSignal): Promise<Finding[]> {
  const findings: Finding[] = [];
  const f: Found = (code, message, sceneId, clipId) => findings.push({ code, severity: "material", message, ...(sceneId ? { sceneId } : {}), ...(clipId ? { clipId } : {}) });
  if (evidence.state !== "succeeded" || !evidence.verificationOk) {
    f("render_not_verified", "the render did not pass its export profile's verification");
    return findings;
  }
  const ffprobe = toolPath("ffprobe");
  const ffmpeg = toolPath("ffmpeg");
  if (!ffprobe || !ffmpeg) {
    f("tools_missing", "FFmpeg is not installed, so the rendered file could not be checked");
    return findings;
  }
  try {
    await probe(evidence, ffprobe, ffmpeg, f, signal);
  } catch {
    // FFmpeg could not read the file at all: a finding, never a crash of the pass.
    f("unreadable_video", "the rendered video could not be read");
  }
  return findings;
}

type Found = (code: string, message: string, sceneId?: string, clipId?: string) => void;

async function probe(evidence: RenderEvidence, ffprobe: string, ffmpeg: string, f: Found, signal?: AbortSignal): Promise<void> {
  const { stdout } = await run(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", `file:${evidence.videoPath}`], { timeout: 60_000 });
  const probed = JSON.parse(stdout) as { streams?: Array<{ width?: number; height?: number }>; format?: { duration?: string } };
  const stream = probed.streams?.[0];
  if (stream?.width !== evidence.canvas.width || stream?.height !== evidence.canvas.height) f("wrong_canvas", `the video is not ${evidence.canvas.width}x${evidence.canvas.height}`);
  const seconds = Number(probed.format?.duration);
  const expected = evidence.durationFrames / evidence.canvas.fps;
  if (!Number.isFinite(seconds) || Math.abs(seconds - expected) > 2 / evidence.canvas.fps + 0.05) f("wrong_duration", "the video's duration does not match the plan");
  const film = evidence.film ?? [];
  if (film.length > 0) {
    try {
      for (const { span, from, to, level } of await blankFilm(evidence, film, signal)) {
        const at = (frame: number) => clock(frame / evidence.canvas.fps);
        const looks = level < 48 ? "black" : level > 208 ? "white" : "one empty colour";
        f("black_frame", `the picture is ${looks} from ${at(from)} to ${at(to)}, whatever caption is over it; ${CLEARS[span.plays ?? "none"]}`, span.sceneId, span.clipId);
      }
    } catch {
      f("picture_unmeasured", "the video's picture could not be read through, so nobody knows whether any of its film is black or empty");
    }
  }
  for (const { sceneId, frame } of evidence.sceneFrames) {
    // Where the middle of a scene is film, it was read with the rest.
    if (film.some((s) => s.startFrame <= frame && frame < s.endFrame)) continue;
    // Each scene's frame on its own: one that cannot be taken never hides the others.
    let luma: { mean: number; brightShare: number };
    try {
      luma = await frameLuma(ffmpeg, evidence.videoPath, (frame / evidence.canvas.fps).toFixed(3));
    } catch {
      f("frame_unavailable", "the frame in the middle of this scene could not be taken from the video", sceneId);
      continue;
    }
    if (luma.mean < BLACK_FRAME_LUMA && luma.brightShare < BLACK_FRAME_BRIGHT_SHARE) f("black_frame", "the frame in the middle of this scene is black", sceneId);
  }
  for (const take of evidence.narration ?? []) {
    let peak: number;
    try {
      peak = await peakDbfs(ffmpeg, evidence.videoPath, take.startFrame / evidence.canvas.fps, take.durationFrames / evidence.canvas.fps);
    } catch {
      f("narration_unmeasured", "the sound where this scene's narration is placed could not be read from the video", take.sceneId);
      continue;
    }
    if (!(peak >= NARRATION_HEARD_DBFS + Math.min(0, take.gainDb))) f("narration_silent", "the video is silent where this scene's narration is placed, so its take is not heard in the export", take.sceneId);
  }
}

/** The loudest sample of the video's sound over a span, in dBFS: -Infinity when it has no sound there. */
async function peakDbfs(ffmpeg: string, videoPath: string, from: number, seconds: number): Promise<number> {
  const { stderr } = await run(ffmpeg, ["-nostdin", "-hide_banner", "-ss", from.toFixed(3), "-t", seconds.toFixed(3), "-i", `file:${videoPath}`, "-vn", "-af", "volumedetect", "-f", "null", "-"], { timeout: 60_000, maxBuffer: 1 << 22 });
  const max = /max_volume: (-?(?:inf|[\d.]+)) dB/.exec(stderr)?.[1];
  // No sample in the span measures nothing: silence. A video with no sound stream at all makes FFmpeg fail instead,
  // which is `narration_unmeasured`, never silence.
  if (max === undefined) return Number.NEGATIVE_INFINITY;
  return max === "-inf" ? Number.NEGATIVE_INFINITY : Number(max);
}

async function frameLuma(ffmpeg: string, videoPath: string, at: string): Promise<{ mean: number; brightShare: number }> {
  const { stdout: png } = await run(ffmpeg, ["-nostdin", "-v", "error", "-ss", at, "-i", `file:${videoPath}`, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"], {
    encoding: "buffer",
    maxBuffer: 1 << 26,
    timeout: 60_000,
  });
  const { data, info } = await sharp(png as unknown as Buffer).greyscale().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 1 || data.length === 0) throw new Error("no frame");
  let sum = 0;
  let bright = 0;
  for (const value of data) {
    sum += value;
    if (value > BRIGHT_LUMA) bright++;
  }
  return { mean: sum / data.length, brightShare: bright / data.length };
}

/** What clears a finding of film without a picture, by what the film is there for. */
const CLEARS = {
  footage: "choose other footage for what is said then, or change the scene by hand to keep it your way",
  dialogue: "keep less of the film around the quoted words, quote others, or change the scene by hand to keep it your way",
  moment: "choose another moment of film, take this one out, or change the scene by hand to keep it your way",
  none: "put a picture there, or close the gap",
} as const;

/** A time in the video as a player shows it, to a tenth of a second. */
const clock = (seconds: number): string => {
  const tenths = Math.round(seconds * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor((tenths % 600) / 10)).padStart(2, "0")}.${tenths % 10}`;
};

/**
 * The stretches of a video's film without a picture, by the clip they lie in. Each clip's black bars are its own, but a
 * stretch goes on over a cut, as it does for whoever watches: it is found in every clip that has enough of it by itself,
 * or, where none has, in each it lies in, with its whole length.
 */
async function blankFilm({ canvas, videoPath, durationFrames, captions = [] }: RenderEvidence, film: readonly FilmSpan[], signal?: AbortSignal): Promise<Array<{ span: FilmSpan; from: number; to: number; level: number }>> {
  const grid = gridFor(canvas);
  const covered = captions.map((c) => ({ ...c, cells: cellsUnder(c.box, grid, canvas) }));
  const looks: Look[][] = film.map(() => []);
  let part: GreyFrame[] = [];
  let at = 0;
  let n = 0;
  const judge = () => {
    looks[at].push(...looksOf(part, grid));
    part = [];
  };
  await readGrey(
    videoPath,
    grid,
    (cells) => {
      const frame = n++;
      while (at < film.length && frame >= film[at].endFrame) {
        judge();
        at++;
      }
      if (at === film.length || frame < film[at].startFrame) return;
      const over = covered.filter((c) => c.startFrame <= frame && frame < c.endFrame).map((c) => c.cells);
      part.push({ cells, skip: over.length > 0 ? around(over) : null });
      if (part.length >= PART_SECONDS * canvas.fps) judge();
    },
    { most: durationFrames + 1, timeoutMs: PICTURE_READ_MS + (2000 * durationFrames) / canvas.fps, signal }
  );
  if (at < film.length) judge();
  // A file that ends early was not read through; a frame or two less is how it was cut.
  if (n < film[film.length - 1].endFrame - 2) throw new Error("the picture ends before the film does");
  const out: Array<{ span: FilmSpan; from: number; to: number; level: number }> = [];
  for (let first = 0, next = 1; first < film.length; first = next++) {
    while (next < film.length && film[next].startFrame === film[next - 1].endFrame) next++;
    const begins = film[first].startFrame;
    const joined = looks.slice(first, next).flat();
    for (const { blankFrom, blankTo, level } of blankStretches(joined, canvas.fps)) {
      const [from, to] = [begins + blankFrom, begins + blankTo];
      const parts = film.slice(first, next).flatMap((span) => (span.startFrame < to && from < span.endFrame ? [{ span, from: Math.max(from, span.startFrame), to: Math.min(to, span.endFrame) }] : []));
      const enough = parts.filter((p) => p.to - p.from >= leastBlank(canvas.fps));
      out.push(...(enough.length > 0 ? enough.map((p) => ({ ...p, level: joined[((p.from + p.to - 1) >> 1) - begins].level })) : parts.map(({ span }) => ({ span, from, to, level }))));
    }
  }
  return out;
}

const around = (boxes: readonly Cells[]): Cells => ({ left: Math.min(...boxes.map((b) => b.left)), top: Math.min(...boxes.map((b) => b.top)), right: Math.max(...boxes.map((b) => b.right)), bottom: Math.max(...boxes.map((b) => b.bottom)) });

/** The cells a box of the canvas lies in, and one more on each side for its words' outline. */
function cellsUnder(box: Cells, grid: Grid, canvas: { width: number; height: number }): Cells {
  const x = grid.width / canvas.width;
  const y = grid.height / canvas.height;
  return { left: Math.floor(box.left * x) - 1, top: Math.floor(box.top * y) - 1, right: Math.ceil(box.right * x) + 1, bottom: Math.ceil(box.bottom * y) + 1 };
}
