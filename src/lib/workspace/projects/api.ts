/**
 * Projects over HTTP (#634). A person's only; Claude's own way in is its
 * tools.
 *
 * | Operation                                  | Route under `/api/workspace/projects`   |
 * |--------------------------------------------|-----------------------------------------|
 * | every project; begin one                   | `GET`, `POST /`                         |
 * | the conversation as it stands; rename, choose the brand, leave something out; delete | `GET`, `PATCH`, `DELETE /[id]` |
 * | say something                              | `POST /[id]/say`                        |
 * | stop, or go on                             | `POST /[id]/work`                       |
 * | the work in it as it is now                | `GET /[id]/items`                       |
 * | its files; add one; one of them            | `GET`, `POST /[id]/files`, `GET /[id]/files/[...name]` |
 * | Claude's tools                             | `POST /mcp`                             |
 *
 * Logs hold ids, times and codes, never what was said or made.
 */
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";

import { getBrandById } from "@/lib/brand";
import { answerMcp } from "@/lib/claude-session/mcp";
import { ToolRefusal } from "@/lib/claude-session/read";
import { SessionRefused } from "@/lib/claude-session/sessions";
import { newSession, SESSION_LIMITS } from "@/lib/claude-session/types";
import { resolveAppOrigin } from "@/lib/request-origin";
import { authorize, run, type ApiContext } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { workspaceIndex } from "../index-of";
import { WORKSPACE } from "../kinds";
import { editorOf } from "../places";
import { partsOf } from "../types";
import { fileIn, filesIn, keepIn, MAX_FILE_BYTES, openIn } from "./folder";
import { folderOf, keepItem, projects, type Projects } from "./host";
import { PIECE_USD, PROJECT_LIMITS, type ProjectContext, type ProjectItem, type ProjectRecord, type ProjectSummary, type ProjectView, type ProjectWork } from "./types";

const STATUS = { not_found: 404, already_there: 409, elsewhere: 409, invalid: 400 } as const;
const invalid = (message: string) => new HttpFailure(errorResponse(400, { code: "invalid_field", message }));
const gone = () => new HttpFailure(errorResponse(404, { code: "not_found", message: "There is no such project." }));

const answering = (request: Request, work: (ctx: ApiContext, all: Projects) => Promise<Response>, allowed: { mediaRead?: true } = {}): Promise<Response> =>
  run(async () => {
    const { ctx } = await authorize(request, null, { human: true, ...allowed });
    try {
      return await work(ctx, projects(ctx).seenAt(resolveAppOrigin(request)));
    } catch (error) {
      if (error instanceof SessionRefused) return errorResponse(STATUS[error.code], { code: error.code, message: error.message });
      if (error instanceof ToolRefusal) return errorResponse(400, { code: "refused", message: error.message });
      throw error;
    }
  });

const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/;
function words(value: unknown, name: string, max: number): string {
  if (typeof value !== "string") throw invalid(`${name} must be text`);
  const text = value.replace(/\r\n?/g, "\n").replace(/\t/g, " ").trim();
  if (text === "") throw invalid(`${name} is empty`);
  if (text.length > max) throw invalid(`${name} can be at most ${max.toLocaleString("en-US")} characters`);
  if (CONTROL.test(text)) throw invalid(`${name} contains characters that cannot be stored`);
  return text;
}
const texts = (value: unknown, name: string, most: number): string[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > most || !value.every((v) => typeof v === "string" && v.length > 0 && v.length <= 400)) throw invalid(`${name} must be a list of at most ${most}`);
  return [...new Set(value as string[])];
};
async function brandOf(value: unknown): Promise<string | null> {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !(await getBrandById(value))) throw invalid("brandId must name a brand, or be null");
  return value;
}

/** Things the person chose, as they are called now. */
async function chosen(ctx: ApiContext, value: unknown): Promise<Array<{ id: string; name: string }>> {
  return Promise.all(
    texts(value, "items", PROJECT_LIMITS.itemsAtOnce).map(async (id) => {
      const parts = partsOf(id);
      const item = parts && (await workspaceIndex().item(ctx, id, parts.kind));
      if (!item) throw invalid("items must name things CreatorBrio has");
      return { id, name: item.name };
    })
  );
}

const read = async (all: Projects, id: string): Promise<ProjectRecord> => {
  const record = /^[A-Za-z0-9-]{1,64}$/.test(id) ? await all.store.read(id) : null;
  if (!record) throw gone();
  return record;
};

