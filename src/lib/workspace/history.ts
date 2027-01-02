/**
 * What became of each thing that was saved through the workspace: every state
 * it had, who made it, why and out of what. Under `data/workspace/history/`, a
 * folder for each thing with `log.json` and one file for each state's content,
 * so a state is written once and nothing of it is ever replaced.
 */
import { createHash } from "node:crypto";
import { listData, mutateData, readDataSafe, removeData } from "@/lib/data";
import { stampOf } from "./stamps";

export interface Entry {
  version: string;
  at: string;
  by: string;
  reason: string;
  /** The ids of what it was made from. */
  from: string[];
}

const folder = (id: string): string => `workspace/history/${id.replace(/[^A-Za-z0-9-]/g, "_").slice(0, 80)}-${createHash("sha256").update(id).digest("hex").slice(0, 12)}`;
const stateFile = (id: string, version: string): string => `${folder(id)}/state-${createHash("sha256").update(version).digest("hex").slice(0, 24)}.json`;

/** The version of something whose store has none: what is in it. */
export const versionOf = (content: unknown): string => createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 12);

export const entriesOf = async (id: string): Promise<Entry[]> => (await readDataSafe<{ entries: Entry[] }>(`${folder(id)}/log.json`, { entries: [] })).entries;

/** Notes a state and keeps its content; one that is the latest already is not noted again. */
export async function note(id: string, entry: Omit<Entry, "at"> & { at?: string }, content: unknown): Promise<void> {
  await mutateData<{ content?: unknown }, void>(stateFile(id, entry.version), () => ({}), (file) => void (file.content ??= content));
  await mutateData<{ id: string; entries: Entry[] }, void>(`${folder(id)}/log.json`, () => ({ id, entries: [] }), (log) => {
    if (log.entries.at(-1)?.version === entry.version) return;
    log.entries.push({ at: new Date().toISOString(), ...entry });
  });
}

/** A state's content, or null when it was not kept. */
export async function stateOf(id: string, version: string): Promise<unknown | null> {
  return (await readDataSafe<{ content?: unknown }>(stateFile(id, version), {})).content ?? null;
}

/** Removes every state of something the person deleted. */
export async function forget(id: string): Promise<void> {
  for (const file of await listData(folder(id))) await removeData(file);
}

/** The same, for a store whose own things were just deleted: they are gone either way, so a file that stays is only reported. */
export async function forgetAll(ids: readonly string[]): Promise<void> {
  for (const id of ids) await forget(id).catch((error: unknown) => console.error("[workspace] history_not_removed", { kind: id.split(":")[0], error: error instanceof Error ? error.name : "unknown" }));
}

/** Changes when something was noted about this thing. */
export const historyStamp = (id: string): Promise<string> => stampOf(`${folder(id)}/log.json`);
