"use client";

/** Requests being worked on, and those that could not be made with why and a way to try again (#528). */
import { Loader2, TriangleAlert } from "lucide-react";
import { useState } from "react";

import type { MotionJob } from "@/lib/video/motion/library-types";
import { REFERENCE_LIMITS } from "@/lib/video/motion/reference-types";
import { jobStage } from "@/lib/video/studio/motion-library";
import { RESEARCH_LIMITS } from "@/lib/video/motion/research-types";
import { cn } from "@/lib/utils";
import { COMPARED_IF_THERE, researched, searchSends, watchedAgain } from "./learn/sent";

const KIND: Record<MotionJob["kind"], string> = { create: "New graphic", change: "Change", variation: "Variation", study: "Study", search: "Look through a video", research: "Research" };

export function JobList({ jobs, onCancel, onDismiss, onAgain, onOpen, onOpenVideo, onOpenResearch, goingOn }: { jobs: readonly MotionJob[]; onCancel: (job: MotionJob) => void; onDismiss: (job: MotionJob) => void; onAgain: (job: MotionJob) => Promise<unknown>; onOpen?: (graphicId: string) => void; onOpenVideo?: (referenceId: string) => void; onOpenResearch?: (researchId: string) => void; /** What going on with a search sends, where that is known. */ goingOn?: string }) {
  // A second click while the first is on its way would ask, and use the plan, twice.
  const [asked, setAsked] = useState<string[]>([]);
  const again = (job: MotionJob) => {
    setAsked((ids) => [...ids, job.id]);
    void onAgain(job).finally(() => setAsked((ids) => ids.filter((id) => id !== job.id)));
  };
  /** What asking again sends of a video. */
  const sent = (job: MotionJob): string | null => {
    if (job.compared) return COMPARED_IF_THERE;
    if (job.kind === "research") return goingOn ?? researched(RESEARCH_LIMITS.graphics);
    if (!job.reference) return null;
    if (job.kind === "search") return goingOn ?? searchSends(job.web === true, job.all ? null : REFERENCE_LIMITS.finds);
    // Making a graphic of what was read in a video on the web sends nothing of it.
    if (job.web) return job.kind === "create" ? null : watchedAgain;
    return "Asked again, it sends small pictures of the video to Claude again.";
  };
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
                  {job.kind === "search" || job.kind === "research" ? "Go on" : "Try again"}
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
                {job.reference && !job.researchId && onOpenVideo && (
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => onOpenVideo(job.reference!.id)}>
                    Show the video
                  </button>
                )}
                {job.researchId && onOpenResearch && (
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => onOpenResearch(job.researchId!)}>
                    Show it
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
