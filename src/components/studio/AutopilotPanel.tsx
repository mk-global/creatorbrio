"use client";

/**
 * The automatic run's panel in the workspace (#284), shown only for a
 * production made from one instruction. A summary line says what the run is
 * doing, what it has spent (an estimate, never a bill) and offers the one
 * control that fits: Stop while it works; Resume after a stop, failure,
 * restart, reached budget or a pass that left a decision; Continue after the
 * person undid or restored.
 * Opened, it shows the latest pass (the findings that need a decision first,
 * then what ran, what was reused and why) beside the budgets. It opens by
 * itself once the run needs the person, and then stays as it is until they
 * close it, since settling one decision starts a pass while others are still
 * being read; a run that never needs them leaves the player the height. The
 * script is in the Story tab (#499). While more of it lies
 * below what the panel shows, a fade at its foot says so, since macOS hides
 * the scroll bar (#335).
 */
import { useId, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Loader2, Pause, Play, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { MAX_BUDGET_USD } from "@/lib/video/autopilot/budget-limits";
import { panelView } from "@/lib/video/studio/autopilot-status";
import { withAcceptedNotes } from "@/lib/video/studio/production-cards";
import { cn } from "@/lib/utils";
import { AutopilotReport } from "./AutopilotReport";
import { NarrationBudgetForm, narrationSummary, possiblyChargedSummary } from "./NarrationBudgetForm";
import { VideoVoice } from "./VideoVoice";
import type { useAutopilotRun } from "./useAutopilotRun";
import { useMoreBelow } from "./useMoreBelow";
import { useWorkspace } from "./workspace";

const usd = (n: number) => `$${n.toFixed(2)}`;

export function AutopilotPanel({ autopilot }: { autopilot: ReturnType<typeof useAutopilotRun> }) {
  const { state: ws } = useWorkspace();
  const production = ws.view.production;
  const { state, busy, stop, resume, retryNarration, setBudget, setNarrationBudget } = autopilot;
  // What the person chose; until then it is open from the first time the run needs them.
  const [chosenOpen, setOpen] = useState<boolean | null>(null);
  const [needed, setNeeded] = useState(false);
  // A control's answer, shown only while the run is as it was then, so a later reason is never hidden.
  const [message, setMessage] = useState<{ text: string; of: string } | null>(null);
  const [cap, setCap] = useState("");
  const id = useId();
  const { attach, onScroll, more } = useMoreBelow();

  if (state.status === "none" || state.status === "loading") return null;
  if (state.status === "error") {
    return (
      <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-border bg-surface px-4 py-2 text-sm text-muted-foreground">
        <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden />
        {state.message}
      </div>
    );
  }

  const run = withAcceptedNotes(production, state.run);
  const now = `${run.state}|${run.reason}|${run.passes}`;
  const { status, working, stage, control, controlsEnabled, line: shown } = panelView(run, production.stage, state.problem, message && message.of === now ? message.text : null);
  if (!needed && !working && status.tone !== "neutral") setNeeded(true);
  const open = chosenOpen ?? needed;
  const spent = run.budget.spentUsd + run.budget.uncertainUsd;
  const possibly = possiblyChargedSummary(run.budget);
  const say = (text: string | null) => setMessage(text ? { text, of: now } : null);
  const act = async (send: () => Promise<string | null>) => say(await send());

  async function raise() {
    const value = Number(cap);
    if (!Number.isFinite(value) || value <= spent || value > MAX_BUDGET_USD) {
      say(`Choose a budget above ${usd(spent)} and at most ${usd(MAX_BUDGET_USD)}.`);
      return;
    }
    const refused = await setBudget(value);
    say(refused);
    if (!refused) setCap("");
  }

  return (
    <section aria-label="Automatic production" className="shrink-0 border-b border-border bg-surface">
      {/* Wraps onto a second row in a narrow window rather than crowding the spend and narration summaries (#348). */}
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1">
        <Button variant="ghost" size="sm" className="h-8 gap-1.5 px-2" aria-expanded={open} aria-controls={`${id}-details`} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
          <Sparkles className="h-3.5 w-3.5" aria-hidden />
          <span className="text-sm font-medium">Automatic production</span>
        </Button>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium",
            // A decision is the brand's Warning, as the findings box under it is: foreground text, the tone in the icon and edge (#335).
            status.tone === "attention" ? "bg-destructive/10 text-destructive" : status.tone === "decision" ? "bg-warning-surface text-foreground ring-1 ring-inset ring-warning/40" : "bg-muted text-foreground"
          )}
          aria-live="polite"
        >
          {working && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
          {status.tone === "decision" && <AlertTriangle className="h-3 w-3 text-warning" aria-hidden />}
          {status.label}
        </span>
        {stage && <span className="text-xs text-muted-foreground">{stage}</span>}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums" title="Estimated from what Claude Code reports; not a bill">
          Estimated {usd(spent)} of {usd(run.budget.capUsd)}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums" title="Characters the narration engine reports it was charged; your provider bills them">
          {narrationSummary(run.budget)}
        </span>
        {possibly && (
          <span className="text-xs text-foreground tabular-nums" title="Narration that got no answer, so whether your provider charged it is not known: these characters count against the narration budget, and your provider's usage records say whether they were billed">
            {possibly}
          </span>
        )}
        {control === "stop" ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(stop)}>
            <Pause className="h-3.5 w-3.5" aria-hidden />
            Stop
          </Button>
        ) : control ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(resume)}>
            <Play className="h-3.5 w-3.5" aria-hidden />
            {control === "continue" ? "Continue" : "Resume"}
          </Button>
        ) : null}
      </div>
      {/* Always present, so assistive technology announces each new reason. */}
      <p role="status" className={cn("px-4 text-xs text-muted-foreground", shown && "pb-2")}>
        {shown}
      </p>
      {open && (
        // Scroll padding keeps a field that takes focus above the fade.
        <div id={`${id}-details`} ref={attach} onScroll={onScroll} className="max-h-60 scroll-pb-8 overflow-y-auto border-t border-border">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,17rem)] gap-6 px-4 py-3">
            <div className="min-w-0 max-w-3xl">
              <AutopilotReport run={run} brandId={production.brandId} production={production} retry={{ busy, send: (sceneId) => void act(() => retryNarration(sceneId)) }} />
            </div>
            <div className="min-w-0">
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void raise();
                }}
              >
                <label htmlFor={`${id}-cap`} className="text-xs text-muted-foreground">
                  Budget (USD)
                </label>
                <input
                  id={`${id}-cap`}
                  inputMode="decimal"
                  value={cap}
                  onChange={(e) => setCap(e.target.value)}
                  placeholder={run.budget.capUsd.toFixed(2)}
                  disabled={!controlsEnabled}
                  className="h-8 w-20 rounded-md border border-border bg-surface px-2 text-xs tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <Button type="submit" variant="outline" size="sm" disabled={busy || !controlsEnabled || cap.trim() === ""}>
                  Set budget
                </Button>
              </form>
              <NarrationBudgetForm budget={run.budget} busy={busy} enabled={controlsEnabled} set={setNarrationBudget} say={say} />
              <VideoVoice busy={busy} working={working} narrated={run.budget.narrationCapCharacters !== null} />
            </div>
          </div>
          {/* Decorative, so hidden from assistive technology, which reads the content itself. Pinned to the box's foot inside it, clear of a scroll bar, taking no space. */}
          <div
            aria-hidden
            className={cn(
              "pointer-events-none sticky bottom-0 -mt-8 h-8 bg-linear-to-t from-surface to-transparent transition-opacity duration-150 motion-reduce:transition-none",
              more ? "opacity-100" : "opacity-0"
            )}
          />
        </div>
      )}
    </section>
  );
}
