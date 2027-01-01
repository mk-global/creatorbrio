/** What a kind of thing is called on the page. */
import type { Kind } from "./types";

export const KIND_WORDS: Record<Kind, string> = {
  document: "Document", carousel: "Carousel", slide_template: "Slide template", style: "Style", picture: "Picture",
  graphic: "Motion graphic", technique: "Technique", studied_video: "Studied video",
  thumbnail: "Thumbnail", thumbnail_template: "Thumbnail layout", thumbnail_example: "Thumbnail example", thumbnail_pattern: "Thumbnail pattern", thumbnail_lesson: "Thumbnail lesson",
  brand: "Brand", lesson: "Lesson", video: "Video", film: "Footage", moment: "Moment of footage", story: "Story",
};

/** The same, from an id. */
export const kindWords = (id: string): string => KIND_WORDS[id.split(":")[0] as Kind] ?? "Item";

/** What a document is for, as the person reads it. */
export const DOCUMENT_WORDS: Record<string, string> = { document: "Document", script: "Script", research: "Research", knowledge: "Knowledge" };
