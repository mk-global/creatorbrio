"use client";

/** Something that was understood, which the person can put right where it stands (#609). */
import { useId, useState } from "react";
import { Pencil } from "lucide-react";

export function Correctable({ label, value, max, corrected, onSave }: { label: string; value: string; max: number; corrected: boolean; onSave: (value: string) => Promise<boolean> }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    if (await onSave(draft!.trim())) setDraft(null);
    setSaving(false);
  };
  return (
    <div className="group">
      <div className="flex min-h-8 items-center gap-2">
        <h3 id={id} className="text-[14px] font-semibold text-ink">
          {label}
        </h3>
        {corrected && <span className="text-[12px] text-graphite">Your words</span>}
        {draft === null && (
          <button type="button" className="btn btn-ghost btn-sm btn-icon opacity-60 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Correct: ${label}`} onClick={() => setDraft(value)}>
            <Pencil className="size-3.5" aria-hidden />
          </button>
        )}
      </div>
      {draft === null ? (
        <p className="max-w-[68ch] text-[15px] leading-relaxed whitespace-pre-line text-ink">{value || <span className="text-graphite">Not said.</span>}</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <textarea autoFocus aria-labelledby={id} rows={3} maxLength={max} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setDraft(null)} className="field !min-h-[72px]" />
          <div className="mt-2 flex gap-2">
            <button type="submit" className="btn btn-primary btn-sm" disabled={saving || !draft.trim() || draft.trim() === value}>
              Save
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