async function view(all: Projects, id: string): Promise<ProjectView> {
  const r = await read(all, id);
  const activity = await all.store.activity(id);
  // What it did since the first message that is shown.
  return { id, name: r.name, brandId: r.brandId, createdAt: r.createdAt, updatedAt: r.updatedAt, ...all.standing(r), messages: r.messages, earlier: r.earlier ?? 0, activity: activity.slice(-SESSION_LIMITS.activity), notes: r.notes, items: r.items, usedUsd: r.spent.usd };
}

/** Written words as one line, without the marks that only mean something where they are laid out. */
const plainLine = (text: string): string => text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/^\s*(?:[-*•]|#{1,4})\s+/gm, "").replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim();

const nameFrom = (text: string): string => {
  const line = text.split("\n")[0].trim();
  return line.length <= 60 ? line : `${line.slice(0, 60).replace(/\s+\S*$/, "")}…`;
};

/** `{ text?, name?, brandId?, items? }`: without words the project waits, for files to be added first. */
export const startProject = (request: Request): Promise<Response> =>
  answering(request, async (ctx, all) => {
    const fields = selectFields(await readJsonObject(request), [], ["text", "name", "brandId", "items"]);
    const text = fields.text === undefined ? null : words(fields.text, "text", SESSION_LIMITS.message);
    const name = fields.name === undefined ? null : words(fields.name, "name", PROJECT_LIMITS.name);
    const items = await chosen(ctx, fields.items);
    const at = ctx.now();
    const id = `project-${randomUUID()}`;
    const record: ProjectRecord = {
      ...newSession(id, randomUUID(), at, PIECE_USD),
      name: name ?? (text ? nameFrom(text) : items[0]?.name) ?? "New project",
      brandId: await brandOf(fields.brandId),
      items: items.map((i): ProjectItem => ({ ...i, how: "given", at })),
      seen: {},
      voice: randomBytes(6).toString("hex"),
    };
    if (name) record.named = true;
    await all.create(record);
    if (text) await all.say(id, text, { context: items.length > 0 ? ({ items } satisfies ProjectContext) : undefined, moreUsd: PIECE_USD });
    return okResponse({ project: await view(all, id) }, 201);
  });

export const listProjects = (request: Request): Promise<Response> =>
  answering(request, async (_ctx, all) => {
    const records = await Promise.all(
      (await all.store.list()).map((id) =>
        all.store.read(id).catch(() => {
          console.error("[project] record_unreadable", { id });
          return null;
        })
      )
    );
    const list = records.flatMap((r): ProjectSummary[] => {
      if (!r) return [];
      const { state, working } = all.standing(r);
      const last = plainLine(r.messages.at(-1)?.text ?? "");
      return [{ id: r.id, name: r.name, brandId: r.brandId, updatedAt: r.updatedAt, state, working, last: last.length > 200 ? `${last.slice(0, 199)}…` : last, items: r.items.slice(-12) }];
    });
    return okResponse({ projects: list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), unreadable: records.filter((r) => r === null).length });
  });

/** With `?earlier=1`, what was said before the messages it has: `{ messages }`. */
export const readProject = (request: Request, id: string): Promise<Response> =>
  answering(request, async (_ctx, all) => {
    if (new URL(request.url).searchParams.get("earlier") !== "1") return okResponse({ project: await view(all, id) });
    await read(all, id);
    return okResponse({ messages: await all.store.earlier(id) });
  });

/** `{ name?, brandId?, leaveOut? }`. */
export const changeProject = (request: Request, id: string): Promise<Response> =>
  answering(request, async (_ctx, all) => {
    await read(all, id);
    const fields = selectFields(await readJsonObject(request), [], ["name", "brandId", "leaveOut"]);
    const name = fields.name === undefined ? null : words(fields.name, "name", PROJECT_LIMITS.name);
    const brandId = fields.brandId === undefined ? undefined : await brandOf(fields.brandId);
    const leaveOut = fields.leaveOut === undefined ? null : words(fields.leaveOut, "leaveOut", 400);
    await all.change(id, (r) => {
      if (name !== null) Object.assign(r, { name, named: true });
      if (brandId !== undefined && brandId !== r.brandId) Object.assign(r, { brandId, rebranded: true });
      if (leaveOut !== null) r.items = r.items.filter((i) => i.id !== leaveOut);
    });
    return okResponse({ project: await view(all, id) });
  });

export const removeProject = (request: Request, id: string): Promise<Response> =>
  answering(request, async (_ctx, all) => {
    await read(all, id);
    await all.remove(id);
    return okResponse({ status: "removed" });
  });

