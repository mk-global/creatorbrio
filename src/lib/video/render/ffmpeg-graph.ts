/**
 * Pure builders for the export's final FFmpeg run (#144, ADR decision 3),
 * which cuts and composites the footage from the originals under the
 * overlay and muxes it with the mastered sound, and the pieces every run
 * shares. The sound's own runs are in `ffmpeg-audio.ts`. Nothing here runs
 * a process; `execute.ts` does.
 *
 * Picture, at 4:4:4 BT.709 limited range until the very end: a black base at
 * the canvas size; each track is one stream of exactly `durationFrames`
 * frames, its clips concatenated in time with fully transparent gaps and the
 * result put back on the frame grid (concat stamps its output in
 * microseconds, which can end the track just before the base's last frame
 * and so cut the render a frame short). A clip's source is opened `PREROLL_US` before `sourceInUs` (accurate seek),
 * shifted so `sourceInUs` is time 0, and converted to the plan's rate so
 * frame k shows the source frame on screen at `sourceInUs + k / fps` (the
 * latest one starting at or before it, within `SELECT_TOLERANCE_US`); a source
 * that ends early holds its last frame. It is then scaled to the cover size
 * and cropped at the placement offsets. Stills loop for their clip. A frame of
 * a video held still (#513) is chosen by the same rule as a moving clip's
 * frame 0 at that source time, then repeated, so the cut from motion to still
 * and back shows the same frame; a still that moves is resampled per frame
 * (`motion`). SDR
 * sources are turned upright by FFmpeg's autorotation; HLG and PQ sources go
 * through the VideoToolbox conversion the preview proxies use (`hdrToSdr`).
 * Tracks are composited bottom to top, then the overlay, whose RGBA PNG
 * frames are converted to BT.709 limited range explicitly (FFmpeg's
 * automatic conversion would use BT.601). The result is subsampled to
 * yuv420p once and tagged BT.709 tv on every frame and on the stream.
 *
 * Encoding follows the export profile with fixed encoder threads, no
 * metadata and bitexact muxing. One plan encodes to the same bytes on the same
 * machine and FFmpeg build only while the film stays under the profile's
 * bitrate cap: at the cap x264 on several threads does not repeat itself.
 */
import type { FrameWindow, PlanInput, RenderPlan, VideoLayer } from "./plan";
import type { ExportProfile } from "./profile";
import { hdrToSdr } from "@/lib/video/media/proxy";
import { fileUrl } from "@/lib/video/media/tools";

export const AUDIO_SAMPLE_RATE = 48000;
/** Video sources are opened this long before the first time they show, so the frame on screen then is decoded even when it began earlier. */
export const PREROLL_US = 1_000_000;
/** A source frame starting this little after a frame's time still counts as on screen then, absorbing timestamp rounding. */
export const SELECT_TOLERANCE_US = 100;
/** Larger filter graphs go to a file instead of the command line. */
export const MAX_INLINE_GRAPH_BYTES = 64 * 1024;

/** A plan the builders cannot express; the executor reports it as an internal error. */
export class GraphError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GraphError";
  }
}

/** An FFmpeg run before its filter graph is attached: input options, the graph, output options. */
export interface FfmpegRun {
  inputs: string[];
  /** A `-filter_complex` graph, or "" for none. */
  graph: string;
  outputs: string[];
}

export const COMMON = ["-nostdin", "-hide_banner", "-nostats"];
export const BITEXACT = ["-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact", "-map_metadata", "-1", "-map_chapters", "-1"];

/** A decimal FFmpeg accepts everywhere: no exponent, no negative zero, trailing zeros trimmed. */
export function num(value: number, decimals = 9): string {
  if (!Number.isFinite(value)) throw new GraphError("a filter value is not a finite number");
  const text = value.toFixed(decimals).replace(/\.?0+$/, "");
  return text === "-0" || text === "" ? "0" : text;
}

/** Seconds, exactly, from integer microseconds. */
export function seconds(us: number): string {
  if (!Number.isSafeInteger(us)) throw new GraphError("a time is not a whole number of microseconds");
  return num(us / 1_000_000, 6);
}

export function samplesFor(frames: number, fps: number): number {
  const samples = (frames * AUDIO_SAMPLE_RATE) / fps;
  if (!Number.isSafeInteger(samples)) throw new GraphError(`${fps} fps does not divide 48 kHz into whole samples`);
  return samples;
}

