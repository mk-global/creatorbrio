/** Every kind of thing the workspace has, by its name. */
import type { Kind, KindOf } from "../types";
import { brands, lessons } from "./brands";
import { carousels, slideTemplates, styles } from "./carousels";
import { documents } from "./documents";
import { films, moments, stories } from "./films";
import { graphics, studiedVideos, techniques } from "./motion";
import { pictures } from "./pictures";
import { thumbnailExamples, thumbnailLessons, thumbnailPatterns, thumbnails, thumbnailTemplates } from "./thumbnails";
import { videos } from "./videos";

const byName = new Map<string, KindOf>();
// A picture can come from any kind, so those two are given them all.
for (const kind of [documents, carousels, slideTemplates, styles, pictures(byName), graphics, techniques, studiedVideos, thumbnails(byName), thumbnailTemplates, thumbnailExamples, thumbnailPatterns, thumbnailLessons, brands, lessons, videos, films, moments, stories]) byName.set(kind.kind, kind);

export const WORKSPACE: ReadonlyMap<string, KindOf> = byName;
/** Footage is thousands of moments: it is searched, and its results are told, apart from everything else. */
export const FOOTAGE: ReadonlySet<Kind> = new Set<Kind>(["film", "moment", "story"]);
