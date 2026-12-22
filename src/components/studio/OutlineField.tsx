"use client";

/**
 * One field of the Outline (#284): a scene's title, caption or spoken line,
 * edited in place. An edit is sent when the field loses focus or Enter is
 * pressed, and only when it changed; a refused one goes back to the stored
 * text. `onSelect` says the person chose the field, which moves the player to
 * its scene (#499).
 */
import { useLayoutEffect, useRef, useState } from "react";

import type { CommandOutcome } from "@/lib/video/studio/production-session";
import { cn } from "@/lib/utils";

export function Field({ label, value, max, disabled, describedBy, held, strong, onSelect, onCommit }: { label: string; value: string; max: number; disabled: boolean; describedBy?: string; held?: boolean; strong?: boolean; onSelect?: () => void; onCommit: (next: string) => Promise<CommandOutcome> }) {
  // The field stays mounted, so it keeps focus; a new stored value starts a fresh draft.
  // `base` is null after a refused edit, so the next render takes the stored text again.
  const [base, setBase] = useState<string | null>(value);
  const [draft, setDraft] = useState(value);
  if (base !== value) {
    setBase(value);
    setDraft(value);
  }
  const pending = useRef(false);
  // The field wraps and grows to its words, so a long line reads whole (#368); where the browser cannot size it to
  // its content (no `field-sizing`), it is sized here as its words change.
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [draft]);
  const commit = () => {
    // A field left as it was sends nothing, even when the stored text has spacing the field would tidy.
    if (pending.current || draft === value) return;
    const next = draft.replace(/\s+/g, " ").trim();
    if (!next || next === value) return setDraft(value);
    pending.current = true;
    // An edit that was not applied (a pass committed first, say) must not look saved.
    void onCommit(next).then((outcome) => {
      pending.current = false;
      if (outcome !== "applied") setBase(null);
    });
  };
  return (
    <textarea
      ref={box}
      aria-label={label}
      aria-describedby={describedBy}
      value={draft}
      maxLength={max}
      rows={1}
      // Read-only rather than disabled while a command runs, so the field keeps keyboard focus.
      readOnly={disabled}
      onFocus={onSelect}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          setDraft(value);
        }
      }}
      className={cn("block min-h-8 w-full resize-none rounded-md border bg-surface px-2 pt-1.5 pb-1 text-xs leading-5 text-foreground field-sizing-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring read-only:opacity-60", strong && "font-semibold", held ? "border-warning" : "border-border")}
    />
  );
}