/** The render's audio length in samples: `round(durationFrames * 48000 / fps)`. */
export function totalSamples(plan: Pick<RenderPlan, "durationFrames" | "canvas">): number {
  return Math.round((plan.durationFrames * AUDIO_SAMPLE_RATE) / plan.canvas.fps);
}

/** The AAC encoder settings of the profile, shared by the final encode and the loudness check so both produce the same bitstream. */
export function audioEncoderArgs(profile: ExportProfile): string[] {
  const a = profile.audio;
  return ["-c:a", a.codec, "-profile:a", "aac_low", "-b:a", `${a.bitrateKbps}k`, "-ar", String(a.sampleRate), "-ac", String(a.channels)];
}

export interface VideoSourceFile {
  /** Absolute path of the original. */
  path: string;
  input: PlanInput;
  /** The last of its pictures that a clip may reach (#627), there may be later ones no clip reaches: when it begins, and the keyframe it is read from, null where that was not found. */
  lastPicture?: { us: number; keyUs: number | null };
}


const BT709 = "out_color_matrix=bt709:out_range=tv";
const SCALE_FLAGS = "flags=lanczos+accurate_rnd+full_chroma_int";

/**
 * A window's number as an expression of the clip's frame, by the rule
 * `windowAt` applies. `perspective` counts its frames (`on`) from 1. The
 * pieces are chosen by halving, because FFmpeg refuses an expression nested
 * about a hundred deep and a clip may hold far more keyframes than that.
 */
function travel(windows: readonly FrameWindow[], of: (w: FrameWindow) => number): string {
  const pieces: { before: number; value: string }[] = [];
  // Before the first window the picture waits on it.
  if (windows[0].frame > 0 && windows.length > 1) pieces.push({ before: windows[0].frame, value: num(of(windows[0]), 6) });
  for (let i = 1; i < windows.length; i++) {
    const a = windows[i - 1];
    const b = windows[i];
    const from_ = a.frame + 1;
    const u = `((on${from_ < 0 ? "+" : "-"}${Math.abs(from_)})/${b.frame - a.frame})`;
    const eased = { linear: u, "ease-in": `(${u}*${u})`, "ease-out": `(1-(1-${u})*(1-${u}))`, "ease-in-out": `(${u}*${u}*(3-2*${u}))`, hold: "0" }[b.ease ?? "linear"];
    const from = num(of(a), 6);
    const delta = num(of(b) - of(a), 6);
    pieces.push({ before: b.frame, value: delta === "0" ? from : `${from}+(${delta})*${eased}` });
  }
  pieces.push({ before: Infinity, value: num(of(windows[windows.length - 1]), 6) });
  const choose = (from: number, to: number): string => {
    if (to - from === 1) return pieces[from].value;
    const middle = (from + to) >> 1;
    return `if(lt(on,${pieces[middle - 1].before + 1}),${choose(from, middle)},${choose(middle, to)})`;
  };
  return choose(0, pieces.length);
}

/**
 * The filters of a still that moves (#513), after its one frame is scaled:
 * the part of the picture its windows ever show, repeated for the clip, then
 * each frame resampled from its own window at sub-pixel positions, so a slow
 * push does not step from pixel to pixel. The picture is kept at up to twice
 * the canvas's scale when its source has the detail for the closest window.
 */
