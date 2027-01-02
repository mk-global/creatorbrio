/** Claude's own runs of the change-set engine (#622), told apart from automatic production's and any other agent's. Pure: the page names steps by it. */
export const DIRECTOR_RUN_PREFIX = "dir-";
export const isDirectorRun = (runId: string | null | undefined): boolean => typeof runId === "string" && runId.startsWith(DIRECTOR_RUN_PREFIX);
