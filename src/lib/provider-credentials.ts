import { statSync, readFileSync } from "node:fs";
import path from "node:path";
import { PROVIDER_SECRET_ENV } from "./provider-secrets";

/**
 * Whether a provider credential is configured where the server can read it
 * (#347), so the legacy Design Agent, which runs an unscoped shell in the
 * checkout and so can read `.env.local`, is refused while one is
 * (docs/architecture/design-agent.md, Profiles).
 *
 * Server-only: it reads the application's environment files. A credential
 * counts as configured when a name on the provider secret list has a non-empty
 * value in the process environment or in any environment file Next.js loads
 * from the application's root for the running mode, in Next.js's own order:
 * `.env.<mode>.local`, `.env.local` (not for `test`), `.env.<mode>` and `.env`.
 * Every file counts whatever Next.js's precedence makes of it, because the
 * agent can read each one: a name left empty in `.env.local` still has a
 * value in `.env` that the shell can open.
 *
 * Nothing here holds, returns, logs or stores a value: a file is parsed only
 * to learn whether a listed name has a non-empty assignment, and the result
 * is names, the places they were found and the files that could not be
 * checked. A file that exists but cannot be read or understood fails closed:
 * it counts as configured, under its own reason, because a credential in it
 * could not be ruled out.
 *
 * Files are read when asked, never remembered from the server's start. A
 * `ProviderCredentialCache` lets a caller that asks every few seconds, the
 * watch of a running agent, stat each file and read it again only when it
 * changed, or after `MAX_CACHE_AGE_MS`.
 */

export type ProviderSecretName = (typeof PROVIDER_SECRET_ENV)[number];

/** The modes Next.js loads environment files for: `next dev`, `next start` and the test runner. */
export type EnvFileMode = "development" | "production" | "test";

/** The label of the process environment as a source, next to environment file names. */
export const ENVIRONMENT_SOURCE = "the server's environment";

/** An environment file larger than this is not parsed: it counts as unreadable, so a check never reads without bound. */
export const MAX_ENV_FILE_BYTES = 1024 * 1024;

/** The longest a cached reading of an unchanged file is trusted, for a file system with coarse timestamps. */
export const MAX_CACHE_AGE_MS = 30_000;

/** How often a running legacy agent is checked again. */
export const PROVIDER_CREDENTIAL_WATCH_INTERVAL_MS = 2_000;

export interface ProviderCredentialCheck {
  /** True when a name is set or a file could not be checked. */
  configured: boolean;
  /** The listed names with a non-empty value, in list order. Names only, never values. */
  names: ProviderSecretName[];
  /** Where those names were found: `ENVIRONMENT_SOURCE` and the environment files' names. */
  sources: string[];
  /** Environment files, by name, that exist but could not be read or parsed. */
  unreadable: string[];
}

/** The mode whose environment files this process loads, by Next.js's rule: `test`, else `development` for `next dev`, else `production`. */
export function environmentFileMode(env: Record<string, string | undefined> = process.env): EnvFileMode {
  if (env.NODE_ENV === "test") return "test";
  return env.NODE_ENV === "development" ? "development" : "production";
}

/** The environment files Next.js loads for a mode, in its order, as names. */
export function environmentFileNames(mode: EnvFileMode): string[] {
  return [`.env.${mode}.local`, ...(mode === "test" ? [] : [".env.local"]), `.env.${mode}`, ".env"];
}

/** The environment files Next.js loads from `root` for a mode, as absolute paths. */
export function environmentFilePaths(root: string, mode: EnvFileMode): string[] {
  return environmentFileNames(mode).map((name) => path.join(root, name));
}

/**
 * The assignment grammar Next.js's environment loader (dotenv 16) reads: an
 * optional `export`, a name, `=` or `:`, then a quoted or unquoted value and
 * an optional comment. Used only to learn which names have a non-empty value.
 */
const ASSIGNMENT =
  /^\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?$/gm;

