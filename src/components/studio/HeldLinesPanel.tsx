"use client";

/**
 * Lines held from narration in a production with no automatic run (#357):
 * one made by hand, or built by a person or an agent through the Production
 * API. A line citing a research claim that no verdict calls supported is held,
 * left out of every caption, preview, render and export, and only automatic
 * production records verdicts, so here nothing will ever assess the claim.
 * The panel says so under the header and shows the Outline, the same one the
 * automatic production panel shows, where rewriting a held line, or making it
 * the person's as it is, makes it their own words, which cite no claim, and
 * releases it. A held line in a locked scene cannot change, so it stays held,
 * and the panel says that too (#372). Its open region is bounded, so the
 * editor keeps its height; only the Outline scrolls in it, so the explanation
 * stays in view when the region scrolls to the first held line (#372). A held
 * line needs attention and nothing failed, so it is in the Warning tone.
 *
 * It appears once a line some scene shows is held, and stays for as long as
 * the production is open, so the field being edited is never taken away when
 * the last held line is released; it then says no line is held.
 */
import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, ListChecks } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { lockedLineIds, OutlinePanel } from "./OutlinePanel";
import { useWorkspace } from "./workspace";

export function HeldLinesPanel() {
  const { state } = useWorkspace();
  const production = state.view.production;
  const id = useId();
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState(true);
  const held = new Set(state.view.heldLineIds);
  const shownHeld = new Set((production.storyboard?.scenes ?? []).flatMap((s) => s.scriptLineIds).filter((lineId) => held.has(lineId)));
  const count = shownHeld.size;
  const locked = lockedLineIds(production);
  const anyLocked = [...shownHeld].some((lineId) => locked.has(lineId));
  if (!shown && count > 0) setShown(true);
  const region = useRef<HTMLDivElement>(null);
  // Each time it opens, the bounded region scrolls to the first held line and its actions, wherever it is in the outline;
  // never while the person edits, so nothing moves under them.
  useEffect(() => {
    const box = region.current;
    const mark = box?.querySelector('[id^="outline-held-"]')?.parentElement;
    if (!box || !mark) return;
    const bottom = mark.getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop;
    if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight + 8;
  }, [open, shown]);
  if (!shown && count === 0) return null;

  return (
    <section aria-label="Held lines" className="shrink-0 border-b border-border bg-surface">
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1">
        <Button variant="ghost" size="sm" className="h-8 gap-1.5 px-2" aria-expanded={open} aria-controls={`${id}-outline`} onClick={() => setOpen((o) => !o)}>
          {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
          <ListChecks className="h-3.5 w-3.5" aria-hidden />
          <span className="text-sm font-medium">Held lines</span>
        </Button>
        <span aria-live="polite" className={cn("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium text-foreground", count > 0 ? "border-warning/40 bg-warning-surface" : "border-border bg-muted")}>
          {count > 0 && <AlertTriangle className="h-3 w-3 text-warning" aria-hidden />}
          {count === 0 ? "None now" : count === 1 ? "1 line" : `${count} lines`}
        </span>
      </div>
      {open && (
        <div id={`${id}-outline`} className="border-t border-border">
          <p className="max-w-3xl px-4 pt-2 pb-2 text-xs text-muted-foreground">
            {count > 0
              ? "A held line cites a research claim not assessed as supported, so previews and renders leave it out. Only automatic production assesses claims, and this production has no automatic run: rewrite a held line in your own words, or make it yours as it is, to release it."
              : "Every line of the outline can be shown in previews and renders."}
            {count > 0 && anyLocked ? " A held line in a locked scene cannot change, so it stays held." : null}
          </p>
          {/* Bounded, so the editor below keeps its height while the panel is open; the explanation above stays in view. */}
          <div ref={region} className="max-h-40 overflow-y-auto px-4 pb-2">
            {/* A readable measure for the fields and marks, as the run panel's Outline column has. */}
            <div className="max-w-3xl">
              <OutlinePanel spoken />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
