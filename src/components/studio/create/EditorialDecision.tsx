"use client";

/**
 * What automatic production needs from the person (#498), in plain words:
 * the pass's material findings, and the actions that settle them. When the
 * editorial critic holds narration, the person can approve the script as it
 * is (the person-only `setScriptStatus` change): the hold is released and
 * narration goes on, and automatic production never rewrites its lines again.
 * Lines held because a fact was not confirmed stay held; editing them in the
 * editor's script releases them. Nothing here is a new approval stage: it is
 * shown only when a pass is already waiting on the person.
 */
import { useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, PenLine } from "lucide-react";

import { reportFindings } from "@/lib/video/studio/autopilot-status";
import type { Finding } from "@/lib/video/autopilot/types";
import type { AutopilotRunView } from "@/lib/video/studio/types";
import type { Production } from "@/types/production";
import { cn } from "@/lib/utils";

export type ApproveOutcome = { ok: true } | { ok: false; message: string };

function plain(message: string): string {
  const text = message.trim();
  return text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? "" : ".");
}

export function EditorialDecision({ run, production, onApprove, onOpenEditor }: { run: AutopilotRunView; production: Production; onApprove: () => Promise<ApproveOutcome>; onOpenEditor: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { decisions } = reportFindings(run.report);
  const approved = production.script?.status === "approved";
  // Approving the script settles the review's findings about its lines and chapters: once it is approved they are
  // notes, even while the report still names them as open until the next pass ends. A finding about a title on screen
  // (`title`) is never settled by approving: retitling the scene in the editor is, so it stays a decision.
  const settledByApproval = (f: Finding) => (f.code === "editorial_open" || f.code === "editorial_on_your_line") && f.title === undefined;
  const open = approved ? [] : decisions.filter((f) => f.code === "editorial_open" && settledByApproval(f));
  const accepted = approved ? decisions.filter(settledByApproval) : [];
  const others = decisions.filter((f) => !open.includes(f) && !accepted.includes(f));
  const titles = others.filter((f) => f.code === "editorial_open" && f.title !== undefined).length;
  if (open.length === 0 && others.length === 0 && accepted.length === 0) return null;

  async function approve() {
    setSending(true);
    setError(null);
    const outcome = await onApprove();
    setSending(false);
    if (outcome.ok) setConfirming(false);
    else setError(outcome.message);
  }

  return (
    <section aria-labelledby="decision-title" className={cn("rounded-[14px] bg-sheet p-6", open.length + others.length > 0 ? "shadow-[inset_0_0_0_1px_var(--color-warning)]" : "shadow-[inset_0_0_0_1px_var(--color-rule)]")}>
      {open.length + others.length > 0 ? (
        <>
          <h2 id="decision-title" className="flex items-center gap-2 text-[18px] font-semibold text-ink">
            <AlertTriangle className="size-5 text-warning" aria-hidden />
            {open.length > 0 ? "The script needs your decision" : "This video needs your decision"}
          </h2>
          {open.length > 0 && (
            <p className="mt-2 text-[14.5px] text-graphite">
              The editorial review found {open.length === 1 ? "a problem it could not fix" : `${open.length} problems it could not fix`}, so narration is waiting. Edit the lines it names, or accept the script as it is.
            </p>
          )}
          {titles > 0 && (
            <p className="mt-2 text-[14.5px] text-graphite">
              {titles === 1 ? "A title on screen holds the video" : `${titles} titles on screen hold the video`}: approving the script does not settle {titles === 1 ? "it" : "them"}. Retitle the scene in the editor.
            </p>
          )}
          <ul className="mt-4 max-h-[320px] space-y-2 overflow-y-auto pr-1">
            {[...open, ...others].map((f, i) => (
              <li key={`${f.code}-${i}`} className="rounded-[10px] bg-ground px-4 py-3 text-[14px] leading-relaxed text-ink">
                {plain(f.message)}
              </li>
            ))}
          </ul>
          {open.length > 0 && !approved && (
            <div className="mt-5">
              {confirming ? (
                <div className="rounded-[10px] bg-warning-surface p-4">
                  <p className="text-[14px] text-ink">
                    Approving keeps the script exactly as it is. Narration and the render go ahead, the review&apos;s points stay as notes, and automatic production will not rewrite these lines again. Lines held because a fact was not confirmed stay out until you edit them.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className="btn btn-primary btn-sm" disabled={sending} onClick={() => void approve()}>
                      {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <CheckCircle2 className="size-4" aria-hidden />}
                      Approve and continue
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={sending} onClick={() => setConfirming(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-primary" onClick={() => setConfirming(true)}>
                    <CheckCircle2 className="size-4" aria-hidden />
                    Accept the script as it is
                  </button>
                  <button type="button" className="btn btn-quiet" onClick={onOpenEditor}>
                    <PenLine className="size-4" aria-hidden />
                    Edit the script
                  </button>
                </div>
              )}
              {error && (
                <p role="alert" className="mt-3 text-[14px] text-alert">
                  {error}
                </p>
              )}
            </div>
          )}
          {(open.length === 0 || approved) && others.length > 0 && (
            <button type="button" className="btn btn-quiet mt-5" onClick={onOpenEditor}>
              <PenLine className="size-4" aria-hidden />
              Open in the editor
            </button>
          )}
        </>
      ) : (
        <>
          <h2 id="decision-title" className="flex items-center gap-2 text-[17px] font-semibold text-ink">
            <CheckCircle2 className="size-5 text-ok" aria-hidden />
            You approved the script
          </h2>
          <p className="mt-2 text-[14px] text-graphite">
            The review&apos;s {accepted.length === 1 ? "point stays as a note" : `${accepted.length} points stay as notes`} on your lines; nothing waits on them{run.active ? ", and narration is going ahead" : ""}.
          </p>
        </>
      )}
    </section>
  );
}
