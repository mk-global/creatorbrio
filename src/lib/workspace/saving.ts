/**
 * Saving, going back and looking back, the same for everything Claude can
 * save. What was there before is kept first, so nothing a person made can be
 * lost to a save, and a save over something that changed since it was opened is
 * refused with what it is now.
 */
import { Mutex } from "async-mutex";
import { ToolRefusal, type Fields } from "@/lib/claude-session/read";
import { entriesOf, forget, forgetAll, note, stateOf, type Entry } from "./history";
import { idOf, partsOf, Stale, type Desk, type KindOf, type Savable, type State } from "./types";

/** What a stale save shows of the present content at most. */
const SHOWN = 20_000;

export interface Saved {
  id: string;
  version: string;
  state: State<unknown>;
  /** It is exactly as it was. */
  same: boolean;
}

const saving = new Map<string, Mutex>();
const oneAtATime = <R>(id: string, work: () => Promise<R>): Promise<R> => {
  const lock = saving.get(id) ?? new Mutex();
  saving.set(id, lock);
  return lock.runExclusive(work).finally(() => void (lock.isLocked() || saving.delete(id)));
};

/** A change, after which nothing is left of a thing the person deleted meanwhile. */
const changing = (desk: Desk, kind: KindOf, own: string, work: () => Promise<Saved>): Promise<Saved> =>
  oneAtATime(idOf(kind.kind, own), () =>
    work().catch(async (error: unknown) => {
      if (!(await savable(kind).state(desk, own).catch(() => true))) await forgetAll([idOf(kind.kind, own)]);
      throw error;
    })
  );

function savable(kind: KindOf): Savable {
  if (!kind.save) throw new ToolRefusal(`A ${kind.kind} cannot be saved from here; it can only be read.`);
  return kind.save;
}

const stale = (id: string, now: State<unknown>, base: string | null): ToolRefusal =>
  new ToolRefusal(
    `Nothing was saved. ${base === null ? `"${now.name}" is there already; name the version you opened as base` : `"${now.name}" was changed since you opened it`}. It is now at version ${now.version}:\n${JSON.stringify(now.content).slice(0, SHOWN)}\nTake in what changed, then save with base "${now.version}".`
  );

/** The state of something, or a refusal. */
export async function present(desk: Desk, kind: KindOf, own: string): Promise<State<unknown>> {
  const state = await savable(kind).state(desk, own);
  if (!state) throw new ToolRefusal(`There is no ${idOf(kind.kind, own)} any more.`);
  return state;
}

export async function save(desk: Desk, kind: KindOf, own: string | null, given: Fields, how: { base: string | null; reason: string; from: string[]; brandId: string | null }): Promise<Saved> {
  const store = savable(kind);
  if (own === null) {
    const content = await store.complete(desk, given, null, null);
    const made = await store.write(desk, null, content, { expected: null, brandId: how.brandId, reason: how.reason });
    return noted(desk, kind, made, how, false);
  }
  const id = idOf(kind.kind, own);
  return changing(desk, kind, own, async () => {
    const now = await present(desk, kind, own);
    if (how.base !== now.version) throw stale(id, now, how.base);
    const content = await store.complete(desk, given, now, own);
    return replace(desk, kind, own, now, content, how);
  });
}

/** Puts a content in place of the present one, which is kept first. */
async function replace(desk: Desk, kind: KindOf, own: string, now: State<unknown>, content: unknown, how: { reason: string; from: string[] }): Promise<Saved> {
  const id = idOf(kind.kind, own);
  const known = (await entriesOf(id)).at(-1);
  if (known?.version !== now.version) await note(id, { version: now.version, by: known ? "changed in the app" : "as it was", reason: "", from: [] }, now.content);
  try {
    await savable(kind).write(desk, own, content, { expected: now.version, brandId: now.brandId, reason: how.reason });
  } catch (error) {
    if (!(error instanceof Stale)) throw error;
    throw stale(id, await present(desk, kind, own), now.version);
  }
  return noted(desk, kind, own, how, now);
}

async function noted(desk: Desk, kind: KindOf, own: string, how: { reason: string; from: string[] }, before: State<unknown> | false): Promise<Saved> {
  const state = await present(desk, kind, own);
  const id = idOf(kind.kind, own);
  await note(id, { version: state.version, by: desk.by, reason: how.reason, from: how.from }, state.content);
  return { id, version: state.version, state, same: before !== false && before.version === state.version };
}

/** Every state that is known, the oldest first. */
export async function history(desk: Desk, kind: KindOf, own: string): Promise<{ now: State<unknown>; entries: Entry[] }> {
  const now = await present(desk, kind, own);
  const id = idOf(kind.kind, own);
  const entries = await entriesOf(id);
  // A version of its store is the beginning of the version it has here: "ver-…" of "ver-…-4f2a", "3" of "3.1-9c0e".
  const known = (version: string) => entries.some((e) => e.version === version || e.version.startsWith(`${version}-`) || e.version.startsWith(`${version}.`));
  const earlier = ((await savable(kind).earlier?.(desk, own)) ?? []).filter((e) => !known(e.version)).map(({ version, at, by, reason }): Entry => ({ version, at, by, reason, from: [] }));
  const all = [...earlier, ...entries].sort((a, b) => a.at.localeCompare(b.at));
  if (all.at(-1)?.version !== now.version) all.push({ version: now.version, at: "", by: entries.length > 0 ? "changed in the app" : "", reason: "", from: [] });
  return { now, entries: all };
}

/** Makes an earlier state the present one, as a new version: the one it replaces stays. */
export async function restore(desk: Desk, kind: KindOf, own: string, version: string, reason: string): Promise<Saved> {
  const id = idOf(kind.kind, own);
  return changing(desk, kind, own, async () => {
    const now = await present(desk, kind, own);
    const content = (await stateOf(id, version)) ?? (await savable(kind).earlier?.(desk, own))?.find((e) => e.version === version)?.content ?? null;
    if (content === null) throw new ToolRefusal(`There is no version "${version}" of ${id}. Ask for its history.`);
    return replace(desk, kind, own, now, content, { reason: reason || `Back to version ${version}`, from: [] });
  });
}

/** The person deletes something the workspace itself keeps, with every version of it. Claude has no tool for this. */
export async function remove(desk: Desk, kind: KindOf, own: string): Promise<void> {
  const id = idOf(kind.kind, own);
  await oneAtATime(id, async () => {
    if (!kind.remove) throw new ToolRefusal(`A ${kind.kind} is not deleted from here.`);
    if (!(await kind.remove(own))) throw new ToolRefusal("This is not there any more.");
    await forget(id);
  });
}

/** The kind and own id a tool was given, or a refusal that says how ids look. */
export function named(id: string, kinds: ReadonlyMap<string, KindOf>): { kind: KindOf; own: string } {
  const parts = partsOf(id);
  const kind = parts && kinds.get(parts.kind);
  if (!parts || !kind) throw new ToolRefusal(`"${id.slice(0, 80)}" is not an id. Ids are given by find, such as "carousel:…".`);
  return { kind, own: parts.own };
}
