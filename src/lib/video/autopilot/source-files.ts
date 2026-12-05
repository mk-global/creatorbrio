/**
 * The text of a production's research sources (#343, under #274), kept as
 * side files beside its journal:
 *
 *   data/video/<productionId>/sources/<sha256>.txt
 *
 * A source's `blob` is the SHA-256 of exactly the text the researcher read
 * and the quote check searched, so verification later reads what research
 * saw, and a file that no longer matches its name is never read as evidence.
 * Files are written once, atomically, and never changed; the production
 * store's collection does not touch this folder. Only the production-service
 * writes them; nothing here is served over HTTP.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { ID_PATTERN } from "@/lib/video/production/primitives";

const BLOB = /^[0-9a-f]{64}$/;

function fileFor(storeRoot: string, productionId: string, blob: string): string {
  if (!ID_PATTERN.test(productionId)) throw new Error("not a production id");
  if (!BLOB.test(blob)) throw new Error("not a source text hash");
  return path.join(/*turbopackIgnore: true*/ storeRoot, productionId, "sources", `${blob}.txt`);
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Stores a source's text under its hash and returns the hash; storing the same text again changes nothing. */
export async function writeSourceText(storeRoot: string, productionId: string, text: string): Promise<string> {
  const blob = sha256(text);
  const file = fileFor(storeRoot, productionId, blob);
  if ((await readSourceText(storeRoot, productionId, blob)) !== null) return blob;
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, text, { encoding: "utf8", mode: 0o600 });
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
  return blob;
}

/** A source's text, or null when there is no file for it or the file no longer holds the text its name promises. */
export async function readSourceText(storeRoot: string, productionId: string, blob: string): Promise<string | null> {
  let text: string;
  try {
    text = await readFile(fileFor(storeRoot, productionId, blob), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return sha256(text) === blob ? text : null;
}
