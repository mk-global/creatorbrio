"use client";

/**
 * What a person states about a new collection (#507): its name, why its
 * footage may be used, whether videos made from it may be published, and the
 * credits they carry. None of the rights is chosen for them, because they can
 * never be changed afterwards (#420).
 */
import { useId, type ReactNode } from "react";

import type { CollectionForm } from "@/lib/video/studio/collection-form";
import { cn } from "@/lib/utils";

function Choice({ name, checked, onChoose, label, hint }: { name: string; checked: boolean; onChoose: () => void; label: string; hint: string }) {
  return (
    <label className={cn("flex cursor-pointer items-start gap-3 rounded-[10px] p-3 shadow-[inset_0_0_0_1px_var(--color-rule-strong)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1", checked && "bg-ground shadow-[inset_0_0_0_2px_var(--color-ink)]")}>
      <input type="radio" name={name} checked={checked} onChange={onChoose} className="mt-0.5 size-4 shrink-0 accent-ink outline-none" />
      <span className="min-w-0">
        <span className="block text-[14.5px] font-semibold text-ink">{label}</span>
        <span className="mt-0.5 block text-[13px] leading-snug text-graphite">{hint}</span>
      </span>
    </label>
  );
}

function Group({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend className="mb-2 text-[13.5px] font-semibold text-ink">{legend}</legend>
      <div className="grid gap-2 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

export function CollectionFields({ value, onChange }: { value: CollectionForm; onChange: (next: CollectionForm) => void }) {
  const id = useId();
  const set = (change: Partial<CollectionForm>) => onChange({ ...value, ...change });
  return (
    <div className="space-y-5">
      <div>
        <label htmlFor={`${id}-title`} className="mb-2 block text-[13.5px] font-semibold text-ink">
          Name
        </label>
        <input id={`${id}-title`} className="field" value={value.title} maxLength={200} autoComplete="off" placeholder="The series or film" onChange={(e) => set({ title: e.target.value })} />
      </div>
      <Group legend="Why may you use this footage?">
        <Choice name={`${id}-basis`} checked={value.basis === "third-party-exception"} onChoose={() => set({ basis: "third-party-exception" })} label="Copyright exception" hint="Someone else's film or series, used in excerpts, such as for commentary or review." />
        <Choice name={`${id}-basis`} checked={value.basis === "open-licence"} onChoose={() => set({ basis: "open-licence" })} label="Open licence" hint="Its owner's licence allows it, such as Creative Commons." />
      </Group>
      {value.basis === "open-licence" && (
        <div>
          <label htmlFor={`${id}-licence`} className="mb-2 block text-[13.5px] font-semibold text-ink">
            Licence
          </label>
          <input id={`${id}-licence`} className="field" value={value.licence} maxLength={200} autoComplete="off" placeholder="CC BY 4.0" onChange={(e) => set({ licence: e.target.value })} />
        </div>
      )}
      <Group legend="May videos made from it be published?">
        <Choice name={`${id}-use`} checked={value.use === "publishable"} onChoose={() => set({ use: "publishable" })} label="Yes" hint="You decided that they may be published." />
        <Choice name={`${id}-use`} checked={value.use === "internal-only"} onChoose={() => set({ use: "internal-only" })} label="No, internal only" hint="Videos are marked as not for publishing." />
      </Group>
      <div>
        <label htmlFor={`${id}-credits`} className="mb-2 block text-[13.5px] font-semibold text-ink">
          Credits <span className="font-normal text-graphite">(one per line)</span>
        </label>
        <textarea id={`${id}-credits`} className="field min-h-[72px]" rows={2} value={value.credits} placeholder={value.title.trim() || "The collection's name"} aria-describedby={`${id}-credits-hint`} onChange={(e) => set({ credits: e.target.value })} />
        <p id={`${id}-credits-hint`} className="mt-1.5 text-[13px] text-graphite">
          They go with every video made from it. Left empty, the collection&rsquo;s name is the credit.
        </p>
      </div>
      <div>
        <label htmlFor={`${id}-note`} className="mb-2 block text-[13.5px] font-semibold text-ink">
          Note <span className="font-normal text-graphite">(optional)</span>
        </label>
        <input id={`${id}-note`} className="field" value={value.note} maxLength={2000} autoComplete="off" onChange={(e) => set({ note: e.target.value })} />
      </div>
      <p className="rounded-[10px] bg-ground px-4 py-3 text-[13.5px] text-graphite">Check these before you create the collection: its name, rights and credits cannot be changed afterwards.</p>
    </div>
  );
}
