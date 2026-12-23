/**
 * The New collection form (#507): what a person states about a collection,
 * what is still missing, and the request it becomes. The rights are the
 * person's decision and can never be changed afterwards, so nothing about
 * them is chosen for them. The server judges the request (`collections.ts`).
 */
import type { CollectionRightsBasis, CollectionUse } from "@/types/source-library";
import type { CollectionRequest } from "./types";

export interface CollectionForm {
  title: string;
  basis: CollectionRightsBasis | null;
  licence: string;
  /** One credit per line; blank means the collection's own title. */
  credits: string;
  use: CollectionUse | null;
  note: string;
}

export const EMPTY_COLLECTION: CollectionForm = { title: "", basis: null, licence: "", credits: "", use: null, note: "" };

/** The longest id the server takes, less room for a number that tells two alike apart. */
const ID_CHARS = 60;

/** An id read from the title, not one already taken; a title with no Latin letters or digits gets a plain one. */
export function collectionIdFor(title: string, taken: ReadonlySet<string>): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, ID_CHARS)
    .replace(/^-+|-+$/g, "");
  const base = slug || "collection";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** What the person still has to state, or null when the collection can be created. */
export function collectionProblem(form: CollectionForm, titles: readonly string[]): string | null {
  const title = form.title.trim();
  if (!title) return "Give the collection a name.";
  if (titles.some((t) => t.trim().toLowerCase() === title.toLowerCase())) return "You already have a collection with this name.";
  if (!form.basis) return "Say why you may use this footage.";
  if (form.basis === "open-licence" && !form.licence.trim()) return "Name the licence.";
  if (!form.use) return "Say whether videos made from it may be published.";
  return null;
}

/** The request for a form with no problem. */
export function collectionRequest(form: CollectionForm, taken: ReadonlySet<string>): CollectionRequest {
  const title = form.title.trim();
  const credits = form.credits.split("\n").map((line) => line.trim()).filter(Boolean);
  return {
    id: collectionIdFor(title, taken),
    title,
    rights: {
      basis: form.basis!,
      licence: form.basis === "open-licence" ? form.licence.trim() : null,
      credits: credits.length > 0 ? credits : [title],
      use: form.use!,
      note: form.note.trim() || null,
    },
  };
}