function motion(layer: VideoLayer, windows: readonly FrameWindow[], display: { width: number } | undefined, canvas: RenderPlan["canvas"]): string[] {
  const { placement } = layer;
  if (!windows.every((w, i) => Number.isSafeInteger(w.frame) && (i === 0 || w.frame > windows[i - 1].frame) && w.width > 0 && w.height > 0 && w.x >= 0 && w.y >= 0 && w.x + w.width <= placement.scaledWidth + 0.01 && w.y + w.height <= placement.scaledHeight + 0.01)) {
    throw new GraphError("a still's framing leaves its picture");
  }
  const closest = canvas.width / Math.min(...windows.map((w) => w.width));
  const detail = (display?.width ?? placement.scaledWidth) / placement.scaledWidth;
  const k = Math.max(1, Math.min(closest, detail, 2));
  const width = Math.round(placement.scaledWidth * k);
  const height = Math.round(placement.scaledHeight * k);
  const [kx, ky] = [width / placement.scaledWidth, height / placement.scaledHeight];
  const left = Math.floor(Math.min(...windows.map((w) => w.x)) * kx);
  const top = Math.floor(Math.min(...windows.map((w) => w.y)) * ky);
  const right = Math.min(width, Math.ceil(Math.max(...windows.map((w) => w.x + w.width)) * kx));
  const bottom = Math.min(height, Math.ceil(Math.max(...windows.map((w) => w.y + w.height)) * ky));
  const x0 = travel(windows, (w) => w.x * kx - left);
  const x1 = travel(windows, (w) => (w.x + w.width) * kx - left);
  const y0 = travel(windows, (w) => w.y * ky - top);
  const y1 = travel(windows, (w) => (w.y + w.height) * ky - top);
  return [
    `scale=w=${width}:h=${height}:${SCALE_FLAGS}:${BT709}`,
    "format=yuva444p",
    `crop=w=${right - left}:h=${bottom - top}:x=${left}:y=${top}:exact=1`,
    ...held(layer.durationFrames),
    `perspective=x0='${x0}':y0='${y0}':x1='${x1}':y1='${y0}':x2='${x0}':y2='${y1}':x3='${x1}':y3='${y1}':interpolation=cubic:sense=source:eval=frame`,
    `scale=w=${canvas.width}:h=${canvas.height}:${SCALE_FLAGS}`,
    "setsar=1",
  ];
}

/** One frame repeated for the clip's whole length. */
const held = (frames: number) => [`tpad=stop_mode=clone:stop=${frames}`, `trim=end_frame=${frames}`, "setpts=PTS-STARTPTS"];

/**
 * The input options and first filters that open a video at a source time as SDR: its frames from there, or, `held`, the
 * one frame on screen then. With `late` there may be no frame from there on, only sound (#627): the last one before is
 * then shown, as it is where a clip runs into that part, because a layer of no frames cannot be joined to the others.
 * It is opened at that picture's own keyframe, because a file without an index does not find the one before a time.
 */
function sourceInput(input: Pick<PlanInput, "dynamicRange" | "display" | "rotation">, sourceInUs: number, fps: number, held: boolean, late?: { keyUs: number | null }): { options: string[]; steps: string[] } {
  const openAt = Math.max(0, Math.min(sourceInUs, late?.keyUs ?? Infinity) - PREROLL_US);
  const shiftUs = sourceInUs - openAt + SELECT_TOLERANCE_US;
  const options: string[] = [];
  const steps: string[] = [];
  if (input.dynamicRange !== "sdr") {
    if (!input.display) throw new GraphError("an HDR layer's media has no picture size");
    const hdr = hdrToSdr({ w: input.display.width, h: input.display.height }, input.rotation);
    options.push(...hdr.input);
    steps.push(hdr.filter);
  }
  // A held frame is opened from the keyframe before, so the frame on screen is found however long ago it began (#513).
  if (openAt > 0) options.push(...(held || late ? ["-noaccurate_seek"] : []), "-ss", seconds(openAt));
  // Shifted so the tolerance-adjusted source time is 0; rounding timestamps up then keeps, for each
  // output frame, the latest source frame that starts at or before its time.
  steps.push(`setpts=PTS-${seconds(shiftUs)}/TB`);
  // A held moment can be after the picture's last frame, where only the sound goes on: the last frame is then repeated up to it,
  // because a layer of no frames would move everything after it on its track.
  if (held || late) steps.push(`fps=fps=${fps}:round=up`, "tpad=stop_mode=clone:stop=-1", "trim=start=0");
  // A picture that only begins later is filled from its first frame.
  if (!held) steps.push(`fps=fps=${fps}:start_time=0:round=up`);
  return { options, steps };
}

/** The same for one moment of a video outside a timeline: a picture a motion graphic shows (#528). */
export const momentInput = (input: Pick<PlanInput, "dynamicRange" | "display" | "rotation">, atUs: number, fps: number) => sourceInput(input, atUs, fps, true);

/** The same for the frames of a video from a moment on, outside a timeline: a reference that is studied (#529). */
export const stretchInput = (input: Pick<PlanInput, "dynamicRange" | "display" | "rotation">, fromUs: number, fps: number) => sourceInput(input, fromUs, fps, false);

