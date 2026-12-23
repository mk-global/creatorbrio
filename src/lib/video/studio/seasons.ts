/**
 * A collection's videos in seasons (#507), read from the episode codes in
 * their file names: seasons in order, episodes in order inside each, then
 * what has no code. A collection without any episode code is one group with
 * no season. Pure, so the grouping is tested.
 */
import { mediaLabel } from "./media-labels";

export interface Season<T> {
  /** "1", "2", ... or "other" for videos without an episode code. */
  key: string;
  title: string;
  items: T[];
}

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export function bySeason<T>(items: readonly T[], nameOf: (item: T) => string): Season<T>[] {
  const groups = new Map<number | null, Array<{ item: T; name: string }>>();
  for (const item of items) {
    const name = nameOf(item);
    const { episode, title } = mediaLabel(name);
    const season = episode ? Number(episode.slice(1, episode.indexOf("E"))) : null;
    const group = groups.get(season) ?? [];
    group.push({ item, name: episode ?? title });
    groups.set(season, group);
  }
  // Season 0 is where series keep their specials; they follow the seasons.
  const rank = (s: number | null) => (s === null ? Infinity : s === 0 ? Number.MAX_SAFE_INTEGER : s);
  return [...groups.entries()]
    .sort(([a], [b]) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)))
    .map(([season, group]) => ({
      key: season === null ? "other" : String(season),
      title: season === null ? (groups.size === 1 ? "Videos" : "Other videos") : season === 0 ? "Specials" : `Season ${season}`,
      items: group.sort((a, b) => byName.compare(a.name, b.name)).map((g) => g.item),
    }));
}
