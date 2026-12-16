/**
 * The failures the disk and the system's limits cause while a media job
 * writes its files: transient, so the job tries again (#140, #417).
 */
import type { FailureClass } from "./proxy";

export function ioFailure(error: unknown): { failureClass: FailureClass; code: string; message: string } | null {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOSPC" || code === "EIO" || code === "EMFILE" || code === "ENFILE" || code === "EBUSY") {
    return { failureClass: "transient", code: "io_error", message: `the disk could not be written (${code})` };
  }
  return null;
}
