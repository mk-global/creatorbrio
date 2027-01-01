/** The conversations with Claude as the pages ask for them (#634). */
import { STUDIO_HEADER } from "@/lib/video/studio/api";
import type { Entry } from "../history";
import type { Kind } from "../types";
import type { ProjectFile, ProjectSummary, ProjectView, ProjectWork } from "./types";

export class AskFailed extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

const OFFLINE = "CreatorBrio did not answer. Check that it is running, then try again.";

async function ask<T>(path: string, { method = "GET", body, signal }: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const file = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(`/api/workspace/${path}`, {
      method,
      headers: { [STUDIO_HEADER.name]: STUDIO_HEADER.value, ...(body === undefined ? {} : { "content-type": file ? body.type || "application/octet-stream" : "application/json" }) },
      credentials: "same-origin",
      cache: "no-store",
      signal,
      ...(body === undefined ? {} : { body: file ? body : JSON.stringify(body) }),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new AskFailed("offline", OFFLINE);
  }
  const answer = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
  if (!res.ok || !answer) throw new AskFailed(answer?.error?.code ?? "failed", answer?.error?.message ?? "That did not work. Try again.");
  return answer;
}

const one = (id: string, rest = "") => `projects/${encodeURIComponent(id)}${rest}`;
const item = (id: string, rest = "") => `item${rest}?id=${encodeURIComponent(id)}`;

/** Something of CreatorBrio's to bring into a conversation. */
export interface FoundItem {
  id: string;
  kind: Kind;
  name: string;
  note: string;
}
export interface ItemView {
  item: { id: string; kind: Kind; name: string; note: string; version: string; brandId: string | null; drawn: boolean; kept: boolean; editor: string | null };
  document?: { name: string; type: string; text: string };
}

export const claudeApi = {
  list: (signal?: AbortSignal) => ask<{ projects: ProjectSummary[]; unreadable: number }>("projects", { signal }),
  start: async (body: { text?: string; name?: string; brandId?: string | null; items?: string[] }) => (await ask<{ project: ProjectView }>("projects", { method: "POST", body })).project,
  read: async (id: string, signal?: AbortSignal) => (await ask<{ project: ProjectView }>(one(id), { signal })).project,
  change: async (id: string, body: { name?: string; brandId?: string | null; leaveOut?: string }) => (await ask<{ project: ProjectView }>(one(id), { method: "PATCH", body })).project,
  remove: (id: string) => ask(one(id), { method: "DELETE" }),
  say: async (id: string, body: { text: string; files?: string[]; items?: string[] }) => (await ask<{ project: ProjectView }>(one(id, "/say"), { method: "POST", body })).project,
  work: async (id: string, action: "stop" | "continue") => (await ask<{ project: ProjectView }>(one(id, "/work"), { method: "POST", body: { action } })).project,
  items: async (id: string, signal?: AbortSignal) => (await ask<{ items: ProjectWork[] }>(one(id, "/items"), { signal })).items,
  files: async (id: string, signal?: AbortSignal) => (await ask<{ files: ProjectFile[] }>(one(id, "/files"), { signal })).files,
  addFile: async (id: string, file: File) => (await ask<{ file: ProjectFile }>(one(id, `/files?name=${encodeURIComponent(file.name || "pasted.png")}`), { method: "POST", body: file })).file,
  find: async (words: string, signal?: AbortSignal) => (await ask<{ items: FoundItem[] }>(`find?q=${encodeURIComponent(words)}`, { signal })).items,
  item: (id: string, signal?: AbortSignal) => ask<ItemView>(item(id), { signal }),
  versions: (id: string, signal?: AbortSignal) => ask<{ version: string; versions: Entry[] }>(item(id, "/versions"), { signal }),
  restore: (id: string, version: string) => ask<{ version: string }>(item(id, "/restore"), { method: "POST", body: { version } }),
  write: (id: string, body: { base: string; name?: string; text?: string }) => ask<{ version: string }>(item(id), { method: "PUT", body }),
};

/** An item's drawing as it is now; the version only says when to ask for it anew. */
export const pictureUrl = (id: string, version: string): string => `/api/workspace/${item(id, "/picture")}&version=${encodeURIComponent(version)}`;
export const fileUrl = (projectId: string, name: string): string => `/api/workspace/${one(projectId, "/files/")}${name.split("/").map(encodeURIComponent).join("/")}`;

/** Sends what the person wrote with what goes along, into a conversation that is there or a new one; answers its id. */
export async function send(id: string | null, { text, files, items, brandId }: { text: string; files: readonly File[]; items: readonly string[]; brandId?: string | null }): Promise<string> {
  const itsId = id ?? (await claudeApi.start({ brandId, ...(files.length === 0 ? { text } : {}), items: [...items] })).id;
  if (id === null && files.length === 0) return itsId;
  try {
    const names: string[] = [];
    for (const file of files) names.push((await claudeApi.addFile(itsId, file)).name);
    await claudeApi.say(itsId, { text, ...(names.length > 0 ? { files: names } : {}), ...(items.length > 0 ? { items: [...items] } : {}) });
  } catch (error) {
    // One that was begun only for this is not left behind empty. When nothing answered, it may have been heard all the same.
    if (id === null && !(error instanceof AskFailed && error.code === "offline")) await claudeApi.remove(itsId).catch(() => undefined);
    throw error;
  }
  return itsId;
}
