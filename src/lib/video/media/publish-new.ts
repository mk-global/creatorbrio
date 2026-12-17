/**
 * Creates a file that must not exist yet, whole or not at all.
 *
 * The content is written to a file of its own beside the target and linked
 * onto the target's name. A hard link fails with `EEXIST` when the name is
 * taken, so exactly one of any number of callers, in any number of
 * processes, creates it; the others learn that, and a reader never sees the
 * file half written. Nothing is ever deleted to make room, so a claim cannot
 * be taken twice the way a lock that is removed and created again can.
 */
import { randomUUID } from "node:crypto";
import { link, rm, writeFile } from "node:fs/promises";

/** True when this call created the file; false when it already existed, which is left as it was. */
export async function publishNew(file: string, content: string): Promise<boolean> {
  const draft = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(draft, content, { mode: 0o644 });
    await link(draft, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await rm(draft, { force: true });
  }
}
