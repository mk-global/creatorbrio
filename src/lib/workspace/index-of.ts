/**
 * What can be found, by words (#630). Built in memory from the stores and
 * thrown away when they change, so there is nothing to keep in step. Each
 * kind is listed again only when its own files changed, and the search over
 * footage, which is most of it, is not rebuilt for a save.
 */
import type { ApiContext } from "@/lib/video/production/api/handlers";
import { MomentIndex } from "@/lib/video/library/understanding/moment-index";
import { FOOTAGE, WORKSPACE } from "./kinds";
import type { Item, Kind } from "./types";

export type Group = "own" | "library" | "footage";
/** What the person and Claude make here, apart from what is kept to learn from. */
const OWN: ReadonlySet<Kind> = new Set<Kind>(["document", "carousel", "picture", "graphic", "thumbnail", "video", "brand", "lesson"]);
const groupOf = (kind: Kind): Group => (FOOTAGE.has(kind) ? "footage" : OWN.has(kind) ? "own" : "library");

export interface Found {
  group: Group;
  items: Item[];
  /** How many there are in all. */
  of: number;
}

export class WorkspaceIndex {
  private readonly listed = new Map<Kind, { stamp: string; items: Item[] }>();
  private readonly unreadable = new Set<Kind>();
  private readonly searched = new Map<Group, { from: Item[][]; index: MomentIndex<Item> }>();

  /** The items of a kind, listed again when its store changed. One that cannot be read never hides the others. */
  private async itemsOf(ctx: ApiContext, kind: Kind): Promise<Item[]> {
    const has = this.listed.get(kind);
    try {
      const store = WORKSPACE.get(kind)!;
      // Before its items are read, so a change meanwhile is seen the next time.
      const stamp = await store.stamp(ctx);
      if (has?.stamp === stamp) {
        this.unreadable.delete(kind);
        return has.items;
      }
      const items = await store.items(ctx);
      this.unreadable.delete(kind);
      this.listed.set(kind, { stamp, items });
      return items;
    } catch (error) {
      this.unreadable.add(kind);
      console.error("[workspace] kind_unreadable", { kind, error: error instanceof Error ? error.name : "unknown" });
      return has?.items ?? [];
    }
  }

  private index(group: Group, lists: Item[][]): MomentIndex<Item> {
    const has = this.searched.get(group);
    if (has && has.from.length === lists.length && has.from.every((list, i) => list === lists[i])) return has.index;
    const index = new MomentIndex(lists.flat());
    this.searched.set(group, { from: lists, index });
    return index;
  }

  /** Of these kinds, or of all, the ones that could not be read when they were last asked for: not to be taken for empty. */
  unread(kinds: readonly Kind[]): Kind[] {
    return [...this.unreadable].filter((k) => kinds.length === 0 || kinds.includes(k));
  }

  /** The best of each group; without words, the newest. `typing`: the last word may be only its beginning. */
  async find(ctx: ApiContext, query: string, { kinds, brandId, limit, typing = false }: { kinds: readonly Kind[]; brandId: string | null; limit: number; typing?: boolean }): Promise<Found[]> {
    const wanted = (i: Item) => (kinds.length === 0 || kinds.includes(i.kind)) && (brandId === null || i.brandId === null || i.brandId === brandId);
    const names = [...WORKSPACE.keys()] as Kind[];
    const found: Found[] = [];
    for (const group of ["own", "library", "footage"] as const) {
      const its = names.filter((k) => groupOf(k) === group);
      if (kinds.length > 0 && !its.some((k) => kinds.includes(k))) continue;
      const lists = await Promise.all(its.map((k) => this.itemsOf(ctx, k)));
      const all = lists.flat();
      const hits = query.trim() === "" ? all.filter(wanted).filter((i) => kinds.length > 0 || i.at !== null).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")) : this.index(group, lists).search(query, all.length, typing).filter(wanted);
      found.push({ group, items: hits.slice(0, limit), of: hits.length });
    }
    return found;
  }

  /** How many there are of each kind. */
  async counts(ctx: ApiContext): Promise<Map<Kind, number>> {
    const names = [...WORKSPACE.keys()] as Kind[];
    return new Map(await Promise.all(names.map(async (k) => [k, (await this.itemsOf(ctx, k)).length] as const)));
  }

  /** Something by its id, as it is listed. */
  async item(ctx: ApiContext, id: string, kind: Kind): Promise<Item | null> {
    return (await this.itemsOf(ctx, kind)).find((i) => i.id === id) ?? null;
  }
}

/** One for the server: route modules can be loaded more than once. */
const held = globalThis as { __creatorbrioWorkspaceIndex?: WorkspaceIndex };
export const workspaceIndex = (): WorkspaceIndex => (held.__creatorbrioWorkspaceIndex ??= new WorkspaceIndex());
