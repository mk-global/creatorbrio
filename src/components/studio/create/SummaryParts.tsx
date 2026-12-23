import { cn } from "@/lib/utils";

/** One labelled row of the production panel. */
export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-rule px-5 py-4 first:border-t-0">
      <p className="mb-2 text-[12.5px] font-semibold text-graphite">{label}</p>
      {children}
    </div>
  );
}

/** A switch, inside the label that names it. */
export function Switch({ checked, disabled = false, onChange }: { checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" />
      <span aria-hidden className={cn("relative h-6 w-11 shrink-0 rounded-full transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2", checked ? "bg-ink" : "bg-rule-strong", disabled && "opacity-50")}>
        <span className={cn("absolute top-0.5 size-5 rounded-full bg-sheet shadow transition-transform", checked ? "translate-x-[22px]" : "translate-x-0.5")} />
      </span>
    </>
  );
}
