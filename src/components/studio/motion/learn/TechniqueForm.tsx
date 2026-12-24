"use client";

/** How an animation works, as it was read, for the person to correct (#529). */
import { useId } from "react";
import { Plus, X } from "lucide-react";

import { REFERENCE_LIMITS, type Technique } from "@/lib/video/motion/reference-types";

export type TechniqueWords = Pick<Technique, "summary" | "steps">;

export function TechniqueForm({ technique, words, onChange }: { technique: Technique; words: TechniqueWords; onChange: (words: TechniqueWords) => void }) {
  const id = useId();
  const { summary, steps } = words;
  const line = (at: number, text: string) => onChange({ summary, steps: steps.map((s, i) => (i === at ? text : s)) });
  return (
    <div>
      <label htmlFor={`${id}-summary`} className="block text-[14px] font-semibold text-ink">
        What it does
      </label>
      <textarea id={`${id}-summary`} rows={3} value={summary} maxLength={REFERENCE_LIMITS.summary} onChange={(e) => onChange({ summary: e.target.value, steps })} className="field [field-sizing:content] mt-1.5 !min-h-[84px] !text-[14px]" />
      <p id={`${id}-steps`} className="mt-5 text-[14px] font-semibold text-ink">
        How it moves
      </p>
      <p className="mt-0.5 text-[13px] text-graphite">In order, with the time from its start. Correct anything that is not what you see: the graphic is made from these words.</p>
      <ol aria-labelledby={`${id}-steps`} className="mt-2 space-y-1.5">
        {steps.map((step, i) => (
          <li key={i} className="flex items-start gap-1">
            <textarea rows={2} value={step} maxLength={REFERENCE_LIMITS.step} onChange={(e) => line(i, e.target.value)} aria-label={`Line ${i + 1}`} className="field [field-sizing:content] !min-h-[40px] flex-1 !py-2 !text-[14px]" />
            <button type="button" className="btn btn-ghost btn-sm btn-icon shrink-0" aria-label={`Remove line ${i + 1}`} disabled={steps.length === 1} onClick={() => onChange({ summary, steps: steps.filter((_, at) => at !== i) })}>
              <X className="size-3.5" aria-hidden />
            </button>
          </li>
        ))}
      </ol>
      <button type="button" className="btn btn-ghost btn-sm mt-1.5" disabled={steps.length >= REFERENCE_LIMITS.steps} onClick={() => onChange({ summary, steps: [...steps, ""] })}>
        <Plus className="size-3.5" aria-hidden />
        Add a line
      </button>
      {technique.look && (
        <>
          <p className="mt-5 text-[14px] font-semibold text-ink">How it looks</p>
          <p className="mt-1 text-[14px] text-graphite">{technique.look}</p>
        </>
      )}
      {technique.notes.length > 0 && (
        <>
          <p className="mt-5 text-[14px] font-semibold text-ink">Not certain</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-[14px] text-graphite">
            {technique.notes.map((note, i) => (
              <li key={i}>{note}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
