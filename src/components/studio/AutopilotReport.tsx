"use client";

/**
 * The latest pass of an automatic run (#284). The findings that need the
 * person's decision come first, whole, in the notices' Warning tone (nothing
 * failed, and the brand keeps Alert for errors), so one is in view without
 * scrolling however many steps the pass reports (#335); then each
 * step as made, reused, skipped or failed, with the reason the server gave;
 * then the notes. After an interrupted pass the heading names the report as an
 * earlier pass's and says which pass is not listed.
 */
import { AlertTriangle, CheckCircle2, CircleDot, RefreshCw, SkipForward, XCircle } from "lucide-react";

import { NOTICE_TONES } from "@/components/ui/notice";
import { reportHeading, stepName } from "@/lib/video/studio/autopilot-status";
import type { AutopilotRunView } from "@/lib/video/studio/types";
import { cn } from "@/lib/utils";

const OUTCOME = {
  ran: { icon: RefreshCw, label: "made" },
  reused: { icon: CheckCircle2, label: "reused" },
  skipped: { icon: SkipForward, label: "skipped" },
  failed: { icon: XCircle, label: "failed" },
} as const;

type Finding = NonNullable<AutopilotRunView["report"]>["findings"][number];

/** A finding's whole text, wrapped and never cut: a narration finding can name an API route. */
function FindingText({ finding }: { finding: Finding }) {
  return (
    <span className="min-w-0 break-words text-foreground">
      {finding.sceneId && <span className="text-muted-foreground">Scene {finding.sceneId.replace(/^scene-/, "")}: </span>}
      {finding.message}
    </span>
  );
}

export function AutopilotReport({ run }: { run: AutopilotRunView }) {
  const report = run.report;
  const { headline, note } = reportHeading(run);
  const decisions = report?.findings.filter((f) => f.severity === "material") ?? [];
  const notes = report?.findings.filter((f) => f.severity !== "material") ?? [];
  return (
    <div>
      {report ? (
        <h3 className="text-xs font-medium text-foreground">
          {headline}
          {report.costUsd > 0 && <span className="font-normal text-muted-foreground"> · estimated ${report.costUsd.toFixed(2)}</span>}
        </h3>
      ) : (
        <p className="text-xs text-muted-foreground">{headline}</p>
      )}
      {note && <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>}
      {decisions.length > 0 && (
        <ul aria-label="Needs your decision" className={cn("mt-2 space-y-1 rounded-lg border px-2.5 py-2", NOTICE_TONES.warning.box)}>
          {decisions.map((f, i) => (
            <li key={i} className="flex items-start gap-1.5 text-xs">
              <AlertTriangle className={cn("mt-0.5 h-3 w-3 shrink-0", NOTICE_TONES.warning.icon)} aria-hidden />
              <FindingText finding={f} />
            </li>
          ))}
        </ul>
      )}
      {report && report.steps.length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {report.steps.map((step, i) => {
            const { icon: Icon, label } = OUTCOME[step.outcome];
            return (
              <li key={i} className="flex items-start gap-1.5 text-xs">
                <Icon className={step.outcome === "failed" ? "mt-0.5 h-3 w-3 shrink-0 text-destructive" : "mt-0.5 h-3 w-3 shrink-0 text-muted-foreground"} aria-hidden />
                <span className="min-w-0">
                  <span className="text-foreground">{stepName(step)}</span>
                  <span className="text-muted-foreground"> {label}: {step.why}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {notes.length > 0 && (
        <>
          <h3 className="mt-3 text-xs font-medium text-foreground">Notes</h3>
          <ul className="mt-1 space-y-0.5">
            {notes.map((f, i) => (
              <li key={i} className="flex items-start gap-1.5 text-xs">
                <CircleDot className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
                <FindingText finding={f} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
