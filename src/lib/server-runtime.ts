import { statSync } from "node:fs";

/**
 * Whether this server must be restarted because the Node.js binary it runs
 * from is gone (#309).
 *
 * The development server builds each route the first time it is requested,
 * in helper processes started from the exact binary the server was launched
 * with. A package-manager upgrade that removes that binary (Homebrew deletes
 * the previous versioned folder) leaves a server whose built routes still
 * answer while every route it has not built yet waits forever. Nothing about
 * the process itself changes, so the only reliable sign is that the binary's
 * path no longer exists.
 *
 * Only a server that builds routes on demand is affected. A production server
 * (`next start`) builds nothing at runtime and was seen answering every route,
 * including ones never requested before, after its binary was removed, so it
 * is never told to restart and never refuses a design.
 *
 * The check fails open: if it cannot tell, it says no restart is needed and
 * logs once that it could not check, so a fault in the check never blocks
 * designs. Keeping the server working across upgrades is #308.
 */
export interface ServerRuntimeProbe {
  /** Whether this server builds routes on first request: the development server. */
  buildsOnDemand: boolean;
  /** The path of the Node.js binary this process runs from. */
  execPath: string;
  /** False when the path does not exist; throws when that cannot be told. */
  exists: (path: string) => boolean;
}

/** False when the path does not exist; any other error (an unreadable folder, for example) throws, so the check fails open. */
export function runtimeExists(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false }) !== undefined;
}

const LIVE_PROBE: ServerRuntimeProbe = {
  buildsOnDemand: process.env.NODE_ENV === "development",
  execPath: process.execPath,
  exists: runtimeExists,
};

// One event per server lifetime for each outcome: status is read by every page.
let reportedReplaced = false;
let reportedUnchecked = false;

export function serverRestartRequired(probe: ServerRuntimeProbe = LIVE_PROBE): boolean {
  if (!probe.buildsOnDemand) return false;
  let present: boolean;
  try {
    present = probe.exists(probe.execPath);
  } catch (error) {
    if (!reportedUnchecked) {
      reportedUnchecked = true;
      // The error's code only: its message names the path.
      console.warn("[server] could not check the Node.js runtime", { failureCategory: "runtime_check_failed", code: (error as NodeJS.ErrnoException)?.code ?? "unknown" });
    }
    return false;
  }
  if (!present && !reportedReplaced) {
    reportedReplaced = true;
    console.warn("[server] the Node.js runtime this server started with was removed; restart CreatorBrio", {
      failureCategory: "runtime_replaced",
      nodeVersion: process.versions.node,
    });
  }
  return !present;
}

/** Forgets what was logged, so each test sees the first detection. */
export function resetServerRuntimeReportsForTests(): void {
  reportedReplaced = false;
  reportedUnchecked = false;
}