/** `{ text, files?, items? }`. */
export const sayInProject = (request: Request, id: string): Promise<Response> =>
  answering(request, async (ctx, all) => {
    await read(all, id);
    const fields = selectFields(await readJsonObject(request), ["text"], ["files", "items"]);
    const text = words(fields.text, "text", SESSION_LIMITS.message);
    const files = texts(fields.files, "files", PROJECT_LIMITS.filesAtOnce);
    // Each by itself: a folder can hold more than is listed.
    for (const f of files) await fileIn(folderOf(all.store, id), f).catch(() => Promise.reject(invalid("files must name files of this project")));
    const items = await chosen(ctx, fields.items);
    await all.change(id, (r) => {
      // Begun without words, to add files first: these are its first.
      if (!r.named && r.messages.length === 0) r.name = nameFrom(text);
      for (const i of items) keepItem(r, { ...i, how: "given" }, ctx.now());
    });
    const context: ProjectContext = { ...(files.length > 0 ? { files } : {}), ...(items.length > 0 ? { items } : {}) };
    await all.say(id, text, { context: Object.keys(context).length > 0 ? context : undefined, moreUsd: PIECE_USD });
    return okResponse({ project: await view(all, id) });
  });

/** `{ action: "stop" | "continue" }`. */
export const workOnProject = (request: Request, id: string): Promise<Response> =>
  answering(request, async (_ctx, all) => {
    await read(all, id);
    const { action } = selectFields(await readJsonObject(request), ["action"]);
    if (action === "stop") await all.stop(id);
    else if (action === "continue") await all.goOn(id, { moreUsd: PIECE_USD });
    else throw invalid('action must be "stop" or "continue"');
    return okResponse({ project: await view(all, id) });
  });

/** The project's work as it is in its stores now, the newest first. */
export const projectItems = (request: Request, id: string): Promise<Response> =>
  answering(request, async (ctx, all) => {
    const { items } = await read(all, id);
    const work = await Promise.all(
      items.map(async (i): Promise<ProjectWork[]> => {
        const parts = partsOf(i.id);
        const kind = parts && WORKSPACE.get(parts.kind);
        if (!kind) return [];
        const listed = await workspaceIndex().item(ctx, i.id, kind.kind);
        const state = await kind.save?.state({ ctx, by: "you", brandId: null, signal: request.signal, file: async () => Buffer.alloc(0), address: () => undefined }, parts.own).catch(() => null);
        return [{ ...i, name: state?.name ?? listed?.name ?? i.name, kind: kind.kind, note: listed?.note ?? "", version: state?.version ?? (listed ? "1" : null), drawn: kind.look !== undefined, kept: kind.save !== undefined, editor: editorOf(i.id) }];
      })
    );
    return okResponse({ items: work.flat().sort((a, b) => b.at.localeCompare(a.at)) });
  });

export const projectFiles = (request: Request, id: string): Promise<Response> =>
  answering(request, async (_ctx, all) => {
    await read(all, id);
    return okResponse({ files: await filesIn(folderOf(all.store, id)) });
  });

/** The file itself as the body, and its name in `?name=`. */
export const addProjectFile = (request: Request, id: string): Promise<Response> =>
  answering(request, async (_ctx, all) => {
    await read(all, id);
    const name = new URL(request.url).searchParams.get("name") ?? "";
    if (name.trim() === "" || name.length > 400) throw invalid("name must be the file's name");
    if (!request.body) throw invalid("the file is missing");
    if (Number(request.headers.get("content-length") ?? 0) > MAX_FILE_BYTES) throw new HttpFailure(errorResponse(413, { code: "too_large", message: "A file can be at most 4 GB." }));
    return okResponse({ file: await keepIn(folderOf(all.store, id), name, request.body as Parameters<typeof keepIn>[2]) }, 201);
  });

/** What a browser shows by itself and cannot run anything; every other file is only downloaded. */
const SHOWN: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8" };

export const readProjectFile = (request: Request, id: string, name: string): Promise<Response> =>
  answering(request, async (_ctx, all) => {
    await read(all, id);
    const { handle, bytes } = await openIn(folderOf(all.store, id), name).catch((error: unknown) => {
      throw error instanceof ToolRefusal ? gone() : error;
    });
    const type = SHOWN[path.extname(name).toLowerCase()];
    const filename = encodeURIComponent(path.basename(name)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
    return new Response(Readable.toWeb(handle.createReadStream()) as ReadableStream<Uint8Array>, {
      headers: { "content-type": type ?? "application/octet-stream", "content-length": String(bytes), "content-disposition": `${type ? "inline" : "attachment"}; filename*=UTF-8''${filename}`, "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'", "cache-control": "no-store" },
    });
  }, { mediaRead: true });

/** Claude's tools, for the conversation whose token it is. */
export const projectTools = (request: Request): Promise<Response> => answerMcp(request, (token) => projects().servedTo(token));
