"use client";

/** Asks the motion designer for something in the person's own words (#528). Command or Control with Enter sends it. */
import { useId, type ReactNode } from "react";
import { Loader2, Sparkles } from "lucide-react";

import { cn } from "@/lib/utils";

export const MAX_WORDS = 2_000;

export function AskBox({ label, placeholder, value, onChange, onSend, sending, error, action, rows = 3, big = false, children }: { label: string; placeholder: string; value: string; onChange: (value: string) => void; onSend: () => void; sending: boolean; error: string | null; action: string; rows?: number; big?: boolean; children?: ReactNode }) {
  const id = useId();
  const ready = value.trim() !== "" && !sending;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSend();
      }}
    >
      <label htmlFor={id} className={cn("block font-semibold text-ink", big ? "text-[17px]" : "text-[14px]")}>
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        maxLength={MAX_WORDS}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) {
            e.preventDefault();
            onSend();
          }
        }}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={cn("field mt-2", !big && "!min-h-[72px] !text-[14px]")}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-2 text-[14px] text-alert">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {children}
        <button type="submit" className={cn("btn ml-auto", big ? "btn-create" : "btn-primary btn-sm")} disabled={!ready}>
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
          {action}
        </button>
      </div>
    </form>
  );
}
