"use client";

/**
 * The Story tab of a production with no automatic run (#499): one made by
 * hand, or built by a person or an agent through the Production API. It shows
 * the Outline, or says there is no script, and when a line is held from
 * narration (#357) it says so above it. A line citing a research claim that no
 * verdict calls supported is held, left out of every caption, preview, render
 * and export, and only automatic production records verdicts, so here nothing
 * will ever assess the claim: rewriting a held line, or making it the person's
 * as it is, makes it their own words, which cite no claim, and releases it. A
 * held line in a locked scene cannot change, so it stays held, and the notice
 * says that too (#372). Only the Outline scrolls, so the explanation stays in
 * view when it scrolls to the first held line (#372). A held line needs
 * attention and nothing failed, so it is in the Warning tone.
 *
 * The notice appears once a line some scene shows is held, and stays for as
 * long as the production is open, then saying no line is held.
 */
import { useEffect, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";

import { cn } from "@/lib/utils";
import { lockedLineIds, OutlinePanel } from "./OutlinePanel";
import type { OutlineStory } from "./OutlineStory";
import { useWorkspace } from "./workspace";

export function HeldLinesPanel({ story }: { story?: OutlineStory }) {
  const { state } = useWorkspace();
  const production = state.view.production;
  const [shown, setShown] = useState(false);
  const held = new Set(state.view.heldLineIds);
  const shownHeld = new Set((production.storyboard?.scenes ?? []).flatMap((s) => s.scriptLineIds).filter((lineId) => held.has(lineId)));
  const count = shownHeld.size;
  const locked = lockedLineIds(production);
  const anyLocked = [...shownHeld].some((lineId) => locked.has(lineId));
  if (!shown && count > 0) setShown(true);
  const region = useRef<HTMLDivElement>(null);
  // When the notice appears, the Outline scrolls to the first held line and its actions, wherever it is;
  // never while the person edits, so nothing moves under them.
  useEffect(() => {
    const box = region.current;
    const mark = box?.querySelector('[id^="outline-held-"]')?.parentElement;
    if (!box || !mark) return;
    const bottom = mark.getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop;
    if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight + 8;
  }, [shown]);

  if ((production.storyboard?.scenes ?? []).length === 0) {
    return <p className="px-4 py-3 text-xs leading-5 text-muted-foreground">This video was started by hand, so it has no script. Add footage from Media, and titles and captions from Properties.</p>;
  }
  const notice = shown || count > 0;
  return (
    <section aria-label={notice ? "Held lines" : "Script"} className="flex h-full min-h-0 flex-col">
      {notice && (
        <div className="shrink-0 border-b border-border px-4 py-2.5">
          <h2 className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
            Held lines
            <span aria-live="polite" className={cn("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium text-foreground", count > 0 ? "border-warning/40 bg-warning-surface" : "border-border bg-muted")}>
              {count > 0 && <AlertTriangle className="h-3 w-3 text-warning" aria-hidden />}
              {count === 0 ? "None now" : count === 1 ? "1 line" : `${count} lines`}
            </span>
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {count > 0
              ? "A held line cites a research claim not assessed as supported, so previews and renders leave it out. Only automatic production assesses claims, and this production has no automatic run: rewrite a held line in your own words, or make it yours as it is, to release it."
              : "Every line of the outline can be shown in previews and renders."}
            {count > 0 && anyLocked ? " A held line in a locked scene cannot change, so it stays held." : null}
          </p>
        </div>
      )}
      <div ref={region} data-outline-region="" className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <OutlinePanel spoken story={story} />
      </div>
    </section>
  );
}
