/** What the motion graphics routes share: their refusals in HTTP form, and reading a person's words. */
import { ImportFailure } from "@/lib/video/media/registry";
import { run } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure } from "@/lib/video/production/api/http";
import { BeingSearched, NotStudied, TooManyJobs } from "./jobs";
import { WatchFailure } from "./gemini";
import { TooHeavy } from "./layout";
import { ReferenceFailure } from "./reference";
import { ReferenceConflict, ReferenceNotFound } from "./reference-store";
import { ResearchNotFound } from "./research-store";
import { TechniqueNotFound } from "./technique-store";
import { WebVideoFailure } from "./youtube";
import { GraphicConflict, GraphicNotFound, InvalidGraphic } from "./store";

/** Runs a handler with the library's own refusals as their stable HTTP form. */
export function answering(work: () => Promise<Response>): Promise<Response> {
  return run(async () => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof GraphicNotFound) return errorResponse(404, { code: "graphic_not_found", message: "This graphic is not in the library." });
      if (error instanceof GraphicConflict) return errorResponse(409, { code: "graphic_changed", message: "This graphic was changed in the meantime. Look at it again before saving.", revision: error.revision });
      if (error instanceof InvalidGraphic) return errorResponse(422, { code: "invalid_graphic", message: error.issues[0] ? `This cannot be drawn: ${error.issues[0].message}.` : "This cannot be drawn.", issues: error.issues.slice(0, 20) });
      if (error instanceof TooHeavy) return errorResponse(422, { code: "invalid_graphic", message: "This has more in it than can be drawn." });
      if (error instanceof TooManyJobs) return errorResponse(429, { code: "too_many_jobs", message: "Several graphics are already being made. Try again when one is done." });
      throw referenceFailure(error);
    }
  });
}

export const refuse = (message: string) => new HttpFailure(errorResponse(400, { code: "invalid_field", message }));

/** A line or a paragraph of a person's words: no control or invisible characters but, in a paragraph, line breaks. */
export function words(value: unknown, name: string, max: number, options: { empty?: boolean; lines?: boolean } = {}): string {
  if (typeof value !== "string") throw refuse(`${name} must be text`);
  const text = value.replace(/\r\n?/g, "\n").trim();
  if (text === "" && !options.empty) throw refuse(`${name} may not be empty`);
  if (Array.from(text).length > max) throw refuse(`${name} may be at most ${max} characters`);
  if (/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(options.lines ? text.replace(/[\n\t]/g, "") : text)) throw refuse(`${name} holds a character that cannot be shown`);
  return text;
}

const STATUS = { invalid_path: 400, not_found: 404, not_a_file: 400, inside_data_directory: 400, unsupported_media: 415, tool_missing: 503 } as const;
const SAID: Record<keyof typeof STATUS, string> = {
  invalid_path: "Choose a video on this computer.",
  not_found: "There is no file at that place any more. Choose the video again.",
  not_a_file: "Choose a video file, not a folder or a link.",
  inside_data_directory: "Files inside CreatorBrio's own data folder cannot be studied.",
  unsupported_media: "CreatorBrio cannot read this as a video. Try another file, for example an MP4 or MOV.",
  tool_missing: "FFmpeg is not installed, so videos cannot be read.",
};

/** A reference's own failures as answers (#529); anything else as it is. */
function referenceFailure(error: unknown): unknown {
  const answer = (status: number, code: string, message: string) => new HttpFailure(errorResponse(status, { code, message }));
  if (error instanceof TechniqueNotFound) return answer(404, "technique_not_found", "This technique is not in the library any more.");
  if (error instanceof ReferenceNotFound) return answer(404, "reference_not_found", "This video is not among the ones studied any more.");
  if (error instanceof ReferenceConflict) return answer(409, "description_changed", "This description was changed in the meantime. Look at it again.");
  if (error instanceof BeingSearched) return answer(409, "being_studied", "This video is being looked through already.");
  if (error instanceof NotStudied) return answer(409, "not_studied", "This animation has not been studied yet.");
  if (error instanceof ResearchNotFound) return answer(404, "research_not_found", "This research is not kept any more.");
  if (error instanceof WebVideoFailure) return answer(error.code === "youtube_unreachable" ? 503 : error.code === "not_an_address" ? 400 : 422, error.code, error.message);
  if (error instanceof WatchFailure) return answer(409, error.code, error.message);
  if (error instanceof ReferenceFailure) return answer(error.code === "reference_changed" ? 409 : error.code === "tool_missing" ? 503 : 422, error.code, error.message);
  if (error instanceof ImportFailure && error.code in STATUS) return answer(STATUS[error.code as keyof typeof STATUS], error.code, SAID[error.code as keyof typeof STATUS]);
  return error;
}
