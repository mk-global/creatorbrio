import { existsSync } from "node:fs";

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
 * The check fails open: if it cannot tell, it says no restart is needed and
 * logs once that it could not check, so a fault in the check never blocks
 * designs. Keeping the server working across upgrades is #308.
 */
export interface ServerRuntimeProbe {
  /** The path of the Node.js binary this process runs from. */
  execPath: string;
  exists: (path: string) => boolean;
}

const LIVE_PROBE: ServerRuntimeProbe = { execPath: process.execPath, exists: existsSync };

// One event per server lifetime for each outcome: status is read by every page.
let reportedReplaced = false;
let reportedUnchecked = false;

export function serverRestartRequired(probe: ServerRuntimeProbe = LIVE_PROBE): boolean {
  let present: boolean;
  try {
    present = probe.exists(probe.execPath);
  } catch (error) {
    if (!reportedUnchecked) {
      reportedUnchecked = true;
      console.warn("[server] could not check the Node.js runtime", { failureCategory: "runtime_check_failed", error: String(error) });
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

