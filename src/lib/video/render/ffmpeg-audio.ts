/**
 * Pure builders for the export's sound runs (#144, ADR decision 3): the mix
 * of every source, loudnorm's measurement and normalisation, the corrective
 * gain and true-peak limiter, and the AAC check encode. `audio-master.ts`
 * runs them.
 *
 * Audio, in timeline time (48 kHz stereo 32-bit float WAV throughout):
 * each `AudioSource` is its own input, seeked accurately to `sourceInUs`,
 * resampled to 48 kHz stereo (a mono source is copied to both channels)
 * following its stream's timestamps, so its sound stays at file time as the
 * picture does: a stream that starts after the file is preceded by silence,
 * a gap of `TIMESTAMP_GAP_S` or more inside it becomes silence and an overlap
 * that large is dropped (smaller irregularities are ignored),
 * trimmed to its clip and padded with silence when the source is shorter,
 * then shaped by its envelope over the clip, delayed by exactly
 * `startFrame * 48000 / fps` samples and padded to the length of the run that
 * mixes it. The envelope is written as a gain signal (`envelopeSamples`, a
 * mono float WAV with one gain per sample of the clip, exactly `gainAt` at
 * that sample's time in the render) and multiplied into the sound with
 * `amultiply`, so its cost per sample is constant however many points it
 * has: an expression of one term per segment fails to parse, and would be far
 * too slow to evaluate, at the thousands of points a fade over a ducked bed
 * can need. The sounds are summed with `amix` without normalisation.
 *
 * The mix is one FFmpeg run when the plan has at most `MIX_BATCH_SOUNDS`
 * sounds. With more, sounds are mixed in batches of that many, in order of
 * their start, each over its own span only, and the batches are summed the
 * same way (in batches again if there are many), so no run opens more than
 * twice that many inputs and the scratch a mix needs grows with the sound
 * heard at a time rather than with clips times the render's length (B4,
 * #410). Summing in two levels changes only the order of float additions.
 * The mix always has exactly `round(durationFrames * 48000 / fps)` samples;
 * no sound gives silence.
 */
import type { AudioSource, GainPoint, RenderPlan } from "./plan";
import type { ExportProfile } from "./profile";
import { AUDIO_SAMPLE_RATE, audioEncoderArgs, BITEXACT, COMMON, GraphError, num, samplesFor, seconds, totalSamples, type FfmpegRun } from "./ffmpeg-graph";
import { soundStream } from "@/lib/video/media/facts";
import { fileUrl } from "@/lib/video/media/tools";

/**
 * The smallest timestamp gap or overlap in a source's audio that the mix
 * corrects (FFmpeg's default is 0.1 s): under one frame at every frame rate,
 * and well above the rounding of millisecond time bases. A stream's late start
 * is corrected from 1 ms.
 */
export const TIMESTAMP_GAP_S = 0.01;

/** loudnorm's accepted integrated-loudness targets. */
const LOUDNORM_TARGET = { min: -70, max: -5 };

/**
 * Checks an envelope and says whether it shapes its sound: false when the
 * gain is 1 throughout, so no gain signal is needed (outside the envelope the
 * sound is already silent padding).
 */
export function shapesSound(envelope: readonly GainPoint[]): boolean {
  if (envelope.length === 0) throw new GraphError("a sound has an empty gain envelope");
  for (let i = 0; i < envelope.length; i++) {
    const point = envelope[i];
    if (!Number.isSafeInteger(point.atUs) || !Number.isFinite(point.gain) || point.gain < 0) throw new GraphError("a gain envelope point is invalid");
    if (i > 0 && point.atUs < envelope[i - 1].atUs) throw new GraphError("a gain envelope is not in time order");
  }
  return !(envelope.length > 1 && envelope.every((point) => point.gain === 1));
}

/**
 * The envelope's gain at `count` samples of the render from sample `from`,
 * at sample s's time `(from + s) * 1e6 / 48000` microseconds, computed
 * exactly as `gainAt` does (0 outside the envelope), in one pass.
 */
