/** The conversations with Claude as the pages ask for them (#634). */
import { ask, AskFailed, askFile } from "../client";
import type { ProjectFile, ProjectSummary, ProjectView, ProjectWork } from "./types";

const one = (id: string, rest = "") => `projects/${encodeURIComponent(id)}${rest}`;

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
  file: (id: string, name: string): Promise<Blob> => askFile(fileAt(id, name)),
  earlier: async (id: string, signal?: AbortSignal) => (await ask<{ messages: ProjectView["messages"] }>(one(id, "?earlier=1"), { signal })).messages,
  addFile: async (id: string, file: File) => (await ask<{ file: ProjectFile }>(one(id, `/files?name=${encodeURIComponent(file.name || "pasted.png")}`), { method: "POST", body: file })).file,
};

const fileAt = (projectId: string, name: string): string => `${one(projectId, "/files/")}${name.split("/").map(encodeURIComponent).join("/")}`;
/** For a picture shown in a page; a download asks with `claudeApi.file`. */
export const fileUrl = (projectId: string, name: string): string => `/api/workspace/${fileAt(projectId, name)}`;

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
