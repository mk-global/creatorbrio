/**
 * A shell and files for Claude, confined to one folder (#634). Claude Code's
 * own sandbox, which the operating system enforces, lets its commands write
 * in that folder and a temporary one, and read nothing of the person's: not
 * their home or what lies beside it for everybody, where this application and
 * its data lie, not what other programs keep for a while, not other drives, not
 * the keychain. No command reaches a network, this computer's own ports
 * included; what Claude needs from outside comes through the server's tools.
 *
 * Measured with the CLI 2.1.358 on macOS: twenty ways out were tried and none
 * was open (docs/architecture/conversations.md). It is the vendor's sandbox and no
 * account of its own, so it protects the person from a mistake or a page that
 * tries to steer Claude, and is not a wall between people.
 */
import { mkdir, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { stopStrayProcesses } from "@/lib/agent-processes";
import { createRunTempDir, removeRunTempDir, serverTempRoot } from "@/lib/agent-workspace";
import { privateReadDirs, sharedCliTempFolders } from "@/lib/design-agent-profile";

const FILE_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep"] as const;

export interface Confined {
  /** The CLI's own tools that are switched on. */
  tools: string[];
  /** Which of them may be used without being asked about; anything else is refused. */
  allowed: string[];
  settings: Record<string, unknown>;
  env: Record<string, string>;
  /** Ends what a script of Claude's left running there, and takes away the temporary folder. */
  close(): Promise<void>;
}

/** macOS has the sandbox built in; Linux needs bubblewrap, and there the CLI refuses to start without it. */
export const canConfine = (): boolean => process.platform === "darwin" || process.platform === "linux";

/** `folder` is where Claude works; `hidden` is what it must not read wherever it lies. */
export async function confine(folder: string, hidden: readonly string[]): Promise<Confined> {
  await mkdir(folder, { recursive: true });
  const work = await realpath(folder);
  const uid = process.getuid?.() ?? 0;
  const tmp = await createRunTempDir(uid);
  const home = os.homedir();
  // With it what people share on this computer, such as /Users/Shared; a home right under the root has nothing beside it.
  const homes = path.dirname(home) === path.parse(home).root ? home : path.dirname(home);
  const shared = sharedCliTempFolders(uid);
  const mac = process.platform === "darwin";
  const ofOthers = privateReadDirs({ env: process.env, platform: process.platform, workspaceRoot: serverTempRoot(), userTempDir: os.tmpdir() });
  // Where other programs leave things for a while: for everybody, and on macOS the person's own beside their temporary folder.
  const passing = ["/tmp", "/var/tmp", ...(mac ? ["/private/tmp", "/private/var/tmp", ...(/^(\/private)?\/var\/folders\//.test(os.tmpdir()) ? [path.dirname(path.resolve(/*turbopackIgnore: true*/ os.tmpdir()))] : [])] : [])];
  const denyRead = [...new Set([homes, home, ...ofOthers, ...shared, ...passing, ...hidden.map((h) => path.resolve(/*turbopackIgnore: true*/ h)), ...(mac ? ["/Volumes", path.join(home, "Library", "Keychains")] : ["/mnt", "/media"])])];
  return {
    tools: ["Bash", ...FILE_TOOLS],
    // The leading slash plus an absolute path is the CLI's absolute-path form; an Edit rule stands for every way of writing.
    allowed: ["Bash", `Read(/${work}/**)`, `Edit(/${work}/**)`],
    settings: {
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        allowUnsandboxedCommands: false,
        autoAllowBashIfSandboxed: true,
        network: { strictAllowlist: true, allowedDomains: [] },
        filesystem: { denyRead, allowRead: [work, tmp], denyWrite: shared },
      },
      permissions: { deny: [`Read(/${path.join(home, ".claude")}/**)`, `Read(/${path.join(home, ".claude.json")})`] },
    },
    env: { CLAUDE_CODE_TMPDIR: tmp, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" },
    close: async () => {
      // One that took itself out of the CLI's reach would go on after the person pressed Stop. Told by its folder, for nothing else says whose it is; no program of the person's has reason to work in these two.
      const within = (cwd: string) => [work, tmp].some((at) => cwd === at || cwd.startsWith(`${at}${path.sep}`));
      const { left, probeFailures } = await stopStrayProcesses({ belongs: within });
      if (left > 0 || probeFailures.length > 0) console.warn("[claude session] left_running", { left, probeFailures });
      await removeRunTempDir(tmp);
    },
  };
}
