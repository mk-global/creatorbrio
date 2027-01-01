/** What CreatorBrio keeps, as the pages ask for it (#630). */
import { STUDIO_HEADER } from "@/lib/video/studio/api";
import type { Entry } from "./history";
import type { Kind } from "./types";

export class AskFailed extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

const OFFLINE = "CreatorBrio did not answer. Check that it is running, then try again.";

interface Asking {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
}

async function reach(path: string, { method = "GET", body, signal }: Asking): Promise<Response> {
  const file = body instanceof Blob;
  try {
    return await fetch(`/api/workspace/${path}`, {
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
}

type Failed = { error?: { code?: string; message?: string } } | null;
const failed = (answer: Failed) => new AskFailed(answer?.error?.code ?? "failed", answer?.error?.message ?? "That did not work. Try again.");

export async function ask<T>(path: string, asking: Asking = {}): Promise<T> {
  const res = await reach(path, asking);
  const answer = (await res.json().catch(() => null)) as (T & NonNullable<Failed>) | null;
  if (!res.ok || !answer) throw failed(answer);
  return answer;
}

/** A file, whole. A plain link cannot ask for one: it does not carry the header the routes require. */
export async function askFile(path: string): Promise<Blob> {
  const res = await reach(path, {});
  if (!res.ok) throw failed((await res.json().catch(() => null)) as Failed);
  return res.blob().catch(() => Promise.reject(new AskFailed("offline", OFFLINE)));
}

const item = (id: string, rest = "") => `item${rest}?id=${encodeURIComponent(id)}`;

/** Something CreatorBrio keeps, as it is listed. */
export interface FoundItem {
  id: string;
  kind: Kind;
  name: string;
  note: string;
  brandId: string | null;
  at: string | null;
}
export interface ItemView {
  item: { id: string; kind: Kind; name: string; note: string; version: string; brandId: string | null; drawn: boolean; kept: boolean; deletable: boolean; editor: string | null };
  document?: { name: string; type: string; text: string };
}

export const workspaceApi = {
  find: (words: string, { kinds = [], limit, signal }: { kinds?: readonly Kind[]; limit?: number; signal?: AbortSignal } = {}) =>
    ask<{ items: FoundItem[]; of: number; unread: Kind[] }>(`find?${new URLSearchParams({ q: words, ...(kinds.length > 0 ? { kinds: kinds.join(",") } : {}), ...(limit ? { limit: String(limit) } : {}) })}`, { signal }),
  item: (id: string, signal?: AbortSignal) => ask<ItemView>(item(id), { signal }),
  versions: (id: string, signal?: AbortSignal) => ask<{ version: string; versions: Entry[] }>(item(id, "/versions"), { signal }),
  restore: (id: string, version: string) => ask<{ version: string }>(item(id, "/restore"), { method: "POST", body: { version } }),
  write: (id: string, body: { base: string; name?: string; text?: string }) => ask<{ version: string }>(item(id), { method: "PUT", body }),
  remove: (id: string) => ask<{ removed: true }>(item(id), { method: "DELETE" }),
};

/** An item's drawing as it is now; the version only says when to ask for it anew. */
export const pictureUrl = (id: string, version: string): string => `/api/workspace/${item(id, "/picture")}&version=${encodeURIComponent(version)}`;
