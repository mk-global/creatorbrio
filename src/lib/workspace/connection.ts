/**
 * The person's own Claude, connected to the workspace (#630): one key, made
 * when they ask for it and shown once. Only its hash is kept, so no file and
 * no backup holds it, and a new key ends the old one.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { ToolRefusal } from "@/lib/claude-session/read";
import { Toolbox } from "@/lib/claude-session/tool";
import type { Served } from "@/lib/claude-session/mcp";
import { mutateData, readDataSafe } from "@/lib/data";
import { apiContext } from "@/lib/video/production/api/handlers";
import { WORKSPACE_TOOLS } from "./tools";
import type { Desk } from "./types";

const FILE = "workspace/connection.json";
/** How exactly the last use is told; not every call writes a file. */
const USED_MS = 5 * 60_000;

interface Connection {
  /** SHA-256 of the key, in hex; null when there is none. */
  key: string | null;
  madeAt: string | null;
  usedAt: string | null;
  /** There was a connection before, so the person's Claude Code may still have its name. */
  before?: true;
}
const NONE: Connection = { key: null, madeAt: null, usedAt: null };
const hash = (key: string): string => createHash("sha256").update(key).digest("hex");

export interface ConnectionView {
  connected: boolean;
  madeAt: string | null;
  usedAt: string | null;
}
export async function connectionView(): Promise<ConnectionView> {
  const { key, madeAt, usedAt } = await readDataSafe<Connection>(FILE, NONE);
  return { connected: key !== null, madeAt, usedAt };
}

/** Makes a key in place of any there was, and answers it this one time, with whether there was one before. */
export async function connect(): Promise<{ key: string; again: boolean }> {
  const key = `cbws_${randomBytes(32).toString("hex")}`;
  const again = await mutateData<Connection, boolean>(FILE, () => ({ ...NONE }), (c) => {
    const had = c.before === true;
    Object.assign(c, { key: hash(key), madeAt: new Date().toISOString(), usedAt: null, before: true });
    return had;
  });
  return { key, again };
}

export const disconnect = (): Promise<void> => mutateData<Connection, void>(FILE, () => ({ ...NONE }), (c) => void Object.assign(c, NONE));

export const WORKSPACE_SERVER = "creatorbrio";

const INSTRUCTIONS = `CreatorBrio is where this person makes and keeps creative work: carousels, documents and scripts, thumbnails, motion graphics, videos, their brands, and footage that was watched and described. What you save here appears in the app, as a version that can be gone back to.
Find what is there before you make something; open it by its id; ask guide how a kind is written before you save one; look at what you made. Never make up an id. Name the brand when you save something new: find them with kinds ["brand"].
Knowledge documents hold what earlier conversations learned about this person and their work. Look for them when you begin, and keep what is worth knowing next time.
Nothing here publishes, buys or deletes anything.`;

/** A file the person's own Claude names: it reads this computer's files with the person's leave already, and only a picture is taken from here. */
async function anyFile(name: string, mostBytes: number): Promise<Buffer> {
  const file = name.startsWith("~/") ? path.join(os.homedir(), name.slice(2)) : name;
  if (!path.isAbsolute(file)) throw new ToolRefusal(`"${name}" is not a whole path; begin with / or ~/.`);
  const size = await stat(file).then((s) => (s.isFile() ? s.size : -1), () => -1);
  if (size < 0 || size > mostBytes) throw new ToolRefusal(size < 0 ? `There is no file "${name}".` : `"${name}" is larger than ${Math.round(mostBytes / 1024 ** 2)} MB, which is too large for this.`);
  return readFile(file);
}

/** The workspace for the key it is given, or null when it is not the one. */
export async function connected(key: string, signal: AbortSignal): Promise<Served | null> {
  const connection = await readDataSafe<Connection>(FILE, NONE);
  const given = Buffer.from(hash(key), "hex");
  if (!connection.key || !timingSafeEqual(Buffer.from(connection.key, "hex"), given)) return null;
  if (!connection.usedAt || Date.now() - Date.parse(connection.usedAt) > USED_MS) {
    await mutateData<Connection, void>(FILE, () => ({ ...NONE }), (c) => void (c.key === connection.key && (c.usedAt = new Date().toISOString()))).catch(() => undefined);
  }
  const desk: Desk = { ctx: apiContext(), by: "your own Claude", brandId: null, signal, file: anyFile, address: () => undefined };
  const toolbox = new Toolbox({ tools: WORKSPACE_TOOLS, desk, signal, log: "workspace" });
  return { name: WORKSPACE_SERVER, instructions: INSTRUCTIONS, tools: toolbox.tools, call: (name, args) => toolbox.call(name, args) };
}
