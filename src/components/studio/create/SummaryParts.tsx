import { cn } from "@/lib/utils";

/** A select or a field of the production panel. */
export const controlClass = "h-10 w-full rounded-[8px] bg-sheet px-3 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-rule-strong)] focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-60";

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

/** A few choices side by side, one of them chosen; in two columns when there are four longer ones. */
export function Segmented<T extends string>({ name, options, value, columns = false, onChange }: { name: string; options: ReadonlyArray<{ id: T; label: string; detail?: string }>; value: T; columns?: boolean; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={name} className={cn("grid gap-1 rounded-[10px] bg-ground p-1", columns ? "grid-cols-2" : "auto-cols-fr grid-flow-col")}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          aria-label={o.label}
          onClick={() => onChange(o.id)}
          className={cn("rounded-[8px] px-2 py-1.5 text-center text-[13.5px] leading-tight", o.id === value ? "bg-sheet font-semibold text-ink shadow-[0_1px_2px_color-mix(in_srgb,var(--color-ink)_18%,transparent)]" : "text-graphite hover:text-ink")}
        >
          {o.label}
          {o.detail && <span className="meta mt-0.5 block text-[11px] text-graphite">{o.detail}</span>}
        </button>
      ))}
    </div>
  );
}
