"use client";

import { useApp } from "@/components/app/AppContext";

/** Whom a graphic is made for: every brand, unless the person says one. */
export function BrandLook({ value, onChange }: { value: string; onChange: (brandId: string) => void }) {
  const { brands } = useApp();
  return (
    <label className="flex items-center gap-2 text-[14px] text-graphite">
      Make it for
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-9 max-w-[200px] rounded-[8px] bg-sheet px-2.5 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-field)]">
        <option value="">Every brand</option>
        {brands.map((b) => (
          <option key={b.id} value={b.id}>
            Only {b.name}
          </option>
        ))}
      </select>
    </label>
  );
}