/** Which of `names` the text assigns a non-empty value. Never returns a value. */
function namesAssigned(text: string, names: readonly ProviderSecretName[]): ProviderSecretName[] {
  const found = new Set<string>();
  for (const match of text.replace(/\r\n?/g, "\n").matchAll(ASSIGNMENT)) {
    const value = (match[2] ?? "").trim().replace(/^(['"`])([\s\S]*)\1$/, "$2");
    if (value.trim() !== "") found.add(match[1]);
  }
  return names.filter((name) => found.has(name));
}

type FileReading = { kind: "absent" } | { kind: "unreadable" } | { kind: "read"; names: ProviderSecretName[] };

/** What a cached reading was taken from: a file that changes in any of these is read again. */
interface CachedReading {
  signature: string;
  readAt: number;
  reading: FileReading;
}

/** A caller's memory of the files it has read, so a frequent check stats them and reads only what changed. */
export type ProviderCredentialCache = Map<string, CachedReading>;

function readEnvironmentFile(file: string, names: readonly ProviderSecretName[], cache: ProviderCredentialCache | undefined, now: number): FileReading {
  let stat;
  try {
    stat = statSync(file, { throwIfNoEntry: false });
  } catch (error) {
    // A missing folder in the path means no file; any other fault (permission, a link loop) leaves the file unknown.
    return (error as NodeJS.ErrnoException)?.code === "ENOTDIR" ? { kind: "absent" } : { kind: "unreadable" };
  }
  if (!stat) return { kind: "absent" };
  // Next.js skips anything that is neither a file nor a named pipe. A pipe cannot be examined without consuming it.
  if (stat.isFIFO()) return { kind: "unreadable" };
  if (!stat.isFile()) return { kind: "absent" };
  if (stat.size > MAX_ENV_FILE_BYTES) return { kind: "unreadable" };

  const signature = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
  const cached = cache?.get(file);
  if (cached && cached.signature === signature && now - cached.readAt < MAX_CACHE_AGE_MS) return cached.reading;

  let reading: FileReading;
  try {
    const bytes = readFileSync(file);
    // A text file never holds a NUL byte, and one that does cannot be told apart from a binary file the loader would misread.
    reading = bytes.length > MAX_ENV_FILE_BYTES || bytes.includes(0) ? { kind: "unreadable" } : { kind: "read", names: namesAssigned(bytes.toString("utf8"), names) };
  } catch {
    reading = { kind: "unreadable" };
  }
  cache?.set(file, { signature, readAt: now, reading });
  return reading;
}

/**
 * Which provider credentials are configured for the application at `root`:
 * `env` (the process environment) and the environment files for `env`'s
 * mode. Read fresh on every call unless a `cache` is given.
 */
export function providerCredentialsConfigured(
  root: string = process.cwd(),
  env: Record<string, string | undefined> = process.env,
  cache?: ProviderCredentialCache
): ProviderCredentialCheck {
  const found = new Map<ProviderSecretName, string[]>();
  const note = (name: ProviderSecretName, source: string) => found.set(name, [...(found.get(name) ?? []), source]);
  for (const name of PROVIDER_SECRET_ENV) {
    if ((env[name] ?? "").trim() !== "") note(name, ENVIRONMENT_SOURCE);
  }
  const unreadable: string[] = [];
  const now = Date.now();
  for (const fileName of environmentFileNames(environmentFileMode(env))) {
    const reading = readEnvironmentFile(path.join(root, fileName), PROVIDER_SECRET_ENV, cache, now);
    if (reading.kind === "unreadable") unreadable.push(fileName);
    else if (reading.kind === "read") for (const name of reading.names) note(name, fileName);
  }
  const names = PROVIDER_SECRET_ENV.filter((name) => found.has(name));
  const sources = [...new Set(names.flatMap((name) => found.get(name) ?? []))];
  return { configured: names.length > 0 || unreadable.length > 0, names, sources, unreadable };
}

export interface ProviderCredentialWatch {
  stop(): void;
}

/**
 * Checks `providerCredentialsConfigured` every `intervalMs` until stopped and
 * calls `onConfigured` once, with what it found, the first time a credential
 * is configured. The timer never keeps the process alive, and a check that
 * throws is treated as a credential that could not be ruled out.
 */
export function watchProviderCredentials(options: {
  onConfigured: (found: ProviderCredentialCheck) => void;
  intervalMs?: number;
  root?: string;
  env?: Record<string, string | undefined>;
}): ProviderCredentialWatch {
  const cache: ProviderCredentialCache = new Map();
  let timer: ReturnType<typeof setInterval> | null = setInterval(() => {
    let found: ProviderCredentialCheck;
    try {
      found = providerCredentialsConfigured(options.root ?? process.cwd(), options.env ?? process.env, cache);
    } catch {
      found = { configured: true, names: [], sources: [], unreadable: ["its environment files"] };
    }
    if (!found.configured) return;
    stop();
    options.onConfigured(found);
  }, options.intervalMs ?? PROVIDER_CREDENTIAL_WATCH_INTERVAL_MS);
  timer.unref?.();
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }
  return { stop };
}
