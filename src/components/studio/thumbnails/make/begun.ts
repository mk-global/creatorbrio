/**
 * Beginning again after a try that failed (#614): what becomes of the project
 * that try had begun. An answer may have been lost on its way, so only the
 * project as it is now says what was done with it.
 */
import type { Project } from "@/lib/video/thumbnails/make/project";

/**
 * `go_on` with it, `open` it, `replace` it (it is removed), or begin `another`
 * and leave it where it is. `project` is the begun one as just read, null where
 * there is none or it could not be read. Of what the form asked for then,
 * `takenBack` says something is gone from it, and `added` that more is in it.
 */
export function nextTry(project: Pick<Project, "concepts" | "work" | "talk"> | null, { takenBack, added }: { takenBack: boolean; added: boolean }): "go_on" | "open" | "replace" | "another" {
  if (!project) return "another";
  // Work was begun in it, or there is something in it to miss: nothing is sent to it again, and it is not removed.
  if (project.concepts.length > 0 || project.work !== null || project.talk.length > 0) return takenBack || added ? "another" : "open";
  // What was sent is not taken back from a project: where it was taken from the form, this one goes.
  return takenBack ? "replace" : "go_on";
}
