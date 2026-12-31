"use client";

/** What is being made of a project just now (#614), and what stopped it. */
import { Loader2 } from "lucide-react";

import type { Project, Work } from "@/lib/video/thumbnails/make/project";

const SAID: Record<NonNullable<Work["stage"]>, string> = {
  waiting: "Waiting for another one to finish",
  reading: "Looking through your video and what is said in it",
  thinking: "Finding the reasons somebody would click",
  pictures: "Collecting the pictures",
  designing: "Designing the concepts",
  looking: "Looking at them once more, large and as a phone shows them",
};

export function WorkLine({ project, onStop, onGoOn }: { project: Project; onStop: () => void; onGoOn: () => void }) {
  const { work, story, notes } = project;
  const waiting = project.concepts.some((c) => c.state !== "looked");
  return (
    <div className="mt-2 space-y-2">
      {work?.state === "running" && (
        <p role="status" className="flex flex-wrap items-center gap-2 text-[14.5px] text-ink">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          {work.stage ? SAID[work.stage] : "Starting"}…<span className="text-graphite">About three minutes in all. You can leave this page.</span>
          <button type="button" className="btn btn-quiet btn-sm" onClick={onStop}>
            Stop
          </button>
        </p>
      )}
      {(work?.state === "failed" || work?.state === "stopped") && (
        <p role="status" className="flex flex-wrap items-center gap-3 rounded-[12px] bg-alert-bg px-4 py-2.5 text-[14px] text-ink">
          <span className="min-w-0 flex-1">{work.error?.message ?? "Stopped. What was done is kept."}</span>
          <button type="button" className="btn btn-quiet btn-sm" onClick={onGoOn}>
            Go on
          </button>
        </p>
      )}
      {work?.state === "done" && waiting && (
        <button type="button" className="btn btn-quiet btn-sm" onClick={onGoOn}>
          Try the missing ones again
        </button>
      )}
      {(story || notes.length > 0) && (
        <details className="text-[14px] text-graphite">
          <summary className="w-fit cursor-pointer font-medium hover:text-ink">What was understood{notes.length > 0 && `, and ${notes.length === 1 ? "one remark" : `${notes.length} remarks`}`}</summary>
          {story && (
            <p className="mt-1.5 max-w-[80ch] text-ink">
              {story.about} {story.interest}
            </p>
          )}
          {notes.map((n) => (
            <p key={n} className="mt-1 max-w-[80ch]">
              {n}
            </p>
          ))}
        </details>
      )}
    </div>
  );
}
