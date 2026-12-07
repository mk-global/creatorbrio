/**
 * Verification steps (#283, under #278). They produce findings and never
 * change the production.
 *
 * - `check-scene` reads one scene and the clips it owns.
 * - `check-render` reads the rendered file itself: the render job's own
 *   profile verification, the canvas and duration ffprobe reports, and one
 *   frame from the middle of each scene, which must not be black (dark, with
 *   almost no bright pixels: a dark brand background with white text is not
 *   black, and a stray bright pixel or faint noise does not make black visible).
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

import { CAPTION_LIMITS } from "@/lib/video/capabilities/captions";
import { textLength } from "@/lib/video/capabilities/params";
import { TITLE_CARD_LIMITS } from "@/lib/video/capabilities/title-card";
import { toolPath } from "@/lib/video/media/tools";
import type { Clip, GraphicsClip, Production, Scene } from "@/types/production";
import { ownedClips } from "./materialize";
import type { Finding } from "./types";

const run = promisify(execFile);

export const SCENE_VALIDATOR = { id: "autopilot.check-scene", version: 1 } as const;
export const RENDER_VALIDATOR = { id: "autopilot.check-render", version: 2 } as const;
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
}

/** Checks the actual rendered file. Missing tools are a finding, never a pass. */
export async function checkRender(evidence: RenderEvidence): Promise<Finding[]> {
  const findings: Finding[] = [];
  const f = (code: string, message: string, sceneId?: string) => findings.push({ code, severity: "material", message, ...(sceneId ? { sceneId } : {}) });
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
    await probe(evidence, ffprobe, ffmpeg, f);
  } catch {
    // FFmpeg could not read the file at all: a finding, never a crash of the pass.
    f("unreadable_video", "the rendered video could not be read");
  }
  return findings;
}

async function probe(evidence: RenderEvidence, ffprobe: string, ffmpeg: string, f: (code: string, message: string, sceneId?: string) => void): Promise<void> {
  const { stdout } = await run(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", `file:${evidence.videoPath}`], { timeout: 60_000 });
  const probed = JSON.parse(stdout) as { streams?: Array<{ width?: number; height?: number }>; format?: { duration?: string } };
  const stream = probed.streams?.[0];
  if (stream?.width !== evidence.canvas.width || stream?.height !== evidence.canvas.height) f("wrong_canvas", `the video is not ${evidence.canvas.width}x${evidence.canvas.height}`);
  const seconds = Number(probed.format?.duration);
  const expected = evidence.durationFrames / evidence.canvas.fps;
  if (!Number.isFinite(seconds) || Math.abs(seconds - expected) > 2 / evidence.canvas.fps + 0.05) f("wrong_duration", "the video's duration does not match the plan");
  for (const { sceneId, frame } of evidence.sceneFrames) {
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
