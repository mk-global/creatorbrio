"use client";

/**
 * A video being generated (#498): its stages from what the run really did,
 * why it is as it is, what it needs from the person, and the draft once it is
 * rendered. It reads the same run and production the editor does, through
 * the same hooks, so leaving and coming back shows the run as it is; Stop,
 * Resume and Continue are the run panel's own controls.
 */
import { storyOf } from "@/lib/video/studio/story";
import { useEffect, useState } from "react";
import { ArrowLeft, Check, CircleDashed, Loader2, Minus, Pause, Play, PenLine, X } from "lucide-react";

import { panelView } from "@/lib/video/studio/autopilot-status";
import { draftRendered, generationStages, type GenerationStage } from "@/lib/video/studio/generation-stages";
import { cardStatus } from "@/lib/video/studio/production-cards";
import { editRefusalMessage } from "@/lib/video/studio/studio-messages";
import { cn } from "@/lib/utils";
import { ThumbnailButton } from "../thumbnails/make/ThumbnailButton";
import { useAutopilotRun } from "../useAutopilotRun";
import { useProductionSession, useStudioApi } from "../workspace";
import { DraftPreview } from "./DraftPreview";
import { EditorialDecision, type ApproveOutcome } from "./EditorialDecision";
import { StatusPill } from "./ProductionCardView";

function StageIcon({ state }: { state: GenerationStage["state"] }) {
  const base = "flex size-8 shrink-0 items-center justify-center rounded-full";
  if (state === "done") return <span className={cn(base, "bg-ink text-sheet")}><Check className="size-4" aria-hidden /></span>;
  if (state === "active") return <span className={cn(base, "bg-create text-sheet")}><Loader2 className="size-4 animate-spin" aria-hidden /></span>;
  if (state === "failed") return <span className={cn(base, "bg-alert text-sheet")}><X className="size-4" aria-hidden /></span>;
  if (state === "skipped") return <span className={cn(base, "bg-ground text-graphite")}><Minus className="size-4" aria-hidden /></span>;
  return <span className={cn(base, "bg-sheet text-rule-strong shadow-[inset_0_0_0_1px_var(--color-rule)]")}><CircleDashed className="size-4" aria-hidden /></span>;
}

const STATE_WORDS: Record<GenerationStage["state"], string> = { done: "done", active: "in progress", waiting: "not started", failed: "stopped here", skipped: "skipped" };

export function GenerationView({ productionId, onHome, onOpenEditor, onNoRun }: { productionId: string; onHome: () => void; onOpenEditor: () => void; onNoRun: () => void }) {
  const api = useStudioApi();
  const { session, state } = useProductionSession(api, productionId);
  const { state: runState, busy, stop, resume } = useAutopilotRun(api, session, productionId);
  const [message, setMessage] = useState<string | null>(null);
  const production = state.view?.production ?? null;

  useEffect(() => {
    // A production with no automatic run has no progress: the editor takes this place in history, so Back leaves it.
    if (runState.status === "none") onNoRun();
  }, [runState.status, onNoRun]);

  if (!production || runState.status !== "ready") {
    return (
      <div className="m-auto flex flex-col items-center gap-3 text-center text-[15px] text-graphite">
        {runState.status === "error" || state.status === "error" ? (
          <>
            <p>{runState.status === "error" ? runState.message : state.error?.message}</p>
            <button type="button" className="btn btn-quiet btn-sm" onClick={onHome}>
              Video Studio
            </button>
          </>
        ) : (
          <p className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Opening the video…
          </p>
        )}
      </div>
    );
  }

  const run = runState.run;
  const story = storyOf(production);
  const stages = generationStages({ run, fromSource: Boolean(run.source), narrated: run.budget.narrationCapCharacters !== null });
  const view = panelView(run, production.stage, runState.problem, message);
  const status = cardStatus(production, run);
  const rendered = draftRendered(run) && !run.active;
  // The engine's panel offers Resume on an idle run with any decision, since its fix may lie outside the production;
  // a draft whose only decisions are notes on a script the person approved waits on nothing. Pictures that could be chosen
  // again (#536) are said there too, beside its Resume, and not here.
  const control = view.control === "resume" && run.state === "idle" && status.tone === "ready" ? null : view.control;
  const line = view.line ?? (run.state === "stopped" ? "Stopped. Resume carries on from where it left off; nothing made so far is lost." : null);
  const act = async (send: () => Promise<string | null>) => setMessage(await send());

  async function approve(): Promise<ApproveOutcome> {
    const outcome = await session.apply("Approve the script", [{ op: "setScriptStatus", status: "approved" }]);
    if (outcome === "applied") return { ok: true };
    const refusal = session.getSnapshot().refusal;
    if (outcome === "refused" && refusal) {
      session.dismissRefusal();
      return { ok: false, message: editRefusalMessage(refusal) };
    }
    return { ok: false, message: outcome === "busy" ? "Another change is being saved. Try again in a moment." : "The script could not be approved just now. Try again." };
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-rule bg-sheet px-4 sm:px-6">
        <button type="button" onClick={onHome} className="btn btn-ghost btn-sm -ml-2 gap-1.5 text-graphite">
          <ArrowLeft className="size-4" aria-hidden />
          Video Studio
        </button>
        <span className="ml-auto flex items-center gap-2">
          {control === "stop" ? (
            <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => void act(stop)}>
              <Pause className="size-4" aria-hidden />
              Stop
            </button>
          ) : control ? (
            <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => void act(resume)}>
              <Play className="size-4" aria-hidden />
              {control === "continue" ? "Continue" : "Resume"}
            </button>
          ) : null}
          {rendered && <ThumbnailButton productionId={productionId} />}
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenEditor}>
            <PenLine className="size-4" aria-hidden />
            Open editor
          </button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-[1400px] gap-10 px-4 py-8 sm:px-8 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)] xl:px-12">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <StatusPill {...status} />
              {run.active && <span className="text-[13px] text-graphite">You can leave this page; the video keeps going.</span>}
            </div>
            <h1 className="type-title mt-3 break-words">{production.name}</h1>
            {story && <p className="mt-2 text-[15.5px]">{story.plan.question}</p>}
            {line && (
              <p role="status" className="mt-3 text-[14.5px] text-graphite">
                {line}
              </p>
            )}
            <ol className="mt-8" aria-label="Progress">
              {stages.map((stage, i) => (
                <li key={stage.id} className="relative flex gap-4 pb-6 last:pb-0">
                  {i < stages.length - 1 && <span aria-hidden className={cn("absolute top-9 bottom-1 left-4 w-px -translate-x-1/2", stage.state === "done" ? "bg-ink" : "bg-rule")} />}
                  <StageIcon state={stage.state} />
                  <span className="min-w-0 pt-1">
                    <span className={cn("block text-[15.5px]", stage.state === "active" ? "font-semibold text-ink" : stage.state === "waiting" ? "text-graphite" : "text-ink")}>{stage.label}</span>
                    <span className="block text-[13px] text-graphite">
                      <span className="sr-only">{STATE_WORDS[stage.state]}. </span>
                      {stage.detail ?? (stage.state === "active" ? "In progress" : null)}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <div className="min-w-0 space-y-6">
            <EditorialDecision run={run} production={production} onApprove={approve} onOpenEditor={onOpenEditor} />
            <DraftPreview productionId={productionId} rendered={rendered} landscape={production.format.width >= production.format.height} onOpenEditor={onOpenEditor} />
          </div>
        </div>
      </div>
    </div>
  );
}
