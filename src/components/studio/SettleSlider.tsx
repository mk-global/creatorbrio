"use client";

/** A slider whose value is stored once it is let go, so that dragging it is one change and not many (#615). */
import { useId, useState } from "react";

export function SettleSlider({ label, value, min, max, step, text, onSettle }: { label: string; value: number; min: number; max: number; step: number; text(value: number): string; onSettle(value: number): void }) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  // A new value from anywhere, an undo or the assistant, replaces what was shown.
  const [stored, setStored] = useState(value);
  if (stored !== value) {
    setStored(value);
    setDraft(value);
  }
  const settle = () => {
    if (draft !== value) onSettle(draft);
  };
  return (
    <div>
      <div className="mb-0.5 flex justify-between text-xs">
        <label htmlFor={id} className="font-medium text-foreground">
          {label}
        </label>
        <span className="tabular-nums text-muted-foreground">{text(draft)}</span>
      </div>
      <input id={id} type="range" min={min} max={max} step={step} value={draft} aria-valuetext={text(draft)} onChange={(e) => setDraft(Number(e.target.value))} onPointerUp={settle} onKeyUp={settle} onBlur={settle} className="block w-full accent-[var(--color-ink)]" />
    </div>
  );
}
