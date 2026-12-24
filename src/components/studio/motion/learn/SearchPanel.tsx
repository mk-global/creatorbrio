"use client";

/** Having a whole video looked through (#529): how many graphics to make, and optionally which. */
import { useId, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";

import { DEFAULT_FINDS, mostCalls, REFERENCE_LIMITS } from "@/lib/video/motion/reference-types";
import { BrandLook } from "./BrandLook";

export function SearchPanel({ busy, sending, error, onSearch }: { busy: boolean; sending: boolean; error: string | null; onSearch: (search: { count: number; ask: string; brandId: string | null }) => void }) {
  const id = useId();
  const [count, setCount] = useState<number>(DEFAULT_FINDS);
  const [ask, setAsk] = useState("");
  const [brandId, setBrandId] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !sending) onSearch({ count, ask: ask.trim(), brandId: brandId || null });
      }}
    >
      <p className="text-[14px] text-graphite">CreatorBrio looks through the whole video, picks the graphics most worth having, studies each and makes your own version of it.</p>
      <label htmlFor={`${id}-ask`} className="mt-5 block text-[14px] font-medium text-ink">
        Looking for something in particular? <span className="font-normal text-graphite">(optional)</span>
      </label>
      <textarea id={`${id}-ask`} rows={2} value={ask} maxLength={REFERENCE_LIMITS.ask} onChange={(e) => setAsk(e.target.value)} placeholder="The map that draws the route" className="field mt-1.5 !min-h-[64px] !text-[14px]" />
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
        <label className="flex items-center gap-2 text-[14px] text-graphite">
          At most
          <select value={count} onChange={(e) => setCount(Number(e.target.value))} className="h-9 rounded-[8px] bg-sheet px-2.5 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-field)]">
            {Array.from({ length: REFERENCE_LIMITS.finds }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n === 1 ? "1 graphic" : `${n} graphics`}
              </option>
            ))}
          </select>
        </label>
        <BrandLook value={brandId} onChange={setBrandId} />
      </div>
      {error && (
        <p role="alert" className="mt-3 text-[14px] text-alert">
          {error}
        </p>
      )}
      <p className="mt-4 text-[13px] text-graphite">Small pictures of the video are sent to Claude, in at most {mostCalls(count)} calls on your subscription. You can leave this page meanwhile.</p>
      <div className="mt-4 flex justify-end">
        <button type="submit" className="btn btn-primary" disabled={busy || sending}>
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
          {busy ? "Looking through it" : "Find and make them"}
        </button>
      </div>
    </form>
  );
}
