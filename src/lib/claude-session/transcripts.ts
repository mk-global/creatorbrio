/**
 * What Claude Code keeps of a conversation for itself, so that it can go on
 * with it: everything that was said and what its tools answered, in a folder
 * of its own, named after the folder it worked in. A conversation that is
 * deleted goes from there too. It is always in the person's own configuration:
 * a conversation is never told of another one (`subscriptionEnv`).
 */
import { readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** `id` stands in the name of the folder the conversation worked in, and in no other: it ends in a random UUID. */
export async function forgetTranscripts(id: string): Promise<void> {
  const root = path.join(/*turbopackIgnore: true*/ os.homedir(), ".claude", "projects");
  const names = (await readdir(root).catch(() => [])).filter((name) => name.includes(id));
  await Promise.all(names.map((name) => rm(path.join(/*turbopackIgnore: true*/ root, name), { recursive: true, force: true })));
}
