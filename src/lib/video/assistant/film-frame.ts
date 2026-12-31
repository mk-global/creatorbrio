/** One picture of a film as a canvas shows it (#615), read from the preview file the app keeps of it; nothing of it is stored. */
import { displaySize } from "@/lib/video/render/placement";
import type { MediaRegistry } from "../media/registry";
import { fileUrl, runTool } from "../media/tools";
import type { FrameReader } from "./places";

const LONG_SIDE = 768;
const MOST_BYTES = 4_000_000;

export const frameReader =
  (media: Pick<MediaRegistry, "get" | "derivedPath">): FrameReader =>
  async ({ mediaId, us, rect }, canvas, signal) => {
    const record = await media.get(mediaId);
    const video = record?.kind === "video" ? record.facts.video : null;
    if (!record || !video) return null;
    const shrink = LONG_SIDE / Math.max(canvas.width, canvas.height);
    const [w, h] = [canvas.width, canvas.height].map((v) => Math.max(2, Math.round((v * shrink) / 2) * 2));
    const whole = displaySize(video);
    // A held picture may be framed closer than the canvas; the part is named in the picture's own size.
    const part = rect ? `crop=w=iw*${(rect.width / whole.width).toFixed(6)}:h=ih*${(rect.height / whole.height).toFixed(6)}:x=iw*${(rect.x / whole.width).toFixed(6)}:y=ih*${(rect.y / whole.height).toFixed(6)},` : "";
    const chunks: Buffer[] = [];
    try {
      await runTool("ffmpeg", ["-nostdin", "-v", "error", "-ss", (Math.max(0, us) / 1e6).toFixed(3), "-i", fileUrl(media.derivedPath(record, "proxy.mp4")), "-map", "0:v:0", "-frames:v", "1", "-vf", `${part}scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`, "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "pipe:1"], { timeoutMs: 30_000, signal, maxStdout: MOST_BYTES, onStdout: (chunk) => void chunks.push(Buffer.from(chunk)) });
    } catch (error) {
      if (signal.aborted) throw error;
      return null;
    }
    return chunks.length > 0 ? Buffer.concat(chunks) : null;
  };
