/**
 * What this Mac sees in a picture by itself: faces, framed rectangles, and the
 * subject cut out of its background. Apple's Vision framework through a small
 * helper (`look.swift`) that is compiled the first time it is needed and kept
 * by its content, so nothing is installed and nothing leaves the computer.
 *
 * It is a help, never a need: on another system, or without Xcode's command
 * line tools, `visionReady()` is false and whoever asks does without.
 */
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crossSpawn from "cross-spawn";

import { withoutProviderSecrets } from "@/lib/provider-secrets";

/** A box in percent of the picture, from its upper left corner. */
export type Box = [x: number, y: number, w: number, h: number];
export interface Seen {
  faces: Box[];
  /** Four-sided shapes that stand out, such as a picture shown inside this one. */
  frames: Box[];
}
export interface CutOut {
  /** As large as the picture it was cut from, see-through where the background was. */
  png: Buffer;
  /** Where the subject stands in it. */
  box: Box;
  /** How much of the picture it fills, in percent. */
  share: number;
}

export class VisionFailure extends Error {
  constructor(readonly code: "unavailable" | "no_subject" | "unreadable" | "stopped", message: string) {
    super(message);
  }
}
const SAID = { unavailable: "Pictures cannot be cut out on this computer.", no_subject: "Nothing in this picture stands clearly in front of its background.", unreadable: "This picture could not be read.", stopped: "Stopped." } as const;
const failure = (code: keyof typeof SAID) => new VisionFailure(code, SAID[code]);

const SWIFTC = "/usr/bin/swiftc";
const COMPILE_MS = 120_000;
const RUN_MS = 60_000;

function run(command: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(failure("stopped"));
    const child = crossSpawn(command, args, { stdio: ["ignore", "pipe", "ignore"], env: withoutProviderSecrets(process.env) });
    let out = "";
    const stop = () => void child.kill("SIGKILL");
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    const over = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    };
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => void (out.length < 1_000_000 && (out += chunk)));
    child.on("error", () => (over(), reject(failure("unavailable"))));
    child.on("close", (code) => {
      over();
      if (signal?.aborted) reject(failure("stopped"));
      else if (code === 0) resolve(out);
      else reject(failure("unavailable"));
    });
  });
}

let helper: Promise<string> | null = null;
/** The compiled helper; made once for each version of its source. */
function compiled(): Promise<string> {
  helper ??= (async () => {
    if (process.platform !== "darwin") throw failure("unavailable");
    const source = path.join(/*turbopackIgnore: true*/ process.cwd(), "src", "lib", "vision", "look.swift");
    const text = await readFile(source);
    const folder = path.join(/*turbopackIgnore: true*/ process.cwd(), "data", ".tools");
    const file = path.join(/*turbopackIgnore: true*/ folder, `look-${createHash("sha256").update(text).digest("hex").slice(0, 16)}`);
    if (await access(file).then(() => true, () => false)) return file;
    await access(SWIFTC);
    await mkdir(folder, { recursive: true });
    const made = `${file}.${randomUUID()}`;
    await run(SWIFTC, ["-O", source, "-o", made], COMPILE_MS);
    await rename(made, file);
    return file;
  })();
  // Tried again the next time: the tools may have been installed since.
  helper.catch(() => (helper = null));
  return helper.catch((error: unknown) => Promise.reject(error instanceof VisionFailure ? error : failure("unavailable")));
}

/** Whether this computer can do it. */
export const visionReady = (): Promise<boolean> => compiled().then(() => true, () => false);

async function withFiles<T>(pictures: readonly Buffer[], work: (files: string[], dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "creatorbrio-vision-"));
  try {
    const files = await Promise.all(
      pictures.map(async (picture, i) => {
        const file = path.join(/*turbopackIgnore: true*/ dir, `${i}.img`);
        await writeFile(file, picture);
        return file;
      })
    );
    return await work(files, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const isBox = (v: unknown): v is Box => Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === "number" && Number.isFinite(n));
const boxes = (v: unknown): Box[] => (Array.isArray(v) ? v.filter(isBox) : []);

/** What stands in each picture; null for one that could not be read. */
export async function see(pictures: readonly Buffer[], signal?: AbortSignal): Promise<(Seen | null)[]> {
  if (pictures.length === 0) return [];
  const tool = await compiled();
  const out = await withFiles(pictures, (files) => run(tool, ["see", ...files], RUN_MS + pictures.length * 1_000, signal));
  const lines = out.trimEnd().split("\n");
  return pictures.map((_, i) => {
    const said = JSON.parse(lines[i] ?? "{}") as Record<string, unknown>;
    return said.faces ? { faces: boxes(said.faces), frames: boxes(said.frames) } : null;
  });
}

/** The subject without its background. */
export async function cutOut(picture: Buffer, signal?: AbortSignal): Promise<CutOut> {
  const tool = await compiled();
  return withFiles([picture], async ([file], dir) => {
    const out = path.join(/*turbopackIgnore: true*/ dir, "cut.png");
    const said = JSON.parse(await run(tool, ["cut", file, out], RUN_MS, signal)) as Record<string, unknown>;
    if (!isBox(said.box)) throw failure(said.error === "no_subject" || said.error === "unreadable" ? said.error : "unavailable");
    return { png: await readFile(out), box: said.box, share: Number(said.share) || 0 };
  });
}
