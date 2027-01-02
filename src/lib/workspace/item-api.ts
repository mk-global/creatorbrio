/**
 * One thing of the workspace for the person's page (#630), whatever kind it
 * is: what it is, how it looks, its versions, going back, writing in a
 * document, and deleting what has no other screen that does.
 * `/api/workspace/item` and below it, each with the thing's `?id=`.
 */
import { ToolRefusal } from "@/lib/claude-session/read";
import { authorize, run, type ApiContext } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { workspaceIndex } from "./index-of";
import { WORKSPACE } from "./kinds";
import { editorOf } from "./places";
import { history, named, remove, restore, save } from "./saving";
import { idOf, type Desk, type Kind, type KindOf } from "./types";

const answering = (request: Request, work: (desk: Desk, kind: KindOf, own: string) => Promise<Response>, allowed: { mediaRead?: true } = {}): Promise<Response> =>
  run(async () => {
    const { ctx } = await authorize(request, null, { human: true, ...allowed });
    const nothing = () => {
      throw new ToolRefusal("This is done by Claude.");
    };
    const desk: Desk = { ctx, by: "you", brandId: null, signal: request.signal, file: async () => nothing(), address: nothing };
    try {
      const { kind, own } = named(new URL(request.url).searchParams.get("id") ?? "", WORKSPACE);
      return await work(desk, kind, own);
    } catch (error) {
      if (error instanceof ToolRefusal) return errorResponse(409, { code: "refused", message: error.message });
      throw error;
    }
  });
const gone = () => new HttpFailure(errorResponse(404, { code: "not_found", message: "This is not there any more." }));

export const readItem = (request: Request): Promise<Response> =>
  answering(request, async (desk, kind, own) => {
    const id = idOf(kind.kind, own);
    const state = await kind.save?.state(desk, own);
    const listed = await workspaceIndex().item(desk.ctx, id, kind.kind);
    if (!state && !listed) throw gone();
    return okResponse({
      item: { id, kind: kind.kind, name: state?.name ?? listed!.name, note: listed?.note ?? "", version: state?.version ?? "1", brandId: state?.brandId ?? listed?.brandId ?? null, drawn: kind.look !== undefined, kept: kind.save !== undefined, deletable: kind.remove !== undefined, editor: editorOf(id) },
      // A document is read and written on the page itself; everything else has a drawing or an editor.
      ...(kind.kind === "document" && state ? { document: state.content } : {}),
    });
  });

/** Drawings by what they show; a version is drawn once while the server runs. */
const drawn: Map<string, Buffer> = ((globalThis as { __creatorbrioDrawings?: Map<string, Buffer> }).__creatorbrioDrawings ??= new Map());
const DRAWN = 120;

/** `?version=` only says when to draw anew; what is there now is what is drawn. */
export const pictureOfItem = (request: Request): Promise<Response> =>
  answering(request, async (desk, kind, own) => {
    const state = await kind.save?.state(desk, own);
    const key = `${kind.kind}:${own}@${state?.version ?? ""}`;
    let bytes = drawn.get(key);
    if (!bytes) {
      const block = (await kind.look?.(desk, own, { at: [] }))?.find((b) => b.type === "image");
      if (!block || block.type !== "image") throw gone();
      bytes = Buffer.from(block.source.data, "base64");
      drawn.set(key, bytes);
      if (drawn.size > DRAWN) drawn.delete(drawn.keys().next().value!);
    }
    return new Response(new Uint8Array(bytes), { headers: { "content-type": bytes[0] === 0x89 ? "image/png" : "image/jpeg", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" } });
  }, { mediaRead: true });

export const versionsOfItem = (request: Request): Promise<Response> =>
  answering(request, async (desk, kind, own) => {
    const { now, entries } = await history(desk, kind, own);
    return okResponse({ version: now.version, versions: [...entries].reverse() });
  });

/** `{ version }`. */
export const restoreItem = (request: Request): Promise<Response> =>
  answering(request, async (desk, kind, own) => {
    const { version } = selectFields(await readJsonObject(request), ["version"]);
    if (typeof version !== "string" || version.length > 80) throw new ToolRefusal("There is no such version.");
    return okResponse({ version: (await restore(desk, kind, own, version, "Back to an earlier version")).version });
  });

/** `{ base, name?, text? }` for a document. */
export const writeItem = (request: Request): Promise<Response> =>
  answering(request, async (desk, kind, own) => {
    if (kind.kind !== "document") throw new ToolRefusal("This is edited in its own editor.");
    const { base, ...content } = selectFields(await readJsonObject(request), ["base"], ["name", "text"]);
    if ((await kind.save!.state(desk, own))?.version !== base) return errorResponse(409, { code: "changed", message: "This was changed meanwhile. Your words are still here: copy what you need, then open it again." });
    const saved = await save(desk, kind, own, content, { base: String(base), reason: "Edited by hand", from: [], brandId: null });
    return okResponse({ version: saved.version });
  });

/** The person deletes it, with its versions. */
export const removeItem = (request: Request): Promise<Response> =>
  answering(request, async (desk, kind, own) => {
    await remove(desk, kind, own);
    return okResponse({ removed: true });
  });

const MOST_FOUND = 500;
/** `?q=`, and of `kinds=` only, at most `limit=`: what CreatorBrio keeps, the best first; without words, what was worked on last. */
export const findItems = (request: Request): Promise<Response> =>
  run(async () => {
    const { ctx }: { ctx: ApiContext } = await authorize(request, null, { human: true });
    const asked = new URL(request.url).searchParams;
    const kinds = (asked.get("kinds") ?? "").split(",").filter((k): k is Kind => WORKSPACE.has(k));
    const limit = Math.min(MOST_FOUND, Math.max(1, Math.round(Number(asked.get("limit"))) || 12));
    const found = await workspaceIndex().find(ctx, (asked.get("q") ?? "").slice(0, 200), { kinds, brandId: null, limit, typing: true });
    return okResponse({ items: found.flatMap(({ group, items }) => items.map(({ id, kind, name, note, brandId, at }) => ({ id, kind, name, note, brandId, at, group }))), of: found.reduce((n, { of }) => n + of, 0), unread: workspaceIndex().unread(kinds) });
  });
