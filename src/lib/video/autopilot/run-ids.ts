/**
 * The ids of automatic production's own short runs (#283): `svc-` and a UUID,
 * which the person's begin-run route never issues. Free of server imports, so
 * the Studio names those runs' undo steps with the same rule (#284).
 */
export const SERVICE_RUN_PREFIX = "svc-";
const SERVICE_RUN = /^svc-[0-9a-f-]{36}$/;

export function isServiceRunId(runId: string | null | undefined): boolean {
  return typeof runId === "string" && SERVICE_RUN.test(runId);
}
