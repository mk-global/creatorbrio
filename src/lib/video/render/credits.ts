/**
 * Credits and internal use in the export package (#430, F2 on #398): which
 * source library collections a render's media belong to, and what the
 * package says about them.
 *
 * - A collection is credited when any media the plan reads belongs to it,
 *   in order of first use: the earliest frame at which one of its media is
 *   seen or heard, picture and sound alike, then by collection id. A media
 *   the plan reads without placing it is credited after every placed one.
 * - A render is internal-only when any collection it credits is: its terms
 *   forbid publishing what is made from it, such as a soundtrack under a
 *   no-derivatives licence. A render with no collection's media says nothing
 *   about being publishable.
 * - The rights basis and the licence stay apart. Under `open-licence` the
 *   licence is what the use relies on, and the credits name it. Under
 *   `third-party-exception` the exception is the basis, and a licence the
 *   person recorded is information only (#438): the manifest keeps it under
 *   its own name, and `credits.txt` names the exception and leaves it out,
 *   so no published line reads as if the licence granted the use.
 * - Titles, licences and credit lines are published exactly as the person
 *   stated them; the collection store has refused any character that would
 *   hide or reorder them, or end a line.
 * - A media whose record names a collection that cannot be read fails the
 *   render permanently, so a package is never published without the credits
 *   or the internal marking it owes.
 */
import type { CollectionRightsBasis, CollectionUse } from "@/types/source-library";
import type { StoredCollection } from "../media/collections";
import type { MediaRecord } from "../media/registry";
import { RenderFailure } from "./execute-types";
import type { RenderPlan } from "./plan";

/** A collection a render's media belong to, as the manifest records it. */
export interface CreditedCollection {
  id: string;
  title: string;
  basis: CollectionRightsBasis;
  /** The licence as the person recorded it; under `third-party-exception` information only, never the basis. */
  licence: string | null;
  use: CollectionUse;
  /** The collection's credit lines, in their order. */
  credits: string[];
}

export interface RenderCredits {
  /** In order of first use on the timeline. */
  collections: CreditedCollection[];
  /** Whether any credited collection is internal-only. */
  internalOnly: boolean;
}

export const NO_CREDITS: RenderCredits = { collections: [], internalOnly: false };

/** The first line of an internal-only render's `credits.txt`. */
export const INTERNAL_NOTICE = "INTERNAL USE ONLY: this video uses material whose terms do not allow publishing what is made from it. Do not publish it.";

/**
 * The collections the plan's media belong to, read with `read` (the
 * collection store's reader). Media in no collection are not credited.
 */
export async function creditsFor(
  plan: Pick<RenderPlan, "inputs" | "video" | "audio">,
  records: ReadonlyMap<string, MediaRecord>,
  read: (collectionId: string) => Promise<StoredCollection | null>
): Promise<RenderCredits> {
  const firstFrame = new Map<string, number>();
  for (const placed of [...plan.video, ...plan.audio]) {
    firstFrame.set(placed.mediaId, Math.min(firstFrame.get(placed.mediaId) ?? Infinity, placed.startFrame));
  }
  const firstUse = new Map<string, number>();
  for (const input of plan.inputs) {
    const collectionId = records.get(input.mediaId)?.collection?.id;
    if (!collectionId) continue;
    firstUse.set(collectionId, Math.min(firstUse.get(collectionId) ?? Infinity, firstFrame.get(input.mediaId) ?? Infinity));
  }
  const order = [...firstUse].sort(([a, x], [b, y]) => (x === y ? (a < b ? -1 : a > b ? 1 : 0) : x - y)).map(([id]) => id);
  const collections: CreditedCollection[] = [];
  for (const id of order) {
    const stored = await read(id);
    if (!stored) throw new RenderFailure("permanent", "collection_unreadable", "a source library collection this render's media belong to cannot be read, so its credits cannot be published");
    const { basis, licence, use, credits } = stored.rights;
    collections.push({ id, title: stored.title, basis, licence, use, credits: [...credits] });
  }
  return { collections, internalOnly: collections.some((c) => c.use === "internal-only") };
}

/** The line naming a collection's rights basis; a new basis fails to compile here until it is worded. */
function basisLine({ basis, licence }: Pick<CreditedCollection, "basis" | "licence">): string {
  switch (basis) {
    case "open-licence":
      return `Licence: ${licence}`;
    case "third-party-exception":
      return "Used under a copyright exception";
    default: {
      const unreachable: never = basis;
      throw new Error(`unknown collection rights basis: ${String(unreachable)}`);
    }
  }
}

/**
 * The text of `credits.txt`: the internal notice when it applies, then one
 * block per collection in order of first use, separated by a blank line.
 * Each block is the title, the basis (an open licence by its name, which the
 * collection store requires), an internal-only line when it applies, then the
 * credit lines. Lines end with `\n`.
 */
export function creditsText(credits: RenderCredits): string {
  const blocks = credits.collections.map((c) => [
    c.title,
    basisLine(c),
    ...(c.use === "internal-only" ? ["Internal use only"] : []),
    ...c.credits,
  ]);
  const head = credits.internalOnly ? [[INTERNAL_NOTICE]] : [];
  return [...head, ["Credits"], ...blocks].map((lines) => lines.join("\n") + "\n").join("\n");
}
