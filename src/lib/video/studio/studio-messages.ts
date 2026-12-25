/**
 * What the Studio page says when the API refuses an import or a
 * new production (#150), in plain words, chosen by the server's stable error
 * code, never by its message. A code the page does not know falls back to
 * the server's own message, which never carries paths or secrets.
 */
import type { StudioApiError } from "./api";
import { rangeWords } from "./video-length";

type ApiErrorLike = Pick<StudioApiError, "code" | "message" | "details">;

const UNREACHABLE = "CreatorBrio did not answer. Check that it is still running, then try again.";

export function importErrorMessage(error: ApiErrorLike): string {
  switch (error.code) {
    case "invalid_path":
      return "Give the full path of the file, starting with / (for example /Users/you/Movies/clip.mov).";
    case "not_found":
      return "No file exists at that path. Check the spelling and try again.";
    case "not_a_file":
      return "That path is a folder, a link or a device. Give the path of the file itself.";
    case "inside_data_directory":
      return "That file is inside CreatorBrio's own data folder. Choose the original file instead.";
    case "too_large":
      return "That file is larger than CreatorBrio can import (32 GiB).";
    case "not_a_video":
      return "That file is not a video, so it was not added to the collection.";
    case "unsupported_media":
      return "That file is not a video, sound or still image CreatorBrio can read.";
    case "tool_missing":
      return "FFmpeg is not installed, so media cannot be imported. Install FFmpeg and restart CreatorBrio.";
    case "network_error":
      return UNREACHABLE;
    default:
      return `The file was not imported: ${error.message}`;
  }
}

/** What the page says when a folder cannot be opened, indexed or resumed (#505). */
export function folderErrorMessage(error: ApiErrorLike): string {
  switch (error.code) {
    case "invalid_path":
      return "Choose a folder, or give its full path, starting with /.";
    case "not_found":
      return "No folder exists there. Check that its drive is connected.";
    case "not_a_folder":
      return "That is a file, not a folder.";
    case "network_error":
      return UNREACHABLE;
    default:
      return `${error.message.charAt(0).toUpperCase()}${error.message.slice(1).replace(/\.$/, "")}.`;
  }
}

/** Why a collection was not created (#507). */
export function collectionErrorMessage(error: ApiErrorLike): string {
  switch (error.code) {
    case "collection_exists":
      return "A collection with this name exists already. Choose another name.";
    case "network_error":
      return UNREACHABLE;
    default:
      return `The collection was not created: ${error.message}`;
  }
}

/** Why the failed scene summaries were not tried again (#507): nothing was spent by the refused request. */
export function scenesErrorMessage(error: ApiErrorLike): string {
  switch (error.code) {
    case "network_error":
      return UNREACHABLE;
    default:
      return `Scene summaries were not tried again: ${error.message}`;
  }
}

export function understandingErrorMessage(error: ApiErrorLike): string {
  return error.code === "network_error" ? UNREACHABLE : `That was not done: ${error.message}`;
}

export function findErrorMessage(error: ApiErrorLike): string {
  switch (error.code) {
    case "nothing_watched":
      return "No video here has been watched yet, or its drive is away. An exact line can still be searched in the videos that can be reached.";
    case "claude_unavailable":
      return `${error.message.charAt(0).toUpperCase()}${error.message.slice(1)}. An exact line can still be searched.`;
    case "busy":
      return "Other searches are still under way. Try again in a moment.";
    case "network_error":
      return UNREACHABLE;
    default:
      return `The search did not work: ${error.message}`;
  }
}

export function retryErrorMessage(error: ApiErrorLike): string {
  switch (error.code) {
    case "job_not_failed":
      return "The preview is already being made again.";
    case "media_not_found":
      return "This media is no longer in the library.";
    case "network_error":
      return UNREACHABLE;
    default:
      return `The preview was not retried: ${error.message}`;
  }
}

export function createErrorMessage(error: ApiErrorLike): string {
  switch (error.code) {
    case "already_exists":
      return "A production with this id already exists. Try again.";
    case "network_error":
      return UNREACHABLE;
    default: {
      const issues = error.details.issues;
      const first = Array.isArray(issues) ? (issues[0] as { message?: unknown } | undefined) : undefined;
      return `The production was not created: ${typeof first?.message === "string" ? first.message : error.message}`;
    }
  }
}

/**
 * Why a video from the creative direction screen was not started (#498): a
 * refused collection, media or brand in words a creator can act on, never the
 * request's field names, a length with the range it has to be in (#558), and
 * footage too long for research worded by how many films were chosen;
 * anything else as `createErrorMessage` words it.
 */
export function startErrorMessage(error: ApiErrorLike, films = 0): string {
  if (error.code === "invalid_field" && /^(collectionId|mediaIds) /.test(error.message)) {
    return "The video was not started: your footage could not be used. It may have been removed, or a chosen video is not transcribed yet. Go back to Footage and choose it again.";
  }
  if (error.code === "invalid_field" && /^brandId /.test(error.message)) return "The video was not started: the brand could not be found. Choose another brand.";
  // The server's own bounds, in words: a page left open may not know them (#558).
  const lengths = error.code === "invalid_field" ? /^durationSeconds .* from (\d+) to (\d+) /.exec(error.message) : null;
  if (lengths) return `The video was not started: its length has to be ${rangeWords({ min: Number(lengths[1]), max: Number(lengths[2]) })}. Choose another length.`;
  if (error.code === "invalid_field" && /^duration(Seconds|Range) /.test(error.message)) return "The video was not started: the shortest and longest length could not be used. Change them under Length, or use the usual range.";
  if (error.code === "source_unavailable") return "The video was not started: your footage cannot be reached. Connect the drive it is on, then try again.";
  if (error.code === "source_too_large") {
    // One film over the limit cannot be helped by choosing fewer: it can be searched once it was watched (#537).
    return films === 1
      ? "The video was not started: this footage is longer than the research for one video can read before CreatorBrio has watched it. Choose a shorter one, or try again once Media Library shows it as watched."
      : `The video was not started: the ${films > 1 ? `${films} videos` : "videos"} you chose are more than the research for one video can read before any of them is watched. Go back to Footage and choose fewer videos.`;
  }
  return createErrorMessage(error);
}

/** Any other failure to read from the API (a list, a session check). */
export function readErrorMessage(error: ApiErrorLike, what: string): string {
  return error.code === "network_error" ? UNREACHABLE : `${what} could not be read: ${error.message}`;
}

/**
 * Why an edit, undo or redo was not applied, for the workspace banner. The
 * engine's own refusals keep its message (their issues are listed under it);
 * conflicts say what happened in the person's terms and what to do next.
 */
export function editRefusalMessage(error: Pick<ApiErrorLike, "code" | "message">): string {
  switch (error.code) {
    case "stale_revision":
    case "generation_mismatch":
      return "the production changed somewhere else while you were editing. Nothing was changed; the Studio now shows the latest version, so try again.";
    case "run_in_progress":
      return "an agent is editing this production right now. Try again when it has finished.";
    case "recovery_required":
      return "an agent's edit was interrupted and needs a decision before anyone can edit this production.";
    case "contended":
      return "other edits kept being saved first. Try again in a moment.";
    case "network_error":
      return UNREACHABLE;
    default:
      return error.message;
  }
}
