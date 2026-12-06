import type { ChildProcess } from "node:child_process";
import { isMainThread } from "node:worker_threads";

/**
 * Stopping the legacy Design Agent's CLI and what it started (#347).
 *
 * The legacy agent runs an unscoped shell, so a stop that must end the agent
 * (the credential stop above all, but also the deadline, the inactivity
 * watchdog and the person's Stop) cannot end only the CLI: a command the CLI
 * started in the background keeps running after it, with the same access. On
 * POSIX the CLI is therefore started as the leader of its own process group,
 * and every stop is sent to the whole group: the CLI and every process in it,
 * which is every command the CLI and its shell started and left in the
 * group. When the CLI has exited after a stop, the group is sent SIGKILL once
 * more, so a process that ignored SIGTERM does not outlive it.
 *
 * What a group cannot reach: a process the agent starts in a new session or a
 * group of its own (`setsid`, `perl -MPOSIX -e setsid`) leaves the group, and
 * a stop does not find it. That is a limit of the legacy profile, which runs
 * under local trust; the contained profile is the isolation boundary
 * (docs/architecture/design-agent.md, Profiles). On Windows a process has no
 * group to signal, and only the CLI itself is.
 *
 * A CLI that leads its own group no longer receives a terminal's Ctrl-C or a
 * closed terminal's hang-up with the server, so while it runs the server's own
 * exit and hang-up end it (`trackLegacyAgent`), as they did when it shared
 * the server's group.
 */

/** Whether the legacy CLI is started as the leader of its own process group: everywhere but Windows, where there is no group to signal. */
export function legacyAgentLeadsGroup(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

/** What a stop needs of the CLI's process handle. */
export type LegacyAgentProcess = Pick<ChildProcess, "pid" | "exitCode" | "signalCode" | "kill">;

/** Until Node reaps the CLI its process id cannot belong to another process, so its group is still its own to signal. */
const unreaped = (child: LegacyAgentProcess) => child.pid !== undefined && child.pid > 1 && child.exitCode === null && child.signalCode === null;

function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    // A negative id is the process group with that id: the CLI leads one, so it is the CLI's group and never the server's own.
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Sends `signal` to the CLI's whole process group, or to the CLI alone where it has none or the group could not be signalled. */
export function signalLegacyAgent(child: LegacyAgentProcess, signal: NodeJS.Signals, platform: NodeJS.Platform = process.platform): void {
  if (legacyAgentLeadsGroup(platform) && unreaped(child) && signalGroup(child.pid!, signal)) return;
  child.kill(signal);
}

/**
 * Kills what is left of the CLI's group. Called from the CLI's own exit event
 * after a stop, when its id has only just been reaped: a group still has
 * members then, and a process id is not given to another process while a group
 * has it.
 */
export function endLegacyAgentGroup(child: Pick<LegacyAgentProcess, "pid">, platform: NodeJS.Platform = process.platform): void {
  if (legacyAgentLeadsGroup(platform) && child.pid !== undefined && child.pid > 1) signalGroup(child.pid, "SIGKILL");
}

const LIVE = Symbol.for("creatorbrio.legacy-agent-process.live");

/** The live legacy CLIs, kept on the process so a reloaded module does not install a second hook. The server's exit and hang-up end them. */
function liveAgents(): Set<LegacyAgentProcess> {
  const g = globalThis as typeof globalThis & { [LIVE]?: Set<LegacyAgentProcess> };
  if (g[LIVE]) return g[LIVE];
  const live = new Set<LegacyAgentProcess>();
  g[LIVE] = live;
  if (!isMainThread) return live;
  const endAll = () => {
    for (const child of live) if (unreaped(child)) signalGroup(child.pid!, "SIGKILL");
  };
  // Every way the server's process ends that runs 'exit': Next.js ends the server on SIGINT and SIGTERM through it.
  process.on("exit", endAll);
  // A closed terminal. The default action ends the server, which a listener would prevent, so the signal is raised again when this is the only listener.
  const onHangup = () => {
    endAll();
    if (process.listenerCount("SIGHUP") === 1) {
      process.removeListener("SIGHUP", onHangup);
      process.kill(process.pid, "SIGHUP");
    }
  };
  process.on("SIGHUP", onHangup);
  return live;
}

/** Has the server's exit or hang-up end `child`'s group while it runs. Returns the call that stops tracking it, for when it has exited. */
export function trackLegacyAgent(child: LegacyAgentProcess, platform: NodeJS.Platform = process.platform): () => void {
  if (!legacyAgentLeadsGroup(platform) || child.pid === undefined) return () => {};
  const live = liveAgents();
  live.add(child);
  return () => void live.delete(child);
}
