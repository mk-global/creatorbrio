/**
 * Whether what is known of a video's words was heard in the film's own sound
 * (#544). A video from before its sound was chosen may have a transcript of
 * another track, such as a commentary, and one whose sound is a later track
 * has none until it is heard again, so automatic production asks here before
 * it reads a video's transcript.
 */
import { readJob } from "../media/jobs";
import type { MediaRegistry } from "../media/registry";
import { analysed, analyserKey, SPEECH_LATER_TRACK } from "./analysers";
import { readAnalysis } from "./snapshot";

/**
 * `ready`: nothing to wait for. `hearing`: its transcript is still being made. `unreadable`: which track is the film's
 * cannot be told, because the file cannot be read. `unheard`: its transcript could not be made.
 */
export type FilmSound = "ready" | "hearing" | "unreadable" | "unheard";

/** Where a media stands, choosing its sound now if it was not chosen yet, as a render does. */
export async function filmSoundOf(registry: MediaRegistry, mediaId: string, signal?: AbortSignal): Promise<FilmSound> {
  let record = await registry.get(mediaId);
  if (!record || !analysed(record)) return "ready";
  try {
    record = await registry.chooseSound(record, signal);
  } catch {
    return "unreadable";
  }
  if (!record.facts.audio?.track) return "ready";
  // The job is read first: one that finishes in between has published its transcript by then.
  const job = await readJob(registry, mediaId, analyserKey(SPEECH_LATER_TRACK));
  if (await readAnalysis(registry, mediaId)) return "ready";
  return job?.state === "failed" || job?.state === "succeeded" ? "unheard" : "hearing";
}