/** The filters that turn one layer's input into exactly its clip's frames, placed on the canvas, as yuva444p BT.709. */
function layerChain(plan: RenderPlan, layer: VideoLayer, index: number, { input, lastPicture }: VideoSourceFile): { options: string[]; chain: string } {
  const { width, height, fps } = plan.canvas;
  const { placement } = layer;
  const ints = [layer.durationFrames, placement.scaledWidth, placement.scaledHeight, placement.offsetX, placement.offsetY];
  if (!ints.every((n) => Number.isSafeInteger(n)) || layer.durationFrames < 1) throw new GraphError("a picture layer has an invalid length or placement");
  if (placement.scaledWidth < width || placement.scaledHeight < height || placement.offsetX < 0 || placement.offsetY < 0 || placement.offsetX + width > placement.scaledWidth || placement.offsetY + height > placement.scaledHeight) {
    throw new GraphError("a picture layer's placement does not cover the canvas");
  }
  const frames = layer.durationFrames;
  const cover = [
    `scale=w=${placement.scaledWidth}:h=${placement.scaledHeight}:${SCALE_FLAGS}:${BT709}`,
    "format=yuva444p",
    `crop=w=${width}:h=${height}:x=${placement.offsetX}:y=${placement.offsetY}:exact=1`,
    "setsar=1",
  ];
  const moving = layer.framing && layer.framing.length > 0 ? ["trim=end_frame=1", ...motion(layer, layer.framing, input.display, plan.canvas)] : null;
  const heldFrame = layer.kind === "still" && layer.sourceInUs !== undefined;
  // A held frame is scaled once and then repeated; everything else is repeated or padded to its length first.
  const place = moving ?? (heldFrame ? ["trim=end_frame=1", ...cover, ...held(frames)] : [...held(frames), ...cover]);
  if (layer.kind === "still" && !heldFrame) {
    // Looped at the plan's rate for one frame longer than needed; the trim makes it exact. Autorotation stays on:
    // it turns an EXIF-oriented still upright, and the facts read that same turn from the decoded frame (`facts.ts`).
    const options = ["-loop", "1", "-framerate", String(fps), "-t", num((frames + 1) / fps, 6)];
    return { options, chain: [`[${index}:v:0]setpts=PTS-STARTPTS`, ...place].join(",") };
  }
  const sourceInUs = layer.sourceInUs;
  if (sourceInUs === undefined || !Number.isSafeInteger(sourceInUs) || sourceInUs < 0) throw new GraphError("a video layer has no valid source time");
  const late = !heldFrame && lastPicture && sourceInUs > lastPicture.us ? lastPicture : undefined;
  const { options, steps } = sourceInput(input, sourceInUs, fps, heldFrame, late);
  return { options, chain: [`[${index}:v:0]${steps.join(",")}`, ...place].join(",") };
}

/**
 * Some frames of a layer as a layer of its own (#615), counted from its start.
 * They may lie before it or past its end, where a moving clip shows more of
 * its film and a still goes on.
 */
export function sliceLayer(layer: VideoLayer, from: number, to: number, fps: number): VideoLayer {
  const { framing, sourceInUs } = layer;
  return {
    ...layer,
    startFrame: layer.startFrame + from,
    durationFrames: to - from,
    ...(layer.kind === "video" && sourceInUs !== undefined ? { sourceInUs: Math.max(0, sourceInUs + Math.round((from * 1_000_000) / fps)) } : {}),
    ...(framing ? { framing: framing.map((w) => ({ ...w, frame: w.frame - from })) } : {}),
  };
}

/** The run that decodes a layer to plain RGBA frames at the canvas size on stdout (#615). */
export function framesRun(plan: RenderPlan, layer: VideoLayer, file: VideoSourceFile): FfmpegRun {
  const { options, chain } = layerChain(plan, layer, 0, file);
  return {
    inputs: [...options, "-i", fileUrl(file.path)],
    graph: `${chain},scale=in_color_matrix=bt709:in_range=tv:out_range=pc:${SCALE_FLAGS},format=rgba[out]`,
    outputs: ["-map", "[out]", "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-frames:v", String(layer.durationFrames), "-f", "rawvideo", "pipe:1"],
  };
}

/** Encoder threads of the treated files, fixed so that they do not follow the number of processors. */
const KEEP_THREADS = "4";