export function envelopeSamples(envelope: readonly GainPoint[], count: number, from = 0): Float32Array {
  shapesSound(envelope);
  const out = new Float32Array(count);
  const n = envelope.length;
  const first = envelope[0].atUs;
  const last = envelope[n - 1].atUs;
  let seg = 0;
  for (let s = 0; s < count; s++) {
    const atUs = ((from + s) * 1_000_000) / AUDIO_SAMPLE_RATE;
    if (atUs < first) continue;
    if (atUs > last) break;
    if (atUs === last) {
      out[s] = envelope[n - 1].gain;
      continue;
    }
    while (seg + 1 < n - 1 && envelope[seg + 1].atUs <= atUs) seg++;
    const a = envelope[seg];
    const b = envelope[seg + 1];
    out[s] = a.gain + ((b.gain - a.gain) * (atUs - a.atUs)) / (b.atUs - a.atUs);
  }
  return out;
}

/** A mono 48 kHz 32-bit float WAV of `samples`. */
export function floatWav(samples: Float32Array): Buffer {
  const data = samples.length * 4;
  const wav = Buffer.alloc(44 + data);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + data, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(3, 20); // IEEE float
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(AUDIO_SAMPLE_RATE, 24);
  wav.writeUInt32LE(AUDIO_SAMPLE_RATE * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(32, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(data, 40);
  for (let i = 0; i < samples.length; i++) wav.writeFloatLE(samples[i], 44 + i * 4);
  return wav;
}

export interface AudioSourceFile {
  /** Absolute path of the original. */
  path: string;
  /** Channels of the audio stream the mix reads. */
  channels: number;
  /** Which of its audio streams that is; the first when absent. */
  track?: number;
}

/** At most this many sounds are summed by one FFmpeg run of the mix; each reads its sound and, when shaped, its gain signal. */
export const MIX_BATCH_SOUNDS = 16;

/** A gain signal a mix run reads: the plan's audio index, the file, and the render samples it covers. */
export interface MixEnvelope {
  sourceIndex: number;
  file: string;
  /** The first render sample it covers: the clip's start. */
  fromSample: number;
  /** How many samples it holds: the clip's length. */
  samples: number;
}

/** One FFmpeg run of the mix, and the gain signals that must be written before it runs. */
export interface MixRun extends FfmpegRun {
  envelopes: MixEnvelope[];
  /** The file it writes: render samples [fromSample, fromSample + samples). */
  output: string;
  fromSample: number;
  samples: number;
  /** The scratch files it reads that nothing needs once it has run: its gain signals and the batch mixes it sums. */
  consumes: string[];
}

/** What one mix run sums: a sound of the plan, or a batch an earlier run mixed. */
type Part =
  | { kind: "sound"; sourceIndex: number; source: AudioSource; file: AudioSourceFile; fromSample: number; samples: number }
  | { kind: "batch"; file: string; fromSample: number; samples: number };

const STEREO = `aformat=sample_fmts=flt:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo`;

function partsOf(plan: RenderPlan, files: ReadonlyMap<string, AudioSourceFile>): Part[] {
  const fps = plan.canvas.fps;
  return plan.audio.map((source, sourceIndex) => {
    const file = files.get(source.mediaId);
    if (!file) throw new GraphError("a sound's media is not available");
    if (!Number.isSafeInteger(source.sourceInUs) || source.sourceInUs < 0) throw new GraphError("a sound's source time is invalid");
    return { kind: "sound", sourceIndex, source, file, fromSample: samplesFor(source.startFrame, fps), samples: samplesFor(source.durationFrames, fps) };
  });
}

/** One run summing `parts` into `output`, covering render samples [from, from + length). */
function sumRun(parts: readonly Part[], from: number, length: number, output: string, gainFile: (sourceIndex: number) => string): MixRun {
  const inputs: string[] = [];
  const gainInputs: string[] = [];
  const envelopes: MixEnvelope[] = [];
  const consumes: string[] = [];
  const chains: string[] = [];
  const n = parts.length;
  parts.forEach((part, index) => {
    const delay = part.fromSample - from;
    if (delay < 0) throw new GraphError("a sound starts before the run that mixes it");
    const placed = [...(delay > 0 ? [`adelay=delays=${delay}S:all=1`] : []), "asetpts=N/SR/TB", `atrim=end_sample=${length}`, `apad=whole_len=${length}`];
    const trimmed = ["asetpts=N/SR/TB", `atrim=end_sample=${part.samples}`, `apad=whole_len=${part.samples}`];
    if (part.kind === "batch") {
      inputs.push("-i", fileUrl(part.file));
      consumes.push(part.file);
      chains.push([`[${index}:a:0]${STEREO}`, ...trimmed, ...placed].join(",") + `[a${index}]`);
      return;
    }
    const { source, file } = part;
    if (source.sourceInUs > 0) inputs.push("-ss", seconds(source.sourceInUs));
    inputs.push("-i", fileUrl(file.path));
    const sound = [
      `[${index}:${soundStream(file)}]${file.channels === 1 ? "pan=stereo|c0=c0|c1=c0," : ""}aresample=${AUDIO_SAMPLE_RATE}:async=1:min_hard_comp=${TIMESTAMP_GAP_S}:first_pts=0`,
      STEREO,
      ...trimmed,
    ];
    if (!shapesSound(source.envelope)) {
      chains.push([...sound, ...placed].join(",") + `[a${index}]`);
      return;
    }
    const gainIndex = n + envelopes.length;
    const gain = gainFile(part.sourceIndex);
    envelopes.push({ sourceIndex: part.sourceIndex, file: gain, fromSample: part.fromSample, samples: part.samples });
    consumes.push(gain);
    gainInputs.push("-i", fileUrl(gain));
    chains.push(
      sound.join(",") + `[p${index}]`,
      `[${gainIndex}:a:0]aformat=sample_fmts=flt:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=mono,pan=stereo|c0=c0|c1=c0,${STEREO}[g${index}]`,
      `[p${index}][g${index}]amultiply,${placed.join(",")}[a${index}]`
    );
  });
  const finish = `atrim=end_sample=${length},apad=whole_len=${length},${STEREO}[mix]`;
  if (n === 0) chains.push(`anullsrc=r=${AUDIO_SAMPLE_RATE}:cl=stereo,${finish}`);
  else if (n === 1) chains.push(`[a0]${finish}`);
  else chains.push(`${parts.map((_, i) => `[a${i}]`).join("")}amix=inputs=${n}:normalize=0:duration=longest:dropout_transition=0,${finish}`);
  return {
    inputs: [...inputs, ...gainInputs],
    envelopes,
    graph: chains.join(";"),
    outputs: ["-map", "[mix]", "-c:a", "pcm_f32le", "-ar", String(AUDIO_SAMPLE_RATE), "-ac", "2", ...BITEXACT, "-f", "wav", fileUrl(output)],
    output,
    fromSample: from,
    samples: length,
    consumes,
  };
}

/**
 * Pass 1 in one run: the mix of every sound in the plan, as 48 kHz stereo
 * float WAV. `gainFile(index)` names where the gain signal of
 * `plan.audio[index]` is to be written; the caller writes `envelopeSamples`
 * there for each of `envelopes`.
 */
export function mixRun(plan: RenderPlan, files: ReadonlyMap<string, AudioSourceFile>, output: string, gainFile: (sourceIndex: number) => string): MixRun {
  return sumRun(partsOf(plan, files), 0, totalSamples(plan), output, gainFile);
}

/**
 * Pass 1 as the runs to make in order, the last writing `output`: one run
 * when the plan has at most `batch` sounds, otherwise batches of `batch`
 * sounds in order of their start, each over its own span, summed by later
 * runs the same way. `scratch(name)` names a file in the render's scratch
 * folder for gain signals and batch mixes.
 */
export function mixRuns(plan: RenderPlan, files: ReadonlyMap<string, AudioSourceFile>, output: string, scratch: (name: string) => string, batch = MIX_BATCH_SOUNDS): MixRun[] {
  if (!Number.isSafeInteger(batch) || batch < 2) throw new GraphError("a mix batch must hold at least two sounds");
  const gainFile = (sourceIndex: number) => scratch(`gain-${sourceIndex}.wav`);
  const runs: MixRun[] = [];
  let parts = partsOf(plan, files);
  for (let level = 1; parts.length > batch; level++) {
    // Stable: sounds starting together keep the plan's order.
    const ordered = [...parts].sort((a, b) => a.fromSample - b.fromSample);
    const next: Part[] = [];
    for (let b = 0; b * batch < ordered.length; b++) {
      const group = ordered.slice(b * batch, (b + 1) * batch);
      const from = Math.min(...group.map((p) => p.fromSample));
      const to = Math.max(...group.map((p) => p.fromSample + p.samples));
      const run = sumRun(group, from, to - from, scratch(`mix-${level}-${b + 1}.wav`), gainFile);
      runs.push(run);
      next.push({ kind: "batch", file: run.output, fromSample: from, samples: to - from });
    }
    parts = next;
  }
  runs.push(sumRun(parts, 0, totalSamples(plan), output, gainFile));
  return runs;
}

export interface LoudnessTargets {
  integratedLufs: number;
  truePeakDb: number;
}

/**
 * The targets the normalisation aims at: the plan's integrated loudness, and
 * a true peak 0.5 dB under the profile's ceiling, headroom for the overshoot
 * AAC encoding adds.
 */
export function loudnessTargets(plan: RenderPlan, profile: ExportProfile): LoudnessTargets {
  const integratedLufs = plan.loudness.targetLufs;
  if (!Number.isFinite(integratedLufs) || integratedLufs < LOUDNORM_TARGET.min || integratedLufs > LOUDNORM_TARGET.max) {
    throw new GraphError(`the loudness target must be between ${LOUDNORM_TARGET.min} and ${LOUDNORM_TARGET.max} LUFS`);
  }
  return { integratedLufs, truePeakDb: profile.loudness.truePeakDb - 0.5 };
}

/** loudnorm's first-pass report, with "-inf" and "inf" as infinities. */
export interface LoudnormReport {
  inputI: number;
  inputTp: number;
  inputLra: number;
  inputThresh: number;
  targetOffset: number;
  normalizationType: "linear" | "dynamic" | null;
}

/** Pass 2a: measures the mix. loudnorm reports at `info` level on stderr. */
export function measureArgs(mix: string, targets: LoudnessTargets): string[] {
  return [
    ...COMMON, "-v", "info", "-i", fileUrl(mix), "-map", "0:a:0",
    "-af", `loudnorm=I=${num(targets.integratedLufs, 2)}:TP=${num(targets.truePeakDb, 2)}:LRA=7:print_format=json`,
    "-f", "null", "-",
  ];
}

const LOUDNORM_NUMBER = /^-?(?:\d{1,6}(?:\.\d{1,6})?|inf)$/;

/** Reads the last loudnorm JSON report from FFmpeg's stderr. Throws GraphError when there is none or it is malformed. */
export function parseLoudnorm(stderr: string): LoudnormReport {
  const blocks = stderr.match(/\{[^{}]*"input_i"[^{}]*\}/g);
  if (!blocks) throw new GraphError("loudnorm printed no measurement");
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(blocks[blocks.length - 1]) as Record<string, unknown>;
  } catch {
    throw new GraphError("loudnorm's measurement is not valid JSON");
  }
  const read = (key: string): number => {
    const value = json[key];
    if (typeof value !== "string" || !LOUDNORM_NUMBER.test(value.trim())) throw new GraphError(`loudnorm's ${key} is not a number`);
    const text = value.trim();
    return text === "inf" ? Infinity : text === "-inf" ? -Infinity : Number(text);
  };
  const type = json.normalization_type;
  return {
    inputI: read("input_i"),
    inputTp: read("input_tp"),
    inputLra: read("input_lra"),
    inputThresh: read("input_thresh"),
    targetOffset: read("target_offset"),
    normalizationType: type === "linear" || type === "dynamic" ? type : null,
  };
}

/**
 * The loudness range target for pass 2: wide enough that linear (gain-only)
 * normalisation is possible whenever the true peak allows it, since loudnorm
 * falls back to its dynamic mode when the measured range exceeds the target.
 */
export function rangeTarget(measuredLra: number): number {
  return Math.min(50, Math.max(7, Math.ceil(measuredLra) + 1));
}

/** Pass 2b: normalises the mix with the first pass's measurements, back at 48 kHz and exactly the render's length. */
export function normaliseArgs(mix: string, measured: LoudnormReport, targets: LoudnessTargets, total: number, output: string): string[] {
  const values = [measured.inputI, measured.inputTp, measured.inputLra, measured.inputThresh, measured.targetOffset];
  if (!values.every(Number.isFinite)) throw new GraphError("a silent mix cannot be normalised");
  const clamp = (value: number, min: number, max: number) => num(Math.min(max, Math.max(min, value)), 2);
  const loudnorm = [
    `loudnorm=I=${num(targets.integratedLufs, 2)}`,
    `TP=${num(targets.truePeakDb, 2)}`,
    `LRA=${rangeTarget(measured.inputLra)}`,
    `measured_I=${clamp(measured.inputI, -99, 0)}`,
    `measured_TP=${clamp(measured.inputTp, -99, 99)}`,
    `measured_LRA=${clamp(measured.inputLra, 0, 99)}`,
    `measured_thresh=${clamp(measured.inputThresh, -99, 0)}`,
    `offset=${clamp(measured.targetOffset, -99, 99)}`,
    "linear=true",
    "print_format=json",
  ].join(":");
  return [
    ...COMMON, "-v", "info", "-i", fileUrl(mix), "-map", "0:a:0",
    // loudnorm works at 192 kHz internally; bring it back to 48 kHz and the exact length.
    "-af", `${loudnorm},aresample=${AUDIO_SAMPLE_RATE},aformat=sample_fmts=flt:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo,atrim=end_sample=${total},apad=whole_len=${total}`,
    "-c:a", "pcm_f32le", "-ar", String(AUDIO_SAMPLE_RATE), "-ac", "2", ...BITEXACT, "-f", "wav", fileUrl(output),
  ];
}

/**
 * A conformance correction applied to loudnorm's output when its encoded
 * result misses the target or the ceiling (`audio-master.ts`): a static gain,
 * which moves the integrated loudness by that many dB, then a true-peak
 * limiter at `ceilingDb`. The limiter works at 4x oversampling (192 kHz, as
 * true peak is measured), looks 5 ms ahead with its delay compensated so the
 * sound stays in sync, and adds no make-up gain.
 */
export function trimArgs(input: string, gainDb: number, ceilingDb: number, total: number, output: string): string[] {
  const limit = Math.min(1, Math.max(0.0625, 10 ** (ceilingDb / 20)));
  return [
    ...COMMON, "-v", "error", "-i", fileUrl(input), "-map", "0:a:0",
    "-af",
    `volume=${num(gainDb, 3)}dB:precision=float,aresample=${4 * AUDIO_SAMPLE_RATE},alimiter=limit=${num(limit, 6)}:attack=5:release=50:asc=0:level=0:latency=1,` +
      `aresample=${AUDIO_SAMPLE_RATE},aformat=sample_fmts=flt:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo,atrim=end_sample=${total},apad=whole_len=${total}`,
    "-c:a", "pcm_f32le", "-ar", String(AUDIO_SAMPLE_RATE), "-ac", "2", ...BITEXACT, "-f", "wav", fileUrl(output),
  ];
}

/** Encodes a WAV with the profile's AAC settings alone, to measure the loudness and true peak the deliverable will have. */
export function encodedCheckArgs(input: string, profile: ExportProfile, output: string): string[] {
  return [...COMMON, "-v", "error", "-i", fileUrl(input), "-map", "0:a:0", ...audioEncoderArgs(profile), ...BITEXACT, "-f", "mp4", fileUrl(output)];
}
