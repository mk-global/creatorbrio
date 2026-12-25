"use client";

/** Requests being worked on, and those that could not be made with why and a way to try again (#528). */
import { Loader2, TriangleAlert } from "lucide-react";
import { useState } from "react";

import type { MotionJob } from "@/lib/video/motion/library-types";
import { mostCalls, REFERENCE_LIMITS } from "@/lib/video/motion/reference-types";
import { jobStage } from "@/lib/video/studio/motion-library";
import { cn } from "@/lib/utils";
import { COMPARED_IF_THERE, lookedThrough } from "./learn/sent";

const KIND: Record<MotionJob["kind"], string> = { create: "New graphic", change: "Change", variation: "Variation", study: "Study", search: "Look through a video" };

export function JobList({ jobs, onCancel, onDismiss, onAgain, onOpen, onOpenVideo, goingOn }: { jobs: readonly MotionJob[]; onCancel: (job: MotionJob) => void; onDismiss: (job: MotionJob) => void; onAgain: (job: MotionJob) => Promise<unknown>; onOpen?: (graphicId: string) => void; onOpenVideo?: (referenceId: string) => void; /** What going on with a search sends, where that is known. */ goingOn?: string }) {
  // A second click while the first is on its way would ask, and use the plan, twice.
  const [asked, setAsked] = useState<string[]>([]);
  const again = (job: MotionJob) => {
    setAsked((ids) => [...ids, job.id]);
    void onAgain(job).finally(() => setAsked((ids) => ids.filter((id) => id !== job.id)));
  };
  /** What asking again sends of a video. */
  const sent = (job: MotionJob) => (job.compared ? COMPARED_IF_THERE : !job.reference ? null : job.kind === "search" ? (goingOn ?? lookedThrough(mostCalls(REFERENCE_LIMITS.finds))) : "Asked again, it sends small pictures of the video to Claude again.");
  if (jobs.length === 0) return null;
  return (
    <ul className="space-y-2" aria-label="Being made">
      {jobs.map((job) => {
        const failed = job.status === "failed";
        return (
          <li key={job.id} className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[12px] px-4 py-3 text-[14px]", failed ? "bg-alert-bg" : "bg-sheet shadow-[inset_0_0_0_1px_var(--color-rule)]")}>
            {failed ? <TriangleAlert className="size-4 shrink-0 text-alert" aria-hidden /> : <Loader2 className="size-4 shrink-0 animate-spin text-create" aria-hidden />}
            <span className="min-w-0 flex-1 basis-[260px]">
              <span role={failed ? "alert" : "status"} className="block font-semibold text-ink">
                {failed ? (job.error?.message ?? "It could not be made.") : `${jobStage(job)}…`}
              </span>
              <span className="mt-0.5 line-clamp-2 block text-graphite">
                {KIND[job.kind]}
                {job.instruction && `: ${job.instruction}`}
              </span>
              {failed && sent(job) && <span className="mt-0.5 block text-[13px] text-graphite">{sent(job)}</span>}
            </span>
            {failed ? (
              <>
                <button type="button" className="btn btn-quiet btn-sm" disabled={asked.includes(job.id)} onClick={() => again(job)}>
                  {job.kind === "search" ? "Go on" : "Try again"}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onDismiss(job)}>
                  Dismiss
                </button>
              </>
            ) : (
              <>
                {job.resultId && onOpen && (
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => onOpen(job.resultId!)}>
                    Open it
                  </button>
                )}
                {job.reference && onOpenVideo && (
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => onOpenVideo(job.reference!.id)}>
                    Show the video
                  </button>
                )}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onCancel(job)}>
                  {job.resultId ? "Keep it as it is" : "Stop"}
                </button>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
