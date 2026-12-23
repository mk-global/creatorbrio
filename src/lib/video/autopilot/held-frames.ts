/**
 * Which frame a held picture shows (#513), and how much of its shot may play
 * beside it. The words a hold follows give the moment: a reaction usually
 * lands as they end or just after, inside the shot they end in and away from
 * its cuts. Of a few moments there the sharpest is held, measured once on the
 * media's preview file; where that cannot be measured the first stands.
 */
import { fileUrl, runTool } from "@/lib/video/media/tools";
import type { SourceRange } from "@/types/production";
import type { MediaAnalysis } from "@/types/source-library";

/** How far a held frame keeps from its shot's cuts, where the shot allows: a cut's own frames may be blended or half another picture. */
const CUT_MARGIN_US = 300_000;
/** The moments compared, after the words' end; the first is held when nothing can be measured. */
const AFTER_WORDS_US = [200_000, 0, 400_000, 600_000, 800_000] as const;
/** How long measuring one hold's moments may take. */
const MEASURE_MS = 4_000;
/** How far a measured frame may be from the moment it stands for. */
const NEAREST_S = 0.1;

export type Stretch = Pick<SourceRange, "inUs" | "outUs">;

/** The shot on screen at a moment; the whole media where none is known. */
function shotAt(analysis: MediaAnalysis, atUs: number): Stretch {
  const shot = analysis.shots.find((s) => s.startUs <= atUs && atUs < s.endUs);
  return shot ? { inUs: shot.startUs, outUs: shot.endUs } : { inUs: 0, outUs: analysis.durationUs };
}

/** The moments worth holding for some words, the one to hold by default first: around their end, in the shot they end in. */
export function momentsOf(analysis: MediaAnalysis, words: Stretch): number[] {
  const shot = shotAt(analysis, words.outUs - 1);
  const from = shot.inUs + CUT_MARGIN_US;
  const to = shot.outUs - CUT_MARGIN_US;
  if (from > to) return [Math.floor((shot.inUs + shot.outUs) / 2)];
  return [...new Set(AFTER_WORDS_US.map((after) => Math.max(from, Math.min(to, words.outUs + after))))];
}

/**
 * The film that may play up to a held frame and on from it: its own shot, so no cut flashes by, and only between the
 * media's first and last spoken words, as all footage under narration (#485).
 */
export function stretchAround(analysis: MediaAnalysis, frameUs: number): Stretch {
  const shot = shotAt(analysis, frameUs);
  const words = analysis.transcript.words.filter((w) => w.kind === "word");
  if (words.length === 0) return shot;
  return { inUs: Math.min(frameUs, Math.max(shot.inUs, words[0].startUs)), outUs: Math.max(frameUs, Math.min(shot.outUs, words[words.length - 1].endUs)) };
}

/** How blurred the picture is at each moment of a file (less is clearer), null where it cannot be said. */
export type FrameMeasurer = (file: string, momentsUs: readonly number[], signal: AbortSignal) => Promise<Array<number | null>>;

/** Measures with FFmpeg's blurdetect in one read of the stretch the moments span. A flat picture, a black one too, has no edges to measure and answers null. */
export const measureBlur: FrameMeasurer = async (file, momentsUs, signal) => {
  const from = Math.min(...momentsUs);
  const seconds = (Math.max(...momentsUs) - from) / 1_000_000 + NEAREST_S;
  const { stdout } = await runTool(
    "ffmpeg",
    ["-nostdin", "-hide_banner", "-v", "error", "-ss", (from / 1_000_000).toFixed(6), "-t", seconds.toFixed(6), "-i", fileUrl(file), "-an", "-sn", "-dn", "-vf", "blurdetect,metadata=mode=print:key=lavfi.blur:file=-", "-f", "null", "-"],
    { timeoutMs: MEASURE_MS, signal }
  );
  const frames = [...stdout.matchAll(/pts_time:([\d.]+)\s+lavfi\.blur=(\S+)/g)].map((m) => ({ at: Number(m[1]), blur: Number(m[2]) }));
  return momentsUs.map((us) => {
    const at = (us - from) / 1_000_000;
    const [nearest] = [...frames].sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at));
    return nearest && Math.abs(nearest.at - at) <= NEAREST_S && Number.isFinite(nearest.blur) ? nearest.blur : null;
  });
};

/** The clearest of some moments, the earliest listed of equals; the first when there is no file or it cannot be measured. */
export async function clearestMoment(momentsUs: readonly number[], file: string | null, measure: FrameMeasurer, signal: AbortSignal): Promise<number> {
  if (file === null || momentsUs.length < 2) return momentsUs[0];
  const blur = await measure(file, momentsUs, signal).catch(() => []);
  let best = 0;
  momentsUs.forEach((_, i) => {
    const b = blur[i] ?? Infinity;
    if (b < (blur[best] ?? Infinity)) best = i;
  });
  return momentsUs[best];
}