/** The run that keeps treated frames, given as RGBA on stdin, for the final one (#615). */
export function keepRun(plan: RenderPlan, output: string, long: boolean): FfmpegRun {
  const { width, height, fps } = plan.canvas;
  return {
    inputs: ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-framerate", String(fps), "-i", "pipe:0"],
    graph: `[0:v:0]scale=${SCALE_FLAGS}:in_range=pc:${BT709},format=yuv444p[out]`,
    outputs: ["-map", "[out]", "-c:v", "libx264", "-preset", "superfast", "-crf", long ? "19" : "14", "-g", String(fps), "-threads", KEEP_THREADS, "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", ...BITEXACT, "-f", "matroska", fileUrl(output)],
  };
}

/** Frames of a track that were treated beforehand (#615), in a file of their own. */
export interface TreatedFile {
  trackIndex: number;
  startFrame: number;
  durationFrames: number;
  path: string;
}

/** The parts of the plan's layers that are shown as they are. */
function untreated(plan: RenderPlan, treated: readonly TreatedFile[]): VideoLayer[] {
  return plan.video.flatMap((layer) => {
    const own = treated.filter((t) => t.trackIndex === layer.trackIndex).sort((a, b) => a.startFrame - b.startFrame);
    const parts: VideoLayer[] = [];
    let at = 0;
    for (const t of own) {
      const [from, to] = [t.startFrame - layer.startFrame, t.startFrame + t.durationFrames - layer.startFrame];
      if (to <= at || from >= layer.durationFrames) continue;
      if (from > at) parts.push(sliceLayer(layer, at, from, plan.canvas.fps));
      at = Math.max(at, to);
    }
    if (at === 0) return [layer];
    if (at < layer.durationFrames) parts.push(sliceLayer(layer, at, layer.durationFrames, plan.canvas.fps));
    return parts;
  });
}

/** Indexes of the fixed inputs of the video run. */
export const OVERLAY_INPUT = 0;
export const AUDIO_INPUT = 1;
const FIRST_LAYER_INPUT = 2;

/**
 * Pass 3: the picture, composited and encoded with the normalised sound.
 * Input 0 is the overlay as an image2pipe PNG stream on stdin, input 1 the
 * normalised WAV, then one input per video layer in plan order, then the
 * treated files, which stand in their track in place of the frames they are of.
 */
