"use client";

/**
 * The Export dialog's "What this video is made of" (#514): the current
 * revision measured by the server, read when the dialog opens and again when
 * the revision changes under it. Export never waits for it.
 */
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { StudioApiError, type StudioApi } from "@/lib/video/studio/api";
import type { UsageView } from "@/lib/video/studio/types";
import { UsageReportView } from "./UsageReportView";

interface Answer {
  /** What was asked: the revision, and how many times it was tried. */
  asked: string;
  view: UsageView | null;
  error: string | null;
}

export function UsagePanel({ api, productionId, revision, onGo }: { api: StudioApi; productionId: string; revision: number; onGo(frame: number, clipId: string | null): void }) {
  const [tries, setTries] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const asked = `${revision}:${tries}`;
  useEffect(() => {
    let current = true;
    api.getUsage(productionId).then(
      (view) => current && setAnswer({ asked, view, error: null }),
      (e) => current && setAnswer({ asked, view: null, error: e instanceof StudioApiError ? e.message : "This video could not be measured." })
    );
    return () => {
      current = false;
    };
  }, [api, productionId, asked]);
  return <UsageSection view={answer?.view ?? null} error={answer?.error ?? null} measuring={answer?.asked !== asked} onRetry={() => setTries((n) => n + 1)} onGo={onGo} />;
}

/** The section in each of its states; the last numbers stay on screen while new ones are measured. */
export function UsageSection({ view, error, measuring, onRetry, onGo }: { view: UsageView | null; error: string | null; measuring: boolean; onRetry(): void; onGo(frame: number, clipId: string | null): void }) {
  return (
    <section aria-labelledby="usage-title" className="mt-6">
      <h3 id="usage-title" className="text-xs font-medium text-muted-foreground">
        What this video is made of
      </h3>
      <p role="status" className="text-xs text-muted-foreground">
        {measuring && "Measuring this revision…"}
      </p>
      {!measuring && error && (
        <div className="mt-2 flex items-start gap-2 text-xs">
          <p className="min-w-0 flex-1 text-destructive">{error} You can still export.</p>
          <Button type="button" variant="outline" size="sm" className="h-6 shrink-0 px-2 text-[11px]" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
      {view &&
        (view.usage.ok ? (
          <UsageReportView view={{ ...view, usage: view.usage }} onGo={onGo} />
        ) : (
          !measuring && <p className="mt-2 text-xs text-muted-foreground">This revision cannot be exported yet, so there is nothing to measure. Press Export to see what to change.</p>
        ))}
    </section>
  );
}
