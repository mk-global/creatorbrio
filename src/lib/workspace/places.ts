/** Where a person edits something in CreatorBrio, by its id; null where it has no screen of its own. */
import { partsOf } from "./types";

export function editorOf(id: string): string | null {
  const parts = partsOf(id);
  if (!parts) return null;
  const own = encodeURIComponent(parts.own);
  switch (parts.kind) {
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
