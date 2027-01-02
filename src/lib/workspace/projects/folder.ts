/**
 * The project's own folder: what the person added and what Claude wrote
 * there. Claude's shell can put a link in it, so a file is only ever used when
 * its real place is inside, and nothing is written through a link.
 */
import { createWriteStream } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, rm, stat, type FileHandle } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";

import { ToolRefusal } from "@/lib/claude-session/read";
import type { ProjectFile } from "./types";

export const MAX_FILE_BYTES = 4 * 1024 ** 3;
const LISTED = 300;
/** More than this are not looked at, to find the newest. */
const LOOKED_AT = 20_000;
const DEEP = 4;

/** A name as it may stand in the folder: letters, digits and a few signs, never a path and never hidden. */
export function plainName(given: string): string {
  const name = given.normalize("NFC").split(/[\\/]/).pop()!.replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/\s+/g, " ").replace(/^[. ]+/, "").trim();
  const ending = path.extname(name).slice(0, 12);
  return `${(ending ? name.slice(0, -ending.length) : name).slice(0, 100).trim() || "file"}${ending}`;
}

const inside = (folder: string, file: string): boolean => {
  const rest = path.relative(folder, file);
  return rest !== "" && !rest.startsWith("..") && !path.isAbsolute(rest);
};

/** The real place of a file of the folder, or a refusal. */
export async function fileIn(folder: string, name: string): Promise<string> {
  const root = await realpath(folder).catch(() => null);
  const at = root && path.resolve(/*turbopackIgnore: true*/ root, name);
  const real = at && inside(root, at) ? await realpath(at).catch(() => null) : null;
  if (!root || !real || !inside(root, real) || !(await stat(real)).isFile()) throw new ToolRefusal(`There is no file "${name}" in this project's folder.`);
  return real;
}

/** A file of the folder opened for reading. What was checked is what is read: the last step follows no link. */
export async function openIn(folder: string, name: string): Promise<{ handle: FileHandle; bytes: number }> {
  const real = await fileIn(folder, name);
  const { O_RDONLY, O_NOFOLLOW } = (await import("node:fs")).constants;
  const handle = await open(real, O_RDONLY | O_NOFOLLOW);
  const info = await handle.stat();
  if (!info.isFile()) {
    await handle.close();
    throw new ToolRefusal(`There is no file "${name}" in this project's folder.`);
  }
  return { handle, bytes: info.size };
}

/** All of a file of the folder, when it is not larger than `most`. */
export async function bytesIn(folder: string, name: string, most: number): Promise<Buffer> {
  const { handle, bytes } = await openIn(folder, name);
  try {
    if (bytes > most) throw new ToolRefusal(`"${name}" is larger than ${Math.round(most / 1024 ** 2).toLocaleString("en-US")} MB, which is too large for this.`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** Keeps a file under its name, or the next free one; nothing there is ever replaced. */
export async function keepIn(folder: string, given: string, body: ReadableStream | Buffer, most = MAX_FILE_BYTES): Promise<ProjectFile> {
  await mkdir(folder, { recursive: true });
  const root = await realpath(folder);
  const name = plainName(given);
  const ending = path.extname(name);
  // Written beside the folder, where no shell of Claude's reaches, and put in its place whole.
  const tmp = path.join(/*turbopackIgnore: true*/ path.dirname(root), `.adding-${randomUUID()}`);
  let bytes = 0;
  const counted = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      done(bytes > most ? new ToolRefusal(`That file is larger than ${Math.round(most / 1024 ** 2).toLocaleString("en-US")} MB.`) : null, chunk);
    },
  });
  try {
    await pipeline(Buffer.isBuffer(body) ? Readable.from([body]) : Readable.fromWeb(body), counted, createWriteStream(tmp, { flags: "wx", mode: 0o600 }));
    for (let n = 1; n < 1_000; n++) {
      const free = n === 1 ? name : `${ending ? name.slice(0, -ending.length) : name} ${n}${ending}`;
      try {
        // A link is made only where nothing is, also not a link of somebody else's.
        await link(tmp, path.join(/*turbopackIgnore: true*/ root, free));
        return { name: free, bytes, at: new Date().toISOString() };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    throw new ToolRefusal(`There are too many files called "${name}".`);
  } finally {
    await rm(tmp, { force: true });
  }
}

/** The files of the folder, the newest first; links and hidden files are left out. */
export async function filesIn(folder: string): Promise<ProjectFile[]> {
  const files: ProjectFile[] = [];
  const walk = async (at: string, depth: number): Promise<void> => {
    for (const entry of await readdir(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ folder, at), { withFileTypes: true }).catch(() => [])) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "__pycache__") continue;
      const name = path.join(at, entry.name);
      if (entry.isDirectory() && depth < DEEP) await walk(name, depth + 1);
      else if (entry.isFile() && files.length < LOOKED_AT) {
        const info = await lstat(path.join(/*turbopackIgnore: true*/ folder, name)).catch(() => null);
        if (info?.isFile()) files.push({ name, bytes: info.size, at: info.mtime.toISOString() });
      }
    }
  };
  await walk("", 1);
  return files.sort((a, b) => b.at.localeCompare(a.at)).slice(0, LISTED);
}
