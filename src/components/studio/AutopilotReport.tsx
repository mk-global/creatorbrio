"use client";

/**
 * The latest pass of an automatic run (#284). The findings that need the
 * person's decision come first, whole, in the notices' Warning tone (nothing
 * failed, and the brand keeps Alert for errors), so one is in view without
 * scrolling however many steps the pass reports (#335); then each
 * step as made, reused, skipped or failed, with the reason the server gave,
 * a made step's worded as what it did (#368); then the notes, leaving out one
 * that only repeats a decision about its scene. After an interrupted pass the
 * heading names the report as an earlier pass's and says which pass is not
 * listed.
 *
 * A finding that no narration voice is chosen links to the brand's Narration
 * voice section, and a take the engine charged for and did not deliver offers
 * "Try once more and resume", which sends that request once more, charged
 * again, only when pressed, and resumes the run (#366). Both are decisions, so
 * they sit with the others at the top. The button cannot be pressed while the
 * report shown is not the latest pass's: while a pass runs, after an
 * interrupted pass, or when a pass left no report, the request it names and
 * the characters it states may no longer be the scene's. After an interrupted
 * pass or a missing report, the button says to press Resume first, which
 * reports the finding again with the scene's current request.
 */
import Link from "next/link";
import { AlertTriangle, CheckCircle2, CircleDot, RefreshCw, SkipForward, XCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { NOTICE_TONES } from "@/components/ui/notice";
import { reportFindings, reportHeading, stepName, stepOutcome } from "@/lib/video/studio/autopilot-status";
import type { AutopilotRunView } from "@/lib/video/studio/types";
import { cn } from "@/lib/utils";
import type { Production } from "@/types/production";

const OUTCOME_ICON = { ran: RefreshCw, reused: CheckCircle2, skipped: SkipForward, failed: XCircle } as const;

type Finding = NonNullable<AutopilotRunView["report"]>["findings"][number];

/** What the run panel lets the person do about a finding (#366). */
interface Retry {
  busy: boolean;
  send: (sceneId: string) => void;
}

/**
 * A finding's whole text, wrapped and never cut (a narration finding runs to several sentences), with the link or the
 * Try once more button its code offers (#366). `retryBlocked` says why it cannot be pressed: a pass is working, or the
 * report shown is an earlier pass's.
 * Called in place rather than mounted as a component, so the report's own tree holds the button.
 */
function findingText(f: Finding, brandId: string, retry: Retry | undefined, retryBlocked: "working" | "earlier" | null) {
  return (
    <span className="min-w-0 break-words text-foreground">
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
          <Button variant="outline" size="sm" className="h-7" disabled={retry.busy || retryBlocked !== null} aria-describedby={`autopilot-retry-${f.sceneId}`} onClick={() => retry.send(f.sceneId!)}>
            Try once more and resume
          </Button>
          <span id={`autopilot-retry-${f.sceneId}`} className="mt-1 block text-muted-foreground">
            {retryBlocked === "earlier"
              ? "Press Resume first: this report is an earlier pass's, so this scene's request and its characters may have changed since."
              : `About ${f.retryCharacters.toLocaleString("en-US")} characters for this scene, charged again; the resumed run may also narrate other scenes still waiting, within the narration budget.`}
          </span>
        </span>
      )}
    </span>
  );
}

/** `production` is the production the editor shows, against which the headline tells a finding whose line changed since (#368). */
export function AutopilotReport({ run, brandId, retry, production }: { run: AutopilotRunView; brandId: string; retry?: Retry; production?: Pick<Production, "script"> }) {
  const report = run.report;
  const { headline, note } = reportHeading(run, production);
  const { decisions, notes } = reportFindings(report);
  // The report shown is the latest pass's only while no pass works and none went unreported (#335).
  const retryBlocked = run.active || run.state === "running" ? "working" : note !== null ? "earlier" : null;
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
              {findingText(f, brandId, retry, retryBlocked)}
            </li>
          ))}
        </ul>
      )}
      {report && report.steps.length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {report.steps.map((step, i) => {
            const Icon = OUTCOME_ICON[step.outcome];
            return (
              <li key={i} className="flex items-start gap-1.5 text-xs">
                <Icon className={step.outcome === "failed" ? "mt-0.5 h-3 w-3 shrink-0 text-destructive" : "mt-0.5 h-3 w-3 shrink-0 text-muted-foreground"} aria-hidden />
                <span className="min-w-0">
                  <span className="text-foreground">{stepName(step)}</span>
                  <span className="text-muted-foreground"> {stepOutcome(step)}</span>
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
                {findingText(f, brandId, retry, retryBlocked)}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
