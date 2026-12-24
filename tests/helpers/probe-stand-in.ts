/**
 * A stand-in for ffprobe on 8-bit RGB and RGBA PNG stills, such as the backgrounds automatic
 * production generates, for suites that must also run where FFmpeg is missing
 * (as CI was until #142). It returns the facts ffprobe reports for such a file;
 * every suite that uses it also compares the two wherever FFmpeg exists, so
 * they cannot drift apart. Any other file is refused, so nothing else is ever
 * stood in for.
 *
 * It imports only types from the facts module, because the suite mocks that
 * module with this helper: a runtime import would make the mock wait on itself.
 * The refusal error comes from the caller for the same reason.
 */
import sharp from "sharp";

import type { MediaFacts } from "@/lib/video/media/facts";

export async function probePngStill(file: string, unsupported: new (message: string) => Error = Error): Promise<MediaFacts> {
  const meta = await sharp(file).metadata();
  // Only what it is pinned against: 8-bit truecolour PNGs, with or without alpha.
  // Palette and 16-bit PNGs probe differently, so they are refused, not guessed.
  if (meta.format !== "png" || !meta.width || !meta.height || meta.depth !== "uchar" || meta.isPalette || (meta.channels !== 3 && meta.channels !== 4)) {
    throw new unsupported("the probe stand-in reads only 8-bit RGB or RGBA PNG stills");
  }
  return {
    kind: "image",
    container: "png_pipe",
    video: {
      codec: "png",
      width: meta.width,
      height: meta.height,
      rotation: 0,
      frameRate: { num: 25, den: 1 },
      variableFrameRate: false,
      pixelFormat: meta.channels === 4 ? "rgba" : "rgb24",
      bitDepth: null,
      color: { primaries: null, transfer: null, matrix: "gbr", range: "pc" },
      dynamicRange: "sdr",
    },
  } as MediaFacts;
}

/**
 * The same stand-in for the 16-bit PCM WAV takes the narration engines return
 * (#348): the facts ffprobe reports for such a file, pinned against ffprobe in
 * tests/autopilot-narration.test.ts wherever FFmpeg exists. Anything that is
 * not such a WAV is refused.
 */
export async function probeWav(file: string, unsupported: new (message: string) => Error = Error): Promise<MediaFacts> {
  const { readFile } = await import("node:fs/promises");
  const { readWav } = await import("@/lib/video/narration/wav");
  let wav: ReturnType<typeof readWav>;
  try {
    wav = readWav(await readFile(file));
  } catch {
    throw new unsupported("the probe stand-in reads only 16-bit PCM WAV audio");
  }
  const samples = wav.dataBytes / (2 * wav.channels);
  return {
    kind: "audio",
    container: "wav",
    durationUs: Math.floor((samples * 1_000_000) / wav.sampleRate),
    audio: { track: 0, codec: "pcm_s16le", sampleRate: wav.sampleRate, channels: wav.channels },
  } as MediaFacts;
}

/** The stand-in for what a suite generates: PNG stills and WAV takes. */
export function probeGenerated(file: string, unsupported: new (message: string) => Error = Error): Promise<MediaFacts> {
  return file.endsWith(".wav") ? probeWav(file, unsupported) : probePngStill(file, unsupported);
}
