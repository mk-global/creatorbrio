/**
 * What the usage report needs to know of a plan's media (#514), read from
 * their records and, only for film that is heard in this video, its
 * transcript. A video quotes a few files of a collection that may hold
 * hundreds, so the collection's library is never read whole.
 */
import { readAnalysis } from "@/lib/video/library/snapshot";
import type { MediaRecord, MediaRegistry } from "@/lib/video/media/registry";
import type { TakeWords } from "@/lib/video/production/narration";
import type { RenderPlan } from "@/lib/video/render/plan";
import { mediaLabel } from "@/lib/video/studio/media-labels";
import type { Production } from "@/types/production";
import type { MediaAnalysis } from "@/types/source-library";
import { everHeard } from "./measure";
import { originOf } from "./origin";
import type { UsageMedia, UsageSpeech } from "./types";

/** Pixel formats with transparency, as ffprobe names them. */
const ALPHA = /^(?:rgba|bgra|argb|abgr|ya\d|yuva|gbrap|pal8)/;

export async function usageMedia(registry: MediaRegistry, plan: Pick<RenderPlan, "inputs" | "audio">, production: Production, records: ReadonlyMap<string, MediaRecord>, narration: TakeWords): Promise<Map<string, UsageMedia>> {
  const heard = new Set(plan.audio.filter(everHeard).map((a) => a.mediaId));
  const media = new Map<string, UsageMedia>();
  for (const { mediaId } of plan.inputs) {
    const record = records.get(mediaId);
    const origin = originOf(record, production);
    const speech = origin === "narration" ? takeSpeech(narration, mediaId) : origin === "source" && heard.has(mediaId) ? await filmSpeech(registry, mediaId) : null;
    media.set(mediaId, {
      origin,
      label: record ? nameOf(record) : "Media",
      ...(speech ? { speech } : {}),
      // The background CreatorBrio draws fills the frame, though it is saved in a format that could be transparent.
      ...(origin !== "graphic" && ALPHA.test(record?.facts.video?.pixelFormat ?? "") ? { seeThrough: true } : {}),
    });
  }
  return media;
}

function nameOf(record: MediaRecord): string {
  const { episode, title } = mediaLabel(record.originalName);
  return episode && episode !== title ? `${episode} ${title}` : title;
}

function takeSpeech(narration: TakeWords, mediaId: string): UsageSpeech | null {
  const words = narration.get(mediaId);
  return words ? { words, sentenceEndsUs: [], exact: true } : null;
}

async function filmSpeech(registry: MediaRegistry, mediaId: string): Promise<UsageSpeech | null> {
  // A transcript that cannot be read is no transcript: the numbers are then estimates and say so.
  const analysis = await readAnalysis(registry, mediaId).catch(() => null);
  return analysis && speechOf(analysis);
}

/** When a transcript's words are said. Breaths are not words, and a file that does not hold times is not a transcript. */
export function speechOf({ transcript, transcriptOrigin }: Pick<MediaAnalysis, "transcript" | "transcriptOrigin">): UsageSpeech | null {
  if (!Array.isArray(transcript?.words) || !Array.isArray(transcript.utterances)) return null;
  const words = transcript.words.filter((w) => w.kind !== "breath");
  if (!words.every((w) => Number.isSafeInteger(w.startUs) && Number.isSafeInteger(w.endUs) && w.endUs >= w.startUs)) return null;
  const ends = new Map(words.map((w) => [w.id, w.endUs]));
  const sentenceEndsUs = transcript.utterances
    .flatMap((u) => ends.get(u.wordIds?.at(-1) ?? "") ?? [])
    .sort((a, b) => a - b);
  return { words, sentenceEndsUs, exact: transcriptOrigin === "speech-recognition" };
}
