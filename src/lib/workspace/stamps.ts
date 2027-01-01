/** Whether files changed since they were last read: names, sizes and times of writing, never their content. */
import { readdir, stat } from "node:fs/promises";
import path from "node:path";

const dataDir = (): string => path.join(/*turbopackIgnore: true*/ process.cwd(), "data");

const of = async (file: string): Promise<string> =>
  stat(file).then(
    (s) => `${path.basename(file)} ${s.size} ${s.mtimeMs}`,
    () => `${path.basename(file)} -`
  );

/** Of files of `data/`, and of every file directly in its folders, which are named with a slash at their end. */
export async function stampOf(...names: string[]): Promise<string> {
  const parts = await Promise.all(
    names.map(async (name) => {
      const at = path.join(/*turbopackIgnore: true*/ dataDir(), name);
      if (!name.endsWith("/")) return of(at);
      const files = (await readdir(at).catch(() => [] as string[])).filter((n) => n.endsWith(".json")).sort();
      return (await Promise.all(files.map((n) => of(path.join(/*turbopackIgnore: true*/ at, n))))).join("\n");
    })
  );
  return parts.join("\n\n");
}
