/**
 * A stand-in for ffprobe on PNG stills, such as the backgrounds automatic
 * production generates, for suites that must also run where FFmpeg is missing
 * (CI has none, #142). It returns the facts ffprobe reports for such a file;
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
  if (meta.format !== "png" || !meta.width || !meta.height) throw new unsupported("the probe stand-in reads only PNG stills");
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