export function videoRun(plan: RenderPlan, profile: ExportProfile, files: ReadonlyMap<string, VideoSourceFile>, audio: string, output: string, treated: readonly TreatedFile[] = []): FfmpegRun {
  const { width, height, fps } = plan.canvas;
  const total = plan.durationFrames;
  if (!Number.isSafeInteger(total) || total < 1) throw new GraphError("the render has no frames");
  const inputs = ["-f", "image2pipe", "-framerate", String(fps), "-c:v", "png", "-i", "pipe:0", "-i", fileUrl(audio)];
  const chains: string[] = [];
  const tracks = new Map<number, { layer: Pick<VideoLayer, "startFrame" | "durationFrames">; label: string }[]>();
  const layers = untreated(plan, treated);
  layers.forEach((layer, i) => {
    const file = files.get(layer.mediaId);
    if (!file) throw new GraphError("a picture layer's media is not available");
    const { options, chain } = layerChain(plan, layer, FIRST_LAYER_INPUT + i, file);
    inputs.push(...options, "-i", fileUrl(file.path));
    chains.push(`${chain}[l${i}]`);
    const track = tracks.get(layer.trackIndex) ?? [];
    track.push({ layer, label: `l${i}` });
    tracks.set(layer.trackIndex, track);
  });
  treated.forEach((t, i) => {
    inputs.push("-i", fileUrl(t.path));
    chains.push(`[${FIRST_LAYER_INPUT + layers.length + i}:v:0]settb=1/${fps},setpts=N,trim=end_frame=${t.durationFrames},format=yuva444p,setsar=1[p${i}]`);
    tracks.set(t.trackIndex, [...(tracks.get(t.trackIndex) ?? []), { layer: t, label: `p${i}` }]);
  });
  const gap = (frames: number, label: string) => chains.push(`color=c=black@0:s=${width}x${height}:r=${fps},format=yuva444p,trim=end_frame=${frames},setsar=1[${label}]`);
  chains.push(`color=c=black:s=${width}x${height}:r=${fps},format=yuv444p,trim=end_frame=${total},setsar=1[base]`);
  let below = "base";
  const order = [...tracks.keys()].sort((a, b) => a - b);
  order.forEach((trackIndex, t) => {
    const layers = tracks.get(trackIndex)!.sort((a, b) => a.layer.startFrame - b.layer.startFrame);
    const segments: string[] = [];
    let at = 0;
    layers.forEach(({ layer, label }, j) => {
      if (!Number.isSafeInteger(layer.startFrame) || layer.startFrame < at || layer.startFrame + layer.durationFrames > total) {
        throw new GraphError("picture layers on one track overlap or run past the render");
      }
      if (layer.startFrame > at) {
        gap(layer.startFrame - at, `g${t}_${j}`);
        segments.push(`[g${t}_${j}]`);
      }
      segments.push(`[${label}]`);
      at = layer.startFrame + layer.durationFrames;
    });
    if (at < total) {
      gap(total - at, `g${t}_end`);
      segments.push(`[g${t}_end]`);
    }
    const track = `t${t}`;
    // Frame n of a joined track is frame n of the render: concat's microsecond timestamps are replaced by the grid.
    chains.push(segments.length === 1 ? `${segments[0]}null[${track}]` : `${segments.join("")}concat=n=${segments.length}:v=1:a=0,settb=1/${fps},setpts=N[${track}]`);
    chains.push(`[${below}][${track}]overlay=x=0:y=0:format=yuv444:eof_action=endall[c${t}]`);
    below = `c${t}`;
  });
  const color = profile.video.color;
  // The overlay's RGBA is converted to BT.709 limited range here, explicitly.
  chains.push(`[${OVERLAY_INPUT}:v:0]format=rgba,scale=${SCALE_FLAGS}:${BT709},format=yuva444p,setsar=1[ov]`);
  chains.push(
    `[${below}][ov]overlay=x=0:y=0:format=yuv444:eof_action=endall,` +
      `scale=in_color_matrix=bt709:in_range=tv:${SCALE_FLAGS}:${BT709},format=${profile.video.pixelFormat},` +
      `setparams=field_mode=prog:range=${color.range}:color_primaries=${color.primaries}:color_trc=${color.transfer}:colorspace=${color.matrix}[vout]`
  );
  const v = profile.video;
  const outputs = [
    "-map", "[vout]", "-map", `${AUDIO_INPUT}:a:0`,
    "-c:v", v.encoder, "-preset", v.preset, "-crf", String(v.crf), "-maxrate", `${v.maxrateKbps}k`, "-bufsize", `${v.bufsizeKbps}k`,
    "-profile:v", v.profile.toLowerCase(), "-g", String(Math.round(v.keyframeSeconds * fps)), "-threads", String(v.threads),
    "-colorspace", color.matrix, "-color_primaries", color.primaries, "-color_trc", color.transfer, "-color_range", color.range,
    ...audioEncoderArgs(profile),
    "-fps_mode", "cfr", "-r", String(fps), "-frames:v", String(total),
    "-sn", "-dn", ...BITEXACT,
    "-movflags", "+faststart",
    "-progress", "pipe:1", "-stats_period", "0.5",
    "-f", profile.container.format, fileUrl(output),
  ];
  return { inputs, graph: chains.join(";"), outputs };
}

/**
 * How a run's graph is passed: inline when small, else from `scriptPath`,
 * with `-/filter_complex` (FFmpeg 7.0 and later, where `-filter_complex_script`
 * is deprecated and later removed) or `-filter_complex_script` (6.x). A
 * development build (`version` null) is treated as current.
 */
export function graphOptions(graph: string, scriptPath: string, version: { major: number } | null): { options: string[]; script: string | null } {
  if (graph === "") return { options: [], script: null };
  if (Buffer.byteLength(graph, "utf-8") <= MAX_INLINE_GRAPH_BYTES) return { options: ["-filter_complex", graph], script: null };
  const option = version === null || version.major >= 7 ? "-/filter_complex" : "-filter_complex_script";
  return { options: [option, fileUrl(scriptPath)], script: graph };
}

/** The complete argument list of a run. */
export function runArgs(run: FfmpegRun, graph: string[], verbosity: "error" | "info" = "error"): string[] {
  return [...COMMON, "-v", verbosity, "-y", ...run.inputs, ...graph, ...run.outputs];
}
