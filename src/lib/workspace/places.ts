/** Where a person finds something in CreatorBrio, and the address of its screen. */
import { partsOf, type Kind } from "./types";

/** The screen that keeps a kind Claude can save, as the person knows it. */
const WHERE: Partial<Record<Kind, string>> = {
  document: "Projects, Documents and pictures",
  picture: "Projects, Documents and pictures",
  carousel: "Projects",
  graphic: "Video Studio, Creative Library",
  technique: "Video Studio, Creative Library",
  thumbnail: "Video Studio, Thumbnails",
  lesson: "Brands, in its brand's Video Playbook",
};
export const whereIs = (kind: Kind): string => WHERE[kind] ?? "its own screen";

/** The address where it is edited, by its id; null where it has no screen of its own. */
export function editorOf(id: string): string | null {
  const parts = partsOf(id);
  if (!parts) return null;
  const own = encodeURIComponent(parts.own);
  switch (parts.kind) {
    case "document":
    case "picture":
      return `/projects/documents?item=${encodeURIComponent(id)}`;
    case "carousel":
      return `/carousel/${own}`;
    case "graphic":
      return `/studio?section=motion&graphic=${own}`;
    case "thumbnail":
      return `/studio?section=thumbnails&project=${encodeURIComponent(parts.own.split("/")[0])}`;
    case "video":
      return `/studio?production=${own}`;
    case "brand":
      return `/brands/${own}`;
    default:
      return null;
  }
}
