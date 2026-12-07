"use client";

/**
 * The latest pass of an automatic run (#284): each step as made, reused,
 * skipped or failed, with the reason the server gave, and the findings that
 * need the person, material ones first. A finding that no narration voice is
 * chosen links to the brand's Narration voice section, and a take the engine
 * charged for and did not deliver offers "Try once more and resume", which
 * sends that request once more, charged again, only when pressed, and resumes
 * the run (#366). It cannot be pressed while a pass runs: the report shown is
 * then the one before it.
 */
import Link from "next/link";
import { AlertTriangle, CheckCircle2, CircleDot, RefreshCw, SkipForward, XCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { reportHeadline, stepName } from "@/lib/video/studio/autopilot-status";
import type { AutopilotRunView } from "@/lib/video/studio/types";

const OUTCOME = {
  ran: { icon: RefreshCw, label: "made" },
  reused: { icon: CheckCircle2, label: "reused" },
  skipped: { icon: SkipForward, label: "skipped" },
  failed: { icon: XCircle, label: "failed" },
} as const;

export function AutopilotReport({ run, brandId, retry }: { run: AutopilotRunView; brandId: string; retry?: { busy: boolean; send: (sceneId: string) => void } }) {
  const report = run.report;
  if (!report) return <p className="text-xs text-muted-foreground">The first pass is starting.</p>;
  const findings = [...report.findings].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "material" ? -1 : 1));
  return (
    <div>
      <h3 className="text-xs font-medium text-foreground">
        {reportHeadline(report)}
        {report.costUsd > 0 && <span className="font-normal text-muted-foreground"> · estimated ${report.costUsd.toFixed(2)}</span>}
      </h3>
      <ul className="mt-1.5 space-y-0.5">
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
      {findings.length > 0 && (
        <>
          <h3 className="mt-3 text-xs font-medium text-foreground">Findings</h3>
          <ul className="mt-1 space-y-0.5">
            {findings.map((f, i) => (
              <li key={i} className="flex items-start gap-1.5 text-xs">
                {f.severity === "material" ? <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-destructive" aria-hidden /> : <CircleDot className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />}
                <span className="text-foreground">
                  {f.sceneId && <span className="text-muted-foreground">Scene {f.sceneId.replace(/^scene-/, "")}: </span>}
                  {f.message}
                  {f.code === "narration_no_voice" && (
                    <>
                      {" "}
                      <Link href={`/brands/${encodeURIComponent(brandId)}#voice`} className="font-medium underline underline-offset-2">
                        Set the brand&apos;s voice
                      </Link>
                    </>
                  )}
                  {retry && f.code === "narration_take_failed" && f.sceneId && f.retryCharacters !== undefined && (
                    <span className="mt-1.5 block">
                      <Button variant="outline" size="sm" className="h-7" disabled={retry.busy || run.active || run.state === "running"} aria-describedby={`autopilot-retry-${f.sceneId}`} onClick={() => retry.send(f.sceneId!)}>
                        Try once more and resume
                      </Button>
                      <span id={`autopilot-retry-${f.sceneId}`} className="mt-1 block text-muted-foreground">
                        About {f.retryCharacters.toLocaleString("en-US")} characters for this scene, charged again; the resumed run may also narrate other scenes still waiting, within the narration budget.
                      </span>
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
