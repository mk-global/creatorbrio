"use client";

/**
 * The header of each step of making a video (#498): Back, where the person
 * is in the flow, and the step's title. The steps shown are the real ones for
 * the kind of video: a video from a topic has no footage step.
 */
import { ArrowLeft, Check } from "lucide-react";

import { cn } from "@/lib/utils";

export function CreateHeader({ steps, current, onBack, backLabel }: { steps: readonly string[]; current: number; onBack: () => void; backLabel: string }) {
  return (
    <div className="flex h-14 shrink-0 items-center gap-4 border-b border-rule bg-sheet px-4 sm:px-6">
      <button type="button" onClick={onBack} className="btn btn-ghost btn-sm -ml-2 gap-1.5 text-graphite">
        <ArrowLeft className="size-4" aria-hidden />
        {backLabel}
      </button>
      <ol className="ml-auto flex items-center gap-2 text-[13px] sm:mx-auto sm:ml-auto" aria-label="Steps">
        {steps.map((step, i) => (
          <li key={step} className="flex items-center gap-2" aria-current={i === current ? "step" : undefined}>
            {i > 0 && <span className="h-px w-5 bg-rule sm:w-8" aria-hidden />}
            <span
              className={cn(
                "flex size-6 items-center justify-center rounded-full text-[12px] font-semibold",
                i < current ? "bg-ink text-sheet" : i === current ? "bg-create text-sheet" : "bg-ground text-graphite shadow-[inset_0_0_0_1px_var(--color-rule)]"
              )}
            >
              {i < current ? <Check className="size-3.5" aria-hidden /> : i + 1}
            </span>
            <span className={cn("hidden md:inline", i === current ? "font-semibold text-ink" : "text-graphite")}>{step}</span>
          </li>
        ))}
      </ol>
      <span className="hidden w-[120px] sm:block" aria-hidden />
    </div>
  );
}
